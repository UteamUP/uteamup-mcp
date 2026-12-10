'use strict';

const nock = require('nock');
const { callMcpTool: proxyCall } = require('./helpers/mcp-test-helpers');
const {
  describeJsonRpcCompliance,
  describe401Unauthorized,
  describe503ServiceUnavailable
} = require('./helpers/mcp-error-tests');

describe('Project tender tools', () => {
  const BASE_URL = 'https://api.test.com';
  const ACCESS_TOKEN = 'test_access_token_labour_project_tenders';
  const PROJECT = '9a2c4f1e-3b5d-4e6f-8a7b-1c2d3e4f5a6b';
  const call = (name, args, reply) => proxyCall(BASE_URL, ACCESS_TOKEN, name, args, reply);
  const tenders = { name: 'UteamupLabourProjectTenders', args: { projectGuid: PROJECT } };
  const states = { name: 'UteamupLabourProjectTenderStates', args: {} };
  const reply = payload => ({
    status: 200,
    body: { jsonrpc: '2.0', result: { content: [{ type: 'text', text: JSON.stringify(payload) }] }, id: 1 }
  });

  beforeEach(() => nock.cleanAll());
  afterEach(() => nock.cleanAll());

  test('returns tenders with offers, award and the shared 3D area', async () => {
    const response = await call(tenders.name, tenders.args, reply([{
      guid: '276ea5d8-654f-4cde-9ea9-cef72deb820a', title: 'Lay parquet', status: 'open', visibility: 'public',
      budgetMinimum: 400000, budgetMaximum: 600000, currencyCode: 'ISK',
      areaLocationFloorGuid: 'f8a9a1a4-5c0f-4b3e-9a55-5a9a1ce1b1aa', areaName: 'Living room',
      applications: [{ guid: '1c5630df-71ad-485a-828d-7ec5b95c9d9e', contractorName: 'Gólfmeistarar', status: 'accepted', isAwarded: true }],
      recipients: []
    }]));

    const [tender] = JSON.parse(response.body.result.content[0].text);
    expect(tender.areaName).toBe('Living room');
    expect(tender.applications[0].isAwarded).toBe(true);
  });

  test('returns only projects that are out to tender or have a contractor', async () => {
    const response = await call(states.name, states.args, reply([
      { projectGuid: PROJECT, openTenders: 1, offers: 3, contractorsHired: 0 }
    ]));

    const body = JSON.parse(response.body.result.content[0].text);
    expect(body).toEqual([{ projectGuid: PROJECT, openTenders: 1, offers: 3, contractorsHired: 0 }]);
  });

  test('passes a hidden-project refusal through unchanged', async () => {
    const response = await call(tenders.name, tenders.args, {
      status: 200,
      body: { jsonrpc: '2.0', error: { code: -32602, message: 'The selected project record is unavailable.' }, id: 1 }
    });

    expect(response.body.error.message).toBe('The selected project record is unavailable.');
    expect(response.body.result).toBeUndefined();
  });

  describeJsonRpcCompliance(call, [tenders, states]);
  describe401Unauthorized(BASE_URL, [tenders, states]);
  describe503ServiceUnavailable(BASE_URL, [tenders, states]);
});
