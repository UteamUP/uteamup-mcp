'use strict';

const nock = require('nock');
const { callMcpTool, successReply, errorReply } = require('./helpers/mcp-test-helpers');
const { describeJsonRpcCompliance, describe401Unauthorized, describe503ServiceUnavailable } = require('./helpers/mcp-error-tests');

describe('IoT offline timeout MCP tools', () => {
  const baseUrl = 'https://api.test.com';
  const deviceGuid = 'dddddddd-0000-4000-8000-000000000001';
  const siteGuid = 'eeeeeeee-0000-4000-8000-000000000001';
  const settings = 'uteamup_iot_offline_timeouts_get';
  const device = 'uteamup_iot_offline_timeout_device_get';
  const set = 'uteamup_iot_offline_timeout_set';
  const clear = 'uteamup_iot_offline_timeout_clear';
  const call = (tool, input, reply) => callMcpTool(baseUrl, 'test-token', tool, input, reply, input);

  beforeEach(() => nock.cleanAll());
  afterEach(() => nock.cleanAll());

  it.each([
    [settings, {}, { defaultMinutes: 15, pipelines: [], devices: [] }],
    [device, { deviceGuid }, { scope: 'device', scopeGuid: deviceGuid, minutes: null, effectiveMinutes: 15, source: 'default' }],
    [set, { scope: 'pipeline', scopeGuid: siteGuid, minutes: 45 }, { scope: 'pipeline', scopeGuid: siteGuid, minutes: 45, effectiveMinutes: 45, source: 'pipeline' }],
    [clear, { scope: 'device', scopeGuid: deviceGuid }, { scope: 'device', scopeGuid: deviceGuid, minutes: null, effectiveMinutes: 45, source: 'pipeline' }],
  ])('forwards the arguments and result of %s', async (tool, args, result) => {
    const response = await call(tool, args, successReply(result));

    expect(response.status).toBe(200);
    expect(JSON.parse(response.body.result.content[0].text)).toEqual(result);
  });

  it('preserves a permission refusal', async () => {
    const response = await call(set, { scope: 'tenant', minutes: 30 }, errorReply(-32000, 'Permission denied: IOT.Configure required'));

    expect(response.body.error.message).toContain('IOT.Configure');
  });

  const tools = [
    { name: settings, args: {} },
    { name: device, args: { deviceGuid } },
    { name: set, args: { scope: 'device', scopeGuid: deviceGuid, minutes: 30 } },
    { name: clear, args: { scope: 'device', scopeGuid: deviceGuid } },
  ];
  describeJsonRpcCompliance(call, tools);
  describe401Unauthorized(baseUrl, tools);
  describe503ServiceUnavailable(baseUrl, tools);
});
