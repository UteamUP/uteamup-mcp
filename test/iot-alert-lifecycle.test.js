'use strict';

const nock = require('nock');
const { callMcpTool, successReply, errorReply } = require('./helpers/mcp-test-helpers');
const { describeJsonRpcCompliance, describe401Unauthorized, describe503ServiceUnavailable } = require('./helpers/mcp-error-tests');

describe('IoT alert lifecycle MCP tools', () => {
  const baseUrl = 'https://api.test.com';
  const alertGuid = 'aaaaaaaa-0000-4000-8000-000000000001';
  const deviceGuid = 'dddddddd-0000-4000-8000-000000000001';
  const acknowledge = 'uteamup_io_t_alert_acknowledge';
  const unacknowledge = 'uteamup_io_t_alert_unacknowledge';
  const resolve = 'uteamup_io_t_alert_resolve';
  const bulkResolve = 'uteamup_io_t_alert_bulk_resolve';

  const call = (tool, input, reply) => callMcpTool(baseUrl, 'test-token', tool, input, reply, input);

  beforeEach(() => nock.cleanAll());
  afterEach(() => nock.cleanAll());

  it('forwards acknowledge arguments and returns updated alert state', async () => {
    const args = { alertGuid, reasonCode: 'Investigating', note: 'Checking sensor' };
    const state = { alertGuid, status: 'Acknowledged', reasonCode: 'Investigating' };
    const response = await call(acknowledge, args, successReply(state));

    expect(response.status).toBe(200);
    expect(JSON.parse(response.body.result.content[0].text)).toEqual(state);
  });

  it('forwards unacknowledge alertGuid and returns updated alert state', async () => {
    const args = { alertGuid };
    const state = { alertGuid, status: 'Open' };
    const response = await call(unacknowledge, args, successReply(state));

    expect(response.status).toBe(200);
    expect(JSON.parse(response.body.result.content[0].text)).toEqual(state);
  });

  it('forwards resolve arguments and returns resolved alert state', async () => {
    const args = { alertGuid, reasonCode: 'Fixed', resolutionNotes: 'Replaced battery' };
    const state = { alertGuid, status: 'Resolved', reasonCode: 'Fixed' };
    const response = await call(resolve, args, successReply(state));

    expect(response.status).toBe(200);
    expect(JSON.parse(response.body.result.content[0].text)).toEqual(state);
  });

  it('forwards bulk-resolve alertGuids and filters unchanged', async () => {
    const args = {
      alertGuids: [alertGuid],
      deviceGuid,
      alertType: 'deviceOffline',
      severity: 'Warning',
      fromUtc: '2026-12-08T00:00:00Z',
      toUtc: '2026-12-09T00:00:00Z',
      unacknowledgedOnly: true,
      openOnly: true,
      reasonCode: 'Maintenance',
      note: 'Scheduled maintenance window',
    };
    const result = { resolvedCount: 1, alertGuids: [alertGuid] };
    const response = await call(bulkResolve, args, successReply(result));

    expect(response.status).toBe(200);
    expect(JSON.parse(response.body.result.content[0].text)).toEqual(result);
  });

  it('preserves a permission refusal', async () => {
    const response = await call(resolve, { alertGuid }, errorReply(-32000, 'Permission denied: IOT.Update required'));

    expect(response.body.error.message).toContain('IOT.Update');
  });

  const tools = [
    { name: acknowledge, args: { alertGuid, reasonCode: 'Investigating', note: 'Checking' } },
    { name: unacknowledge, args: { alertGuid } },
    { name: resolve, args: { alertGuid, reasonCode: 'Fixed', note: 'Done' } },
    { name: bulkResolve, args: { alertGuids: [alertGuid], reasonCode: 'Fixed', note: 'Bulk' } },
  ];
  describeJsonRpcCompliance(call, tools);
  describe401Unauthorized(baseUrl, tools);
  describe503ServiceUnavailable(baseUrl, tools);
});
