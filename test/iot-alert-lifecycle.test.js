'use strict';

const { spawnSync } = require('node:child_process');
const nock = require('nock');
const { callMcpTool, successReply, errorReply } = require('./helpers/mcp-test-helpers');
const { describeJsonRpcCompliance, describe401Unauthorized, describe503ServiceUnavailable } = require('./helpers/mcp-error-tests');

describe('IoT alert lifecycle MCP tools', () => {
  const baseUrl = 'https://api.uteamup.com';
  const alertGuid = 'aaaaaaaa-0000-4000-8000-000000000001';
  const deviceGuid = 'dddddddd-0000-4000-8000-000000000001';
  const workorderGuid = 'cccccccc-0000-4000-8000-000000000001';
  const list = 'uteamup_io_t_alerts_list';
  const get = 'uteamup_io_t_alert_get';
  const convert = 'uteamup_io_t_alert_convert_to_workorder';
  const readOrder = 'uteamup_io_t_alert_workorder_get';
  const complete = 'uteamup_workorder_complete';
  const acknowledge = 'uteamup_io_t_alert_acknowledge';
  const unacknowledge = 'uteamup_io_t_alert_unacknowledge';
  const resolve = 'uteamup_io_t_alert_resolve';
  const bulkResolve = 'uteamup_io_t_alert_bulk_resolve';

  const call = (tool, input, reply) => callMcpTool(baseUrl, 'test-token', tool, input, reply, input);

  beforeAll(() => nock.disableNetConnect());
  afterAll(() => nock.enableNetConnect());
  beforeEach(() => nock.cleanAll());
  afterEach(() => nock.cleanAll());

  // One in-flight request keeps the caller's explicit refetch after completion.
  // The child sees only fixture credentials and the mock HTTPS backend.
  function throughProxy(steps) {
    const fixtures = steps.map(({ name, args, reply, status, method = 'tools/call' }, index) => {
      const id = index + 1;
      return {
        request: { jsonrpc: '2.0', id, method, ...(name && { params: { name, arguments: args } }) },
        response: { jsonrpc: '2.0', id, ...reply },
        status
      };
    });
    const child = spawnSync(process.execPath, [
      '--require', require.resolve('./helpers/stdio-backend'), require.resolve('../index.js')
    ], {
      env: {
        UTEAMUP_API_BASE_URL: baseUrl, UTEAMUP_API_KEY: 'a'.repeat(32), UTEAMUP_SECRET: 'b'.repeat(64),
        UTEAMUP_AUTO_BUG_ENABLED: 'false', UTEAMUP_MAX_IN_FLIGHT_REQUESTS: '1',
        UTEAMUP_LOG_LEVEL: 'ERROR', MCP_FIXTURES: JSON.stringify(fixtures)
      },
      input: fixtures.map(({ request }) => JSON.stringify(request) + '\n').join(''),
      encoding: 'utf8', timeout: 10000
    });
    expect(child.error).toBeUndefined();
    expect(child.status).toBe(0);
    expect(child.stderr).not.toMatch(/Unexpected HTTP request|Pending mocks/);
    expect(child.stdout.trim().split('\n').map(line => JSON.parse(line)))
      .toEqual(fixtures.map(({ response }) => response));
  }

  const success = (name, args, data) => ({ name, args, reply: { result: successReply(data).body.result } });
  const summary = { alertGuid, deviceGuid, status: 'open', isAcknowledged: false };
  const linked = { ...summary, workorderGuid, workorderStatus: 0 };
  const filters = { deviceGuid, severity: 'Warning', status: 'open', page: 2, pageSize: 1 };

  it('passes through the backend completion schema with optional alert resolution', () => {
    const inputSchema = {
      type: 'object', required: ['workorderGuid'],
      properties: {
        workorderGuid: { type: 'string', format: 'uuid' },
        resolveLinkedAlert: { type: 'boolean', default: false }
      }
    };
    throughProxy([{ method: 'tools/list', reply: { result: { tools: [{ name: complete, inputSchema }] } } }]);
  });

  it.each([
    ['with numeric status zero', linked],
    ['without WorkOrder.View fields', summary]
  ])('passes list and get summaries %s through stdio', (_label, item) => {
    throughProxy([
      success(list, filters, { items: [item], page: 2, pageSize: 1, totalItems: 2 }),
      success(get, { alertGuid }, item)
    ]);
  });

  it('keeps empty pages and missing alerts distinct', () => {
    throughProxy([
      success(list, {}, { items: [], page: 1, pageSize: 25, totalItems: 0 }),
      success(get, { alertGuid }, null)
    ]);
  });

  it('preserves a missing link, conversion, retry and read of the same order', () => {
    const order = { guid: workorderGuid, ticketId: 'WO-42', name: 'Inspect pump' };
    throughProxy([
      success(readOrder, { alertGuid }, null),
      success(convert, { alertGuid }, order),
      success(convert, { alertGuid }, order),
      success(readOrder, { alertGuid }, order),
      success(get, { alertGuid }, linked)
    ]);
  });

  it('preserves acknowledgement, recovery refusal and resolution after recovery', () => {
    const message = 'The sensor has not yet confirmed recovery. The alert remains open.';
    const args = { alertGuid, resolutionNotes: 'Checked sensor' };
    const acknowledged = { alertGuid, isAcknowledged: true };
    throughProxy([
      success(acknowledge, { alertGuid, note: 'Investigating' }, acknowledged),
      { name: resolve, args, reply: { result: { isError: true, content: [{ type: 'text', text: message }] } } },
      { name: resolve, args, status: 409, reply: { error: { code: -32000, message } } },
      success(get, { alertGuid }, { ...linked, ...acknowledged, status: 'acknowledged' }),
      success(resolve, args, { ...acknowledged, resolvedAt: '2026-12-29T12:00:00Z' })
    ]);
  });

  it.each([
    ['omitted', {}, 'open'],
    ['false', { resolveLinkedAlert: false }, 'open'],
    ['true pending recovery', { resolveLinkedAlert: true }, 'open'],
    ['true after recovery', { resolveLinkedAlert: true }, 'resolved']
  ])('forwards completion with resolveLinkedAlert %s and preserves the separate alert read',
    (_label, options, status) => {
      throughProxy([
        success(complete, { workorderGuid, ...options }, { workorderGuid, status: 'Completed' }),
        success(get, { alertGuid }, { ...linked, workorderStatus: 4, status })
      ]);
    });

  it('passes permission errors through without retrying with weaker arguments', () => {
    throughProxy([
      { name: readOrder, args: { alertGuid }, reply: { error: { code: -32000, message: 'WorkOrder.View required' } } },
      { name: complete, args: { workorderGuid, resolveLinkedAlert: true },
        reply: { error: { code: -32000, message: 'IOT.Update required' } } }
    ]);
  });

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
    { name: list, args: filters },
    { name: get, args: { alertGuid } },
    { name: convert, args: { alertGuid } },
    { name: readOrder, args: { alertGuid } },
    { name: complete, args: { workorderGuid, resolveLinkedAlert: true } },
    { name: acknowledge, args: { alertGuid, reasonCode: 'Investigating', note: 'Checking' } },
    { name: unacknowledge, args: { alertGuid } },
    { name: resolve, args: { alertGuid, reasonCode: 'Fixed', note: 'Done' } },
    { name: bulkResolve, args: { alertGuids: [alertGuid], reasonCode: 'Fixed', note: 'Bulk' } },
  ];
  describeJsonRpcCompliance(call, tools);
  describe401Unauthorized(baseUrl, tools);
  describe503ServiceUnavailable(baseUrl, tools);
});
