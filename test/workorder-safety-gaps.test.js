'use strict';
const nock = require('nock');
const { callMcpTool, successReply } = require('./helpers/mcp-test-helpers');
const origin = 'https://api.uteamup.com';
const workorderGuid = '11111111-1111-4111-8111-111111111111';

describe('work order safety preview reads', () => {
  beforeAll(() => nock.disableNetConnect());
  afterAll(() => nock.enableNetConnect());
  afterEach(() => nock.cleanAll());
  test.each([
    ['UteamupWorkorderSafetyGaps', { skip: 0, take: 10 },
      { maturity: 'Preview', reviewed: 10, items: [], hasMore: true, nextSkip: 10 }],
    ['UteamupWorkorderSafetyGaps', { skip: 10, take: 10 },
      { maturity: 'Preview', reviewed: 1, items: [{ workorderGuid, gaps: ['chemicalUnknown', 'permitRequired'] }], hasMore: false }],
    ['UteamupWorkorderGet', { workorderGuid }, { workorderGuid, startSafety: {
      maturity: 'Preview', shutdownState: 'unknown', permitState: 'missing', permitApproval: null,
      steps: [], warnings: ['shutdownUnknown'], blockers: ['permitRequired'],
    } }],
  ])('preserves unanswered questions and paging for %s', async (name, args, result) => {
    const response = await callMcpTool(origin, 'test-token', name, args, successReply(result), args);
    expect(JSON.parse(response.body.result.content[0].text)).toEqual(result);
    expect(nock.isDone()).toBe(true);
  });
});
