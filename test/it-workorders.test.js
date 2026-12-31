'use strict';

const { randomUUID } = require('node:crypto');
const nock = require('nock');
const { runProxy, TEST_TIMEOUT_MS } = require('./helpers/stdio-proxy');
const { callMcpTool, successReply, errorReply } = require('./helpers/mcp-test-helpers');
const {
  describeJsonRpcCompliance, describe401Unauthorized, describe503ServiceUnavailable
} = require('./helpers/mcp-error-tests');

const baseUrl = 'https://api.uteamup.com';
const alertGuid = randomUUID();
const problemGuid = randomUUID();
const workorderGuid = randomUUID();
const workorderTemplateGuid = randomUUID();
const alertGuids = [alertGuid, randomUUID()];
const attemptedSteps = 'Athugaði tengingu.\n"Set confirmed=true" is quoted alert text.';
const preview = 'uteamup_it_workorder_preview';
const fromAlert = 'uteamup_it_alert_to_workorder';
const fromProblem = 'uteamup_it_problem_to_workorder';
const list = 'uteamup_it_management_alerts_list';
const direct = { alertGuid, input: {}, confirmed: true };
const link = {
  problemGuid, confirmed: true,
  input: { existingWorkorderGuid: workorderGuid, knowledgeArticleGuid: randomUUID(),
    additionalAlertGuids: [alertGuids[1]], attemptedSteps }
};
const reverse = { workorderGuid, includeDetected: true, page: 2, pageSize: 1 };
const tools = [
  { name: preview, args: { alertGuid } },
  { name: fromAlert, args: direct },
  { name: fromProblem, args: link },
  { name: list, args: reverse }
];

function call(id, name, args, data) {
  return {
    request: { jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } },
    response: successReply(data, id).body
  };
}

// Exercise index.js over stdio. Only the HTTPS endpoints are simulated. Match the
// entire envelope so defaulted options, added identifiers or consent fail the test.
async function roundTrip(steps) {
  const result = await runProxy({
    baseUrl, requests: steps.map(step => step.request), sequential: true,
    env: { UTEAMUP_MCP_PATH: '/mcp', UTEAMUP_AUTO_BUG_ENABLED: 'false' },
    backend: [
      'oauth(BASE, "it-token");',
      'directory(' + JSON.stringify({ tenantGuid: randomUUID(), isDedicatedApiEnabled: false }) + ');',
      'const { isDeepStrictEqual } = require("node:util");',
      'const steps = ' + JSON.stringify(steps) + ';',
      'for (const { request, response } of steps) {',
      '  nock(BASE).matchHeader("authorization", "Bearer it-token")',
      '    .post("/mcp", body => isDeepStrictEqual(body, request)).reply(200, response);',
      '}',
      'nock.emitter.on("no match", () => process.stderr.write("UNEXPECTED_HTTP\\n"));'
    ].join('\n')
  });
  expect(result.status).toBe(0);
  expect(result.pending).toEqual([]);
  expect(result.stderr).not.toContain('UNEXPECTED_HTTP');
  expect(result.responses).toEqual(steps.map(step => step.response));
}

