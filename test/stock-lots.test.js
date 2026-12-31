'use strict';
const nock = require('nock');
const { callMcpTool, successReply } = require('./helpers/mcp-test-helpers');

describe('read-only stock lots', () => {
  beforeAll(() => nock.disableNetConnect());
  afterAll(() => nock.enableNetConnect());
  afterEach(() => nock.cleanAll());
  const itemGuid = '50dfc5e6-47c7-4174-9274-314f696bb441';
  test.each([
    ['UteamupChemicalCanStore', { chemicalGuid: itemGuid, binGuid: '22bdb1d0-a83f-4e15-9410-ca8a31abba2a' },
      { decision: 'Review', reason: 'UnverifiedSheetOrContents', reviewGuid: null }],
    ['UteamupStockLotTrace', { lotNumber: 'B-2/+ 21', itemGuid },
      { completeHistory: false, movements: [{ status: 'PendingApproval', relatedAssetGuids: [] }],
        recallPlan: { reviewOnly: true, verifyPhysicalRecords: true, multipleStockItems: false,
          steps: [{ stockItemGuid: itemGuid, reviewAction: 'ReviewHold', linkedIssues: 0,
            possibleAssets: [], reviewPendingTransactions: ['22bdb1d0-a83f-4e15-9410-ca8a31abba2a'] }] } }],
    ['UteamupStockLotPick', { itemGuid },
      { firstEligibleLot: null, lots: [{ blockedReason: 'Expired' }, { blockedReason: 'Quarantined' }] }],
  ])('%s retains unconfirmed and blocked rows', async (tool, args, data) => {
    const result = { maturity: 'Preview', ...data };
    const response = await callMcpTool('https://api.test.com', 'test-token', tool, args, successReply(result), args);
    expect(JSON.parse(response.body.result.content[0].text)).toEqual(result);
    expect(nock.isDone()).toBe(true);
  });
});
