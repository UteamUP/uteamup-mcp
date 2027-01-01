'use strict';

const { randomUUID } = require('node:crypto');
const { runProxy, TEST_TIMEOUT_MS } = require('./helpers/stdio-proxy');

describe('Checklist from video MCP contract (UTE-7134)', () => {
  const PRICE_TOOL = 'uteamup_checklist_video_price';
  const FROM_VIDEO_TOOL = 'uteamup_checklist_from_video';
  const DRAFT_TOOL = 'uteamup_checklist_video_draft';

  const call = (id, name, args) => ({
    jsonrpc: '2.0',
    id,
    method: 'tools/call',
    params: { name, arguments: args },
  });

  const okResult = data => ({
    structuredContent: data,
    content: [{ type: 'text', text: JSON.stringify(data) }],
  });

  it('exposes price, from_video, and draft tools without exposing approval, and forwards price -> draft -> retry -> get', async () => {
    const draftGuid = randomUUID();
    const stepGuid = randomUUID();
    const videoBase64 = Buffer.from('fake-mp4-bytes-for-contract-test').toString('base64');

    const priceResponse = {
      maximumCredits: 5,
      maxBytes: 20971520,
      maxSeconds: 60,
    };

    const draftResponse = {
      draftGuid,
      name: 'Pump isolation check',
      durationMs: 18500,
      steps: [
        {
          stepGuid,
          content: 'Close suction valve',
          startMs: 1000,
          endMs: 6500,
          estimatedSeconds: 30,
        },
      ],
      estimatedSeconds: 30,
      creditsCharged: 5,
      creditState: 'Charged',
      replayed: false,
      safetyReviewRequired: true,
      errorCode: null,
    };

    const replayResponse = {
      ...draftResponse,
      creditsCharged: 0,
      creditState: 'Replayed',
      replayed: true,
    };

    const requests = [
      { jsonrpc: '2.0', id: 1, method: 'tools/list' },
      call(2, PRICE_TOOL, {}),
      call(3, FROM_VIDEO_TOOL, {
        videoBase64,
        contentType: 'video/mp4',
        maximumCredits: 5,
        privacyConfirmed: true,
      }),
      call(4, FROM_VIDEO_TOOL, {
        videoBase64,
        contentType: 'video/mp4',
        maximumCredits: 5,
        privacyConfirmed: true,
      }),
      call(5, DRAFT_TOOL, { draftGuid }),
    ];

    const replies = [
      {
        jsonrpc: '2.0',
        id: 1,
        result: {
          tools: [
            { name: PRICE_TOOL, inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } },
            { name: FROM_VIDEO_TOOL, inputSchema: { type: 'object' } },
            { name: DRAFT_TOOL, inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } },
          ],
        },
      },
      { jsonrpc: '2.0', id: 2, result: okResult(priceResponse) },
      { jsonrpc: '2.0', id: 3, result: okResult(draftResponse) },
      { jsonrpc: '2.0', id: 4, result: okResult(replayResponse) },
      { jsonrpc: '2.0', id: 5, result: okResult(draftResponse) },
    ];

    const result = await runProxy({
      baseUrl: 'https://api.uteamup.com',
      requests,
      sequential: true,
      env: { UTEAMUP_AUTO_BUG_ENABLED: 'false', UTEAMUP_MCP_PATH: '/mcp' },
      backend: [
        'oauth(BASE, "video-token");',
        'directory({tenantGuid:"06ef1827-f787-4dd0-abda-d6400ae36920",isDedicatedApiEnabled:false});',
        'const { isDeepStrictEqual } = require("node:util");',
        'const requests = ' + JSON.stringify(requests) + ';',
        'const replies = ' + JSON.stringify(replies) + ';',
        'requests.forEach((expected, i) => nock(BASE).matchHeader("authorization", "Bearer video-token")',
        '  .post("/mcp", body => isDeepStrictEqual(body, expected)).reply(200, replies[i]));',
        'nock.emitter.on("no match", () => process.stderr.write("UNEXPECTED_HTTP\\n"));',
      ].join('\n'),
    });

    expect(result.status).toBe(0);
    expect(result.pending).toEqual([]);
    expect(result.stderr).not.toMatch(/UNEXPECTED_HTTP|video-token/);
    expect(result.stderr).not.toContain(videoBase64);
    expect(result.responses).toEqual(replies);
    const listedNames = result.responses[0].result.tools.map(t => t.name);
    expect(listedNames).not.toContain('uteamup_checklist_video_approve');
  }, TEST_TIMEOUT_MS);

  it('preserves permission denials and non-empty errorCode responses without silent fallback', async () => {
    const draftGuid = randomUUID();
    const videoBase64 = Buffer.from('small-mov-bytes').toString('base64');

    const errorCodePayload = {
      draftGuid: null,
      name: '',
      durationMs: 0,
      steps: [],
      estimatedSeconds: 0,
      creditsCharged: null,
      creditState: 'NotCharged',
      replayed: false,
      safetyReviewRequired: true,
      errorCode: 'privacyConfirmationRequired',
    };

    const requests = [
      call(1, FROM_VIDEO_TOOL, {
        videoBase64,
        contentType: 'video/quicktime',
        maximumCredits: 5,
        privacyConfirmed: false,
      }),
      call(2, DRAFT_TOOL, { draftGuid }),
    ];

    const replies = [
      { jsonrpc: '2.0', id: 1, result: okResult(errorCodePayload) },
      { jsonrpc: '2.0', id: 2, error: { code: -32001, message: 'PermissionDenied' } },
    ];

    const result = await runProxy({
      baseUrl: 'https://api.uteamup.com',
      requests,
      sequential: true,
      env: { UTEAMUP_AUTO_BUG_ENABLED: 'false', UTEAMUP_MCP_PATH: '/mcp' },
      backend: [
        'oauth(BASE, "denied-token");',
        'directory({tenantGuid:"11111111-1111-4111-8111-111111111111",isDedicatedApiEnabled:false});',
        'const { isDeepStrictEqual } = require("node:util");',
        'const requests = ' + JSON.stringify(requests) + ';',
        'const replies = ' + JSON.stringify(replies) + ';',
        'requests.forEach((expected, i) => nock(BASE).matchHeader("authorization", "Bearer denied-token")',
        '  .post("/mcp", body => isDeepStrictEqual(body, expected)).reply(200, replies[i]));',
        'nock.emitter.on("no match", () => process.stderr.write("UNEXPECTED_HTTP\\n"));',
      ].join('\n'),
    });

    expect(result.status).toBe(0);
    expect(result.pending).toEqual([]);
    expect(result.stderr).not.toMatch(/UNEXPECTED_HTTP|denied-token/);
    expect(result.responses).toEqual(replies);
  }, TEST_TIMEOUT_MS);

  it('routes checklist video calls to a dedicated tenant origin when enabled', async () => {
    const dedicatedBase = 'https://tenant.dedicated.uteamup.com';
    const requests = [call(1, PRICE_TOOL, {})];
    const replies = [
      { jsonrpc: '2.0', id: 1, result: okResult({ maximumCredits: 5, maxBytes: 20971520, maxSeconds: 60 }) },
    ];

    const result = await runProxy({
      baseUrl: 'https://api.uteamup.com',
      requests,
      sequential: true,
      env: { UTEAMUP_AUTO_BUG_ENABLED: 'false', UTEAMUP_MCP_PATH: '/mcp' },
      backend: [
        'oauth(BASE, "shared-token");',
        'directory({tenantGuid:"22222222-2222-4222-8222-222222222222",isDedicatedApiEnabled:true,dedicatedApiUrl:' + JSON.stringify(dedicatedBase) + '});',
        'oauth(' + JSON.stringify(dedicatedBase) + ', "dedicated-token");',
        'const { isDeepStrictEqual } = require("node:util");',
        'const requests = ' + JSON.stringify(requests) + ';',
        'const replies = ' + JSON.stringify(replies) + ';',
        'nock(' + JSON.stringify(dedicatedBase) + ').matchHeader("authorization", "Bearer dedicated-token")',
        '  .post("/mcp", body => isDeepStrictEqual(body, requests[0])).reply(200, replies[0]);',
        'nock.emitter.on("no match", () => process.stderr.write("UNEXPECTED_HTTP\\n"));',
      ].join('\n'),
    });

    expect(result.status).toBe(0);
    expect(result.pending).toEqual([]);
    expect(result.stderr).not.toMatch(/UNEXPECTED_HTTP|shared-token|dedicated-token/);
    expect(result.responses).toEqual(replies);
  }, TEST_TIMEOUT_MS);
});
