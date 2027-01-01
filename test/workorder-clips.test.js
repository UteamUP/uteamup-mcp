'use strict';

const { randomUUID } = require('node:crypto');
const { runProxy, TEST_TIMEOUT_MS } = require('./helpers/stdio-proxy');

describe('WorkorderClips Preview', () => {
  it('pages through operator observations only on request and stops on a denial', async () => {
    const name = 'uteamup_workorder_clips';
    const workorderGuid = randomUUID();
    const assetGuid = randomUUID();
    const clipGuid = randomUUID();
    const item = { clipGuid, workorderGuid, assetGuid, capturedAtUtc: '2026-12-18T15:00:00Z',
      wasRunning: false, durationMs: 9486 };
    const page = { maturity: 'Preview', items: [item], nextAfter: clipGuid };
    const read = (id, args) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
    const requests = [
      { jsonrpc: '2.0', id: 1, method: 'tools/list' },
      read(2, { workorderGuid, assetGuid }),
      read(3, { workorderGuid, assetGuid, after: clipGuid }),
    ];
    const replies = [
      { jsonrpc: '2.0', id: 1, result: { tools: [{ name, inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } }] } },
      { jsonrpc: '2.0', id: 2, result: { structuredContent: page, content: [{ type: 'text', text: JSON.stringify(page) }] } },
      { jsonrpc: '2.0', id: 3, error: { code: -32001, message: 'PermissionDenied' } },
    ];
    const result = await runProxy({
      baseUrl: 'https://api.uteamup.com', requests, sequential: true,
      env: { UTEAMUP_AUTO_BUG_ENABLED: 'false', UTEAMUP_MCP_PATH: '/mcp' },
      backend: [
        'oauth(BASE, "observation-token");',
        'directory({tenantGuid:"06ef1827-f787-4dd0-abda-d6400ae36920",isDedicatedApiEnabled:false});',
        'const { isDeepStrictEqual } = require("node:util");',
        'const requests = ' + JSON.stringify(requests) + ';',
        'const replies = ' + JSON.stringify(replies) + ';',
        'requests.forEach((expected, i) => nock(BASE).matchHeader("authorization", "Bearer observation-token")',
        '  .post("/mcp", body => isDeepStrictEqual(body, expected)).reply(200, replies[i]));',
        'nock.emitter.on("no match", () => process.stderr.write("UNEXPECTED_HTTP\\n"));',
      ].join('\n'),
    });
    expect(result.status).toBe(0);
    expect(result.pending).toEqual([]);
    expect(result.stderr).not.toMatch(/UNEXPECTED_HTTP|observation-token/);
    expect(result.responses).toEqual(replies);
    expect(JSON.stringify(result.responses)).not.toMatch(/documentGuid|versionGuid|downloadUrl|data:video|image\//i);
  }, TEST_TIMEOUT_MS);
});
