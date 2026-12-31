'use strict';

const { randomUUID } = require('node:crypto');
const { runProxy, TEST_TIMEOUT_MS } = require('./helpers/stdio-proxy');

describe('OfflineSyncCounts Preview', () => {
  it('keeps logins separate, sends no selectors and never retries a denial', async () => {
    const name = 'uteamup_workorder_queues';
    const sample = { queueGuid: randomUUID(), observedAtUtc: '2026-12-31T10:00:00Z',
      receivedAtUtc: '2026-12-31T10:00:01Z', expiresAtUtc: '2027-01-01T10:00:01Z',
      sequence: 3, changes: 4, workorders: 2, conflicts: 1, failed: 1 };
    const page = { maturity: 'Preview', serverTime: '2026-12-31T10:00:10Z',
      items: [sample, { ...sample, queueGuid: randomUUID() }] };
    const read = id => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: {} } });
    const requests = [
      { jsonrpc: '2.0', id: 1, method: 'tools/list' },
      read(2),
      read(3),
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
    expect(JSON.stringify(result.responses)).not.toMatch(/sourceGuid|deviceId|workorderGuid|actorGuid|payloadJson/i);
  }, TEST_TIMEOUT_MS);
});
