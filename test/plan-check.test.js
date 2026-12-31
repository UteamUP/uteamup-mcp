'use strict';

const { randomUUID } = require('node:crypto');
const nock = require('nock');
const { runProxy, TEST_TIMEOUT_MS } = require('./helpers/stdio-proxy');
const { callMcpTool, successReply, errorReply } = require('./helpers/mcp-test-helpers');
const {
  describeJsonRpcCompliance, describe401Unauthorized, describe503ServiceUnavailable
} = require('./helpers/mcp-error-tests');

const baseUrl = 'https://api.uteamup.com';
const name = 'uteamup_plan_check';
const week = '2026-W53'; // Includes Friday 1 January 2027.
const runGuid = randomUUID();
const workorderGuid = randomUUID();
const planGuid = randomUUID();
const draft = { week, runGuid };
const tools = [{ name, args: draft }];

const list = id => ({ jsonrpc: '2.0', id, method: 'tools/list' });
const call = (id, args, tool = name) => ({
  jsonrpc: '2.0', id, method: 'tools/call', params: { name: tool, arguments: args }
});
const clean = {
  status: 'clean', version: 'v2', shadow: true, checkedCount: 1, findings: [],
  preview: [{ action: 'assignWork', workorderGuid }], waivers: []
};
const incomplete = {
  status: 'incomplete', version: 'v1', shadow: true, checkedCount: 1,
  findings: [{ code: 'PC006', action: 'completeData', workorderGuid }], preview: []
};

beforeAll(() => nock.disableNetConnect());
afterEach(() => nock.cleanAll());
afterAll(() => nock.enableNetConnect());

// Each request gets one exact HTTP match. A different selector, an injected
// identity, an extra approval or any other unrequested traffic fails the test.
async function exchange(steps) {
  const result = await runProxy({
    baseUrl, sequential: true, requests: steps.map(step => step.request),
    env: { UTEAMUP_MCP_PATH: '/mcp', UTEAMUP_AUTO_BUG_ENABLED: 'false', UTEAMUP_MAX_RETRIES: '2' },
    backend: [
      'const { isDeepStrictEqual } = require("node:util");',
      'oauth(BASE, "plan-token");',
      'directory({tenantGuid: "' + randomUUID() + '", isDedicatedApiEnabled: false});',
      'const steps = ' + JSON.stringify(steps.map(({ request, status, body }) => ({ request, status, body }))) + ';',
      'for (const { request, status = 200, body } of steps) {',
      '  nock(BASE).matchHeader("authorization", "Bearer plan-token")',
      '    .post("/mcp", data => isDeepStrictEqual(data, request)).reply(status, body);',
      '  if (status === 401) nock(BASE).get("/oauth/authorize").query(true).reply(401, "private-detail");',
      '}',
      'nock.emitter.on("no match", () => process.stderr.write("UNEXPECTED_HTTP\\n"));'
    ].join('\n')
  });

  expect(result.status).toBe(0);
  expect(result.pending).toEqual([]);
  expect(result.stderr + JSON.stringify(result.responses)).not.toMatch(/UNEXPECTED_HTTP|plan-token|private-detail/);
  expect(result.responses).toEqual(steps.map(step => step.expected ?? step.body));
}

