'use strict';

const { randomUUID } = require('node:crypto');
const nock = require('nock');
const { runProxy, TEST_TIMEOUT_MS } = require('./helpers/stdio-proxy');
const { callMcpTool, successReply, errorReply } = require('./helpers/mcp-test-helpers');
const {
  describeJsonRpcCompliance, describe401Unauthorized, describe503ServiceUnavailable
} = require('./helpers/mcp-error-tests');

const baseUrl = 'https://api.uteamup.com';
const workorderGuid = randomUUID();
const pack = { name: 'uteamup_workorder_pack', args: { workorderGuid } };
const week = { fromUtc: '2027-01-04T00:00:00Z', toUtc: '2027-01-11T00:00:00Z' };
const waiting = {
  name: 'uteamup_workorder_waiting',
  args: { reason: 'part', ...week, page: 2, pageSize: 1 }
};
const tools = [pack, waiting];
const call = (id, { name, args }) => ({
  jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args }
});
const job = {
  workorderGuid, name: 'Dæla 7', startDate: week.fromUtc, boxCode: workorderGuid,
  state: 'missing', readyFromUtc: null, version: 'v7',
  reasons: [{
    reason: 'part', owner: 'inventory', nextStep: 'receiveOrder', itemName: 'Þétting',
    sourceGuid: randomUUID(), expectedAtUtc: '2027-01-05T09:00:00Z', missingQuantity: 2
  }],
  pickList: [
    { stockGuid: randomUUID(), stockItemGuid: randomUUID(), itemGuid: randomUUID(),
      kind: 'chemical', name: 'Oil', binCode: 'A2', quantity: 0.5, trackingMode: 'Quantity' },
    { stockGuid: randomUUID(), stockItemGuid: randomUUID(), itemGuid: randomUUID(),
      kind: 'tool', name: 'Gauge', binCode: null, quantity: 1, trackingMode: 'Serialized', unitGuid: randomUUID() }
  ]
};

beforeAll(() => nock.disableNetConnect());
afterEach(() => nock.cleanAll());
afterAll(() => nock.enableNetConnect());

// Drive index.js through stdin. Match the entire outgoing body (including the
// absence of viewer overrides), and reject unexpected retries or stock writes.
async function exchange(steps) {
  const requests = steps.map(step => step.request);
  const result = await runProxy({
    baseUrl, requests, sequential: true,
    env: { UTEAMUP_MCP_PATH: '/mcp', UTEAMUP_AUTO_BUG_ENABLED: 'false', UTEAMUP_MAX_RETRIES: '2' },
    backend: [
      'oauth(BASE, "pack-token");',
      'directory({tenantGuid:"06ef1827-f787-4dd0-abda-d6400ae36920",isDedicatedApiEnabled:false});',
      'const { isDeepStrictEqual } = require("node:util");',
      'const steps = ' + JSON.stringify(steps) + ';',
      'for (const {request, body, status = 200, headers} of steps) {',
      '  nock(BASE).matchHeader("authorization", "Bearer pack-token")',
      '    .post("/mcp", data => isDeepStrictEqual(data, request)).reply(status, body, headers);',
      '}',
      'nock.emitter.on("no match", () => process.stderr.write("UNEXPECTED_HTTP\\n"));'
    ].join('\n')
  });
  expect(result.status).toBe(0);
  expect(result.stderr).not.toMatch(/UNEXPECTED_HTTP|pack-token/);
  expect(result.pending).toEqual([]);
  return result.responses;
}

