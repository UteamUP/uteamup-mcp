'use strict';

const nock = require('nock');
const { callMcpTool, successReply } = require('./helpers/mcp-test-helpers');

describe('workorder repeat check', () => {
  beforeAll(() => nock.disableNetConnect());
  afterAll(() => nock.enableNetConnect());
  afterEach(() => nock.cleanAll());

  it('uses only public references and preserves a gap in visible history for human review', async () => {
    const args = { assetGuid: 'ce8e8f91-561f-4910-af8b-6283315d5eaa', failureCodeGuid: '091c5eda-a70a-44ca-993b-cfc5a11356f2',
      partGuid: '0c67bdc8-85fd-4add-b270-6bb072690da0', excludeWorkorderGuid: 'ca9cc908-c97f-4cdc-99e5-46c1be759e8d' };
    const expected = { assetGuid: args.assetGuid, failureCodeGuid: args.failureCodeGuid, partGuid: args.partGuid,
      maturity: 'Preview', requiresReview: true, hasMore: false, repairs: [
        { workorderGuid: 'd6a850ce-8a0a-46f6-9199-2773c45163ab', ticketId: 'WO-1031', daysSinceResolution: 12,
          daysToNextVisibleFailure: null, resolution: 'Seal replaced' },
      ] };
    const result = await callMcpTool('https://api.test.com', 'repair_test', 'UteamupWorkorderRepeatCheck',
      args, successReply(expected), args);
    expect(result.status).toBe(200);
    expect(JSON.parse(result.body.result.content[0].text)).toEqual(expected);
    expect(nock.isDone()).toBe(true);
  });
});
