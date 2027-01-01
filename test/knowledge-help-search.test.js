'use strict';

const nock = require('nock');
const { callMcpTool, successReply, errorReply } = require('./helpers/mcp-test-helpers');

describe('Knowledge help search', () => {
  afterEach(() => nock.cleanAll());
  const args = { searchRequest: { query: 'dæla lekur', helpOnly: true, helpLanguage: 'is' } };
  const call = reply => callMcpTool('https://api.test.com', 'test-token', 'UteamupKnowledgeArticleSearch', args, reply, args);

  test('preserves the article URL and help request', async () => {
    const externalGuid = 'cd37818a-0048-41b9-b38d-f24c87a51a10';
    const article = { externalGuid, title: 'Leki í dælu', articleUrl: 'https://app.uteamup.com/knowledge/' + externalGuid };
    const response = await call(successReply({ articles: [article] }));
    expect(JSON.parse(response.body.result.content[0].text).articles).toEqual([article]);
  });

  test('does not turn permission denial into an article', async () => {
    const response = await call(errorReply(-32603, 'KnowledgeArticle.View is required.'));
    expect(response.body.error).toBeDefined();
    expect(response.body.result).toBeUndefined();
  });
});
