'use strict';

/**
 * Dedicated-tenant routing through the real stdio proxy (UTE-2843 / UTE-2964).
 * Only the HTTPS backends are mocked; OAuth, directory discovery, routing,
 * token isolation and failure handling are production code. The directory is
 * the credential-scoped UTE-2973 contract: `uteamup_tenant_api_directory_get`
 * with {} on both /mcp and /mcp/read-only, returning exactly
 * {tenantGuid, isDedicatedApiEnabled, dedicatedApiUrl}.
 */

const path = require('path');
const { spawn } = require('child_process');
const nock = require('nock');
const { callMcpTool, successReply, errorReply } = require('./helpers/mcp-test-helpers');
const {
  describeJsonRpcCompliance, describe401Unauthorized, describe503ServiceUnavailable
} = require('./helpers/mcp-error-tests');

const proxyPath = path.resolve(__dirname, '..', 'index.js');
const BASE = 'https://api.test.com';
const DEDICATED = 'https://vesturberg.test.com';
const DEDICATED2 = 'https://moved.test.com';
const TENANT_GUID = '9b9f653b-3529-4b64-9d3d-6ea4960edf2d';
const TEST_TIMEOUT_MS = 20000;

const toolCall = id => ({
  jsonrpc: '2.0',
  id,
  method: 'tools/call',
  params: { name: 'uteamup_asset_list', arguments: {} }
});
const toolsList = id => ({ jsonrpc: '2.0', id, method: 'tools/list' });
const success = id => ({
  jsonrpc: '2.0',
  id,
  result: { content: [{ type: 'text', text: '[]' }] }
});
const listSuccess = id => ({ jsonrpc: '2.0', id, result: { tools: [] } });

const enabledEntry = url => ({ tenantGuid: TENANT_GUID, isDedicatedApiEnabled: true, dedicatedApiUrl: url });
const disabledEntry = { tenantGuid: TENANT_GUID, isDedicatedApiEnabled: false };

/**
 * Runs the real proxy with mocked shared and dedicated backends. The snippet
 * helpers `oauth(origin, token, mcpPath)`, `directory(entry, mcpPath)` and the
 * nock scopes are defined in the child; `nock.disableNetConnect()` makes any
 * unmocked call fail.
 */
function runProxy({ baseUrl = BASE, backend, requests, closeAfter = requests.length, sequential = false, env = {} }) {
  const bootstrap = [
    'const nock = require("nock");',
    'nock.disableNetConnect();',
    `const BASE = ${JSON.stringify(baseUrl)};`,
    `const DEDICATED = ${JSON.stringify(DEDICATED)};`,
    `const DEDICATED2 = ${JSON.stringify(DEDICATED2)};`,
    'function oauth(origin, token, mcpPath = "/mcp") {',
    '  nock(origin).get("/oauth/authorize").query(true).reply(302, "", { location: "http://localhost:3000/callback?code=fixture-code" });',
    '  nock(origin).post("/oauth/token", body => body.resource === origin + mcpPath).reply(200, { access_token: token, token_type: "Bearer", expires_in: 3600 });',
    '}',
    'function directory(entry, mcpPath = "/mcp") {',
    '  nock(BASE).post(mcpPath, body => body.params && body.params.name === "uteamup_tenant_api_directory_get")',
    '    .reply(200, { jsonrpc: "2.0", id: "directory", result: { content: [{ type: "text", text: JSON.stringify(entry) }] } });',
    '}',
    backend,
    'process.on("exit", () => process.stderr.write("\\nPROXY_PROOF:" + JSON.stringify({ pending: nock.pendingMocks() }) + "\\n"));',
    `require(${JSON.stringify(proxyPath)});`
  ].join('\n');

  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', bootstrap], {
      cwd: path.resolve(__dirname, '..'),
      env: {
        ...process.env,
        UTEAMUP_API_KEY: '12345678901234567890123456789012',
        UTEAMUP_SECRET: '1234567890123456789012345678901234567890123456789012345678901234',
        UTEAMUP_API_BASE_URL: baseUrl,
        UTEAMUP_LOG_LEVEL: 'ERROR',
        UTEAMUP_MAX_RETRIES: '0',
        UTEAMUP_TOKEN_CACHE_DIR: '',
        ...env
      }
    });

    let stdout = '';
    let stderr = '';
    let responses = [];
    let written = 0;
    const killTimer = setTimeout(() => child.kill('SIGKILL'), TEST_TIMEOUT_MS - 2000);

    const writeNext = () => {
      const batch = sequential ? requests.slice(written, written + 1) : requests.slice(written);
      written += batch.length;
      child.stdin.write(batch.map(request => JSON.stringify(request) + '\n').join(''));
      if (closeAfter === 0) child.stdin.end();
    };

    child.stdout.on('data', chunk => {
      stdout += chunk;
      const lines = stdout.split('\n');
      lines.pop();
      responses = lines.filter(Boolean).map(line => JSON.parse(line));
      if (responses.length >= closeAfter) {
        child.stdin.end();
      } else if (sequential && responses.length === written && written < requests.length) {
        writeNext();
      }
    });
    child.stderr.on('data', chunk => {
      stderr += chunk;
    });
    child.once('error', reject);
    child.once('exit', (status, signal) => {
      clearTimeout(killTimer);
      const proof = stderr.match(/PROXY_PROOF:([^\n]+)/);
      resolve({
        status,
        signal,
        responses,
        stderr,
        pending: proof ? JSON.parse(proof[1]).pending : null
      });
    });

    writeNext();
  });
}

