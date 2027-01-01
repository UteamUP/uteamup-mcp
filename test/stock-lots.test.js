'use strict';
const nock = require('nock');
const { callMcpTool, successReply } = require('./helpers/mcp-test-helpers');

describe('read-only stock lots', () => {
  beforeAll(() => nock.disableNetConnect());
  afterAll(() => nock.enableNetConnect());
  afterEach(() => nock.cleanAll());
  const itemGuid = '50dfc5e6-47c7-4174-9274-314f696bb441';
  test.each([
    ['UteamupPartMergePreview', { keepGuid: itemGuid, duplicateGuid: '22bdb1d0-a83f-4e15-9410-ca8a31abba2a' },
      { maturity: 'Preview', blockers: ['StockRecord'], preservesHistory: true, movesStock: false, canConfirm: false }],
    ['UteamupPartMergePreview', { keepGuid: itemGuid, duplicateGuid: '22bdb1d0-a83f-4e15-9410-ca8a31abba2a', includeStock: true },
      { maturity: 'Preview', blockers: [], preservesHistory: true, movesStock: false, canConfirm: false,
        relinksStockItems: true, stockLinks: [{
          stockItemGuid: 'c60fb9c2-c3ce-415c-8914-3075108482ca', stockGuid: '62eb2276-d9d2-4347-955a-ff8b563ef021',
          stockName: 'West', partGuid: '22bdb1d0-a83f-4e15-9410-ca8a31abba2a',
          proposedPartGuid: itemGuid, quantity: 3, unitCode: 'ea'
        }] }],
    ['UteamupPartSubstitutes', { partGuid: itemGuid, reviewGuid: 'c60fb9c2-c3ce-415c-8914-3075108482ca',
      assetGuid: '22bdb1d0-a83f-4e15-9410-ca8a31abba2a' },
      { requiresIndependentReview: true, hasMore: false, candidates: [
        { relationship: 'SupersededBy', listedForAssetType: null,
          reviewedDrawing: { documentGuid: 'ec9c6db6-e174-4a9b-82de-9fee5fd39ed0', version: 4, page: 31 },
          technicalApproval: { reviewGuid: 'af7f4ad7-c52c-4dad-8bb3-b8cc038cd4ff',
            reviewerName: null, reviewerGuid: null, reviewedAtUtc: '2026-11-04T10:00:00Z',
            validUntilUtc: '2027-11-04T10:00:00Z',
            evidence: { documentGuid: 'ec9c6db6-e174-4a9b-82de-9fee5fd39ed0', version: 4, page: 31 } },
          reviewedManual: { documentGuid: '62eb2276-d9d2-4347-955a-ff8b563ef021', version: 3, page: 7 },
          latestRecordedInstallationUtc: '2026-01-01T00:00:00Z' }
      ] }],
    ['UteamupChemicalCanStore', { chemicalGuid: itemGuid, binGuid: '22bdb1d0-a83f-4e15-9410-ca8a31abba2a' },
      { decision: 'Review', reason: 'UnverifiedSheetOrContents', reviewGuid: null }],
    ['UteamupStockLotTrace', { lotNumber: 'B-2/+ 21', itemGuid },
      { completeHistory: false, movements: [{ status: 'PendingApproval', relatedAssetGuids: [] }],
        recallPlan: { reviewOnly: true, verifyPhysicalRecords: true, multipleStockItems: false,
          steps: [{ stockItemGuid: itemGuid, reviewAction: 'ReviewHold', linkedIssues: 0,
            possibleAssets: [], reviewPendingTransactions: ['22bdb1d0-a83f-4e15-9410-ca8a31abba2a'] }] } }],
    ['UteamupStockLotTrace', { lotNumber: 'B-221' },
      { completeHistory: false, movements: [], transfers: [{
        sourceLotGuid: '22bdb1d0-a83f-4e15-9410-ca8a31abba2a',
        destinationLotGuid: 'c60fb9c2-c3ce-415c-8914-3075108482ca',
        transferGroupGuid: '62eb2276-d9d2-4347-955a-ff8b563ef021', quantity: 4,
        timestamp: '2026-12-31T21:32:14Z'
      }], recallPlan: { reviewOnly: true, steps: [{ linkedIssues: 0 }, { linkedIssues: 0 }] } }],
    ['UteamupStockLotPick', { itemGuid },
      { firstEligibleLot: null, lots: [{ blockedReason: 'Expired' }, { blockedReason: 'Quarantined' }] }],
  ])('%s preserves lot transfers, pending actions and blocked rows', async (tool, args, data) => {
    const result = { maturity: 'Preview', ...data };
    const response = await callMcpTool('https://api.test.com', 'test-token', tool, args, successReply(result), args);
    expect(JSON.parse(response.body.result.content[0].text)).toEqual(result);
    expect(nock.isDone()).toBe(true);
  });
});
