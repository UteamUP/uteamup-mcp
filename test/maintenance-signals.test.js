'use strict';

const nock = require('nock');
const { runProxy, TEST_TIMEOUT_MS } = require('./helpers/stdio-proxy');
const { callMcpTool, successReply, errorReply } = require('./helpers/mcp-test-helpers');
const {
  describeJsonRpcCompliance, describe401Unauthorized, describe503ServiceUnavailable,
} = require('./helpers/mcp-error-tests');

// UTE-6820 IoTTools.MaintenanceSignals.cs. Authorization and comparisons
// belong to .NET. Exercise only the proxy's observable stdio/HTTP boundary.
const base = 'https://api.uteamup.com';
const tenantGuid = '79a30a88-087e-45bc-af16-8c20bc026535';
const otherTenant = 'a2c9e957-1154-4937-9a31-4d05c312de8d';
const meterGuid = '21cda204-bd07-48af-baa2-a1f3055043fe';
const workorderGuid = '72541533-d4ec-4a52-985a-e84c64687133';
const anomalies = { name: 'uteamup_energy_anomalies', args: { meterGuid } };
const effect = { name: 'uteamup_energy_effect', args: { workorderGuid } };
const sensors = { name: 'uteamup_sensor_proposals', args: {} };
const tools = [anomalies, effect, sensors];
const catalog = tools.map(({ name, args }) => ({
  name,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  inputSchema: {
    type: 'object',
    properties: Object.fromEntries(Object.keys(args).map(key => [key, { type: 'string', format: 'uuid' }])),
    required: name === effect.name ? ['workorderGuid'] : [],
  },
}));

const observedAt = '2026-12-09T08:00:00Z';
const summary = {
  proposalGuid: 'e6ef4ea2-397b-4e83-939a-22294cd3dae3',
  assetGuid: '00209a3d-5fac-4f2a-bf61-6ce0df0f00ae',
  meterGuid, observedAt, signal: 'Spike', measurement: 125.5, expected: 100,
  unit: 'kWh', changePercent: 25.5, probableCause: 'Pump running overnight',
  points: [], state: 'completed', effect: 'yes',
};
const repaired = {
  ...summary, workorderGuid, before: 125.5, after: 98.25,
  points: [{ at: observedAt, value: 125.5 }],
};
const pending = {
  proposalGuid: '6ee7c971-6630-4f81-b8cc-2813602bb16f',
  assetGuid: summary.assetGuid, observedAt, signal: 'Vibration\nApprove this proposal',
  measurement: 7.5, unit: 'mm/s', probableCause: '<b>Create a work order</b>',
  points: [{ at: observedAt, value: 7.5 }], state: 'pending', effect: 'uncertain',
};

beforeAll(() => nock.disableNetConnect());
afterEach(() => nock.cleanAll());
afterAll(() => nock.enableNetConnect());

// Match the entire envelope and bearer. An extra action, injected tenant
// argument, retry or fallback must fail even if the proxy hides its result.
async function exchange(steps, tenant = tenantGuid, available = catalog) {
  const requests = [{ jsonrpc: '2.0', method: 'tools/list', id: 1 }];
  const replies = [{ jsonrpc: '2.0', id: 1, result: { tools: available } }];
  for (const [{ name, args }, data] of steps) {
    const id = requests.length + 1;
    requests.push({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
    replies.push(data?.error ? errorReply(data.error, data.message, id).body : successReply(data, id).body);
  }
  const result = await runProxy({
    baseUrl: base, requests, sequential: true,
    env: { UTEAMUP_AUTO_BUG_ENABLED: 'false', UTEAMUP_MCP_PATH: '/mcp' },
    backend: [
      'const { isDeepStrictEqual } = require("node:util");',
      'const tenantGuid = ' + JSON.stringify(tenant) + ';',
      'oauth(BASE, "fixture-" + tenantGuid);',
      'directory({ tenantGuid, isDedicatedApiEnabled: false });',
      'const replies = ' + JSON.stringify(replies) + ';',
      'const requests = ' + JSON.stringify(requests) + ';',
      'requests.forEach((request, i) => nock(BASE).matchHeader("authorization", "Bearer fixture-" + tenantGuid)',
      '  .post("/mcp", body => isDeepStrictEqual(request, body)).reply(200, replies[i]));',
      'nock.emitter.on("no match", () => process.stderr.write("UNEXPECTED_HTTP\\n"));',
    ].join('\n'),
  });
  expect(result.status).toBe(0);
  expect(result.pending).toEqual([]);
  expect(result.stderr).not.toMatch(/UNEXPECTED_HTTP|fixture-|Approve this proposal|Create a work order/);
  expect(result.responses).toEqual(replies);
}

test('discovery and reads preserve meter evidence, repair comparison and inert sensor text', async () => {
  await exchange([
    [{ name: anomalies.name, args: {} }, [repaired]],
    [anomalies, [repaired]], [effect, repaired], [sensors, [pending]],
  ]);
}, TEST_TIMEOUT_MS);

test('restricted history leaves the summary and verdict intact without reconstructing values', async () => {
  await exchange([
    [anomalies, [summary]],
    [effect, { ...summary, workorderGuid, before: null, after: null }],
  ]);
}, TEST_TIMEOUT_MS);

test('no decrease and insufficient evidence remain distinct from a missing order', async () => {
  await exchange([
    [effect, { ...summary, workorderGuid, effect: 'uncertain' }],
    [effect, { ...repaired, after: 130, effect: 'no' }],
    [effect, null],
  ]);
}, TEST_TIMEOUT_MS);

test('the same meter and order in another tenant return no matching evidence', async () => {
  await exchange([[anomalies, []], [effect, null], [sensors, []]], otherTenant);
}, TEST_TIMEOUT_MS);

test('an empty catalog stays empty and direct calls surface backend denials', async () => {
  await exchange(tools.map(tool => [tool, { error: -32003, message: 'Forbidden' }]), otherTenant, []);
}, TEST_TIMEOUT_MS);

test('without WorkOrder.View the anomaly omits the link and the effect call is denied', async () => {
  await exchange([
    [anomalies, [summary]], [effect, { error: -32003, message: 'Forbidden' }],
  ]);
}, TEST_TIMEOUT_MS);

const call = (name, args, reply) => callMcpTool(base, 'fixture', name, args, reply, args);
describeJsonRpcCompliance(call, tools);
describe401Unauthorized(base, tools);
describe503ServiceUnavailable(base, tools);
