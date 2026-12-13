/**
 * Phase 5 grid operations MCP tools: plant grid state with the KKS work-risk matrix, and multi-company grid
 * coordination spaces (shared line outages, generators' jobs, overlaps and move requests).
 *
 * Backend tool names:
 *   - uteamup_grid_state_get / _codes / _workorders / _element_set_out
 *   - uteamup_grid_coordination_space_list / _space_get / _outage_add / _job_add
 *   - uteamup_grid_coordination_request_send / _request_accept / _request_decline
 *
 * Generic-proxy pattern (nock-mocked backend; no real network calls).
 */

'use strict';

const { callMcpTool, successReply, errorReply } = require('./helpers/mcp-test-helpers');
const nock = require('nock');
const {
  describeJsonRpcCompliance,
  describe401Unauthorized,
  describe503ServiceUnavailable,
} = require('./helpers/mcp-error-tests');

describe('Grid operations Phase 5 MCP tools', () => {
  const BASE_URL = 'https://api.test.com';
  const ACCESS_TOKEN = 'test_access_token_grid_operations_phase5';
  const STATE_GET = 'uteamup_grid_state_get';
  const STATE_CODES = 'uteamup_grid_state_codes';
  const STATE_WORKORDERS = 'uteamup_grid_state_workorders';
  const ELEMENT_OUT = 'uteamup_grid_state_element_set_out';
  const SPACE_LIST = 'uteamup_grid_coordination_space_list';
  const SPACE_GET = 'uteamup_grid_coordination_space_get';
  const OUTAGE_ADD = 'uteamup_grid_coordination_outage_add';
  const JOB_ADD = 'uteamup_grid_coordination_job_add';
  const REQUEST_SEND = 'uteamup_grid_coordination_request_send';
  const REQUEST_ACCEPT = 'uteamup_grid_coordination_request_accept';
  const REQUEST_DECLINE = 'uteamup_grid_coordination_request_decline';

  const plantGuid = '55555555-0000-4000-8000-000000000001';
  const elementGuid = '55555555-0000-4000-8000-000000000002';
  const codeGuid = '55555555-0000-4000-8000-000000000003';
  const workorderGuid = '55555555-0000-4000-8000-000000000004';
  const spaceGuid = '55555555-0000-4000-8000-000000000005';
  const lineGuid = '55555555-0000-4000-8000-000000000006';
  const outageGuid = '55555555-0000-4000-8000-000000000007';
  const jobGuid = '55555555-0000-4000-8000-000000000008';
  const requestGuid = '55555555-0000-4000-8000-000000000009';

  beforeEach(() => nock.cleanAll());
  afterEach(() => nock.cleanAll());

  // Passing the args as expectedArgs makes nock match only when the proxy forwards them verbatim.
  const call = (tool, args, reply) => callMcpTool(BASE_URL, ACCESS_TOKEN, tool, args, reply, args);
  const parse = (response) => JSON.parse(response.body.result.content[0].text);

  describe(STATE_GET, () => {
    it('returns each plant mode with the out elements and their source', async () => {
      const data = parse(await call(STATE_GET, { date: '2026-06-10' }, successReply({
        date: '2026-06-10',
        plants: [{
          plantGuid, name: 'Folaldaháls', shortCode: 'FOL', mode: 'island',
          outElements: [{ elementGuid, name: 'Búrfellslína 1', shortCode: 'BU1', source: 'outage' }],
        }],
        elements: [{ elementGuid, name: 'Búrfellslína 1', shortCode: 'BU1', kind: 'line', voltageKv: 220, manualOut: false, isOut: true, outSource: 'outage', isArchived: false }],
      })));

      expect(data.plants[0].mode).toBe('island');
      expect(data.plants[0].outElements[0].source).toBe('outage');
      expect(data.elements[0]).not.toHaveProperty('id');
    });

    it('surfaces a company without power grid operations as permission denied', async () => {
      const response = await call(STATE_GET, {}, errorReply(-32000, 'permission_denied: Power grid operations are not available to this company.'));

      expect(response.body.error.message).toContain('Power grid operations');
    });
  });

  describe(STATE_CODES, () => {
    it('returns the code tree with class, inheritance and tone', async () => {
      const data = parse(await call(STATE_CODES, { plantGuid }, successReply({
        plantGuid, mode: 'weakened', isTruncated: false,
        nodes: [
          { codeGuid, displayCode: 'THR=000_0MAV', name: 'Lube oil', riskClass: 'plant', isOverride: false, tone: 'forbidden' },
          { codeGuid: elementGuid, parentCodeGuid: codeGuid, displayCode: 'XX01', name: 'Pump', riskClass: 'plant',
            inheritedFromCodeGuid: codeGuid, inheritedFromDisplayCode: 'THR=000_0MAV', isOverride: false, tone: 'forbidden' },
        ],
      })));

      expect(data.nodes[1].inheritedFromCodeGuid).toBe(codeGuid);
      expect(data.nodes[1].tone).toBe('forbidden');
    });

    it('surfaces another company plant as not_found', async () => {
      const response = await call(STATE_CODES, { plantGuid }, errorReply(-32000, 'not_found: Plant not found.'));

      expect(response.body.error.message).toMatch(/^not_found:/);
    });
  });

  describe(STATE_WORKORDERS, () => {
    it('returns open work orders with tone and reason', async () => {
      const data = parse(await call(STATE_WORKORDERS, { plantGuid }, successReply({
        items: [{ workorderGuid, number: 'WO-1', title: 'Oil change', status: 'inProgress', codeGuid, displayCode: '1MAV10',
          plantGuid, riskClass: 'unit', tone: 'plan', reason: 'Weakened: Unit → Plan' }],
      })));

      expect(data.items[0].reason).toBe('Weakened: Unit → Plan');
    });

    it('surfaces a missing WorkOrder.View as permission denied', async () => {
      const response = await call(STATE_WORKORDERS, {}, errorReply(-32000, 'permission_denied: Permission denied: WorkOrder.View required'));

      expect(response.body.error.message).toContain('WorkOrder.View');
    });
  });

  describe(ELEMENT_OUT, () => {
    it('sets an element out with a note', async () => {
      const data = parse(await call(ELEMENT_OUT, { elementGuid, isOut: true, note: 'Switched out' }, successReply({
        elementGuid, shortCode: 'BU1', manualOut: true, outNote: 'Switched out', isOut: true, outSource: 'manual',
      })));

      expect(data.outSource).toBe('manual');
    });
  });

  describe(SPACE_LIST, () => {
    it('returns spaces with role and status', async () => {
      const data = parse(await call(SPACE_LIST, {}, successReply([
        { spaceGuid, name: 'Suðurland', role: 'generator', status: 'invited', memberCount: 1, openRequestCount: 0 },
      ])));

      expect(data[0].status).toBe('invited');
    });
  });

  describe(SPACE_GET, () => {
    it('hides another company work order GUID and sensitivity', async () => {
      const data = parse(await call(SPACE_GET, { spaceGuid, date: '2026-06-10' }, successReply({
        space: { spaceGuid, name: 'Suðurland', planDays: 14, myRole: 'tso', canAdminister: true },
        members: [{ tenantName: 'Landsnet', role: 'tso', status: 'active', isMe: true }],
        lines: [{ lineGuid, name: 'BU1', voltageKv: 220, geoJson: { type: 'LineString', coordinates: [[-19.9, 64.1], [-20.5, 64]] }, isOutOnDate: true }],
        outages: [{ outageGuid, lineGuid, lineName: 'BU1', date: '2026-06-10', start: '08:00', end: '16:00', status: 'planned', isMine: true }],
        jobs: [{ jobGuid, plantShortCode: 'FOL', codeText: '1MAV10', title: 'Oil change', date: '2026-06-10', start: '09:00', end: '11:00',
          status: 'planned', ownerTenantName: 'Folaldaháls', isMine: false }],
        overlaps: [{ outageGuid, jobGuid, lineGuid, date: '2026-06-10', start: '09:00', end: '11:00', tone: 'forbidden', mode: 'island' }],
        requests: [],
        log: [],
      })));

      expect(data.jobs[0]).not.toHaveProperty('workorderGuid');
      expect(data.jobs[0]).not.toHaveProperty('sensitivity');
      expect(data.overlaps[0].tone).toBe('forbidden');
    });

    it('surfaces a space the company is not an active member of as not_found', async () => {
      const response = await call(SPACE_GET, { spaceGuid }, errorReply(-32000, 'not_found: Space not found.'));

      expect(response.body.error.message).toMatch(/^not_found:/);
    });
  });

  describe(OUTAGE_ADD, () => {
    it('plans an outage', async () => {
      const args = { spaceGuid, lineGuid, date: '2026-06-10', start: '08:00', end: '16:00', note: 'Insulator change' };
      const data = parse(await call(OUTAGE_ADD, args, successReply({ outageGuid, lineGuid, date: '2026-06-10', start: '08:00', end: '16:00', status: 'planned', isMine: true })));

      expect(data.outageGuid).toBe(outageGuid);
    });

    it('surfaces a generator planning an outage as permission denied', async () => {
      const response = await call(OUTAGE_ADD, { spaceGuid, lineGuid, date: '2026-06-10', start: '08:00', end: '16:00' },
        errorReply(-32000, 'permission_denied: Only a transmission operator plans line outages.'));

      expect(response.body.error.message).toContain('transmission operator');
    });
  });

  describe(JOB_ADD, () => {
    it('plans a job from an own code with its sensitivity', async () => {
      const args = { spaceGuid, title: 'Oil change', date: '2026-06-10', start: '09:00', end: '11:00', codeGuid, workorderGuid };
      const data = parse(await call(JOB_ADD, args, successReply({
        jobGuid, plantShortCode: 'FOL', codeText: '1MAV10', title: 'Oil change', isMine: true, workorderGuid,
        sensitivity: [{ lineGuids: [lineGuid], mode: 'island', tone: 'forbidden' }],
      })));

      expect(data.sensitivity[0].lineGuids).toEqual([lineGuid]);
    });

    it('surfaces a TSO planning a job as permission denied', async () => {
      const response = await call(JOB_ADD, { spaceGuid, title: 'x', date: '2026-06-10', start: '09:00', end: '11:00' },
        errorReply(-32000, 'permission_denied: Only a generator plans jobs.'));

      expect(response.body.error.message).toContain('generator');
    });
  });

  describe(REQUEST_SEND, () => {
    it('sends a move request', async () => {
      const args = { spaceGuid, kind: 'moveJob', jobGuid, proposedDate: '2026-06-12', reason: 'Line work' };
      const data = parse(await call(REQUEST_SEND, args, successReply({ requestGuid, number: 'B-1', kind: 'moveJob', status: 'open', isOutgoing: true })));

      expect(data.number).toBe('B-1');
    });

    it('surfaces a second open request for the same item as a validation error', async () => {
      const response = await call(REQUEST_SEND, { spaceGuid, kind: 'moveJob', jobGuid },
        errorReply(-32602, 'conflict: There is already an open request for it.'));

      expect(response.body.error.message).toContain('conflict');
    });
  });

  describe(REQUEST_ACCEPT, () => {
    it('applies the move', async () => {
      const data = parse(await call(REQUEST_ACCEPT, { requestGuid }, successReply({ requestGuid, status: 'accepted', appliedDate: '2026-06-12' })));

      expect(data.appliedDate).toBe('2026-06-12');
    });

    it('surfaces a company that is not the target as permission denied', async () => {
      const response = await call(REQUEST_ACCEPT, { requestGuid },
        errorReply(-32000, 'permission_denied: Only the company the request was sent to decides it.'));

      expect(response.body.error.message).toContain('sent to');
    });

    it('surfaces a second decision as a conflict', async () => {
      const response = await call(REQUEST_ACCEPT, { requestGuid }, errorReply(-32602, 'conflict: The request has already been decided.'));

      expect(response.body.error.message).toContain('already been decided');
    });
  });

  describe(REQUEST_DECLINE, () => {
    it('declines the request', async () => {
      const data = parse(await call(REQUEST_DECLINE, { requestGuid }, successReply({ requestGuid, status: 'declined' })));

      expect(data.status).toBe('declined');
    });
  });

  const tools = [
    { name: STATE_GET, args: {} },
    { name: STATE_CODES, args: { plantGuid } },
    { name: STATE_WORKORDERS, args: {} },
    { name: ELEMENT_OUT, args: { elementGuid, isOut: true } },
    { name: SPACE_LIST, args: {} },
    { name: SPACE_GET, args: { spaceGuid } },
    { name: OUTAGE_ADD, args: { spaceGuid, lineGuid, date: '2026-06-10', start: '08:00', end: '16:00' } },
    { name: JOB_ADD, args: { spaceGuid, title: 'x', date: '2026-06-10', start: '09:00', end: '11:00' } },
    { name: REQUEST_SEND, args: { spaceGuid, kind: 'moveOutage', outageGuid } },
    { name: REQUEST_ACCEPT, args: { requestGuid } },
    { name: REQUEST_DECLINE, args: { requestGuid } },
  ];
  describeJsonRpcCompliance(call, tools);
  describe401Unauthorized(BASE_URL, tools);
  describe503ServiceUnavailable(BASE_URL, tools);
});
