'use strict';
const nock = require('nock');
const { callMcpTool, successReply } = require('./helpers/mcp-test-helpers');

describe('service billing time review', () => {
  beforeAll(() => nock.disableNetConnect());
  afterAll(() => nock.enableNetConnect());
  afterEach(() => nock.cleanAll());

  test.each(['Snapshot', 'RecollectionRequired', 'WindowTooLarge'])(
    'returns the unmodified %s state with no charge request', async state => {
      const args = { runGuid: 'b916bfb8-f417-412d-81c9-c16f9cc9bbe2' };
      const report = {
        ...args, maturity: 'Preview', state, chargeAuthorized: false, reviewOnly: true,
        requiresCurrentSourceCheck: true, evidenceCollectedAt: '2026-12-10T12:00:00Z',
        periodStart: '2026-11-01T00:00:00Z', periodEnd: '2026-12-01T00:00:00Z',
        workorders: state === 'Snapshot' ? [{
          workorderGuid: 'aeebf96c-af52-4568-8ef1-0ae51bbba985',
          hasUnapprovedTime: true, hasNonBillableTime: true, noTimeRecorded: false,
          warrantyReview: true, alreadyOnDraft: true, workorderNumber: 'WO-1042',
          workorderName: 'Pump', sentences: ['Replaced the seal.'],
        }] : [],
      };
      const response = await callMcpTool('https://api.test.com', 'test-token',
        'UteamupServiceBillingMissing', args, successReply(report), args);
      expect(JSON.parse(response.body.result.content[0].text)).toEqual(report);
      expect(nock.isDone()).toBe(true);
    });

  test.each([
    [{}, { creditCost: 3, creditsCharged: 0, quotaBlockedReason: 'confirmation_required', sentencesFound: 0 }],
    [{ acceptedCredits: 3 }, { creditCost: 3, creditsCharged: 3, commentsRead: 4, commentsLeftOut: 0, sentencesFound: 1 }],
  ])('sends a comment reading with %j exactly as asked', async (price, receipt) => {
    const args = { runGuid: 'b916bfb8-f417-412d-81c9-c16f9cc9bbe2', ...price };
    const response = await callMcpTool('https://api.test.com', 'test-token',
      'UteamupServiceBillingMissingNotes', args, successReply(receipt), args);
    expect(JSON.parse(response.body.result.content[0].text)).toEqual(receipt);
    expect(nock.isDone()).toBe(true);
  });
});
