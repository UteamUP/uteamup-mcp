'use strict';

// Wire names from the MCP catalogue. The C# method and UPMate capability names differ.
const TARGET_GUID = '11111111-1111-4111-8111-111111111111';
const OTHER_GUID = '22222222-2222-4222-8222-222222222222';

module.exports = [
  { name: 'uteamup_it_management_dashboard_trends', args: { interval: 'day', connectionGuid: OTHER_GUID } },
  { name: 'uteamup_it_management_security_advisory_assessment', args: {} },
  { name: 'uteamup_it_management_dashboard', args: {} },
  { name: 'uteamup_it_management_alerts_list', args: { state: 'open', pageSize: 10 } },
  { name: 'uteamup_it_management_alert_get', args: { alertGuid: TARGET_GUID } },
  { name: 'uteamup_it_management_alert_acknowledge', args: { alertGuid: TARGET_GUID, reasonCode: 'expected' } },
  { name: 'uteamup_it_management_alert_resolve', args: { alertGuid: TARGET_GUID, reasonCode: 'fixed' } },
  { name: 'uteamup_it_management_rules_list', args: {} },
  { name: 'uteamup_it_management_rule_get', args: { ruleGuid: TARGET_GUID } },
  { name: 'uteamup_it_management_rule_data_status', args: { connectionGuid: OTHER_GUID } },
  { name: 'uteamup_it_management_rule_create', args: { rule: { name: 'Heartbeat missing' } } },
  { name: 'uteamup_it_management_rule_update', args: { ruleGuid: TARGET_GUID, rule: { name: 'Heartbeat missing' } } },
  { name: 'uteamup_it_management_rule_simulate', args: { rule: { name: 'Heartbeat missing' }, sampleAlertGuids: [OTHER_GUID] } },
  { name: 'uteamup_it_management_rule_set_active', args: { ruleGuid: TARGET_GUID, isActive: false } },
  { name: 'uteamup_it_management_connections_quota', args: {} },
  { name: 'uteamup_it_management_connections_list', args: {} },
  { name: 'uteamup_it_management_resources_list', args: { unmappedOnly: true, page: 1, pageSize: 25 } },
  { name: 'uteamup_it_management_resource_children', args: { resourceGuid: TARGET_GUID } },
  { name: 'uteamup_it_management_resource_proposals', args: {} },
  { name: 'uteamup_it_management_service_map_summary', args: { windowHours: 24 } },
  { name: 'uteamup_it_management_flows_summary', args: { sourceAssetGuid: TARGET_GUID, window: '24h' } },
  { name: 'uteamup_it_management_activity_log', args: { failedOnly: true, subscriptionId: OTHER_GUID, limit: 50 } },
];
