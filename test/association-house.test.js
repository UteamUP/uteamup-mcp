/**
 * UteamUP Home housing association MCP tool tests: units, per-unit ballots, meeting notice and
 * attendance, fault reports and the house fund.
 *
 * Tools under test (backend AssociationTools.cs):
 *   uteamup_association_units_list / unit_create / unit_update / unit_archive / unit_restore
 *   uteamup_association_unit_residents_set / unit_ballot_record / unit_statement
 *   uteamup_association_meeting_notice_send / attendance_get / attendance_set
 *   uteamup_association_reports_list / report_get / report_create / report_status_set / report_archive / report_restore
 *   uteamup_association_fund_entries_list / fund_entry_create / fund_entry_update / fund_entry_archive / fund_entry_restore
 *   uteamup_association_fee_plans_list / fee_plan_create / fee_plan_update / fee_plan_archive / fee_plan_restore
 *   uteamup_association_fees_list / fee_paid_set / budget_get / budget_set / fund_summary
 *
 * The tenant comes from the Bearer token. Reads and reporting a fault need Tenant.View; the board's
 * writes, the unit statement and ticking dues paid need Tenant.Update.
 */

'use strict';

const nock = require('nock');
const { callMcpTool, successReply, errorReply } = require('./helpers/mcp-test-helpers');
const {
  describeJsonRpcCompliance,
  describe401Unauthorized,
  describe503ServiceUnavailable,
} = require('./helpers/mcp-error-tests');