describe('MCP subscription decisions through the stdio proxy', () => {
  const message = 'Áskrift fyrirtækisins nær ekki yfir MCP.';
  const excluded = { code: 'mcp_plan_not_included', message, detail: 'private-detail' };
  const legacy = { plan: 'Basic', limit: 0, message: 'Please try again later.', retryAfterSeconds: 60 };

  test.each([
    [403, excluded, excluded.code, message],
    [402, { code: 'subscription_pending_activation' }, 'subscription_pending_activation', /activated/],
    [429, legacy, excluded.code, /does not include MCP/],
    [429, { ...legacy, plan: 'Standard' }, excluded.code, /does not include MCP/]
  ])('reports the first request denial (HTTP %i, case %#) without sending a tool call', async (status, body, code, expected) => {
    const result = await runProxy({
      backend: [
        'oauth(BASE, "shared-token");',
        'nock(BASE).post("/mcp", body => body.params.name === "uteamup_tenant_api_directory_get")',
        `  .reply(${status}, ${JSON.stringify(body)});`,
        `nock(BASE).post("/mcp").reply(200, ${JSON.stringify(success(1))});`
      ].join('\n'),
      requests: [toolCall(1)],
      env: { UTEAMUP_MAX_RETRIES: '1' }
    });
    expect(result.status).toBe(0);
    expect(result.pending).toHaveLength(1);
    expect(result.responses).toEqual([{
      jsonrpc: '2.0', id: 1,
      error: { code: -32000, message: expect.stringMatching(expected), data: { code, retryable: false } }
    }]);
    expect(result.stderr + JSON.stringify(result.responses)).not.toMatch(/private-detail|retry shortly|try again later/i);
    expect(result.stderr).not.toContain(message);
  }, TEST_TIMEOUT_MS);

  test('does not refresh routing or replay discovery on a dedicated zero allowance', async () => {
    const result = await runProxy({
      backend: [
        'oauth(BASE, "shared-token");',
        `directory(${JSON.stringify(enabledEntry(DEDICATED))});`,
        'oauth(DEDICATED, "ded-token");',
        `nock(DEDICATED).post("/mcp").reply(429, ${JSON.stringify(legacy)});`,
        `nock(DEDICATED).post("/mcp").reply(200, ${JSON.stringify(listSuccess(2))});`,
        `directory(${JSON.stringify(disabledEntry)});`
      ].join('\n'),
      requests: [toolsList(2)],
      env: { UTEAMUP_MAX_RETRIES: '1' }
    });
    expect(result.status).toBe(0);
    expect(result.responses[0].error.data).toEqual({ code: excluded.code, retryable: false });
    expect(result.pending).toHaveLength(2);
  }, TEST_TIMEOUT_MS);

  test('keeps temporary throttling retryable on a plan with purchased calls', async () => {
    const result = await runProxy({
      backend: [
        'oauth(BASE, "shared-token");',
        `directory(${JSON.stringify(disabledEntry)});`,
        'nock(BASE).post("/mcp").reply(429, { plan: "Basic", limit: 20, remaining: 0 });',
        `nock(BASE).post("/mcp").reply(200, ${JSON.stringify(listSuccess(3))});`
      ].join('\n'),
      requests: [toolsList(3)],
      env: { UTEAMUP_MAX_RETRIES: '1' }
    });
    expect(result.status).toBe(0);
    expect(result.responses).toEqual([listSuccess(3)]);
    expect(result.pending).toEqual([]);
  }, TEST_TIMEOUT_MS);

  test('does not emit a denial with a null id for an initialization notification', async () => {
    const result = await runProxy({
      backend: `oauth(BASE, "shared-token"); nock(BASE).post("/mcp").reply(403, ${JSON.stringify(excluded)});`,
      requests: [{ jsonrpc: '2.0', method: 'notifications/initialized' }],
      closeAfter: 0
    });
    expect(result.status).toBe(0);
    expect(result.pending).toEqual([]);
    expect(result.responses).toEqual([]);
  }, TEST_TIMEOUT_MS);
});

