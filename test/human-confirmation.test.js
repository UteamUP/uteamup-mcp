'use strict';

const { randomUUID } = require('node:crypto');
const { runProxy, TEST_TIMEOUT_MS } = require('./helpers/stdio-proxy');
const { successReply } = require('./helpers/mcp-test-helpers');

const baseUrl = 'https://api.uteamup.com';
const requestGuid = randomUUID();
const decision = { idempotencyKey: randomUUID(), expectedUpdatedAt: '2026-12-30T10:00:00Z' };

function call(id, name, args) {
  return { jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } };
}

// One token and one directory read for the entire exchange. Match the complete
// request so that inserting optional settings, caller identity or consent fails.
async function exchange(steps) {
  const result = await runProxy({
    baseUrl, sequential: true, requests: steps.map(step => step.request),
    env: { UTEAMUP_MCP_PATH: '/mcp', UTEAMUP_AUTO_BUG_ENABLED: 'false' },
    backend: [
      'oauth(BASE, "fixture");',
      'directory(' + JSON.stringify({ tenantGuid: randomUUID(), isDedicatedApiEnabled: false }) + ');',
      ...steps.map(({ request, status = 200, body }) =>
        'nock(BASE, { badheaders: ["x-credential-step-up"] }).matchHeader("authorization", "Bearer fixture")' +
        '.post("/mcp", ' + JSON.stringify(request) + ').reply(' + status + ', ' + JSON.stringify(body) + ');')
    ].join('\n')
  });
  expect(result.status).toBe(0);
  expect(result.pending).toEqual([]);
  expect(result.stderr).not.toContain('fixture-grant');
  return result.responses;
}

test('a step-up refusal stops the call without a token refresh, replay or grant header', async () => {
  const role = call(1, 'uteamup_role_update', { id: randomUUID(), model: { description: 'Review' } });
  role.params._meta = { 'X-Credential-Step-Up': 'fixture-grant' };
  const owner = call(2, 'uteamup_tenant_transfer_ownership', { newOwnerUserGuid: randomUUID() });
  const code = 'STEP_UP_REQUIRED';
  const wrapped = {
    jsonrpc: '2.0', id: 3,
    error: { code: -32001, message: 'Verify on the web', data: { code, purpose: 'tenant-member-admin' } }
  };
  const billing = successReply({ currency: 'ISK' }, 4).body;
  const responses = await exchange([
    { request: role, status: 401, body: { code, purpose: 'tenant-admin', grant: 'fixture-grant' } },
    // TenantController can omit the purpose. Never infer it from the tool name.
    { request: owner, status: 401, body: { code, error: 'Verify before changing the tenant owner.' } },
    { request: call(3, 'uteamup_tenant_member_access_set', { userGuid: randomUUID(), body: { accessAllowed: true } }),
      status: 401, body: wrapped },
    { request: call(4, 'uteamup_billing_context_get', {}), body: billing }
  ]);
  const message = 'Verify your existing credential in UteamUP before continuing.';
  expect(responses).toEqual([
    { jsonrpc: '2.0', id: 1, error: { code: -32000, message, data: { code, purpose: 'tenant-admin' } } },
    { jsonrpc: '2.0', id: 2, error: { code: -32000, message, data: { code } } },
    wrapped, billing
  ]);
}, TEST_TIMEOUT_MS);

test('preserves the device description, human links, evidence and omitted stock safeguards', async () => {
  const name = 'uteamup_io_t_command_request_approve';
  const description = 'Approve a high-risk IoT command as a different authorized actor after requester ' +
    'confirmation. Requires IOT.ApproveCommand. ' +
    'API keys and linked assistants may be sent to the web page /iot/commands to finish this.';
  const listing = { jsonrpc: '2.0', id: 1, result: { tools: [{ name, description,
    inputSchema: { type: 'object', required: ['requestGuid', 'request'] } }] } };
  const refusal = (id, text) => ({ jsonrpc: '2.0', id, result: { isError: true, content: [{ type: 'text', text }] } });
  const finish = 'permission_denied: Only a person signed in to UteamUP can do this. Finish it here: https://app.uteamup.com';
  const steps = [
    { request: { jsonrpc: '2.0', id: 1, method: 'tools/list' }, body: listing },
    { request: call(2, name, { requestGuid, request: decision }), body: refusal(2, finish + '/iot/commands') },
    { request: call(3, 'uteamup_io_t_command_request_get', { requestGuid }), body: successReply({
      requestGuid, stableDeliveryId: randomUUID(), approvals: [{ approvalGuid: randomUUID(), actorGuid: randomUUID() }],
      events: [{ eventGuid: randomUUID(), sequence: 1 }], outcomeEvidenceJson: '{"observed":true}'
    }, 3).body },
    { request: call(4, 'uteamup_tenant_transfer_ownership', { newOwnerUserGuid: randomUUID() }),
      body: refusal(4, finish + '/tenants/manage?tab=users or, in UteamUP Home, here: https://app.uteamup.com/home/members') },
    { request: call(5, 'uteamup_stock_update_settings', { expiryWarningDays: 14 }),
      body: successReply({ expiryWarningDays: 14, restrictUngrantedLocationAccess: true, approvalThresholdQuantity: 5 }, 5).body },
    { request: call(6, 'uteamup_stock_approve_transaction', { transactionGuid: randomUUID() }),
      body: refusal(6, 'approval_requires_person: A signed-in person must approve this. Open the link to finish. https://app.uteamup.com/stock/approvals') },
    { request: call(7, 'uteamup_stock_approve_purchase_order', { guid: requestGuid }),
      body: refusal(7, 'approval_requires_person: A signed-in person must approve this. Open the link to finish. https://app.uteamup.com/stock/purchase-orders/' + requestGuid) },
    { request: call(8, 'uteamup_tenant_client_security_policy_set', { body: { expectedPolicyVersion: 3 } }),
      body: refusal(8, finish + '/tenants/manage?tab=client-security') }
  ];
  expect(await exchange(steps)).toEqual(steps.map(step => step.body));
}, TEST_TIMEOUT_MS);

test('an ordinary 401 still refreshes once and checks the tenant before retrying', async () => {
  const request = call(9, 'uteamup_billing_context_get', {});
  const reply = successReply({ currency: 'ISK' }, request.id).body;
  const route = 'directory(' + JSON.stringify({ tenantGuid: randomUUID(), isDedicatedApiEnabled: false }) + ');';
  const result = await runProxy({
    baseUrl, requests: [request],
    env: { UTEAMUP_MCP_PATH: '/mcp', UTEAMUP_AUTO_BUG_ENABLED: 'false' },
    backend: [
      'oauth(BASE, "first");', route,
      'nock(BASE).matchHeader("authorization", "Bearer first").post("/mcp", ' + JSON.stringify(request) + ').reply(401, "");',
      'oauth(BASE, "second");', route,
      'nock(BASE).matchHeader("authorization", "Bearer second").post("/mcp", ' + JSON.stringify(request) + ').reply(200, ' + JSON.stringify(reply) + ');'
    ].join('\n')
  });
  expect(result.status).toBe(0);
  expect(result.pending).toEqual([]);
  expect(result.responses).toEqual([reply]);
}, TEST_TIMEOUT_MS);
