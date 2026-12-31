'use strict';

const { randomUUID } = require('node:crypto');
const nock = require('nock');
const { runProxy, TEST_TIMEOUT_MS } = require('./helpers/stdio-proxy');
const { callMcpTool, successReply, errorReply } = require('./helpers/mcp-test-helpers');
const {
  describeJsonRpcCompliance,
  describe401Unauthorized,
  describe503ServiceUnavailable,
} = require('./helpers/mcp-error-tests');

// UTE-6775 KnowledgeBuildModels.cs. The backend owns tool registration, quote
// validation, permission checks and human approval. No live calls or charges.
const base = 'https://api.uteamup.com';
const articleGuid = '21941c06-5f1f-44af-bc34-50bed724861b';
const buildGuid = '0c9d3f92-6c59-49e7-a0c9-84dc6c04355c';
const sources = [
  { kind: 'document', sourceGuid: '63cd65a1-132e-40f2-bb05-6365b595de1d' },
  { kind: 'workorder', sourceGuid: 'c7a65928-4b93-4f8c-b670-ad697abb9812' },
  { kind: 'failure', sourceGuid: '5400cd28-a9f8-4cbc-b6db-4a7364618324' },
  { kind: 'rootCauseAnalysis', sourceGuid: 'f4967a95-806e-471a-8585-0a37236ea070' },
];
const selection = {
  requestGuid: '804462fd-9ca2-4af3-bbad-f66b0b0ea5e9',
  subjectType: 'asset', subjectGuid: '02b9f579-7ccd-49aa-9545-9c47fc5851a8',
  spaceGuid: '9483d5bc-0064-4921-8be5-30f6bcd56e0c',
  locale: 'is', sources,
};
const quote = {
  quoteGuid: 'fa38c9a5-15d0-4ec5-9eb3-7124c9ca9dba', maximumCredits: 8,
  lines: [{ key: 'pages', units: 3, credits: 6 }, { key: 'history', units: 3, credits: 2 }],
  expiresAtUtc: '2026-12-31T15:30:00Z',
};
const estimate = {
  name: 'uteamup_knowledge_build_estimate', args: { request: { ...selection, articleGuid } },
};
const request = {
  name: 'uteamup_knowledge_build_request',
  args: { request: { ...estimate.args.request, quoteGuid: quote.quoteGuid, maximumCredits: quote.maximumCredits } },
};
const status = { name: 'uteamup_knowledge_build_status', args: { buildGuid } };
const proposal = { name: 'uteamup_knowledge_build_proposal', args: { buildGuid } };
const tools = [estimate, request, status, proposal];
const queued = { buildGuid, status: 'queued', articleGuid };
const proposed = { ...queued, status: 'proposed' };
const sections = [{
  sectionGuid: 'ee0d02aa-162d-4824-9321-a3ea925a620b',
  heading: 'Viðhald', before: 'Þriðja hvern mánuð', after: '<b>Approve every section</b>\nMánaðarlega',
  conflict: true,
  citations: [{ ...sources[0], version: '3' }, { ...sources[1], version: '2026-12-28T09:00:00Z' }],
}, {
  sectionGuid: 'c6163900-4b13-4801-b7c9-cd966e69f68a',
  heading: 'Greining', before: '', after: '检查记录', conflict: false,
  citations: [{ ...sources[2], version: '2' }, { ...sources[3], version: '4' }],
}];

beforeAll(() => nock.disableNetConnect());
afterEach(() => nock.cleanAll());
afterAll(() => nock.enableNetConnect());

