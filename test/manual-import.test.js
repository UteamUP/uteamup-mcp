'use strict';

const nock = require('nock');
const { callMcpTool, successReply } = require('./helpers/mcp-test-helpers');

describe('direct manual import proxy', () => {
  const assetGuid = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const documentGuid = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const reviewGuid = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const idempotencyKey = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  const sources = [{ documentGuid, version: 3 }];
  const estimate = {
    assetGuid, quoteGuid: '12121212-1212-4212-8212-121212121212', status: 'Estimated', maturity: 'Preview',
    operations: ['scan', 'text'], maximumCredits: 39, usedCredits: 0, reservedCredits: 0, canStart: false,
    lines: [{ key: 'scan', quantity: 1, maximumCredits: 13 }, { key: 'text', quantity: 1, maximumCredits: 26 }],
    balance: { remaining: 35, availableForOneRequest: 35 }, shortfall: 4, reason: 'insufficientCredits',
  };
  const reusedFrom = {
    itemGuid: '14214214-1212-4212-8212-141414141414', assetGuid: '12121212-1212-4212-8212-141414141414',
    assetName: 'Pump 2', modelNumber: 'LP-02', name: 'Check pressure', documentName: 'Pump.pdf',
    approvedAt: '2026-12-29T10:00:00Z', calendarIntervalDays: 30, maturity: 'Preview', creditsCharged: 0,
    source: { documentGuid, version: 3, page: 6, line: 2, endLine: 3 },
  };
  const review = {
    assetGuid, reviewGuid, sources, revision: 1, status: 'Queued',
    maturity: 'General', creditsCharged: 0, includesPaidAnalysis: false,
  };

  beforeEach(() => nock.cleanAll());
  afterEach(() => nock.cleanAll());

  const history = { assetGuid, maturity: 'Preview', creditsCharged: 0, changed: false, truncated: false,
    items: [{ referenceGuid: documentGuid, kind: 'work', dayUtc: '2026-12-12', version: 'a'.repeat(64) }] };

  it.each([
    ['UteamupManualHistory', { assetGuid }, history],
    ['UteamupManualArticleHistory', { articleGuid: reviewGuid }, {
      ...history, articleGuid: reviewGuid, changed: true, items: [],
    }],
    ['UteamupManualSources', { assetGuid }, { assetGuid, sources, truncated: false, recent: [review] }],
    ['UteamupManualSource', { reviewGuid, proposalGuid: idempotencyKey, reference: 0 }, {
      reviewGuid, proposalGuid: idempotencyKey, revision: 3, documentName: 'Pump.pdf',
      source: { documentGuid, version: 3, page: 5, line: 2, endLine: 2 },
      lines: [{ line: 1, text: null, restricted: true }, { line: 2, text: 'Inspect filter annually', restricted: false }],
      moreBefore: false, moreAfter: false, visualReviewRequired: false,
    }],
    ['UteamupManualEstimate', { assetGuid, idempotencyKey, sources, operations: ['scan', 'text'] }, estimate],
    ['UteamupManualEstimateReceipt', { quoteGuid: estimate.quoteGuid }, estimate],
    ['UteamupManualRead', { assetGuid, idempotencyKey, sources }, review],
    ['UteamupManualRead', { assetGuid, idempotencyKey, sources, reuseItemGuid: reusedFrom.itemGuid },
      { ...review, status: 'AwaitingReview', maturity: 'Preview', reusedFrom }],
    ['UteamupManualProposals', { reviewGuid, kind: 'maintenance', page: 1, pageSize: 10 }, {
      reviewGuid, revision: 3, counts: { maintenance: 1 }, hasMore: false, items: [{
        proposalGuid: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
        kind: 'maintenance', name: 'Inspect filter', decision: 'Pending', edited: false, submitted: false,
        flags: ['checkNumber'], source: { documentGuid, version: 3, page: 6, line: 2, endLine: 3 },
        comparison: { checked: true, truncated: false, matches: [] },
        maintenance: { calendarIntervalDays: 365, meterInterval: 4000, meterUnit: 'hours', minutes: 60,
          listKind: 'checklist', steps: ['1. Pressure 2,5–4 bar'], warnings: [],
          instructions: [{ line: 3, text: '1. Pressure 2,5–4 bar', isWarning: false, isStep: true,
            measurement: { lower: 2.5, upper: 4, unit: 'bar' } }],
          figures: [{ printed: '4.000', value: 4000, unit: 'hours', requiresCheck: true }] },
      }],
    }],
    ['UteamupManualRevise', { reviewGuid, revision: 3, idempotencyKey, action: 'correct',
      proposalGuids: ['eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'], correction: { minutes: 45 } },
      { ...review, revision: 4, status: 'AwaitingReview' }],
    ['UteamupManualReview', { reviewGuid }, {
      ...review, status: 'AwaitingReview', revision: 3, pageCount: 8, readPages: 7, needsReview: 2,
    }],
    ['UteamupManualReceipt', { reviewGuid }, {
      reviewGuid, assetGuid, revision: 5, receiptGuid: '88888888-8888-4888-8888-888888888888',
      approvedAt: '2026-12-30T10:00:00Z', undoneAt: null, creditsCharged: 0, maturity: 'General',
      items: [{ proposalGuid: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
        source: { documentGuid, version: 3, page: 6, line: 1, endLine: 2 },
        kind: 'part', operation: 'link', recordGuid: '11111111-1111-4111-8111-111111111111',
        quantity: 4, alreadyLinked: true }],
    }],
    ['UteamupManualDiff', { reviewGuid, documentGuid, page: 1, pageSize: 10 }, {
      reviewGuid, documentGuid, assetGuid, maturity: 'Preview', state: 'compared', version: 3,
      previousVersion: 2, changed: 1, removed: 0, check: 0, added: 0, creditsCharged: 0, more: false,
      items: [{ change: 'changed', checkOriginal: true, impacts: [{ kind: 'work', completed: false,
        referenceGuid: idempotencyKey }], before: { source: { version: 2, page: 4 } },
        after: { source: { version: 3, page: 5 } } }],
    }],
    ['UteamupManualDiff', { reviewGuid, documentGuid }, {
      reviewGuid, documentGuid, maturity: 'Preview', state: 'unavailable', items: [],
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