describe('dedicated tenant routing (real stdio proxy, mocked backends)', () => {
  test.each([429, 503])('recovers from HTTP %i at authorization before reading the directory', async status => {
    const result = await runProxy({
      backend: [
        `nock(BASE).get("/oauth/authorize").query(true).reply(${status}, "private-body");`,
        'oauth(BASE, "shared-token");',
        `directory(${JSON.stringify(enabledEntry(DEDICATED))});`,
        'oauth(DEDICATED, "ded-token");',
        `nock(DEDICATED).matchHeader("authorization", "Bearer ded-token").post("/mcp").reply(200, ${JSON.stringify(success(1))});`
      ].join('\n'),
      requests: [toolCall(1)],
      env: { UTEAMUP_MAX_RETRIES: '1' }
    });

    expect(result.status).toBe(0);
    expect(result.responses).toEqual([success(1)]);
    expect(result.pending).toEqual([]);
    expect(result.stderr).not.toContain('private-body');
  }, TEST_TIMEOUT_MS);

  const callback = 'http://localhost:3000/callback';
  test.each([
    [400, undefined, 'was rejected'],
    [401, `${callback}?code=private-code`, 'was rejected'],
    [403, undefined, 'was rejected'],
    [200, `${callback}?code=private-code`, 'failed to return a redirect'],
    [302, undefined, 'omitted Location'],
    [302, '?code=private-code', 'invalid redirect'],
    [302, `${callback}?code=private-code#fragment`, 'unexpected redirect'],
    [302, callback, 'one non-empty code'],
    [302, `${callback}?code=%20`, 'one non-empty code'],
    [302, `${callback}?code=private-code&code=other`, 'one non-empty code'],
    [302, `${callback}?error=access_denied&error_description=private-detail&code=private-code`, 'was denied'],
    [302, 'https://unexpected.test.com/callback?code=private-code', 'unexpected redirect']
  ])('fails closed without retrying HTTP %i authorization (case %#)', async (status, location, reason) => {
    const result = await runProxy({
      backend: [
        `nock(BASE).get("/oauth/authorize").query(true).reply(${status}, "private-body", ${JSON.stringify({ location })});`,
        // All three must remain unused, including the second authorize attempt.
        'oauth(BASE, "unused-token");',
        `directory(${JSON.stringify(disabledEntry)});`
      ].join('\n'),
      requests: [toolCall(1)],
      env: { UTEAMUP_MAX_RETRIES: '1' }
    });

    expect(result.status).toBe(0);
    expect(result.pending).toHaveLength(3);
    expect(result.responses).toHaveLength(1);
    const { error } = result.responses[0];
    expect(error.code).toBe(-32603);
    expect(error.message).toContain('OAuth authorization');
    expect(error.message).toContain(reason);
    expect(error.message).toContain(`HTTP ${status}`);
    expect(error.message).not.toMatch(/directory|retry shortly/i);
    expect(result.stderr + JSON.stringify(result.responses)).not.toMatch(/private-(body|code|detail)/);
  }, TEST_TIMEOUT_MS);

  test('keeps data on the shared API when the tenant has no dedicated URL', async () => {
    const result = await runProxy({
      backend: [
        'oauth(BASE, "shared-token");',
        `directory(${JSON.stringify(disabledEntry)});`,
        `nock(BASE).matchHeader("authorization", "Bearer shared-token").post("/mcp", body => body.params && body.params.name === "uteamup_asset_list").reply(200, ${JSON.stringify(success(1))});`
      ].join('\n'),
      requests: [toolCall(1)]
    });

    expect(result.status).toBe(0);
    expect(result.responses).toEqual([success(1)]);
    expect(result.pending).toEqual([]);
  }, TEST_TIMEOUT_MS);

  test('treats omitted dedicated fields (null) as no dedicated URL', async () => {
    const result = await runProxy({
      backend: [
        'oauth(BASE, "shared-token");',
        `directory({ tenantGuid: ${JSON.stringify(TENANT_GUID)} });`,
        `nock(BASE).matchHeader("authorization", "Bearer shared-token").post("/mcp", body => body.params && body.params.name === "uteamup_asset_list").reply(200, ${JSON.stringify(success(1))});`
      ].join('\n'),
      requests: [toolCall(1)]
    });

    expect(result.responses).toEqual([success(1)]);
    expect(result.pending).toEqual([]);
  }, TEST_TIMEOUT_MS);

  test('routes data directly to the dedicated origin with its own resource-bound token', async () => {
    // The dedicated data mock only accepts the dedicated token, and the dedicated
    // token exchange only matches resource=DEDICATED/mcp: a shared token replayed
    // on the dedicated origin (or vice versa) hits the disabled network and fails.
    const result = await runProxy({
      backend: [
        'oauth(BASE, "shared-token");',
        `directory(${JSON.stringify(enabledEntry(DEDICATED))});`,
        'oauth(DEDICATED, "ded-token");',
        `nock(DEDICATED).matchHeader("authorization", "Bearer ded-token").post("/mcp", body => body.params && body.params.name === "uteamup_asset_list").times(2).reply(200, (uri, body) => {`,
        '  const { id } = typeof body === "string" ? JSON.parse(body) : body;',
        '  return { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "[]" }] } };',
        '});'
      ].join('\n'),
      requests: [toolCall(1), toolCall(2)],
      sequential: true
    });

    expect(result.status).toBe(0);
    expect(result.responses).toEqual([success(1), success(2)]);
    // One directory read and one dedicated OAuth round serve both calls (cached).
    expect(result.pending).toEqual([]);
  }, TEST_TIMEOUT_MS);

  test.each([
    ['null URL', null],
    ['plain HTTP', 'http://insecure.test.com'],
    ['embedded credentials', 'https://user:pass@vesturberg.test.com'],
    ['query string', 'https://vesturberg.test.com?x=1']
  ])('holds requests fail-closed for an enabled tenant with a malformed URL (%s)', async (_label, url) => {
    const result = await runProxy({
      backend: [
        'oauth(BASE, "shared-token");',
        `directory(${JSON.stringify(enabledEntry(url))});`
      ].join('\n'),
      requests: [toolCall(1)]
    });

    expect(result.status).toBe(0);
    expect(result.responses).toHaveLength(1);
    expect(result.responses[0].error.code).toBe(-32603);
    expect(result.responses[0].error.message).toMatch(/dedicated API enabled but no valid HTTPS URL/);
    expect(result.responses[0].id).toBe(1);
    // No data call was made to either origin.
    expect(result.pending).toEqual([]);
  }, TEST_TIMEOUT_MS);

  test('does not fall back to the shared API while the directory still declares dedicated enabled', async () => {
    const result = await runProxy({
      backend: [
        'oauth(BASE, "shared-token");',
        `directory(${JSON.stringify(enabledEntry(DEDICATED))});`,
        'oauth(DEDICATED, "ded-token");',
        'nock(DEDICATED).post("/mcp").reply(503, "");',
        `directory(${JSON.stringify(enabledEntry(DEDICATED))});`
      ].join('\n'),
      requests: [toolsList(1)]
    });

    expect(result.status).toBe(0);
    expect(result.responses).toHaveLength(1);
    expect(result.responses[0].error.code).toBe(-32603);
    expect(result.responses[0].error.message).toMatch(/dedicated API endpoint .* unavailable/);
    expect(result.responses[0].error.message).toMatch(/retry shortly/);
    // The directory was re-checked (both reads consumed) and no shared data call exists.
    expect(result.pending).toEqual([]);
  }, TEST_TIMEOUT_MS);

  test('forwards a dedicated 4xx tool rejection verbatim without a directory re-check or fallback', async () => {
    const rpcError = { code: -32602, message: 'Invalid arguments' };
    const result = await runProxy({
      backend: [
        'oauth(BASE, "shared-token");',
        `directory(${JSON.stringify(enabledEntry(DEDICATED))});`,
        'oauth(DEDICATED, "ded-token");',
        `nock(DEDICATED).post("/mcp").reply(400, ${JSON.stringify({ jsonrpc: '2.0', id: 1, error: rpcError })});`
      ].join('\n'),
      requests: [toolCall(1)]
    });

    expect(result.status).toBe(0);
    expect(result.responses).toEqual([{ jsonrpc: '2.0', error: rpcError, id: 1 }]);
    // Only one directory read: a business rejection is not an availability failure.
    expect(result.pending).toEqual([]);
  }, TEST_TIMEOUT_MS);

  test('returns data calls to the shared API once the authoritative directory disables dedicated', async () => {
    const result = await runProxy({
      backend: [
        'oauth(BASE, "shared-token");',
        `directory(${JSON.stringify(enabledEntry(DEDICATED))});`,
        'oauth(DEDICATED, "ded-token");',
        'nock(DEDICATED).post("/mcp").reply(503, "");',
        `directory(${JSON.stringify(disabledEntry)});`,
        `nock(BASE).matchHeader("authorization", "Bearer shared-token").post("/mcp", body => body.method === "tools/list").reply(200, ${JSON.stringify(listSuccess(1))});`
      ].join('\n'),
      requests: [toolsList(1)]
    });

    expect(result.status).toBe(0);
    expect(result.responses).toEqual([listSuccess(1)]);
    expect(result.pending).toEqual([]);
  }, TEST_TIMEOUT_MS);

  test('moves to a new dedicated URL when the authoritative directory changes it', async () => {
    const result = await runProxy({
      backend: [
        'oauth(BASE, "shared-token");',
        `directory(${JSON.stringify(enabledEntry(DEDICATED))});`,
        'oauth(DEDICATED, "ded-token");',
        'nock(DEDICATED).post("/mcp").reply(503, "");',
        `directory(${JSON.stringify(enabledEntry(DEDICATED2))});`,
        'oauth(DEDICATED2, "moved-token");',
        `nock(DEDICATED2).matchHeader("authorization", "Bearer moved-token").post("/mcp", body => body.method === "tools/list").reply(200, ${JSON.stringify(listSuccess(1))});`
      ].join('\n'),
      requests: [toolsList(1)]
    });

    expect(result.status).toBe(0);
    expect(result.responses).toEqual([listSuccess(1)]);
    expect(result.pending).toEqual([]);
  }, TEST_TIMEOUT_MS);

  test('clears rejected credentials and re-bootstraps from the directory before using an origin', async () => {
    // Both dedicated tokens are rejected (revoked/rotated key analog). The proxy
    // must drop all cached credentials, re-read the authoritative directory with
    // a fresh shared token, and only then route the call to the shared API.
    const result = await runProxy({
      backend: [
        'oauth(BASE, "shared-token");',
        `directory(${JSON.stringify(enabledEntry(DEDICATED))});`,
        'oauth(DEDICATED, "ded-stale");',
        'oauth(DEDICATED, "ded-fresh");',
        'nock(DEDICATED).matchHeader("authorization", "Bearer ded-stale").post("/mcp").reply(401, "");',
        'nock(DEDICATED).matchHeader("authorization", "Bearer ded-fresh").post("/mcp").reply(401, "");',
        'oauth(BASE, "shared-token-2");',
        `directory(${JSON.stringify(disabledEntry)});`,
        `nock(BASE).matchHeader("authorization", "Bearer shared-token-2").post("/mcp", body => body.method === "tools/list").reply(200, ${JSON.stringify(listSuccess(1))});`
      ].join('\n'),
      requests: [toolsList(1)]
    });

    expect(result.status).toBe(0);
    expect(result.responses).toEqual([listSuccess(1)]);
    expect(result.pending).toEqual([]);
  }, TEST_TIMEOUT_MS);

  test('surfaces a recoverable error when the directory itself is unreachable', async () => {
    const result = await runProxy({
      backend: [
        'oauth(BASE, "shared-token");',
        'nock(BASE).post("/mcp", body => body.params && body.params.name === "uteamup_tenant_api_directory_get").reply(503, "");'
      ].join('\n'),
      requests: [toolCall(1)]
    });

    expect(result.status).toBe(0);
    expect(result.responses).toHaveLength(1);
    expect(result.responses[0].error.code).toBe(-32603);
    expect(result.responses[0].error.message).toMatch(/directory could not be read/);
    expect(result.pending).toEqual([]);
  }, TEST_TIMEOUT_MS);

  test.each([
    ['list', '/mcp/read-only', { kind: 'automation', page: 1, pageSize: 12 }],
    ['get', '/mcp/read-only', { kind: 'stock', requestGuid: '7688ec2a-5aee-4677-a92f-6a2c88ca109a' }],
    ['decide', '/mcp', {
      kind: 'stock', requestGuid: '7688ec2a-5aee-4677-a92f-6a2c88ca109a',
      reviewVersion: 'a'.repeat(64), approve: false, reason: 'Review by the owner', confirm: true
    }]
  ])('preserves the human-only inbox %s refusal on the tenant channel', async (op, channel, args) => {
    const request = { ...toolCall(60), params: { name: 'uteamup_inbox_' + op, arguments: args } };
    const reply = {
      jsonrpc: '2.0', id: request.id,
      result: {
        isError: true,
        content: [{ type: 'text', text: 'Only a person signed in to UteamUP can do this. Finish it here: https://app.uteamup.com/approvals/inbox' }]
      }
    };
    const result = await runProxy({
      backend: [
        `oauth(BASE, "shared", "${channel}");`,
        `directory(${JSON.stringify(enabledEntry(DEDICATED))}, "${channel}");`,
        `oauth(DEDICATED, "inbox-tenant", "${channel}");`,
        `nock(DEDICATED).matchHeader("authorization", "Bearer inbox-tenant").post("${channel}",
          body => body.params?.name === "${request.params.name}" &&
            require("node:util").isDeepStrictEqual(body.params.arguments, ${JSON.stringify(args)}))
          .reply(200, ${JSON.stringify(reply)});`
      ].join('\n'),
      requests: [request],
      env: { UTEAMUP_MCP_PATH: channel }
    });
    expect(result.status).toBe(0);
    expect(result.responses).toEqual([reply]);
    expect(result.pending).toEqual([]);
    expect(result.stderr).not.toContain('Review by the owner');
    expect(result.stderr).not.toContain('a'.repeat(64));
  }, TEST_TIMEOUT_MS);

  test.each([true, false])('forwards a stock question on the read-only channel and preserves the result (allowed=%s)', async allowed => {
    const question = 'Hvaða birgðir kostuðu mest í ár?';
    const request = {
      ...toolCall(42),
      params: { name: 'uteamup_ask', arguments: { question, page: 2 } }
    };
    const answer = {
      maturity: 'Preview', metric: 'stock.spend', through: '2026-12-31',
      limitedLocations: true, page: 2, hasMore: false,
      rows: [{ category: 'Legur', currency: 'ISK', amount: 100, shareOfCurrency: 0.25 }],
      gaps: [{ code: 'unpricedLine', count: 1 }],
      sources: [{ path: '/stock/purchase-orders/71d1528d-f160-4566-ae23-27854bed0572' }]
    };
    const reply = {
      jsonrpc: '2.0', id: 42,
      result: allowed
        ? { content: [{ type: 'text', text: JSON.stringify(answer) }], structuredContent: answer }
        : { isError: true, content: [{ type: 'text', text: 'Permission denied' }] }
    };
    const result = await runProxy({
      backend: [
        'oauth(BASE, "ro-token", "/mcp/read-only");',
        `directory(${JSON.stringify(disabledEntry)}, "/mcp/read-only");`,
        `nock(BASE).matchHeader("authorization", "Bearer ro-token").post("/mcp/read-only",
          body => body.params?.name === "uteamup_ask" && body.params.arguments.page === 2
            && body.params.arguments.question === ${JSON.stringify(question)})
          .reply(200, ${JSON.stringify(reply)});`
      ].join('\n'),
      requests: [request],
      env: { UTEAMUP_MCP_PATH: '/mcp/read-only' }
    });
    expect(result.status).toBe(0);
    expect(result.responses).toEqual([reply]);
    expect(result.pending).toEqual([]);
  }, TEST_TIMEOUT_MS);

  test('keeps read-only data on the shared origin when the directory declares dedicated disabled', async () => {
    const result = await runProxy({
      backend: [
        'oauth(BASE, "ro-token", "/mcp/read-only");',
        `directory(${JSON.stringify(disabledEntry)}, "/mcp/read-only");`,
        `nock(BASE).matchHeader("authorization", "Bearer ro-token").post("/mcp/read-only", body => body.params && body.params.name === "uteamup_asset_list").reply(200, ${JSON.stringify(success(1))});`
      ].join('\n'),
      requests: [toolCall(1)],
      env: { UTEAMUP_MCP_PATH: '/mcp/read-only' }
    });

    expect(result.status).toBe(0);
    expect(result.responses).toEqual([success(1)]);
    expect(result.pending).toEqual([]);
  }, TEST_TIMEOUT_MS);

  test('routes read-only data to the dedicated origin with a read-only resource-bound token', async () => {
    // The dedicated read-only token exchange only matches
    // resource=DEDICATED/mcp/read-only, and the data mock only accepts that
    // token: a shared or full-MCP token replayed here hits the disabled network.
    const result = await runProxy({
      backend: [
        'oauth(BASE, "ro-shared", "/mcp/read-only");',
        `directory(${JSON.stringify(enabledEntry(DEDICATED))}, "/mcp/read-only");`,
        'oauth(DEDICATED, "ro-ded", "/mcp/read-only");',
        `nock(DEDICATED).matchHeader("authorization", "Bearer ro-ded").post("/mcp/read-only", body => body.params && body.params.name === "uteamup_asset_list").reply(200, ${JSON.stringify(success(1))});`
      ].join('\n'),
      requests: [toolCall(1)],
      env: { UTEAMUP_MCP_PATH: '/mcp/read-only' }
    });

    expect(result.status).toBe(0);
    expect(result.responses).toEqual([success(1)]);
    expect(result.pending).toEqual([]);
  }, TEST_TIMEOUT_MS);
});