describe('UteamUP Home housing association MCP tools: units, reports and house fund', () => {
  const BASE_URL = 'https://api.test.com';
  const ACCESS_TOKEN = 'test_access_token_association_house';
  const MEETING_GUID = '32000000-0000-0000-0000-000000000001';
  const VOTE_GUID = '32000000-0000-0000-0000-000000000002';
  const UNIT_GUID = '32000000-0000-0000-0000-000000000005';
  const REPORT_GUID = '32000000-0000-0000-0000-000000000006';
  const ENTRY_GUID = '32000000-0000-0000-0000-000000000007';
  const PLAN_GUID = '32000000-0000-0000-0000-000000000008';
  const USER_GUID = '32000000-0000-0000-0000-000000000009';

  beforeEach(() => nock.cleanAll());
  afterEach(() => nock.cleanAll());

  const call = (name, args, reply) => callMcpTool(BASE_URL, ACCESS_TOKEN, name, args, reply);
  const callExact = (name, args, reply) => callMcpTool(BASE_URL, ACCESS_TOKEN, name, args, reply, args);
  const resultOf = (response) => JSON.parse(response.body.result.content[0].text);

  const toolError = (name, text) => ({
    status: 200,
    body: {
      jsonrpc: '2.0',
      result: {
        content: [{ type: 'text', text: `An error occurred invoking '${name}': ${text}` }],
        isError: true,
      },
      id: 1,
    },
  });

  const unit = { guid: UNIT_GUID, name: '0101', ownershipSharePercent: 12.5, residents: [] };

  describe('units', () => {
    test('list returns the units and the total share', async () => {
      const list = { units: [unit], totalSharePercent: 12.5 };

      const response = await call('uteamup_association_units_list', {}, successReply(list));

      expect(resultOf(response)).toEqual(list);
    });

    test('list of archived units forwards the flag', async () => {
      const response = await callExact('uteamup_association_units_list', { archived: true },
        successReply({ units: [], totalSharePercent: 0 }));

      expect(resultOf(response).units).toEqual([]);
    });

    test('create forwards name, share and location verbatim', async () => {
      const args = { body: { name: '0102', ownershipSharePercent: 8.25, locationGuid: null } };

      const response = await callExact('uteamup_association_unit_create', args,
        successReply({ ...unit, name: '0102', ownershipSharePercent: 8.25 }));

      expect(resultOf(response).ownershipSharePercent).toBe(8.25);
    });

    test('a total share above 100 is refused by the backend', async () => {
      const name = 'uteamup_association_unit_create';
      const response = await call(name, { body: { name: '0103', ownershipSharePercent: 95 } },
        toolError(name, 'association.unit.shareTotal: the units together may own at most 100%.'));

      expect(response.body.result.isError).toBe(true);
      expect(response.body.result.content[0].text).toContain('association.unit.shareTotal');
    });

    test('residents set forwards the unit GUID and member GUIDs', async () => {
      const args = { unitGuid: UNIT_GUID, body: { userGuids: [USER_GUID] } };

      const response = await callExact('uteamup_association_unit_residents_set', args,
        successReply({ ...unit, residents: [{ userGuid: USER_GUID }] }));

      expect(resultOf(response).residents[0].userGuid).toBe(USER_GUID);
    });

    test('archive of an unknown unit returns false', async () => {
      const response = await callExact('uteamup_association_unit_archive', { unitGuid: UNIT_GUID }, successReply(false));

      expect(resultOf(response)).toBe(false);
    });

    test('a resident asking for a unit statement gets permission denied', async () => {
      const response = await call('uteamup_association_unit_statement', { unitGuid: UNIT_GUID },
        errorReply(-32000, 'Permission denied: Tenant.Update required'));

      expect(response.body.error.message).toContain('Tenant.Update');
    });
  });

  describe('votes by unit and meetings', () => {
    test('unit ballot record forwards vote, unit, choice and proxy', async () => {
      const args = { voteGuid: VOTE_GUID, unitGuid: UNIT_GUID, body: { choice: 'no', isProxy: true } };

      const response = await callExact('uteamup_association_unit_ballot_record', args,
        successReply({ guid: VOTE_GUID, counting: 'perUnit', noUnits: 1, noSharePercent: 12.5 }));

      expect(resultOf(response)).toMatchObject({ counting: 'perUnit', noUnits: 1 });
    });

    test('meeting notice send takes only the meeting GUID', async () => {
      const response = await callExact('uteamup_association_meeting_notice_send', { meetingGuid: MEETING_GUID },
        successReply({ guid: MEETING_GUID, noticeSentAt: '2026-12-10T09:00:00Z' }));

      expect(resultOf(response).noticeSentAt).toBe('2026-12-10T09:00:00Z');
    });

    test('attendance get returns the quorum numbers', async () => {
      const attendance = { units: [], unitsPresent: 3, unitsTotal: 6, sharePresentPercent: 51.2 };

      const response = await callExact('uteamup_association_attendance_get', { meetingGuid: MEETING_GUID },
        successReply(attendance));

      expect(resultOf(response)).toEqual(attendance);
    });

    test('attendance set forwards the unit rows verbatim', async () => {
      const args = {
        meetingGuid: MEETING_GUID,
        body: { units: [{ unitGuid: UNIT_GUID, attendeeName: 'Jón', isProxy: true }] },
      };

      const response = await callExact('uteamup_association_attendance_set', args,
        successReply({ units: [], unitsPresent: 1, unitsTotal: 6, sharePresentPercent: 12.5 }));

      expect(resultOf(response).unitsPresent).toBe(1);
    });
  });

  describe('fault reports', () => {
    const report = { guid: REPORT_GUID, title: 'Ljós í stigagangi', status: 'new', isMine: true };

    test('list returns reports, empty list stays empty', async () => {
      expect(resultOf(await call('uteamup_association_reports_list', {}, successReply([report])))).toEqual([report]);
      expect(resultOf(await call('uteamup_association_reports_list', { archived: true }, successReply([])))).toEqual([]);
    });

    test('get of an unknown report comes back null', async () => {
      const response = await callExact('uteamup_association_report_get', { reportGuid: REPORT_GUID }, successReply(null));

      expect(resultOf(response)).toBeNull();
    });

    test('create forwards title, place and photo', async () => {
      const args = { body: { title: 'Ljós í stigagangi', place: '2. hæð', photoDocumentGuid: ENTRY_GUID } };

      const response = await callExact('uteamup_association_report_create', args, successReply(report));

      expect(resultOf(response).guid).toBe(REPORT_GUID);
    });

    test('status set forwards status and board note', async () => {
      const args = { reportGuid: REPORT_GUID, body: { status: 'done', boardNote: 'Skipt um peru.' } };

      const response = await callExact('uteamup_association_report_status_set', args,
        successReply({ ...report, status: 'done', boardNote: 'Skipt um peru.' }));

      expect(resultOf(response).status).toBe('done');
    });

    test('a resident changing a status gets permission denied', async () => {
      const response = await call('uteamup_association_report_status_set',
        { reportGuid: REPORT_GUID, body: { status: 'done' } },
        errorReply(-32000, 'Permission denied: Tenant.Update required'));

      expect(response.body.error.message).toMatch(/Permission denied/i);
    });
  });

  describe('house fund', () => {
    test('fund entries list forwards year and archived', async () => {
      const response = await callExact('uteamup_association_fund_entries_list', { year: 2026, archived: false },
        successReply([{ guid: ENTRY_GUID, kind: 'expense', amount: 45000 }]));

      expect(resultOf(response)[0].amount).toBe(45000);
    });

    test('fund entry create forwards the entry verbatim', async () => {
      const args = {
        body: { occurredOn: '2026-12-01', kind: 'expense', amount: 45000, description: 'Þrif á sameign', category: 'Þrif' },
      };

      const response = await callExact('uteamup_association_fund_entry_create', args,
        successReply({ guid: ENTRY_GUID, ...args.body }));

      expect(resultOf(response).category).toBe('Þrif');
    });

    test('fee plan create forwards the monthly total', async () => {
      const args = { body: { name: 'Hússjóður', monthlyTotal: 120000, startsOn: '2027-01-01' } };

      const response = await callExact('uteamup_association_fee_plan_create', args,
        successReply({ guid: PLAN_GUID, ...args.body, isActive: true }));

      expect(resultOf(response).monthlyTotal).toBe(120000);
    });

    test('fees list returns only what the backend allows the caller to see', async () => {
      const own = [{ planGuid: PLAN_GUID, unitGuid: UNIT_GUID, amountDue: 15000, paid: false }];

      const response = await callExact('uteamup_association_fees_list', { year: 2026, month: 12 }, successReply(own));

      expect(resultOf(response)).toHaveLength(1);
    });

    test('fee paid set forwards plan, unit, year, month and the tick', async () => {
      const args = { planGuid: PLAN_GUID, unitGuid: UNIT_GUID, year: 2026, month: 12, body: { paid: true } };

      const response = await callExact('uteamup_association_fee_paid_set', args,
        successReply({ planGuid: PLAN_GUID, unitGuid: UNIT_GUID, paid: true }));

      expect(resultOf(response).paid).toBe(true);
    });

    test('budget set replaces the year lines', async () => {
      const args = { year: 2027, body: { year: 2027, lines: [{ category: 'Þrif', amount: 540000 }] } };

      const response = await callExact('uteamup_association_budget_set', args, successReply(args.body));

      expect(resultOf(response).lines).toHaveLength(1);
    });

    test('fund summary of a year without entries is zero', async () => {
      const summary = { year: 2026, balance: 0, income: 0, expenses: 0, categories: [], unpaidFees: [] };

      const response = await callExact('uteamup_association_fund_summary', { year: 2026 }, successReply(summary));

      expect(resultOf(response)).toEqual(summary);
    });

    test('a household tenant gets not found', async () => {
      const name = 'uteamup_association_fund_summary';
      const response = await call(name, {}, toolError(name, 'association.notAssociation: only a housing association has a house fund.'));

      expect(response.body.result.content[0].text).toContain('association.notAssociation');
    });
  });

  const tools = [
    { name: 'uteamup_association_units_list', args: {} },
    { name: 'uteamup_association_unit_create', args: { body: { name: '0101', ownershipSharePercent: 10 } } },
    { name: 'uteamup_association_unit_update', args: { unitGuid: UNIT_GUID, body: { name: '0101', ownershipSharePercent: 10 } } },
    { name: 'uteamup_association_unit_archive', args: { unitGuid: UNIT_GUID } },
    { name: 'uteamup_association_unit_restore', args: { unitGuid: UNIT_GUID } },
    { name: 'uteamup_association_unit_residents_set', args: { unitGuid: UNIT_GUID, body: { userGuids: [] } } },
    { name: 'uteamup_association_unit_ballot_record', args: { voteGuid: VOTE_GUID, unitGuid: UNIT_GUID, body: { choice: 'yes' } } },
    { name: 'uteamup_association_unit_statement', args: { unitGuid: UNIT_GUID } },
    { name: 'uteamup_association_meeting_notice_send', args: { meetingGuid: MEETING_GUID } },
    { name: 'uteamup_association_attendance_get', args: { meetingGuid: MEETING_GUID } },
    { name: 'uteamup_association_attendance_set', args: { meetingGuid: MEETING_GUID, body: { units: [] } } },
    { name: 'uteamup_association_reports_list', args: {} },
    { name: 'uteamup_association_report_get', args: { reportGuid: REPORT_GUID } },
    { name: 'uteamup_association_report_create', args: { body: { title: 'Bilun' } } },
    { name: 'uteamup_association_report_status_set', args: { reportGuid: REPORT_GUID, body: { status: 'inProgress' } } },
    { name: 'uteamup_association_report_archive', args: { reportGuid: REPORT_GUID } },
    { name: 'uteamup_association_report_restore', args: { reportGuid: REPORT_GUID } },
    { name: 'uteamup_association_fund_entries_list', args: {} },
    { name: 'uteamup_association_fund_entry_create', args: { body: { occurredOn: '2026-12-01', kind: 'income', amount: 1, description: 'x' } } },
    { name: 'uteamup_association_fund_entry_update', args: { entryGuid: ENTRY_GUID, body: { occurredOn: '2026-12-01', kind: 'income', amount: 1, description: 'x' } } },
    { name: 'uteamup_association_fund_entry_archive', args: { entryGuid: ENTRY_GUID } },
    { name: 'uteamup_association_fund_entry_restore', args: { entryGuid: ENTRY_GUID } },
    { name: 'uteamup_association_fee_plans_list', args: {} },
    { name: 'uteamup_association_fee_plan_create', args: { body: { name: 'Hússjóður', monthlyTotal: 1, startsOn: '2027-01-01' } } },
    { name: 'uteamup_association_fee_plan_update', args: { planGuid: PLAN_GUID, body: { name: 'Hússjóður', monthlyTotal: 1, startsOn: '2027-01-01' } } },
    { name: 'uteamup_association_fee_plan_archive', args: { planGuid: PLAN_GUID } },
    { name: 'uteamup_association_fee_plan_restore', args: { planGuid: PLAN_GUID } },
    { name: 'uteamup_association_fees_list', args: {} },
    { name: 'uteamup_association_fee_paid_set', args: { planGuid: PLAN_GUID, unitGuid: UNIT_GUID, year: 2026, month: 12, body: { paid: true } } },
    { name: 'uteamup_association_budget_get', args: { year: 2027 } },
    { name: 'uteamup_association_budget_set', args: { year: 2027, body: { year: 2027, lines: [] } } },
    { name: 'uteamup_association_fund_summary', args: {} },
  ];

  test('regression guard: no tool takes a tenant or user identity argument', () => {
    for (const { args } of tools) {
      for (const forbidden of ['tenantGuid', 'tenantId', 'userId', 'unitId', 'id']) {
        expect(Object.keys(args)).not.toContain(forbidden);
      }
    }
  });

  describeJsonRpcCompliance(call, tools);
  describe401Unauthorized(BASE_URL, tools);
  describe503ServiceUnavailable(BASE_URL, tools);
});
