'use strict';

const nock = require('nock');
const { callMcpTool, successReply, errorReply } = require('./helpers/mcp-test-helpers');
const { describeJsonRpcCompliance, describe401Unauthorized, describe503ServiceUnavailable } = require('./helpers/mcp-error-tests');

describe('IoT device alert type MCP tools', () => {
  const baseUrl = 'https://api.test.com';
  const deviceGuid = 'dddddddd-0000-4000-8000-000000000001';
  const ignore = 'uteamup_io_t_device_alert_type_ignore';
  const resume = 'uteamup_io_t_device_alert_type_resume';
  const args = { deviceGuid, alertType: 'deviceOffline' };
  const call = (tool, input, reply) => callMcpTool(baseUrl, 'test-token', tool, input, reply, input);

  beforeEach(() => nock.cleanAll());
  afterEach(() => nock.cleanAll());

  it.each([
    [ignore, ['deviceOffline', 'lowBattery'], 1],
    [resume, ['lowBattery'], 0],
  ])('forwards the selected alert type to %s', async (tool, ignoredAlertTypes, closedAlertCount) => {
    const state = { deviceGuid, ignoredAlertTypes, closedAlertCount, openAlertCount: 2 };
    const response = await call(tool, args, successReply(state));

    expect(response.status).toBe(200);
    expect(JSON.parse(response.body.result.content[0].text)).toEqual(state);
  });

  it('preserves a permission refusal', async () => {
    const response = await call(ignore, args, errorReply(-32000, 'Permission denied: IOT.Update required'));

    expect(response.body.error.message).toContain('IOT.Update');
  });

  const tools = [{ name: ignore, args }, { name: resume, args }];
  describeJsonRpcCompliance(call, tools);
  describe401Unauthorized(baseUrl, tools);
  describe503ServiceUnavailable(baseUrl, tools);
});