describe('tenant export requests and status through the stdio proxy', () => {
  const baseUrl = 'https://api.uteamup.com';
  const backupGuid = '50e28386-6768-4f2d-9a24-16022233c998';
  const start = { name: 'uteamup_backup_export', args: {} };
  const poll = { name: 'uteamup_backup_status', args: { backupGuid } };
  const tools = [start, poll];
  const request = ({ name, args }, id) => ({
    jsonrpc: '2.0', method: 'tools/call', params: { name, arguments: args }, id
  });
  const initial = { backupGuid, backupStatus: 'InProgress', totalEntityCount: 0, isEncrypted: true };
  const bootstrap = [
    'oauth(BASE, "original");',
    `directory(${JSON.stringify(disabledEntry)});`,
    'const api = nock(BASE).matchHeader("authorization", "Bearer original");',
    'const { isDeepStrictEqual } = require("node:util");',
    'nock.emitter.on("no match", () => process.stderr.write("Unexpected HTTP request\\n"));'
  ];
  const run = async (requests, fixtures) => {
    const result = await runProxy({
      baseUrl, requests, sequential: true, env: { UTEAMUP_AUTO_BUG_ENABLED: 'false', UTEAMUP_MAX_RETRIES: '2' },
      backend: [...bootstrap, ...fixtures].join('\n')
    });
    expect(result.status).toBe(0);
    expect(result.pending).toEqual([]);
    expect(result.stderr).not.toContain('Unexpected HTTP request');
    return result.responses;
  };
  // Match the whole envelope, including the empty start arguments and GUID-only poll.
  const roundTrip = async (requests, replies) => {
    const fixtures = requests.map((req, i) =>
      `api.post("/mcp", body => isDeepStrictEqual(body, ${JSON.stringify(req)})).reply(200, ${JSON.stringify(replies[i])});`);
    expect(await run(requests, fixtures)).toEqual(replies);
  };

  test.each([
    ['Completed', { assets: 3, workOrders: 0 }, 3],
    ['Completed', {}, 0],
    ['Failed', {}, 0]
  ])('passes the request and %s status with counts %j unchanged', async (backupStatus, entityCounts, totalEntityCount) => {
    const requests = [request(start, 1), request(poll, 2)];
    const replies = [
      successReply(initial, 1).body,
      successReply({ ...initial, backupStatus, entityCounts, totalEntityCount }, 2).body
    ];
    await roundTrip(requests, replies);
  }, TEST_TIMEOUT_MS);

  test.each(tools)('$name preserves a backend denial without returning an earlier result', async tool => {
    const requests = [request(start, 1), request(tool, 2)];
    const replies = [successReply(initial, 1).body, errorReply(-32603, 'Access denied', 2).body];
    await roundTrip(requests, replies);
  }, TEST_TIMEOUT_MS);

  test('a refreshed credential for the same tenant can read status', async () => {
    const req = request(poll, 1);
    const reply = successReply(initial, 1).body;
    const responses = await run([req], [
      `api.post("/mcp", body => isDeepStrictEqual(body, ${JSON.stringify(req)})).reply(401, "");`,
      'oauth(BASE, "replacement");',
      `directory(${JSON.stringify(disabledEntry)});`,
      'nock(BASE).matchHeader("authorization", "Bearer replacement")' +
        `.post("/mcp", body => isDeepStrictEqual(body, ${JSON.stringify(req)})).reply(200, ${JSON.stringify(reply)});`
    ]);
    expect(responses).toEqual([reply]);
  }, TEST_TIMEOUT_MS);

  test.each([undefined, 'invalid', '00000000-0000-0000-0000-000000000000'])(
    'rejects an unusable tenant binding (%s) before requesting an export', async tenantGuid => {
      const result = await runProxy({
        baseUrl, requests: [request(start, 1)], env: { UTEAMUP_AUTO_BUG_ENABLED: 'false' },
        backend: `oauth(BASE, "original"); directory(${JSON.stringify({ tenantGuid })});`
      });
      expect(result.pending).toEqual([]);
      expect(result.responses[0].error.message).toMatch(/Tenant context missing/);
    }, TEST_TIMEOUT_MS);

  test('an ambiguous 503 does not start a second export', async () => {
    const req = request(start, 1);
    const responses = await run([req], [
      `api.post("/mcp", body => isDeepStrictEqual(body, ${JSON.stringify(req)})).reply(503, "");`
    ]);
    expect(responses[0].error.message).toContain('503');
  }, TEST_TIMEOUT_MS);

  test.each(tools)('$name is never replayed under another tenant on the same origin', async tool => {
    const req = request(tool, 1);
    const responses = await run([req], [
      `api.post("/mcp", body => isDeepStrictEqual(body, ${JSON.stringify(req)})).reply(401, "");`,
      'oauth(BASE, "replacement");',
      'directory({ tenantGuid: "d1211bc2-b6b5-431d-b249-56cd9221d9cf", isDedicatedApiEnabled: false });'
    ]);
    expect(responses).toEqual([{
      jsonrpc: '2.0', id: 1, error: { code: -32603, message: expect.stringMatching(/original tenant/) }
    }]);
  }, TEST_TIMEOUT_MS);

  test('two dedicated 401s cannot move an export to another tenant after the cache resets', async () => {
    const req = request(start, 1);
    const result = await runProxy({
      baseUrl, requests: [req], env: { UTEAMUP_AUTO_BUG_ENABLED: 'false' },
      backend: [
        'oauth(BASE, "original");',
        `directory(${JSON.stringify(enabledEntry(DEDICATED))});`,
        'oauth(DEDICATED, "dedicated");',
        'oauth(DEDICATED, "renewed");',
        `directory(${JSON.stringify(enabledEntry(DEDICATED))});`,
        `nock(DEDICATED).post("/mcp", ${JSON.stringify(req)}).twice().reply(401, "");`,
        'oauth(BASE, "replacement");',
        'directory({ tenantGuid: "d1211bc2-b6b5-431d-b249-56cd9221d9cf", isDedicatedApiEnabled: false });',
        'nock.emitter.on("no match", () => process.stderr.write("Unexpected HTTP request\\n"));'
      ].join('\n')
    });
    expect(result.pending).toEqual([]);
    expect(result.stderr).not.toContain('Unexpected HTTP request');
    expect(result.responses[0].error.message).toContain('dedicated API endpoint');
  }, TEST_TIMEOUT_MS);

  beforeAll(() => nock.disableNetConnect());
  afterEach(() => nock.cleanAll());
  afterAll(() => nock.enableNetConnect());
  describeJsonRpcCompliance((name, args, reply) => callMcpTool(baseUrl, 'fixture', name, args, reply, args), tools);
  describe401Unauthorized(baseUrl, tools);
  describe503ServiceUnavailable(baseUrl, tools);
});
