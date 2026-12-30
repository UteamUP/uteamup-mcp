'use strict';

const nock = require('nock');
const tools = require('./helpers/it-management-tools');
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
  const call = (name, args, reply) => callTool(BASE_URL, ACCESS_TOKEN, name, args, reply, args);
  const parse = (response) => JSON.parse(response.body.result.content[0].text);

  beforeEach(() => nock.cleanAll());
  afterEach(() => nock.cleanAll());

  test('dashboard carries connection health and severity counts without integer ids', async () => {
    const response = await call('uteamup_it_management_dashboard', {}, successReply({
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

  test('trend samples distinguish missing observations from a measured zero', async () => {
    const from = '2026-12-01T00:00:00Z';
    const to = '2026-12-03T00:00:00Z';
    const args = { from, to, interval: 'day', connectionGuid: ALERT_GUID };
    const points = [
      { bucketStartUtc: from, connectionsSampled: 0, serversOffline: null, networkBytes: null },
      { bucketStartUtc: '2026-12-02T00:00:00Z', connectionsSampled: 1, serversOffline: 0, networkBytes: 0 },
    ];
    for (const samples of [points, []]) {
      const response = await call('uteamup_it_management_dashboard_trends', args,
        successReply({ from, to, interval: 'day', connectionsExpected: 1, points: samples }));
      expect(parse(response).points).toEqual(samples);
    }
  });

  test('advisory assessment retains candidate status and incomplete coverage even with no matches', async () => {
    const match = {
      advisory: { advisoryGuid: ALERT_GUID, title: 'Review version' },
      status: 'candidate', matchBasis: 'resource-type', matchedResourceCount: 1,
      matchedResourceType: 'microsoft.compute/virtualmachines',
    };
    for (const candidates of [[match], []]) {
      const assessment = {
        candidates, resourcesAssessed: 2, isTruncated: false,
        unmappedResourceTypes: ['other/resource'], feeds: [{ sourceKey: 'nvd', isStale: true }],
      };
      const response = await call('uteamup_it_management_security_advisory_assessment', {}, successReply(assessment));
      expect(parse(response)).toEqual(assessment);
    }
  });

  test('alert list forwards GUID and paging filters verbatim and returns GUID-only rows', async () => {
    const args = { state: 'open', minimumSeverity: 'warning', assetGuid: ASSET_GUID, page: 2, pageSize: 25 };
    const response = await call('uteamup_it_management_alerts_list', args, successReply({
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
    const acknowledged = await call('uteamup_it_management_alert_acknowledge',
      { alertGuid: ALERT_GUID, reasonCode: 'expected', note: 'planned' },
      successReply({ alertGuid: ALERT_GUID, status: 'acknowledged' }));
    expect(parse(acknowledged).status).toBe('acknowledged');
    const resolved = await call('uteamup_it_management_alert_resolve',
      { alertGuid: ALERT_GUID, reasonCode: 'fixed' },
      successReply({ alertGuid: ALERT_GUID, status: 'resolvedByUser' }));
    expect(parse(resolved).status).toBe('resolvedByUser');
  });

  test('connections list is status-only: no secret, key or hash ever crosses the wire', async () => {
    const response = await call('uteamup_it_management_connections_list', {}, successReply([{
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
    const response = await call('uteamup_it_management_connections_quota', {}, successReply({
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
    const resources = await call('uteamup_it_management_resources_list', { unmappedOnly: true, page: 1, pageSize: 50 },
      successReply({ items: [{ resourceGuid: ASSET_GUID, name: 'vm-web-01', assetGuid: null }], totalItems: 1, page: 1, pageSize: 50, totalPages: 1, hasPrevious: false, hasNext: false }));
    expect(parse(resources).items[0].assetGuid).toBeNull();
    const rules = await call('uteamup_it_management_rules_list', {}, successReply([{ ruleGuid: ALERT_GUID, name: 'Heartbeat missing', isSimulationOnly: true }]));
    expect(parse(rules)[0].isSimulationOnly).toBe(true);
    const map = await call('uteamup_it_management_service_map_summary', { windowHours: 24 },
      successReply({ nodes: 12, edges: 8, discoveredEdges: 3, proposals: 2, truncated: false, topEdges: [] }));
    expect(parse(map).proposals).toBe(2);
    const flows = await call('uteamup_it_management_flows_summary', { sourceAssetGuid: ASSET_GUID, window: '7d' },
      successReply({ items: [], totalItems: 0, page: 1, pageSize: 50, totalPages: 0, hasPrevious: false, hasNext: false }));
    expect(parse(flows).items).toEqual([]);
  });

  test('one rule comes back GUID-keyed with whether its data arrives', async () => {
    const response = await call('uteamup_it_management_rule_get', { ruleGuid: RULE_GUID }, successReply({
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
    const response = await callTool(BASE_URL, ACCESS_TOKEN, 'uteamup_it_management_rule_data_status', args, successReply({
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
      ['uteamup_it_management_rule_create', { rule, confirmed: true }],
      ['uteamup_it_management_rule_update', { ruleGuid: RULE_GUID, rule, confirmed: true }],
      ['uteamup_it_management_rule_set_active', { ruleGuid: RULE_GUID, isActive: true, confirmed: true }],
    ]) {
      const response = await callTool(BASE_URL, ACCESS_TOKEN, name, args, saved, args);
      expect(parse(response).ruleGuid).toBe(RULE_GUID);
    }
  });

  test('a rule that can act is refused without the confirmation', async () => {
    const response = await call('uteamup_it_management_rule_set_active', { ruleGuid: RULE_GUID, isActive: true },
      errorReply(-32602, 'invalid_argument: Explicit confirmation is required.'));
    expect(response.body.error.message).toContain('confirmation is required');
  });

  test('rule simulate returns what would have happened and why not, without saving', async () => {
    const args = { rule: { name: 'Heartbeat missing', isSimulationOnly: false }, sampleAlertGuids: [ALERT_GUID] };
    const response = await callTool(BASE_URL, ACCESS_TOKEN, 'uteamup_it_management_rule_simulate', args, successReply({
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
    const response = await callTool(BASE_URL, ACCESS_TOKEN, 'uteamup_it_management_activity_log', args, successReply({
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
    const response = await call('uteamup_it_management_activity_log', {},
      successReply({ available: false, rows: [], truncated: false, durationMs: 0 }));
    const log = parse(response);
    expect(log.available).toBe(false);
    expect(log.rows).toEqual([]);
  });

  test('resource children come back GUID-keyed and each names the parent it hangs off', async () => {
    const VM_GUID = '44444444-4444-4444-8444-444444444444';
    const response = await call('uteamup_it_management_resource_children', { resourceGuid: VM_GUID }, successReply([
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
    const response = await call('uteamup_it_management_resource_proposals', {}, successReply([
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

  test('preserves backend JSON-RPC errors', async () => {
    const response = await call('uteamup_it_management_dashboard', {}, errorReply(-32603, 'Feature not enabled: IT Management Preview access is required.'));
    expect(response.body.error.message).toContain('IT Management');
  });

  test.each(tools)('$name preserves a backend permission error', async ({ name, args }) => {
    const denied = errorReply(-32603, 'Permission denied');
    const response = await call(name, args, denied);
    expect(response.body).toEqual(denied.body);
  });

  describeJsonRpcCompliance(call, tools);
  describe401Unauthorized(BASE_URL, tools);
  describe503ServiceUnavailable(BASE_URL, tools);
});
