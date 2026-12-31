'use strict';

const nock = require('nock');
const { callMcpTool, successReply } = require('./helpers/mcp-test-helpers');

describe('IT knowledge proxy', () => {
  beforeAll(() => nock.disableNetConnect());
  afterAll(() => nock.enableNetConnect());
  afterEach(() => nock.cleanAll());

  it.each(['alert', 'resource', 'account', 'workorder'])('forwards just the %s and preserves match reasons', async kind => {
    const args = { kind, targetGuid: '5915d188-d63e-4a72-ace7-43891a994c65' };
    const expected = {
      ...args, maturity: 'Preview', hasMore: kind !== 'workorder', sourceLimitReached: kind === 'workorder',
      articles: [{ articleGuid: '93166f41-d6f3-4d23-9c61-0e0117c3b5ae',
        title: 'Printer queue', revision: 3,
        matchedBy: kind === 'workorder' ? ['Service', 'Workorder'] : kind === 'account' ? ['CloudAccount'] : ['Group', 'Service'] }]
    };
    const result = await callMcpTool('https://api.test.com', 'knowledge_test', 'UteamupKnowledgeArticleIt',
      args, successReply(expected), args);
    expect(result.status).toBe(200);
    expect(JSON.parse(result.body.result.content[0].text)).toEqual(expected);
    expect(nock.isDone()).toBe(true);
  });
});
