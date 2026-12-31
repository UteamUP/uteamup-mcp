'use strict';

const nock = require('nock');
const { callMcpTool, successReply } = require('./helpers/mcp-test-helpers');

describe('Knowledge zero-result topics proxy', () => {
  afterEach(() => nock.cleanAll());

  it('does not send a topic or tenant selector and retains Preview and withholding evidence', async () => {
    const expected = {
      tenantGuid: 'aaaa1111-1111-4111-8111-111111111111', maturity: 'Preview',
      fromUtc: '2026-12-01', throughUtc: '2026-12-30', truncated: false, withheld: true,
      items: [{ topic: 'shaft seal', count: 5, lastDayUtc: '2026-12-17' }],
    };
    const result = await callMcpTool('https://api.test.com', 'knowledge_test', 'UteamupKnowledgeArticleSearchMisses',
      {}, successReply(expected), {});
    expect(result.status).toBe(200);
    expect(JSON.parse(result.body.result.content[0].text)).toEqual(expected);
    expect(nock.isDone()).toBe(true);
  });
});
