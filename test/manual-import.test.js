'use strict';

const nock = require('nock');
const { callMcpTool, successReply } = require('./helpers/mcp-test-helpers');

describe('direct manual import proxy', () => {
  const assetGuid = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const documentGuid = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const reviewGuid = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const idempotencyKey = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  const sources = [{ documentGuid, version: 3 }];
  const review = {
    assetGuid, reviewGuid, sources, revision: 1, status: 'Queued',
    maturity: 'General', creditsCharged: 0, includesPaidAnalysis: false,
  };

  beforeEach(() => nock.cleanAll());
  afterEach(() => nock.cleanAll());

  it.each([
    ['UteamupManualSources', { assetGuid }, { assetGuid, sources, truncated: false }],
    ['UteamupManualRead', { assetGuid, idempotencyKey, sources }, review],
    ['UteamupManualReview', { reviewGuid }, {
      ...review, status: 'AwaitingReview', revision: 3, pageCount: 8, readPages: 7, needsReview: 2,
    }],
    ['UteamupManualPages', { reviewGuid, page: 2, pageSize: 5 }, [{
      documentGuid, version: 3, page: 6, state: 'checkOriginal',
      visualReviewRequired: true, hasReadableText: true, reused: true,
    }]],
  ])('%s preserves versions, selection, and visual warnings', async (name, args, expected) => {
    const response = await callMcpTool('https://api.test.com', 'manual_test', name, args,
      successReply(expected), args);
    expect(response.status).toBe(200);
    expect(JSON.parse(response.body.result.content[0].text)).toEqual(expected);
    expect(nock.isDone()).toBe(true);
  });
});
