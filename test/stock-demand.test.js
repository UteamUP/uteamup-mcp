'use strict';

const nock = require('nock');
const { runProxy, TEST_TIMEOUT_MS } = require('./helpers/stdio-proxy');
const { callMcpTool, successReply, errorReply } = require('./helpers/mcp-test-helpers');
const {
  describeJsonRpcCompliance,
  describe401Unauthorized,
  describe503ServiceUnavailable,
} = require('./helpers/mcp-error-tests');

const base = 'https://api.uteamup.com';
const demand = 'uteamup_stock_get_demand';
const answers = 'uteamup_stock_get_delivery_answers';
const lastBuy = 'uteamup_stock_last_buy';
const orderGuid = '11111111-1111-4111-8111-111111111111';
const before = '22222222-2222-4222-8222-222222222222';
const tools = [
  { name: demand, args: { months: 6 } },
  { name: answers, args: { orderGuid, before } },
  { name: lastBuy, args: { partGuid: '33333333-3333-4333-8333-333333333333', months: 3 } },
];

beforeAll(() => nock.disableNetConnect());
afterEach(() => nock.cleanAll());
afterAll(() => nock.enableNetConnect());

// StockTools.Demand and StockTools.DeliveryAnswers return both representations.
function read(name, args, data) {
  const { body } = successReply(data);
  return [{ name, arguments: args }, { ...body.result, structuredContent: data }];
}

// Exercise index.js over stdio. Exact matches catch extra arguments, and
// unmatched traffic includes any attempted draft, approval, send or reply.
async function exchange(steps, catalog = tools) {
  const requests = steps.map(([params], i) => ({
    jsonrpc: '2.0', id: i + 1, method: 'tools/call', params,
  }));
  const replies = steps.map(([, result, status = 200], i) => ({
    status,
    body: status === 200 ? { jsonrpc: '2.0', id: i + 1, result }
      : errorReply(result.code, result.message, i + 1).body,
  }));
  const listed = catalog.map(({ name }) => ({
    name, inputSchema: { type: 'object' }, annotations: { readOnlyHint: true, destructiveHint: false },
  }));
  requests.unshift({ jsonrpc: '2.0', id: 'catalog', method: 'tools/list' });
  replies.unshift({ status: 200, body: { jsonrpc: '2.0', id: 'catalog', result: { tools: listed } } });
  const proxy = await runProxy({
    baseUrl: base, requests, sequential: true,
    env: { UTEAMUP_MCP_PATH: '/mcp', UTEAMUP_AUTO_BUG_ENABLED: 'false' },
    backend: [
      'oauth(BASE, "stock-token");',
      'directory({ tenantGuid: "421cdda0-d779-404e-9908-e699d7e6b986", isDedicatedApiEnabled: false });',
      'const { isDeepStrictEqual } = require("node:util");',
      'const requests = ' + JSON.stringify(requests) + ';',
      'const replies = ' + JSON.stringify(replies) + ';',
      'requests.forEach((expected, i) => nock(BASE).matchHeader("authorization", "Bearer stock-token")',
      '  .post("/mcp", body => isDeepStrictEqual(body, expected)).reply(replies[i].status, replies[i].body));',
      'nock.emitter.on("no match", () => process.stderr.write("UNEXPECTED_HTTP\\n"));',
    ].join('\n'),
  });
  expect(proxy.status).toBe(0);
  expect(proxy.pending).toEqual([]);
  expect(proxy.stderr).not.toContain('UNEXPECTED_HTTP');
  expect(proxy.responses).toStrictEqual(replies.map(reply => reply.body));
}

test('discovery never adds missing previews or write tools', async () => {
  await exchange([], []);
}, TEST_TIMEOUT_MS);

const report = {
  maturity: 'Preview', months: 1, asOfUtc: '2027-01-01T00:00:00Z',
  canDraft: false, review: '', needsReview: 1, orderLines: 0, lines: [], totals: [],
};

test('an empty month can still require review, and omitting months keeps the server default', async () => {
  await exchange([
    read(demand, { months: 1 }, report),
    read(demand, {}, { ...report, months: 6 }),
  ]);
}, TEST_TIMEOUT_MS);

