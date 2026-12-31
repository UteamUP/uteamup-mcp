'use strict';

const nock = require('nock');
const { callMcpTool } = require('./helpers/mcp-test-helpers');

describe('Tool checkout availability', () => {
  beforeAll(() => nock.disableNetConnect());
  afterAll(() => nock.enableNetConnect());
  afterEach(() => nock.cleanAll());

  test('preserves the refusal and never starts another checkout automatically', async () => {
    const args = { toolId: 7, userId: 'test-operator' };
    const refusal = {
      isError: true,
      content: [{ type: 'text', text: 'tool_checkout_unavailable: No loan was recorded.' }],
    };
    const response = await callMcpTool('https://api.test.com', 'external', 'UteamupToolCheckout', args,
      { status: 200, body: { jsonrpc: '2.0', id: 1, result: refusal } }, args);
    expect(response.body.result).toEqual(refusal);
    expect(nock.isDone()).toBe(true);
  });
});
