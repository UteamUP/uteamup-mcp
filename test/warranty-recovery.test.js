'use strict';
const nock = require('nock');
const { callMcpTool, successReply } = require('./helpers/mcp-test-helpers');

describe('read-only warranty and replacement reviews', () => {
  beforeAll(() => nock.disableNetConnect());
  afterAll(() => nock.enableNetConnect());
  afterEach(() => nock.cleanAll());
  const assetGuid = '50dfc5e6-47c7-4174-9274-314f696bb441';
  test.each([
    ['UteamupWarrantyFindMoney', { months: 12, assetGuid }, {
      reviewRequired: true, claimDeadlineKnown: false, unpricedCount: 1,
      knownRecordedCosts: [{ currency: 'ISK', amount: 45000 }, { currency: 'EUR', amount: 50 }],
      matches: [{ warranty: { warrantyGuid: 'f76d8538-9843-4007-97ec-9656aa60ea9c', claimDeadline: null } }],
    }],
    ['UteamupWarrantyEvidence', {
      warrantyGuid: 'f76d8538-9843-4007-97ec-9656aa60ea9c', failureGuid: '21e6d75b-9541-4274-9ad8-18a17eda20b5',
    }, {
      source: { assetGuid, recordedCost: null, failureGuid: '21e6d75b-9541-4274-9ad8-18a17eda20b5' },
      warranty: { warrantyGuid: 'f76d8538-9843-4007-97ec-9656aa60ea9c', claimDeadline: '2027-02-15' },
      reviewRequired: true, claimDeadlineKnown: true, submittedByThisRequest: false,
      keepOriginalPartForReview: true, missingRecords: ['InvoiceNumber', 'RecordedCost'],
    }],
    ['UteamupAssetRepairReplace', { assetGuid, years: 5 }, {
      comparison: { missingReason: 'MixedCurrencies', replaceScore: null, costRatio: null },
    }],
    ['UteamupAssetRepairOptions', { assetGuid, years: 5, rows: [
      { option: 'Repair', cost: 'Repairs', source: 'History' },
      { option: 'Overhaul', cost: 'Initial', source: 'Estimate', amount: 520000, currency: 'ISK' },
    ] }, {
      assetGuid, years: 5, reviewRequired: true, decisionRecorded: false,
      history: { status: 'Recorded', recordedAmount: 12000, currency: 'ISK' },
      missingReason: 'IncompleteCosts', lowestEstimatedOptions: [], currency: null,
      options: [
        { option: 'Repair', total: null, costs: [{ cost: 'Repairs', status: 'Estimated', inputNumber: 1, amount: 12000 }] },
        { option: 'Overhaul', total: null, costs: [{ cost: 'Initial', status: 'Estimated', inputNumber: 2, amount: 520000 }] },
        { option: 'Replace', total: null, costs: [{ cost: 'Disposal', status: 'Missing', amount: null }] },
      ],
    }],
    ['UteamupAssetReplacementBudget', { years: 5 }, {
      needsReview: 1, years: [{ year: 2029, knownApprovedBudgets: [] }],
    }],
  ])('%s preserves missing values and distinct currencies', async (tool, args, data) => {
    const result = { maturity: 'Preview', ...data };
    const response = await callMcpTool('https://api.test.com', 'test-token', tool, args, successReply(result), args);
    expect(JSON.parse(response.body.result.content[0].text)).toEqual(result);
    expect(nock.isDone()).toBe(true);
  });

  test('warranty create and update preserve claimDeadline semantics', async () => {
    const warrantyGuid = 'f76d8538-9843-4007-97ec-9656aa60ea9c';
    const createArgs = { model: { title: 'Pump warranty', claimDeadline: '2027-02-15' } };
    const createRes = await callMcpTool('https://api.test.com', 'test-token', 'uteamup_warranty_create', createArgs, successReply({ warrantyGuid, claimDeadline: '2027-02-15' }), createArgs);
    expect(JSON.parse(createRes.body.result.content[0].text).claimDeadline).toBe('2027-02-15');

    const omitArgs = { warrantyGuid, model: { title: 'Pump warranty' } };
    const omitRes = await callMcpTool('https://api.test.com', 'test-token', 'uteamup_warranty_update', omitArgs, successReply({ warrantyGuid, claimDeadline: '2027-02-15' }), omitArgs);
    expect(JSON.parse(omitRes.body.result.content[0].text).claimDeadline).toBe('2027-02-15');

    const clearArgs = { warrantyGuid, model: { claimDeadline: null } };
    const clearRes = await callMcpTool('https://api.test.com', 'test-token', 'uteamup_warranty_update', clearArgs, successReply({ warrantyGuid, claimDeadline: null }), clearArgs);
    expect(JSON.parse(clearRes.body.result.content[0].text).claimDeadline).toBeNull();
    expect(nock.isDone()).toBe(true);
  });
});