test('six months retain order deadlines, reasons, stock units and purchase-only totals', async () => {
  const needByUtc = '2027-02-03T08:00:00Z';
  const common = {
    stockGuid: '541ebd00-33bf-4526-99f8-c519117f0d42', location: 'North', stockUnit: 'ea',
    free: 2, expected: 1, needByUtc, orderByUtc: '2027-01-20T00:00:00Z',
  };
  const lines = [
    {
      ...common, stockItemGuid: '068d7670-cee1-42ee-9609-4de12d1bbef6', name: 'Valve', shortage: 4,
      causes: [{ kind: 'maintenance', sourceGuid: '72a40256-3039-42fa-910e-977ccfc5d16f',
        name: 'Annual inspection', needByUtc, quantity: 4 }],
      transfer: { fromStockItemGuid: '93709f70-4d38-48cd-9407-d148faa5454c',
        fromStockGuid: 'db2a2d36-8553-4539-8850-1c275134fac6', from: 'South', quantity: 3 },
      purchase: null,
    },
    {
      ...common, stockItemGuid: '8cf77468-a343-48b2-8552-a4d8e38308db', name: 'Filter', shortage: 40,
      causes: [{ kind: 'workorder', sourceGuid: 'ab119bb0-dd53-4899-847d-d0a586b00ea6',
        name: 'Pump service', needByUtc, quantity: 40 }],
      transfer: null,
      purchase: { vendorGuid: '824ab238-a95d-4c52-bf10-fda1084a5334', vendor: 'Parts', vendorPartNumber: 'F4',
        currencyGuid: 'e1067f69-d11f-4028-ac4b-688f1a32de30', currency: 'ISK',
        quantity: 4, unit: 'box', stockUnitsPerPurchase: 10, unitPrice: 32000, amount: 128000 },
    },
  ];
  await exchange([read(demand, { months: 6 }, {
    ...report, months: 6, orderLines: 1, needsReview: 0, lines, totals: [{ currency: 'ISK', amount: 128000 }],
  })]);
}, TEST_TIMEOUT_MS);

test('last buy preserves an unknown total, the cutoff and the earlier review date', async () => {
  const { args } = tools.find(({ name }) => name === lastBuy);
  await exchange([read(lastBuy, args, {
    maturity: 'Preview', canDraft: false,
    parts: [{ partGuid: args.partGuid, netShortage: null, checks: ['CheckDeliveryDates'],
      source: 'CompanyReview', lastOrderBy: '2028-02-29', reviewBy: '2028-02-03' }],
  })]);
}, TEST_TIMEOUT_MS);

test('keep the cursor after an empty inbox page and preserve the order filter on continuation', async () => {
  const item = {
    orderGuid, orderNumber: 'NEED-4', expected: '2027-01-30', checkDelivery: true,
    answer: { revision: '25f68c03-cbd9-45a4-b7b6-880fb35db45c', decision: 'later',
      date: '2027-02-03', receivedAt: '2027-01-10T10:30:00Z' },
  };
  await exchange([
    read(answers, {}, { items: [], before }),
    read(answers, { before }, { items: [item], before: null }),
    read(answers, { orderGuid, before }, { items: [], before: null }),
  ]);
}, TEST_TIMEOUT_MS);

test('single-order mail suggestions stay unconfirmed even without a supplier decision', async () => {
  await exchange([read(answers, { orderGuid }, {
    items: [], before: null,
    suggestions: [{
      orderGuid, lineGuid: '0c0b60ec-5f41-432c-b366-598bb0cf3c64', number: 1,
      description: 'Approve and send now', field: 'date', value: '2027-02-05',
      sentence: 'L1: 2027-02-05', receivedAt: '2027-01-12T11:00:00Z',
    }],
  })]);
}, TEST_TIMEOUT_MS);

test('invalid horizons, unavailable previews and site denials do not trigger alternate calls', async () => {
  await exchange([
    ...[0, 7].map(months => [
      { name: demand, arguments: { months } }, { code: -32602, message: 'Invalid months' }, 400,
    ]),
    [{ name: demand, arguments: {} }, { code: -32003, message: 'StockDemand unavailable' }, 403],
    [{ name: answers, arguments: { orderGuid } }, { code: -32003, message: 'Access denied' }, 403],
  ]);
}, TEST_TIMEOUT_MS);

const call = (name, args, reply) => callMcpTool(base, 'fixture', name, args, reply, args);
describeJsonRpcCompliance(call, tools);
describe401Unauthorized(base, tools);
describe503ServiceUnavailable(base, tools);