describe('Work order readiness through the external MCP bridge', () => {
  test('discovers both schemas across pages and resolves a pump before fetching its pack', async () => {
    const first = { tools: [{
      name: pack.name, inputSchema: { type: 'object', required: ['workorderGuid'],
        properties: { workorderGuid: { type: 'string', format: 'uuid' } } }
    }], nextCursor: 'more' };
    const second = { tools: [{
      name: waiting.name, inputSchema: { type: 'object', properties: {
        reason: { type: 'string' }, fromUtc: { type: 'string', format: 'date-time' },
        toUtc: { type: 'string', format: 'date-time' }, page: { type: 'integer' },
        pageSize: { type: 'integer', maximum: 100 }
      } }
    }] };
    const search = { name: 'uteamup_workorder_search', args: { searchFilter: 'dæla' } };
    const steps = [
      { request: { jsonrpc: '2.0', id: 1, method: 'tools/list' }, body: { jsonrpc: '2.0', id: 1, result: first } },
      { request: { jsonrpc: '2.0', id: 2, method: 'tools/list', params: { cursor: 'more' } },
        body: { jsonrpc: '2.0', id: 2, result: second } },
      { request: call(3, search), body: successReply([{ guid: workorderGuid, name: job.name, ticketId: 'WO-7' }], 3).body },
      { request: call(4, pack), body: successReply(job, 4).body }
    ];
    expect(await exchange(steps)).toEqual(steps.map(step => step.body));
  }, TEST_TIMEOUT_MS);

  test('passes the filtered UTC week through SSE, future starts and empty defaults unchanged', async () => {
    const page = successReply({ items: [job], page: 2, pageSize: 1, totalCount: 2 }, 1).body;
    const later = { ...job, state: 'readyFrom', readyFromUtc: week.fromUtc, version: 'v8',
      reasons: [{ reason: 'schedule', owner: 'planner', nextStep: 'waitUntil', expectedAtUtc: week.fromUtc }] };
    const future = successReply({ items: [later], page: 1, pageSize: 25, totalCount: 1 }, 2).body;
    const empty = successReply({ items: [], page: 1, pageSize: 25, totalCount: 0 }, 3).body;
    const ready = successReply({ ...job, state: 'ready', version: 'v9', reasons: [], pickList: [] }, 4).body;
    expect(await exchange([
      { request: call(1, waiting), body: 'data: ' + JSON.stringify(page) + '\n\n',
        headers: { 'Content-Type': 'text/event-stream' } },
      { request: call(2, { ...waiting, args: week }), body: future },
      { request: call(3, { ...waiting, args: {} }), body: empty },
      { request: call(4, pack), body: ready }
    ])).toEqual([page, future, empty, ready]);
  }, TEST_TIMEOUT_MS);

  test('keeps restricted discovery, redaction and denial distinct from a successful pack', async () => {
    const hidden = { jsonrpc: '2.0', id: 1, result: { tools: [] } };
    const redacted = successReply({ ...job, pickList: [], reasons: [
      { reason: 'part', owner: 'inventory', nextStep: 'sourceStock' }
    ] }, 2).body;
    const denied = errorReply(-32003, 'Forbidden', 3).body;
    const failed = { jsonrpc: '2.0', id: 4, result: { isError: true, content: [{ type: 'text', text: 'Access denied' }] } };
    expect(await exchange([
      { request: { jsonrpc: '2.0', id: 1, method: 'tools/list' }, body: hidden },
      { request: call(2, pack), body: redacted },
      { request: call(3, pack), status: 403, body: denied },
      { request: call(4, waiting), body: failed }
    ])).toEqual([hidden, redacted, denied, failed]);
  }, TEST_TIMEOUT_MS);

  test('an initial refresh after a successful read returns an error without replay or cached data', async () => {
    const previous = successReply({ items: [job], page: 2, pageSize: 1, totalCount: 2 }, 1).body;
    const responses = await exchange([
      { request: call(1, waiting), body: previous },
      { request: call(2, waiting), status: 503, headers: { 'Retry-After': '5' }, body: { code: 'readiness_refreshing' } }
    ]);
    expect(responses).toEqual([previous, errorReply(-32603, expect.stringContaining('503'), 2).body]);
  }, TEST_TIMEOUT_MS);

  describeJsonRpcCompliance((name, args, reply) => callMcpTool(baseUrl, 'fixture', name, args, reply), tools);
  describe401Unauthorized(baseUrl, tools);
  describe503ServiceUnavailable(baseUrl, tools);
});
