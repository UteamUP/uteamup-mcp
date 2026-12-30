'use strict';

const path = require('path');
const { spawn } = require('child_process');

const proxyPath = path.resolve(__dirname, '..', '..', 'index.js');
const DEDICATED = 'https://vesturberg.test.com';
const DEDICATED2 = 'https://moved.test.com';
const TEST_TIMEOUT_MS = 20000;

/**
 * Runs the real proxy with mocked shared and dedicated backends. The snippet
 * helpers `oauth(origin, token, mcpPath)`, `directory(entry, mcpPath)` and the
 * nock scopes are defined in the child; `nock.disableNetConnect()` makes any
 * unmocked call fail.
 */
function runProxy({
  baseUrl = 'https://api.test.com', backend, requests, closeAfter = requests.length, sequential = false, env = {},
}) {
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
      cwd: path.dirname(proxyPath),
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
    child.once('close', (status, signal) => {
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

module.exports = { runProxy, DEDICATED, DEDICATED2, TEST_TIMEOUT_MS };
