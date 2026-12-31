'use strict';

const nock = require('nock');
const { clock, clocks, affected, byPart } = require('./helpers/incident-reads');
const { callMcpTool, successReply, errorReply } = require('./helpers/mcp-test-helpers');
const {
  describeJsonRpcCompliance,
  describe401Unauthorized,
  describe503ServiceUnavailable,
} = require('./helpers/mcp-error-tests');

const base = 'https://api.uteamup.com';
const tools = [clock, clocks, affected];
const call = (name, args, reply) => callMcpTool(base, 'fixture', name, args, reply, args);
const ownerGuid = '33333333-3333-4333-8333-333333333333';
const incident = {
  ...clock.args, title: 'Review equipment outage', kind: 'severeIncident', ownerGuid,
  awareAtUtc: '2026-12-01T10:00:00Z', asOfUtc: '2026-12-02T10:01:00Z',
  deadlines: [
    { stage: 'earlyWarning', dueAtUtc: '2026-12-02T10:00:00Z', remainingSeconds: -60, draft: 'Review' },
    { stage: 'notification', dueAtUtc: '2026-12-04T10:00:00Z', remainingSeconds: 172740, draft: 'Review' },
    { stage: 'finalReport', dueAtUtc: null, remainingSeconds: null, draft: 'For human review' },
  ],
  history: [],
};

beforeAll(() => nock.disableNetConnect());
afterEach(() => nock.cleanAll());
afterAll(() => nock.enableNetConnect());

test.each([
  [clock, incident], [clock, null], [clocks, [incident]], [clocks, []],
  [affected, { items: [], hasMore: false }],
])('%j preserves the backend result (case %#)', async ({ name, args }, payload) => {
  const response = await call(name, args, successReply(payload));
  expect(JSON.parse(response.body.result.content[0].text)).toEqual(payload);
});

test('the correction event and server-calculated final deadline survive the clock read', async () => {
  const occurredAtUtc = incident.asOfUtc;
  const payload = {
    ...incident, kind: 'exploitedVulnerability',
    history: [{ stage: 'correctionAvailable', occurredAtUtc, actorGuid: ownerGuid }],
    deadlines: [
      ...incident.deadlines.slice(0, 2),
      { stage: 'finalReport', dueAtUtc: '2026-12-16T10:01:00Z', remainingSeconds: 1209600, draft: 'Review' },
    ],
  };
  const reply = successReply(payload);
  expect((await call(clock.name, clock.args, reply)).body).toEqual(reply.body);
});

test.each([byPart, affected.args])('candidate machines and linked work for %j', async args => {
  const item = {
    assetGuid: '44444444-4444-4444-8444-444444444444', assetName: 'Pump', serialNumber: '0007',
    ...byPart, partName: 'Controller', workorderGuids: ['55555555-5555-4555-8555-555555555555'],
  };
  const reply = successReply({ items: [item], hasMore: true });
  expect((await call(affected.name, args, reply)).body).toEqual(reply.body);
});

test.each([{}, { ...byPart, cveId: affected.args.cveId }])('surfaces rejection of ambiguous selectors %j', async args => {
  const reply = errorReply(-32602, 'Supply exactly one selector');
  expect((await call(affected.name, args, reply)).body).toEqual(reply.body);
});

test.each(tools)('$name preserves denial without adding caller identity or returning data', async ({ name, args }) => {
  for (const key of ['tenantId', 'tenantGuid', 'userId', 'userGuid', 'ownerGuid']) expect(args).not.toHaveProperty(key);
  const denied = errorReply(-32603, 'Permission denied');
  expect((await call(name, args, denied)).body).toEqual(denied.body);
});

describeJsonRpcCompliance(call, tools);
describe401Unauthorized(base, tools);
describe503ServiceUnavailable(base, tools);
