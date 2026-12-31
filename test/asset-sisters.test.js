'use strict';

const { randomUUID } = require('node:crypto');
const { runProxy, TEST_TIMEOUT_MS } = require('./helpers/stdio-proxy');

describe('AssetSisterReview Preview', () => {
  it('keeps one candidate and explicit failure intact and does not retry or act on a suggestion', async () => {
    const name = 'uteamup_asset_sisters';
    const assetGuid = randomUUID();
    const candidateGuid = randomUUID();
    const failureGuid = randomUUID();
    const page = { maturity: 'Preview', checkedAtUtc: '2026-12-31T12:00:00Z', assetGuid, failureGuid,
      manufacturerMatch: 'ManufacturerRecord', modelNumber: 'ST-200', nextAfter: null,
      items: [{ assetGuid: candidateGuid, status: 'Confirmed', name: 'Machine A', inspectionSuggested: true,
        reviewedAtUtc: '2026-12-30T11:00:00Z' }] };
    const read = (id, args) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
    const requests = [
      { jsonrpc: '2.0', id: 1, method: 'tools/list' },
      read(2, { assetGuid, candidateGuid, failureGuid }),
      read(3, { assetGuid, failureGuid }),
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
    expect(JSON.stringify(result.responses)).not.toMatch(/reviewVersion|reviewerGuid|locationName|serialNumber|resolution/i);
  }, TEST_TIMEOUT_MS);
});
