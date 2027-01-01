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

  const articleGuid = '44243b2f-efcb-4764-bd4b-e05e11895a05';
  const targetGuid = '0a774417-f076-4ec5-8d67-b5da6a04d540';
  const linkGuid = 'c7a5898f-5359-423a-8353-ab13c204a30a';
  const reviewVersion = '25f6cb7f-a6a8-4edd-91c6-f29860eb7a38';
  const removalVersion = '73928f7b-331d-4dd2-9faf-2032af56c15e';
  const selection = { scope: 'group', connectionGuid: '0c68fd0f-5f2f-444b-b9c0-08cc9518aa12', resourceGroup: 'office' };
  it.each([
    ['ItLinks', { articleGuid }, { revision: 2, links: [{ linkGuid, selection, removalVersion }] }],
    ['ItLinkPreview', { articleGuid, scope: 'group', targetGuid },
      { targetGuid, revision: 2, selection, reviewVersion, includesFutureMatches: true }],
    ['ItLink', { articleGuid, scope: 'group', targetGuid, reviewVersion, confirmed: true },
      { action: 'Link', changed: true, linkGuid }],
    ['ItUnlink', { articleGuid, linkGuid, reviewVersion: removalVersion, confirmed: true },
      { action: 'Unlink', changed: true, linkGuid }]
  ])('preserves the reviewed scope of %s', async (suffix, args, data) => {
    const output = { articleGuid, maturity: 'Preview', ...data };
    const result = await callMcpTool('https://api.test.com', 'knowledge_test',
      'UteamupKnowledgeArticle' + suffix, args, successReply(output), args);
    expect(result.status).toBe(200);
    expect(JSON.parse(result.body.result.content[0].text)).toEqual(output);
    expect(nock.isDone()).toBe(true);
  });
});