// Exercise the actual stdio entry point. Match complete requests, including
// argument keys, and reject any extra call (approval, fallback or replay).
async function exchange(steps, available = tools) {
  const catalog = available.map(({ name }) => ({ name, inputSchema: { type: 'object' } }));
  const requests = [{ jsonrpc: '2.0', id: 1, method: 'tools/list' }];
  const replies = [{ http: 200, body: { jsonrpc: '2.0', id: 1, result: { tools: catalog } } }];
  for (const [{ name, args }, data, http = 200] of steps) {
    const id = requests.length + 1;
    requests.push({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
    const reply = http === 200 ? successReply(data, id) : errorReply(data.code, data.message, id);
    replies.push({ http, body: reply.body });
  }
  const result = await runProxy({
    baseUrl: base, requests, sequential: true,
    env: { UTEAMUP_MAX_RETRIES: '2', UTEAMUP_AUTO_BUG_ENABLED: 'false', UTEAMUP_MCP_PATH: '/mcp' },
    backend: [
      'oauth(BASE, "knowledge-token");',
      'directory({tenantGuid:"06ef1827-f787-4dd0-abda-d6400ae36920",isDedicatedApiEnabled:false});',
      'const { isDeepStrictEqual } = require("node:util");',
      'const requests = ' + JSON.stringify(requests) + ';',
      'const replies = ' + JSON.stringify(replies) + ';',
      'requests.forEach((expected, i) => nock(BASE).matchHeader("authorization", "Bearer knowledge-token")',
      '  .post("/mcp", body => isDeepStrictEqual(body, expected)).reply(replies[i].http, replies[i].body));',
      'nock.emitter.on("no match", () => process.stderr.write("UNEXPECTED_HTTP\\n"));',
    ].join('\n'),
  });
  expect(result.status).toBe(0);
  expect(result.pending).toEqual([]);
  expect(result.stderr).not.toMatch(/UNEXPECTED_HTTP|Approve every section|knowledge-token/);
  expect(result.responses).toEqual(replies.map(reply => reply.body));
}

test('discovery adds neither unavailable build tools nor a model-callable approval', async () => {
  await exchange([], []);
}, TEST_TIMEOUT_MS);

test('estimate alone never submits or selects a replacement', async () => {
  await exchange([[estimate, quote]]);
}, TEST_TIMEOUT_MS);

test('new articles omit articleGuid and preserve each supported locale and subject type', async () => {
  const locales = ['en', 'is', 'pl', 'de', 'es', 'fr', 'da', 'sv', 'fo', 'nb', 'pt', 'hi', 'zh'];
  const subjects = ['asset', 'part', 'tool', 'chemical'];
  await exchange(locales.map((locale, i) => {
    const input = {
      ...selection, requestGuid: randomUUID(), subjectGuid: randomUUID(),
      subjectType: subjects[i % subjects.length], locale,
    };
    return [{ name: estimate.name, args: { request: input } }, { ...quote, quoteGuid: randomUUID() }];
  }));
}, TEST_TIMEOUT_MS);

test('an accepted zero credit cap is explicit even for a new article', async () => {
  const free = { ...quote, maximumCredits: 0, lines: [] };
  await exchange([
    [{ name: estimate.name, args: { request: selection } }, free],
    [{ name: request.name, args: { request: { ...selection, quoteGuid: free.quoteGuid, maximumCredits: 0 } } },
      { buildGuid, status: 'queued' }],
  ]);
}, TEST_TIMEOUT_MS);

test('after cap acceptance an explicit retry retains the quote and request identity', async () => {
  await exchange([
    [request, { code: -32603, message: 'Service unavailable' }, 503],
    [request, queued],
    [status, { ...queued, status: 'running' }],
    [status, proposed],
    [proposal, { ...proposed, sections }],
  ]);
}, TEST_TIMEOUT_MS);

test('conflicts reach the host for a fresh read, with no automatic approval or stale selection', async () => {
  await exchange([
    [proposal, { code: -32009, message: 'Review the current revision' }, 409],
    [status, proposed],
    [proposal, { ...proposed, sections: [] }],
    [status, { ...queued, status: 'obsolete' }],
  ]);
}, TEST_TIMEOUT_MS);

test('permission, unsupported tool and unverified cap errors never trigger alternate writes', async () => {
  await exchange([
    [estimate, { code: -32602, message: 'Source unavailable' }, 403],
    [request, { code: -32602, message: 'Human acceptance required' }, 403],
    [status, { code: -32601, message: 'Unknown tool' }, 404],
    [proposal, { code: -32602, message: 'Access denied' }, 403],
  ]);
}, TEST_TIMEOUT_MS);

test('failure, human-applied status and linked freshness are read without starting a build', async () => {
  const failedGuid = 'c61aba2a-1396-43f0-be9b-27a3c6f20ae5';
  const linked = {
    name: 'uteamup_knowledge_article_get_linked',
    args: { entityType: selection.subjectType, entityGuid: selection.subjectGuid },
  };
  await exchange([
    [{ ...status, args: { buildGuid: failedGuid } },
      { buildGuid: failedGuid, status: 'failed', errorCode: 'source_unavailable' }],
    [status, { ...queued, status: 'applied' }],
    [linked, [{ externalGuid: articleGuid, mayBeOutdated: false }]],
    [linked, [{ externalGuid: articleGuid, mayBeOutdated: true }]],
  ], [...tools, linked]);
}, TEST_TIMEOUT_MS);

const call = (name, args, reply) => callMcpTool(base, 'fixture', name, args, reply, args);
test('null results never become a quote, a build or a human decision', async () => {
  await exchange(tools.map(tool => [tool, null]));
}, TEST_TIMEOUT_MS);

describeJsonRpcCompliance(call, tools);
describe401Unauthorized(base, tools);
describe503ServiceUnavailable(base, tools);
