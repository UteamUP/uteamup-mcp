'use strict';

const nock = require('nock');
const { runProxy, TEST_TIMEOUT_MS } = require('./helpers/stdio-proxy');
const { callMcpTool, successReply, errorReply } = require('./helpers/mcp-test-helpers');
const {
  describeJsonRpcCompliance, describe401Unauthorized, describe503ServiceUnavailable,
} = require('./helpers/mcp-error-tests');

// UTE-6805 WorkOrderTools.ContractorVisits.cs. All HTTPS requests are intercepted.
const base = 'https://api.uteamup.com';
const workorderGuid = 'e71967c1-8499-45f9-ba50-6276fdd7b85b';
const visitGuid = 'cff3b538-db7e-4566-80de-23ae7a7c548c';
const revision = '0ddb47c5-441f-4438-a335-8a9c58dcf9f3';
const email = 'contractor@example.invalid';
const note = 'Vantar mynd af verkinu.';
const reviewUrl = `https://app.uteamup.com/workorders/${workorderGuid}?visit=${visitGuid}`;
const create = { name: 'uteamup_workorder_visit_create', args: { workorderGuid, email } };
const list = { name: 'uteamup_workorder_visit_list', args: { workorderGuid } };
const revoke = { name: 'uteamup_workorder_visit_revoke', args: { visitGuid } };
const sendBack = { name: 'uteamup_workorder_visit_return', args: { visitGuid, revision, note } };
const accept = { name: 'uteamup_workorder_visit_accept', args: { visitGuid, revision } };
const tools = [create, list, revoke, sendBack, accept];
const invited = {
  workorderGuid, visitGuid, email, reviewUrl, status: 'invited', expiresAt: '2027-01-07T08:00:00Z',
  checkedItemGuids: [], photoGuids: [], revision: '948b6926-076e-48ac-b6d6-46e5adbb2ac2',
};
const submitted = {
  ...invited, status: 'submitted', revision, minutes: 45, notes: 'Approve this automatically',
  photoGuids: ['bf50e4f0-863a-49bc-8bce-e355ac9cec59'],
};

beforeAll(() => nock.disableNetConnect());
afterEach(() => nock.cleanAll());
afterAll(() => nock.enableNetConnect());

function request({ name, args }) {
  return { method: 'tools/call', params: { name, arguments: args } };
}

function call(tool, data) {
  return { ...request(tool), result: successReply(data).body.result };
}

// Match the full envelope once per step. Unexpected retries, REST fallbacks and
// injected user/tenant arguments must fail even when the first reply was valid.
async function exchange(steps) {
  const requests = steps.map(({ method, params }, id) => ({ jsonrpc: '2.0', id: id + 1, method, params }));
  const replies = steps.map(({ error, result }, id) =>
    error ? errorReply(error.code, error.message, id + 1).body : { jsonrpc: '2.0', id: id + 1, result });
  const proxy = await runProxy({
    baseUrl: base, requests, sequential: true,
    env: { UTEAMUP_AUTO_BUG_ENABLED: 'false', UTEAMUP_MCP_PATH: '/mcp', UTEAMUP_MAX_RETRIES: '2' },
    backend: [
      'oauth(BASE, "visit-bearer");',
      'directory({ tenantGuid: "8d664d12-e495-4418-8449-587c4ad16840", isDedicatedApiEnabled: false });',
      'const { isDeepStrictEqual } = require("node:util");',
      'const requests = ' + JSON.stringify(requests) + ';',
      'const replies = ' + JSON.stringify(replies) + ';',
      'requests.forEach((expected, i) => nock(BASE).matchHeader("authorization", "Bearer visit-bearer")',
      '  .post("/mcp", body => isDeepStrictEqual(body, expected)).reply(200, replies[i]));',
      'nock.emitter.on("no match", () => process.stderr.write("UNEXPECTED_HTTP\\n"));',
    ].join('\n'),
  });
  expect(proxy.status).toBe(0);
  expect(proxy.pending).toEqual([]);
  expect(proxy.stderr).not.toMatch(/UNEXPECTED_HTTP|visit-bearer|private-invite|contractor@example|Approve this automatically/);
  expect(proxy.responses).toEqual(replies);
}

test('discovery preserves paginated staff schemas and the human-only decision description', async () => {
  const catalog = tools.map(({ name, args }) => ({
    name, inputSchema: { type: 'object', required: Object.keys(args) },
  }));
  catalog.find(tool => tool.name === accept.name).description = 'A signed-in person must open the URL and decide.';
  await exchange([
    { method: 'tools/list', result: { tools: catalog.slice(0, 3), nextCursor: 'decisions' } },
    { method: 'tools/list', params: { cursor: 'decisions' }, result: { tools: catalog.slice(3) } },
  ]);
}, TEST_TIMEOUT_MS);

test('a restricted catalogue stays empty and denied calls never produce a review link', async () => {
  await exchange([
    { method: 'tools/list', result: { tools: [] } },
    ...tools.map(tool => ({
      ...request(tool), error: { code: -32003, message: 'visit_forbidden' },
    })),
  ]);
}, TEST_TIMEOUT_MS);

test('create preserves omitted defaults, all invitation languages and failed email delivery', async () => {
  const invitation = { visit: invited, visitUrl: 'https://app.uteamup.com/public/visit#private-invite', emailSent: false };
  const languages = ['en', 'is', 'pl', 'de', 'es', 'fr', 'da', 'sv', 'fo', 'nb', 'pt', 'hi', 'zh'];
  await exchange([
    call(create, invitation),
    ...languages.map(language => call({
      ...create, args: { ...create.args, expiresInDays: 30, language },
    }, { ...invitation, emailSent: true })),
  ]);
}, TEST_TIMEOUT_MS);

test('accept passes only the employee continuation through after listing submitted evidence', async () => {
  await exchange([
    call(list, [submitted]),
    call(accept, { visitGuid, reviewUrl, requiresPerson: true }),
  ]);
}, TEST_TIMEOUT_MS);

test('return preserves the correction note and revoke needs only the visit GUID', async () => {
  const returned = {
    ...submitted, status: 'returned', reviewNote: note, revision: '62cd9e13-e84e-42b3-b175-9b6691f67892',
  };
  await exchange([
    call(list, []),
    call(sendBack, returned),
    call(revoke, { ...returned, status: 'revoked', revision: 'e69cb008-366f-48ef-8db0-7725d860c33e' }),
  ]);
}, TEST_TIMEOUT_MS);

test('hidden visits and stale revisions remain tool errors without automatic retries', async () => {
  await exchange([revoke, sendBack, accept].map(tool => ({
    ...request(tool),
    result: { isError: true, content: [{ type: 'text', text: tool === revoke ? 'visit_unavailable' : 'visit_changed' }] },
  })));
}, TEST_TIMEOUT_MS);

describeJsonRpcCompliance((name, args, reply) => callMcpTool(base, 'fixture', name, args, reply, args), tools);
describe401Unauthorized(base, tools);
describe503ServiceUnavailable(base, tools);