describe('Shadow planning through the stdio MCP proxy', () => {
  test('discovers the read and preserves week, order and maintenance plan selectors', async () => {
    const guid = { type: 'string', format: 'uuid' };
    const tool = {
      name, inputSchema: { type: 'object', properties: {
        week: { type: 'string' }, runGuid: guid, draftGuid: guid, workorderGuid: guid, planGuid: guid
      } }
    };
    const blocked = {
      ...clean, status: 'blocked', version: 'v3', preview: [],
      findings: [{ code: 'PC001', action: 'sourceStock', workorderGuid }]
    };
    const waived = {
      ...blocked, status: 'waived', version: 'v4',
      waivers: [{ code: 'PC001', workorderGuid, approvedByName: 'Planner', approvedAtUtc: '2026-12-31T12:00:00Z' }]
    };
    await exchange([
      { request: list(1), body: { jsonrpc: '2.0', id: 1, result: { tools: [tool] } } },
      { request: call(2, { week }), body: successReply(blocked, 2).body },
      { request: call(3, { workorderGuid }), body: successReply(waived, 3).body },
      { request: call(4, { planGuid }), body: successReply(incomplete, 4).body }
    ]);
  }, TEST_TIMEOUT_MS);

  test('previews an unapplied run and rechecks that exact proposal after evidence changes', async () => {
    const run = {
      runGuid, isApplied: false, request: { weekStart: '2026-12-28T00:00:00Z' },
      result: { proposedAssignments: [{ workorderGuid }] }
    };
    const checked = successReply(clean, 3).body;
    await exchange([
      { request: call(1, { runGuid }, 'uteamup_schedule_optimization_run_get'), body: successReply(run, 1).body },
      { request: call(2, draft), body: successReply(incomplete, 2).body },
      { request: call(3, draft), body: 'data: ' + JSON.stringify(checked) + '\n\n', expected: checked },
      { request: call(4, draft), body: errorReply(-32602, 'Expired run', 4).body }
    ]);
  }, TEST_TIMEOUT_MS);

  test('keeps missing evidence, unknown findings and empty replies distinct from an earlier clean result', async () => {
    const empty = { ...incomplete, checkedCount: 0, findings: [], version: null };
    const unknown = { ...incomplete, status: 'blocked', findings: [{ code: 'PC999', workorderGuid }] };
    await exchange([
      { request: call(1, draft), body: successReply(clean, 1).body },
      { request: call(2, draft), body: successReply(empty, 2).body },
      { request: call(3, draft), body: successReply(unknown, 3).body },
      { request: call(4, draft), body: '', expected: errorReply(-32603, 'Backend returned an empty response', 4).body }
    ]);
  }, TEST_TIMEOUT_MS);

  test('leaves selector validation to the server and preserves restricted discovery and denial', async () => {
    const denial = { isError: true, content: [{ type: 'text', text: 'Access denied' }] };
    await exchange([
      { request: call(1, { week, planGuid }), body: errorReply(-32602, 'Choose one selector', 1).body },
      { request: call(2, { runGuid }), body: errorReply(-32602, 'Week required', 2).body },
      { request: list(3), body: { jsonrpc: '2.0', id: 3, result: { tools: [] } } },
      { request: call(4, { planGuid }), status: 403, body: errorReply(-32003, 'Forbidden', 4).body },
      { request: call(5, { workorderGuid }), body: { jsonrpc: '2.0', id: 5, result: denial } },
      { request: call(6, { week: '2027-W53' }), body: errorReply(-32602, 'Invalid ISO week', 6).body },
      { request: call(7, {}), body: errorReply(-32602, 'Missing scope', 7).body },
      { request: call(8, { week, runGuid, draftGuid: randomUUID() }), body: errorReply(-32602, 'Choose runGuid or draftGuid', 8).body },
      { request: call(9, draft), status: 409, body: errorReply(-32602, 'Expired run or draft', 9).body }
    ]);
  }, TEST_TIMEOUT_MS);

  test.each([401, 503])('returns an error on HTTP %i without reusing the last pass', async status => {
    await exchange([
      { request: call(1, draft), body: successReply(clean, 1).body },
      { request: call(2, draft), status, body: 'private-detail',
        expected: errorReply(-32603, expect.stringContaining('HTTP ' + status), 2).body }
    ]);
  }, TEST_TIMEOUT_MS);

  describeJsonRpcCompliance((tool, args, reply) => callMcpTool(baseUrl, 'fixture', tool, args, reply), tools);
  describe401Unauthorized(baseUrl, tools);
  describe503ServiceUnavailable(baseUrl, tools);
});
