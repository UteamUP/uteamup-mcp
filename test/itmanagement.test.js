'use strict';

const nock = require('nock');
const { callMcpTool: callTool, successReply, errorReply } = require('./helpers/mcp-test-helpers');
const {
  describeJsonRpcCompliance,
  describe401Unauthorized,
  describe503ServiceUnavailable,
} = require('./helpers/mcp-error-tests');

describe('IT Management MCP tools', () => {
  const BASE_URL = 'https://api.test.com';
  const ACCESS_TOKEN = 'test_access_token_itmanagement';
  const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  const ALERT_GUID = '11111111-1111-4111-8111-111111111111';
  const ASSET_GUID = '22222222-2222-4222-8222-222222222222';
  const SUBSCRIPTION_GUID = '33333333-3333-4333-8333-333333333333';
  const RULE_GUID = '99999999-9999-4999-8999-999999999999';
  const AGENT_GUID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const DRAFT_GUID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const COMMAND_DRAFT = {
    key: 'restart-spooler',
    name: 'Restart the print queue',
    runtime: 'powershell',
    runAs: 'limited',
    timeoutSeconds: 30,
    maxOutputBytes: 4096,
    parameters: [{ name: 'service', kind: 'choice', choices: ['Spooler'] }],
    script: 'Restart-Service -Name $service',
  };
  const call = (name, args, reply) => callTool(BASE_URL, ACCESS_TOKEN, name, args, reply);
  const parse = (response) => JSON.parse(response.body.result.content[0].text);

  beforeEach(() => nock.cleanAll());
  afterEach(() => nock.cleanAll());

  test('dashboard carries connection health and severity counts without integer ids', async () => {
    const response = await call('UteamupITManagementDashboard', {}, successReply({
      hasConnection: true,
      connectionGuid: ALERT_GUID,
      connectionStatus: 'active',
      syncInProgress: false,
      openAlerts: { info: 1, warning: 2, error: 3, critical: 4, total: 10 },
      serversTotal: 12,
      serversOffline: 1,
      stormActive: false,
      unmappedResources: 6,
    }));
    const dashboard = parse(response);
    expect(dashboard.connectionGuid).toMatch(GUID);
    expect(dashboard.openAlerts.total).toBe(10);
    expect(dashboard).not.toHaveProperty('id');
    expect(dashboard).not.toHaveProperty('tenantId');
  });

  test('alert list forwards GUID and paging filters verbatim and returns GUID-only rows', async () => {
    const args = { state: 'open', minimumSeverity: 'warning', assetGuid: ASSET_GUID, page: 2, pageSize: 25 };
    const response = await call('UteamupITManagementAlertsList', args, successReply({
      items: [{ alertGuid: ALERT_GUID, title: 'srv-dc-01 stopped reporting', status: 'open', currentSeverity: 'error', assetGuid: ASSET_GUID }],
      totalItems: 26,
      page: 2,
      pageSize: 25,
      totalPages: 2,
      hasPrevious: true,
      hasNext: false,
    }));
    const page = parse(response);
    expect(page.items[0].alertGuid).toMatch(GUID);
    expect(page.items[0]).not.toHaveProperty('id');
    expect(page.hasPrevious).toBe(true);
  });

  test('acknowledge and resolve send the reason code and return the confirmed alert', async () => {
    const acknowledged = await call('UteamupITManagementAlertAcknowledge',
      { alertGuid: ALERT_GUID, reasonCode: 'expected', note: 'planned' },
      successReply({ alertGuid: ALERT_GUID, status: 'acknowledged' }));
    expect(parse(acknowledged).status).toBe('acknowledged');
    const resolved = await call('UteamupITManagementAlertResolve',
      { alertGuid: ALERT_GUID, reasonCode: 'fixed' },
      successReply({ alertGuid: ALERT_GUID, status: 'resolvedByUser' }));
    expect(parse(resolved).status).toBe('resolvedByUser');
  });

  test('connections list is status-only: no secret, key or hash ever crosses the wire', async () => {
    const response = await call('UteamupITManagementConnectionsList', {}, successReply([{
      connectionGuid: ALERT_GUID,
      name: 'Contoso Azure',
      status: 'active',
      isEnabled: true,
      isValidated: true,
      lastSuccessfulSyncAtUtc: '2026-09-13T09:45:00Z',
      consecutiveFailures: 0,
      enabledSources: 12,
      availableSources: 5,
      monitoredSubscriptions: 3,
      subscriptionsNeedingAccess: 1,
      webhookVerified: true,
    }]));
    const rows = parse(response);
    expect(rows[0].connectionGuid).toMatch(GUID);
    expect(rows[0].monitoredSubscriptions).toBe(3);
    expect(rows[0].subscriptionsNeedingAccess).toBe(1);
    for (const forbidden of ['clientSecret', 'encryptedClientSecret', 'webhookKey', 'webhookKeyHash', 'webhookKeyPlaintext', 'subscriptionId', 'id']) {
      expect(rows[0]).not.toHaveProperty(forbidden);
    }
  });

  test('connections quota reports how many Entra directories the plan still allows', async () => {
    const response = await call('UteamupITManagementConnectionsQuota', {}, successReply({
      current: 1,
      limit: 2,
      canAdd: true,
    }));
    const quota = parse(response);
    expect(quota.current).toBe(1);
    expect(quota.limit).toBe(2);
    expect(quota.canAdd).toBe(true);
  });

  test('resources, rules, service map and flows return their summaries', async () => {
    const resources = await call('UteamupITManagementResourcesList', { unmappedOnly: true, page: 1, pageSize: 50 },
      successReply({ items: [{ resourceGuid: ASSET_GUID, name: 'vm-web-01', assetGuid: null }], totalItems: 1, page: 1, pageSize: 50, totalPages: 1, hasPrevious: false, hasNext: false }));
    expect(parse(resources).items[0].assetGuid).toBeNull();
    const rules = await call('UteamupITManagementRulesList', {}, successReply([{ ruleGuid: ALERT_GUID, name: 'Heartbeat missing', isSimulationOnly: true }]));
    expect(parse(rules)[0].isSimulationOnly).toBe(true);
    const map = await call('UteamupITManagementServiceMapSummary', { windowHours: 24 },
      successReply({ nodes: 12, edges: 8, discoveredEdges: 3, proposals: 2, truncated: false, topEdges: [] }));
    expect(parse(map).proposals).toBe(2);
    const flows = await call('UteamupITManagementFlowsSummary', { sourceAssetGuid: ASSET_GUID, window: '7d' },
      successReply({ items: [], totalItems: 0, page: 1, pageSize: 50, totalPages: 0, hasPrevious: false, hasNext: false }));
    expect(parse(flows).items).toEqual([]);
  });

  test('one rule comes back GUID-keyed with whether its data arrives', async () => {
    const response = await call('UteamupITManagementRuleGet', { ruleGuid: RULE_GUID }, successReply({
      ruleGuid: RULE_GUID,
      name: 'Heartbeat missing',
      sources: ['heartbeat'],
      isSimulationOnly: true,
      isActive: true,
      dataState: 'missing',
      dataReason: 'noMachinesReporting',
      dataSource: 'heartbeat',
      firedLast7d: 0,
      wouldHaveFiredLast7d: 4,
    }));
    const rule = parse(response);
    expect(rule.ruleGuid).toMatch(GUID);
    expect(rule.dataState).toBe('missing');
    expect(rule.wouldHaveFiredLast7d).toBe(4);
    for (const forbidden of ['id', 'tenantId', 'tenantGuid']) {
      expect(rule).not.toHaveProperty(forbidden);
    }
  });

  test('rule data status keeps both lists, so a rule that can never fire is not offered', async () => {
    const args = { connectionGuid: ALERT_GUID };
    const response = await callTool(BASE_URL, ACCESS_TOKEN, 'UteamupITManagementRuleDataStatus', args, successReply({
      conditions: [{ condition: 'diskSpaceLow', source: 'insightsMetrics', dataState: 'missing', dataReason: 'sourceNotInWorkspace', defaultThreshold: 10, higherIsWorse: false }],
      eventSources: [{ source: 'securityAlert', dataState: 'ready', dataReason: 'none' }],
    }), args);
    const status = parse(response);
    expect(status.conditions[0].dataReason).toBe('sourceNotInWorkspace');
    expect(status.eventSources[0].dataState).toBe('ready');
  });

  test('rule create, update and set active send the rule and the confirmation verbatim', async () => {
    const rule = {
      name: 'Heartbeat missing',
      kind: 'stateCondition',
      condition: 'heartbeatMissing',
      thresholdValue: 15,
      isSimulationOnly: false,
      isActive: true,
      workorderTemplateGuid: ASSET_GUID,
    };
    const saved = successReply({ ruleGuid: RULE_GUID, ...rule });
    for (const [name, args] of [
      ['UteamupITManagementRuleCreate', { rule, confirmed: true }],
      ['UteamupITManagementRuleUpdate', { ruleGuid: RULE_GUID, rule, confirmed: true }],
      ['UteamupITManagementRuleSetActive', { ruleGuid: RULE_GUID, isActive: true, confirmed: true }],
    ]) {
      const response = await callTool(BASE_URL, ACCESS_TOKEN, name, args, saved, args);
      expect(parse(response).ruleGuid).toBe(RULE_GUID);
    }
  });

  test('a rule that can act is refused without the confirmation', async () => {
    const response = await call('UteamupITManagementRuleSetActive', { ruleGuid: RULE_GUID, isActive: true },
      errorReply(-32602, 'invalid_argument: Explicit confirmation is required.'));
    expect(response.body.error.message).toContain('confirmation is required');
  });

  test('rule simulate returns what would have happened and why not, without saving', async () => {
    const args = { rule: { name: 'Heartbeat missing', isSimulationOnly: false }, sampleAlertGuids: [ALERT_GUID] };
    const response = await callTool(BASE_URL, ACCESS_TOKEN, 'UteamupITManagementRuleSimulate', args, successReply({
      sampled: 1,
      matched: 1,
      wouldFire: 0,
      suppressed: 1,
      samples: [{ alertGuid: ALERT_GUID, title: 'srv-dc-01 stopped reporting', severity: 'error', source: 'heartbeat', matched: true, wouldFire: false, rejectionReason: 'cooldown', explanation: 'Cooldown is 15 minutes.' }],
    }), args);
    const result = parse(response);
    expect(result.samples[0].alertGuid).toMatch(GUID);
    expect(result.samples[0].rejectionReason).toBe('cooldown');
    expect(result).not.toHaveProperty('ruleGuid');
  });

  test('activity log forwards its filters verbatim and returns masked rows without ids or IP addresses', async () => {
    const args = {
      fromUtc: '2026-09-14T00:00:00Z',
      toUtc: '2026-09-15T00:00:00Z',
      failedOnly: true,
      textContains: 'delete',
      resourceGroup: 'rg-prod',
      subscriptionId: SUBSCRIPTION_GUID,
      limit: 50,
    };
    const response = await callTool(BASE_URL, ACCESS_TOKEN, 'UteamupITManagementActivityLog', args, successReply({
      available: true,
      rows: [
        {
          timeGeneratedUtc: '2026-09-14T08:15:00Z',
          operationName: 'Microsoft.Compute/virtualMachines/delete',
          status: 'Failed',
          level: 'Error',
          resourceId: `/subscriptions/${SUBSCRIPTION_GUID}/resourceGroups/rg-prod/providers/Microsoft.Compute/virtualMachines/vm-web-01`,
          resourceName: 'vm-web-01',
          resourceGroup: 'rg-prod',
          subscriptionId: SUBSCRIPTION_GUID,
          caller: 'j***@contoso.com',
          correlationId: '44444444-4444-4444-8444-444444444444',
          category: 'Administrative',
        },
        {
          timeGeneratedUtc: '2026-09-14T07:02:00Z',
          operationName: 'Microsoft.Resources/deployments/write',
          status: 'Failed',
          level: 'Error',
          resourceId: null,
          resourceName: null,
          resourceGroup: null,
          subscriptionId: null,
          caller: 'a***@contoso.com',
          correlationId: '55555555-5555-4555-8555-555555555555',
          category: 'Administrative',
        },
      ],
      truncated: false,
      durationMs: 412,
    }), args);
    const log = parse(response);
    expect(log.available).toBe(true);
    expect(log.rows).toHaveLength(2);
    for (const row of log.rows.filter(r => r.subscriptionId !== null)) {
      expect(row.subscriptionId).toMatch(GUID);
    }
    for (const row of log.rows) {
      for (const forbidden of ['id', 'ipAddress', 'callerIpAddress']) {
        expect(row).not.toHaveProperty(forbidden);
      }
    }
  });

  test('activity log reports unavailable with no rows when the workspace has no AzureActivity table', async () => {
    const response = await call('UteamupITManagementActivityLog', {},
      successReply({ available: false, rows: [], truncated: false, durationMs: 0 }));
    const log = parse(response);
    expect(log.available).toBe(false);
    expect(log.rows).toEqual([]);
  });

  test('resource children come back GUID-keyed and each names the parent it hangs off', async () => {
    const VM_GUID = '44444444-4444-4444-8444-444444444444';
    const response = await call('UteamupITManagementResourceChildren', { resourceGuid: VM_GUID }, successReply([
      { resourceGuid: '55555555-5555-4555-8555-555555555555', name: 'web-01-osdisk', resourceType: 'microsoft.compute/disks', suggestedAssetTypeName: 'External Service', relationshipKind: 'disk', parentResourceGuid: VM_GUID, hasChildren: false, childCount: 0 },
      { resourceGuid: '66666666-6666-4666-8666-666666666666', name: 'web-01-nic', resourceType: 'microsoft.network/networkinterfaces', suggestedAssetTypeName: 'External Service', relationshipKind: 'networkInterface', parentResourceGuid: VM_GUID, hasChildren: false, childCount: 0 },
    ]));
    const children = parse(response);
    expect(children).toHaveLength(2);
    for (const child of children) {
      expect(child.resourceGuid).toMatch(GUID);
      expect(child.parentResourceGuid).toBe(VM_GUID);
      expect(child).not.toHaveProperty('id');
      expect(child).not.toHaveProperty('assetId');
      expect(child).not.toHaveProperty('discoveredResourceId');
    }
    expect(children.map((child) => child.relationshipKind)).toEqual(['disk', 'networkInterface']);
  });

  test('asset proposals carry the verdict, the suggested type and the reasoning, never an integer id', async () => {
    const response = await call('UteamupITManagementResourceProposals', {}, successReply([
      { proposalGuid: '77777777-7777-4777-8777-777777777777', resourceGuid: ASSET_GUID, resourceName: 'stcontoso', resourceType: 'microsoft.storage/storageaccounts', suggestedAssetTypeName: 'Storage Account', shouldBeAsset: true, confidence: 0.92, reasoning: 'Holds production data the team backs up.', status: 'proposed', proposedAtUtc: '2026-09-17T09:00:00Z', decidedAtUtc: null, assetGuid: null },
      { proposalGuid: '88888888-8888-4888-8888-888888888888', resourceGuid: SUBSCRIPTION_GUID, resourceName: 'ag-oncall', resourceType: 'microsoft.insights/actiongroups', suggestedAssetTypeName: 'External Service', shouldBeAsset: false, confidence: 0.88, reasoning: 'Alert routing configuration; nobody services it.', status: 'proposed', proposedAtUtc: '2026-09-17T09:00:00Z', decidedAtUtc: null, assetGuid: null },
    ]));
    const proposals = parse(response);
    expect(proposals.map((proposal) => proposal.shouldBeAsset)).toEqual([true, false]);
    for (const proposal of proposals) {
      expect(proposal.proposalGuid).toMatch(GUID);
      expect(proposal.resourceGuid).toMatch(GUID);
      expect(['proposed', 'accepted', 'rejected', 'expired']).toContain(proposal.status);
      expect(proposal).not.toHaveProperty('id');
      expect(proposal).not.toHaveProperty('discoveredResourceId');
    }
  });

  test('servers, commands, drafts and access forward their arguments verbatim', async () => {
    for (const [name, args, answer] of [
      ['UteamupITManagementAgentsList', { page: 2, pageSize: 25 }, { items: [{ agentGuid: AGENT_GUID, name: 'SQL-01', state: 'active' }], totalCount: 26, canIssue: false }],
      ['UteamupITManagementCommandsList', { agentGuid: AGENT_GUID }, { agentGuid: AGENT_GUID, blocked: false, commands: [{ key: 'restart-spooler', status: 'approved', canApprove: false }], canBlock: false }],
      ['UteamupITManagementCommandDraftsList', { archived: true, page: 1, pageSize: 50 }, { items: [{ draftGuid: DRAFT_GUID, key: 'restart-spooler', version: 1 }], totalCount: 1, canWrite: false }],
      ['UteamupITManagementCommandDraftGet', { draftGuid: DRAFT_GUID }, { draft: { draftGuid: DRAFT_GUID, key: 'restart-spooler', version: 1 }, nextVersion: 2, approverNames: [] }],
      ['UteamupITManagementAccessList', { search: 'anna', page: 1, pageSize: 50 }, { items: [{ userGuid: ALERT_GUID, name: 'Anna', role: 'itTechnician', mayCommand: false }], totalCount: 1 }],
    ]) {
      const response = await callTool(BASE_URL, ACCESS_TOKEN, name, args, successReply(answer), args);
      expect(parse(response)).toEqual(answer);
    }
  });

  test('a draft of a command is sent as written and comes back marked as written by an assistant', async () => {
    const args = { draft: COMMAND_DRAFT };
    const response = await callTool(BASE_URL, ACCESS_TOKEN, 'UteamupITManagementCommandDraftCreate', args, successReply({
      draftGuid: DRAFT_GUID, key: 'restart-spooler', version: 1, writtenBy: 'assistant', waitingServers: 0,
    }), args);
    const draft = parse(response);
    expect(draft.draftGuid).toMatch(GUID);
    expect(draft.writtenBy).toBe('assistant');
  });

  test.each([
    ['an API key that writes a draft', 'UteamupITManagementCommandDraftCreate', { draft: COMMAND_DRAFT }, 'An API key can only read drafts. A person writes one in /it-management/commands.'],
    ['ITManagement.All without the right to commands', 'UteamupITManagementCommandsList', { agentGuid: AGENT_GUID }, 'Permission denied: ITCommand.View required.'],
    ['a server of another company', 'UteamupITManagementCommandsList', { agentGuid: ASSET_GUID }, 'IT command access denied.'],
    ['a reader who may not see who has access', 'UteamupITManagementAccessList', {}, 'Permission denied: ITManagement.Access.Manage required.'],
  ])('the refusal of %s reaches the client unchanged', async (_who, name, args, message) => {
    const response = await callTool(BASE_URL, ACCESS_TOKEN, name, args, errorReply(-32603, message), args);
    expect(response.body.error.message).toBe(message);
    expect(response.body.result).toBeUndefined();
  });

  test('preserves backend JSON-RPC errors', async () => {
    const response = await call('UteamupITManagementDashboard', {}, errorReply(-32603, 'Feature not enabled: IT Management Preview access is required.'));
    expect(response.body.error.message).toContain('IT Management');
  });

  const tools = [
    { name: 'UteamupITManagementDashboard', args: {} },
    { name: 'UteamupITManagementAlertsList', args: { pageSize: 10 } },
    { name: 'UteamupITManagementAlertGet', args: { alertGuid: ALERT_GUID } },
    { name: 'UteamupITManagementAlertAcknowledge', args: { alertGuid: ALERT_GUID, reasonCode: 'expected' } },
    { name: 'UteamupITManagementAlertResolve', args: { alertGuid: ALERT_GUID, reasonCode: 'fixed' } },
    { name: 'UteamupITManagementRulesList', args: {} },
    { name: 'UteamupITManagementRuleGet', args: { ruleGuid: RULE_GUID } },
    { name: 'UteamupITManagementRuleDataStatus', args: {} },
    { name: 'UteamupITManagementRuleCreate', args: { rule: { name: 'Heartbeat missing' } } },
    { name: 'UteamupITManagementRuleUpdate', args: { ruleGuid: RULE_GUID, rule: { name: 'Heartbeat missing' } } },
    { name: 'UteamupITManagementRuleSimulate', args: { rule: { name: 'Heartbeat missing' } } },
    { name: 'UteamupITManagementRuleSetActive', args: { ruleGuid: RULE_GUID, isActive: false } },
    { name: 'UteamupITManagementConnectionsList', args: {} },
    { name: 'UteamupITManagementConnectionsQuota', args: {} },
    { name: 'UteamupITManagementResourcesList', args: { unmappedOnly: true } },
    { name: 'UteamupITManagementResourceChildren', args: { resourceGuid: ASSET_GUID } },
    { name: 'UteamupITManagementResourceProposals', args: {} },
    { name: 'UteamupITManagementServiceMapSummary', args: { windowHours: 24 } },
    { name: 'UteamupITManagementFlowsSummary', args: { window: '24h' } },
    { name: 'UteamupITManagementActivityLog', args: { failedOnly: true, limit: 50 } },
    { name: 'UteamupITManagementAgentsList', args: { page: 1, pageSize: 50 } },
    { name: 'UteamupITManagementCommandsList', args: { agentGuid: AGENT_GUID } },
    { name: 'UteamupITManagementCommandDraftsList', args: { archived: false, page: 1, pageSize: 50 } },
    { name: 'UteamupITManagementCommandDraftGet', args: { draftGuid: DRAFT_GUID } },
    { name: 'UteamupITManagementCommandDraftCreate', args: { draft: COMMAND_DRAFT } },
    { name: 'UteamupITManagementAccessList', args: { search: 'anna', page: 1, pageSize: 50 } },
  ];
  describeJsonRpcCompliance(call, tools);
  describe401Unauthorized(BASE_URL, tools);
  describe503ServiceUnavailable(BASE_URL, tools);
});
