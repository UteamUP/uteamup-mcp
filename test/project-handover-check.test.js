'use strict';

const nock = require('nock');
const { callMcpTool, successReply } = require('./helpers/mcp-test-helpers');

describe('project handover evidence', () => {
  beforeAll(() => nock.disableNetConnect());
  afterAll(() => nock.enableNetConnect());
  afterEach(() => nock.cleanAll());

  it('preserves unverified sections and visible findings without adding any write parameters', async () => {
    const args = { projectGuid: 'ec551ea8-b2a7-4a0d-9dc8-2afe6a0929e5' };
    const expected = { ...args, maturity: 'Preview', requiresReview: true, sourceLimitReached: true,
      sections: [{ kind: 'Documents', observed: null, supported: null, limitReached: true }],
      findings: [{ section: 'Documents', reason: 'SourceLimitReached', recordGuid: null, blocking: false }], machines: [] };
    const result = await callMcpTool('https://api.test.com', 'handover_test', 'UteamupProjectHandoverCheck',
      args, successReply(expected), args);
    expect(result.status).toBe(200);
    expect(JSON.parse(result.body.result.content[0].text)).toEqual(expected);
    expect(nock.isDone()).toBe(true);
  });
});