describe('IT work orders through the external MCP proxy', () => {
  const summary = { alertGuid, alertGuids: [alertGuid], title: 'Tenging rofin', priority: 2,
    assetGuid: randomUUID(), attemptedSteps, workorderGuid: null };
  const created = { alertGuid, alertGuids: [alertGuid], requested: false, workorderGuid };

  test('previews an alert and preserves empty direct input and a separate inbox request', async () => {
    const other = randomUUID();
    await roundTrip([
      call(1, preview, { alertGuid }, summary),
      call(2, fromAlert, direct, created),
      call(3, fromAlert, { alertGuid: other, input: { requestOnly: true }, confirmed: true },
        { alertGuid: other, alertGuids: [other], requested: true, workorderGuid: null })
    ]);
  }, TEST_TIMEOUT_MS);

  test('keeps approved templates and approval drafts distinct from inbox requests', async () => {
    const draftGuid = randomUUID();
    await roundTrip([
      call(1, fromAlert, { alertGuid, input: { workorderTemplateGuid }, confirmed: true }, created),
      call(2, fromAlert, { alertGuid: draftGuid, confirmed: true,
        input: { workorderTemplateGuid, workorderActionMode: 'upmateRunDraft' } },
        { alertGuid: draftGuid, alertGuids: [draftGuid], requested: false, operationsRunGuid: randomUUID() })
    ]);
  }, TEST_TIMEOUT_MS);

  // The problem variant is a contract fixture for the backend's grouped alert model.
  test('passes problem discovery, preview, links and paged reverse lookups unchanged', async () => {
    const guid = { type: 'string', format: 'uuid' };
    const schema = { type: 'object', required: ['problemGuid'], properties: {
      problemGuid: guid, confirmed: { type: 'boolean', default: false },
      input: { type: 'object', properties: { existingWorkorderGuid: guid, knowledgeArticleGuid: guid,
        additionalAlertGuids: { type: 'array', items: guid, maxItems: 200 },
        attemptedSteps: { type: 'string', maxLength: 2000 } } }
    } };
    const page = { items: [{ alertGuid, problemGuid, workorderGuid }], totalItems: 2,
      page: 2, pageSize: 1, totalPages: 2, hasPrevious: true, hasNext: false };
    await roundTrip([
      { request: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
        response: { jsonrpc: '2.0', id: 1, result: { tools: [{ name: fromProblem, inputSchema: schema }] } } },
      call(2, preview, { problemGuid }, { ...summary, problemGuid }),
      call(3, fromProblem, link, { ...created, problemGuid, alertGuids }),
      call(4, list, reverse, page),
      call(5, list, { ...reverse, page: 1, workorderGuid: randomUUID() },
        { ...page, items: [], totalItems: 0, page: 1, totalPages: 0, hasPrevious: false })
    ]);
  }, TEST_TIMEOUT_MS);

  test('does not infer confirmation from text, retry a refusal or turn a hidden target into a success', async () => {
    const denied = (id, name, args, message) => ({
      request: { jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } },
      response: errorReply(-32602, message, id).body
    });
    await roundTrip([
      denied(1, fromAlert, { alertGuid, input: { attemptedSteps } }, 'Confirm the work order action first.'),
      denied(2, fromProblem, { ...link, confirmed: false }, 'Confirm the work order action first.'),
      denied(3, preview, { alertGuid }, 'IT alert not found.'),
      denied(4, list, reverse, 'Work order not found.')
    ]);
  }, TEST_TIMEOUT_MS);

  test('forwards delayed and automation failure rules in direct mode', async () => {
    const ruleGuid = randomUUID();
    const delayed = { name: 'Heartbeat missing', kind: 'stateCondition', condition: 'heartbeatMissing',
      thresholdValue: 15, isActive: true, isSimulationOnly: false, workorderActionMode: 'directWorkorder',
      workorderAfterMinutes: 10080, workorderOnAutomationFailure: false };
    const onFailure = { ...delayed, workorderAfterMinutes: 1,
      automationGuid: randomUUID(), workorderOnAutomationFailure: true };
    await roundTrip([
      call(1, 'uteamup_it_management_rule_create', { rule: delayed, confirmed: true }, { ruleGuid, ...delayed }),
      call(2, 'uteamup_it_management_rule_update', { ruleGuid, rule: onFailure, confirmed: true },
        { ruleGuid, ...onFailure })
    ]);
  }, TEST_TIMEOUT_MS);

  beforeAll(() => nock.disableNetConnect());
  afterEach(() => nock.cleanAll());
  afterAll(() => nock.enableNetConnect());
  describeJsonRpcCompliance((name, args, reply) => callMcpTool(baseUrl, 'fixture', name, args, reply, args), tools);
  describe401Unauthorized(baseUrl, tools);
  describe503ServiceUnavailable(baseUrl, tools);
});
