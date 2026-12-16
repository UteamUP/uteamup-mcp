/**
 * Industry coding Phase 4 MCP tools (incident causal timeline and code lessons, the read-only
 * SCADA alarm log, and borehole profiles for the schematic strip).
 *
 * Backend tool names:
 *   - uteamup_incident_timeline_list / _get / _event_list_by_code / _event_add / _event_update / _event_remove
 *   - uteamup_code_lesson_list / _add / _archive
 *   - uteamup_scada_log_import_list / _alarm_list / _alarm_systems / _alarm_acknowledge / _tag_list
 *   - uteamup_borehole_profile_list / _get / _sync_uos
 *
 * Generic-proxy pattern (nock-mocked backend; no real network calls).
 */

'use strict';

const nock = require('nock');
const { callMcpTool, successReply, errorReply } = require('./helpers/mcp-test-helpers');
const {
  describeJsonRpcCompliance,
  describe401Unauthorized,
  describe503ServiceUnavailable,
} = require('./helpers/mcp-error-tests');

describe('Industry coding Phase 4 MCP tools', () => {
  const BASE_URL = 'https://api.test.com';
  const ACCESS_TOKEN = 'test_access_token_industry_coding_phase4';
  const TIMELINE_LIST = 'uteamup_incident_timeline_list';
  const TIMELINE_GET = 'uteamup_incident_timeline_get';
  const EVENTS_BY_CODE = 'uteamup_incident_timeline_event_list_by_code';
  const EVENT_ADD = 'uteamup_incident_timeline_event_add';
  const EVENT_UPDATE = 'uteamup_incident_timeline_event_update';
  const EVENT_REMOVE = 'uteamup_incident_timeline_event_remove';
  const LESSON_LIST = 'uteamup_code_lesson_list';
  const LESSON_ADD = 'uteamup_code_lesson_add';
  const LESSON_ARCHIVE = 'uteamup_code_lesson_archive';
  const SCADA_IMPORTS = 'uteamup_scada_log_import_list';
  const SCADA_ALARMS = 'uteamup_scada_log_alarm_list';
  const SCADA_SYSTEMS = 'uteamup_scada_log_alarm_systems';
  const SCADA_ACK = 'uteamup_scada_log_alarm_acknowledge';
  const SCADA_TAGS = 'uteamup_scada_log_tag_list';
  const PROFILE_LIST = 'uteamup_borehole_profile_list';
  const PROFILE_GET = 'uteamup_borehole_profile_get';
  const PROFILE_SYNC = 'uteamup_borehole_profile_sync_uos';

  const rcaGuid = '44444444-0000-4000-8000-000000000001';
  const eventGuid = '44444444-0000-4000-8000-000000000002';
  const causeGuid = '44444444-0000-4000-8000-000000000003';
  const codeGuid = '44444444-0000-4000-8000-000000000004';
  const lessonGuid = '44444444-0000-4000-8000-000000000005';
  const importGuid = '44444444-0000-4000-8000-000000000006';
  const alarmGuid = '44444444-0000-4000-8000-000000000007';
  const tagGuid = '44444444-0000-4000-8000-000000000008';
  const profileGuid = '44444444-0000-4000-8000-000000000009';

  beforeEach(() => nock.cleanAll());
  afterEach(() => nock.cleanAll());

  // Passing the args as expectedArgs makes nock match only when the proxy forwards them verbatim.
  const call = (tool, args, reply) => callMcpTool(BASE_URL, ACCESS_TOKEN, tool, args, reply, args);
  const parse = (response) => JSON.parse(response.body.result.content[0].text);

  const event = {
    eventGuid,
    rowKey: codeGuid,
    codeGuid,
    displayCode: '1MAV10CP001',
    isProvisionalCode: false,
    occurredAt: '2026-03-28T15:14:00Z',
    timeText: '15:14 / 15:26',
    timingDiscrepancyNote: 'PLC clock 12 min ahead of NTP',
    ongoing: false,
    isFuture: false,
    zone: 'past',
    shortLabel: 'Oil low',
    title: 'Oil pressure min min',
    causeEventGuid: causeGuid,
    causeWhy: 'Pressure switch failed',
    sortOrder: 1,
  };

  describe(TIMELINE_LIST, () => {
    it('returns analyses with a timeline', async () => {
      const data = parse(await call(TIMELINE_LIST, {}, successReply([
        { rcaGuid, title: 'Trip 28 March', status: 'InProgress', eventCount: 7, codeCount: 3, firstAt: '2026-03-28T15:00:00Z' },
      ])));

      expect(data[0].eventCount).toBe(7);
      expect(data[0]).not.toHaveProperty('id');
    });

    it('surfaces a disabled Root Cause Analysis feature as permission denied', async () => {
      const response = await call(TIMELINE_LIST, {}, errorReply(-32000, 'permission_denied: Feature disabled: Root Cause Analysis.'));

      expect(response.body.error.message).toContain('Root Cause Analysis');
    });
  });

  describe(TIMELINE_GET, () => {
    it('returns rows, events with zones and lessons', async () => {
      const timeline = {
        rcaGuid,
        title: 'Trip 28 March',
        status: 'InProgress',
        today: '2026-12-13',
        rows: [{ key: codeGuid, codeGuid, displayCode: '1MAV10CP001', codeName: 'Oil pressure', label: '1MAV10CP001', isProvisional: false },
          { key: 'label:KRO-RARIK', label: 'KRO-RARIK', isProvisional: false }],
        events: [event, { ...event, eventGuid: causeGuid, rowKey: 'label:KRO-RARIK', zone: 'overdue', causeEventGuid: null }],
        lessons: [{ lessonGuid, codeGuid, displayCode: '1MAV10CP001', text: 'Test the oil switch monthly', isArchived: false }],
      };

      const data = parse(await call(TIMELINE_GET, { rcaGuid }, successReply(timeline)));

      expect(data.rows[1].key).toBe('label:KRO-RARIK');
      expect(data.events[0].causeEventGuid).toBe(causeGuid);
      expect(data.events[1].zone).toBe('overdue');
      expect(data.lessons).toHaveLength(1);
    });

    it('surfaces another company analysis as not_found', async () => {
      const response = await call(TIMELINE_GET, { rcaGuid }, errorReply(-32000, 'not_found: Root cause analysis not found.'));

      expect(response.body.error.message).toMatch(/^not_found:/);
    });

    it('surfaces a missing Coding.Read as permission denied', async () => {
      const response = await call(TIMELINE_GET, { rcaGuid }, errorReply(-32000, 'permission_denied: Permission denied: Coding.Read required'));

      expect(response.body.error.message).toContain('Coding.Read');
    });
  });

  describe(EVENTS_BY_CODE, () => {
    it('returns the events on a code and the codes below it with their analysis and cause', async () => {
      const data = parse(await call(EVENTS_BY_CODE, { codeGuid }, successReply([
        { eventGuid, rcaGuid, rcaTitle: 'Trip 28 March', codeGuid, displayCode: '1MAV10CP001', shortLabel: 'Oil low', title: 'Oil pressure min min',
          occurredAt: '2026-03-28T15:14:00Z', ongoing: false, isFuture: false, causeShortLabel: 'Filter' },
      ])));

      expect(data).toHaveLength(1);
      expect(data[0]).toMatchObject({ eventGuid, rcaGuid, rcaTitle: 'Trip 28 March', causeShortLabel: 'Filter' });
      expect(data[0]).not.toHaveProperty('id');
    });

    it('returns an empty list for a code outside the company', async () => {
      expect(parse(await call(EVENTS_BY_CODE, { codeGuid }, successReply([])))).toEqual([]);
    });

    it('surfaces an empty code GUID as invalid_argument and a missing RootCauseAnalysis.Read as permission denied', async () => {
      const invalid = await call(EVENTS_BY_CODE, { codeGuid: '00000000-0000-0000-0000-000000000000' }, errorReply(-32000, 'invalid_argument: Code GUID must not be empty.'));
      const denied = await call(EVENTS_BY_CODE, { codeGuid }, errorReply(-32000, 'permission_denied: RootCauseAnalysis.Read is required.'));

      expect(invalid.body.error.message).toMatch(/^invalid_argument:/);
      expect(denied.body.error.message).toMatch(/^permission_denied:/);
    });
  });

  describe(EVENT_ADD, () => {
    it('adds an event on a code with its cause', async () => {
      const args = { rcaGuid, shortLabel: 'Oil low', title: 'Oil pressure min min', codeGuid, occurredAt: '2026-03-28T15:14:00Z', causeEventGuid: causeGuid };

      const data = parse(await call(EVENT_ADD, args, successReply(event)));

      expect(data.eventGuid).toBe(eventGuid);
      expect(data.zone).toBe('past');
    });

    it('adds an event on a free-text row', async () => {
      const args = { rcaGuid, shortLabel: 'Grid', title: 'Grid fault', rowLabel: 'KRO-RARIK' };

      const data = parse(await call(EVENT_ADD, args, successReply({ ...event, codeGuid: null, rowKey: 'label:KRO-RARIK', rowLabel: 'KRO-RARIK' })));

      expect(data.rowKey).toBe('label:KRO-RARIK');
    });

    it('surfaces a causal loop as invalid_argument', async () => {
      const response = await call(EVENT_ADD, { rcaGuid, shortLabel: 'x', title: 'x', rowLabel: 'x', causeEventGuid: causeGuid },
        errorReply(-32000, 'invalid_argument: That cause would make the causal chain a loop.'));

      expect(response.body.error.message).toMatch(/^invalid_argument:/);
    });

    it('surfaces a viewer without RootCauseAnalysis.Update as permission denied', async () => {
      const response = await call(EVENT_ADD, { rcaGuid, shortLabel: 'x', title: 'x', rowLabel: 'x' },
        errorReply(-32000, 'permission_denied: Permission denied: RootCauseAnalysis.Update required'));

      expect(response.body.error.message).toContain('RootCauseAnalysis.Update');
    });
  });

  describe(EVENT_UPDATE, () => {
    it('replaces the event fields', async () => {
      const args = { rcaGuid, eventGuid, shortLabel: 'Oil low', title: 'Oil pressure min min', codeGuid, timeText: '15:14 / 15:26' };

      const data = parse(await call(EVENT_UPDATE, args, successReply(event)));

      expect(data.timeText).toBe('15:14 / 15:26');
    });

    it('surfaces an archived analysis as invalid_argument', async () => {
      const response = await call(EVENT_UPDATE, { rcaGuid, eventGuid, shortLabel: 'x', title: 'x', rowLabel: 'x' },
        errorReply(-32000, 'invalid_argument: Restore the root cause analysis before changing its timeline.'));

      expect(response.body.error.message).toContain('Restore');
    });
  });

  describe(EVENT_REMOVE, () => {
    it('removes a leaf event', async () => {
      const data = parse(await call(EVENT_REMOVE, { rcaGuid, eventGuid }, successReply(true)));

      expect(data).toBe(true);
    });

    it('refuses to remove the cause of other events', async () => {
      const response = await call(EVENT_REMOVE, { rcaGuid, eventGuid: causeGuid },
        errorReply(-32000, 'invalid_argument: 2 other event(s) name this event as their cause. Change their cause first.'));

      expect(response.body.error.message).toContain('2 other event(s)');
    });
  });

  describe(LESSON_LIST, () => {
    it('forwards the code filter and returns lessons', async () => {
      const args = { codeGuid, includeChildCodes: true, includeArchived: false };
      const data = parse(await call(LESSON_LIST, args, successReply([
        { lessonGuid, codeGuid, displayCode: '1MAV10CP001', text: 'Test the oil switch', rcaGuid, eventGuid, createdByName: 'Jónas', isArchived: false },
      ])));

      expect(data[0].createdByName).toBe('Jónas');
    });

    it('returns an empty list for a code outside the company', async () => {
      expect(parse(await call(LESSON_LIST, { codeGuid }, successReply([])))).toEqual([]);
    });
  });

  describe(LESSON_ADD, () => {
    it('adds a lesson from an event', async () => {
      const args = { codeGuid, text: 'Test the oil switch monthly', eventGuid };

      const data = parse(await call(LESSON_ADD, args, successReply({ lessonGuid, codeGuid, rcaGuid, eventGuid, text: args.text, isArchived: false })));

      expect(data.rcaGuid).toBe(rcaGuid);
    });

    it('surfaces an event of another analysis as invalid_argument', async () => {
      const response = await call(LESSON_ADD, { codeGuid, text: 'x', rcaGuid, eventGuid },
        errorReply(-32000, 'invalid_argument: The event belongs to another root cause analysis.'));

      expect(response.body.error.message).toMatch(/^invalid_argument:/);
    });
  });

  describe(LESSON_ARCHIVE, () => {
    it('archives the lesson', async () => {
      const data = parse(await call(LESSON_ARCHIVE, { lessonGuid }, successReply({ lessonGuid, isArchived: true })));

      expect(data.isArchived).toBe(true);
    });
  });

  describe(SCADA_IMPORTS, () => {
    it('returns imports with clock and atmospheric pressure', async () => {
      const data = parse(await call(SCADA_IMPORTS, {}, successReply([{
        importGuid, fileName: 'alarms-28mars.csv', clockSource: 'M+M PLC', clockOffsetSeconds: 720, clockOffsetReference: 'NTP',
        atmosphericPressureBar: 1.01325, year: 2026, tripReason: '043 Generator TRIP', rowCount: 120, unacknowledgedCount: 118,
      }])));

      expect(data[0].clockOffsetSeconds).toBe(720);
      expect(data[0].atmosphericPressureBar).toBe(1.01325);
    });

    it('surfaces a tenant without the SCADA Log feature as permission denied', async () => {
      const response = await call(SCADA_IMPORTS, {}, errorReply(-32000, 'permission_denied: Feature disabled: SCADA Log.'));

      expect(response.body.error.message).toContain('SCADA Log');
    });
  });

  describe(SCADA_ALARMS, () => {
    it('returns alarms with the computed conversion', async () => {
      const args = { importGuid, tripOnly: false, unacknowledgedOnly: true, page: 1, pageSize: 50 };
      const data = parse(await call(SCADA_ALARMS, args, successReply({
        totalCount: 1,
        items: [{
          alarmGuid, importGuid, timeText: '21:32:10', alarmNumber: 42, screenText: '042 MAV10CP001 Pressure Oil system min min < 1.5Barg',
          tag: 'MAV10CP001', codeGuid, displayCode: '1MAV10CP001', isTrip: false, isHighlighted: true, limitKind: 'minmin',
          limitValue: 1.5, limitUnit: 'bar', pressureBasis: 'gauge', convertedLimitValue: 2.51325, convertedLimitUnit: 'bar(a)',
          convertedWithAtmosphericPressureBar: 1.01325,
        }],
      })));

      expect(data.items[0].convertedLimitUnit).toBe('bar(a)');
      expect(data.items[0].pressureBasis).toBe('gauge');
    });

    it('surfaces a page size over 200 as invalid_argument', async () => {
      const response = await call(SCADA_ALARMS, { pageSize: 500 }, errorReply(-32000, 'invalid_argument: The field PageSize must be between 1 and 200.'));

      expect(response.body.error.message).toMatch(/^invalid_argument:/);
    });
  });

  describe(`${SCADA_ALARMS} for a whole system`, () => {
    it('forwards includeChildCodes with the code so the rows below it are read too', async () => {
      const args = { codeGuid, includeChildCodes: true, tripOnly: false, unacknowledgedOnly: false, page: 1, pageSize: 50 };
      const data = parse(await call(SCADA_ALARMS, args, successReply({ totalCount: 1, items: [{ alarmGuid, importGuid, screenText: '042 MAV10CP001', codeGuid }] })));

      expect(data.totalCount).toBe(1);
    });
  });

  describe(SCADA_SYSTEMS, () => {
    it('returns the alarm counts per system and the rows without a code', async () => {
      const args = { importGuid, tripOnly: false, unacknowledgedOnly: true };
      const data = parse(await call(SCADA_SYSTEMS, args, successReply({
        totalCount: 5,
        uncodedCount: 2,
        systems: [
          { codeGuid, displayCode: 'M', name: 'Main machine sets', alarmCount: 2, unacknowledgedCount: 1, tripCount: 0 },
          { codeGuid: tagGuid, displayCode: 'L', name: 'Steam, water, gas cycles', alarmCount: 1, unacknowledgedCount: 1, tripCount: 1 },
        ],
      })));

      expect(data.systems.map((system) => system.displayCode)).toEqual(['M', 'L']);
      expect(data.uncodedCount).toBe(2);
      expect(data.systems[0]).not.toHaveProperty('id');
    });

    it('surfaces a caller without Industrial Coding or Coding.Read as permission denied', async () => {
      const response = await call(SCADA_SYSTEMS, {}, errorReply(-32000, 'permission_denied: Industrial Coding and Coding.Read are required to group alarms by code.'));

      expect(response.body.error.message).toMatch(/^permission_denied:/);
    });
  });

  describe(SCADA_ACK, () => {
    it('acknowledges the given rows', async () => {
      const data = parse(await call(SCADA_ACK, { alarmGuids: [alarmGuid] }, successReply({ acknowledgedCount: 1 })));

      expect(data.acknowledgedCount).toBe(1);
    });

    it('surfaces a missing MeterReading.Update as permission denied', async () => {
      const response = await call(SCADA_ACK, { alarmGuids: [alarmGuid] },
        errorReply(-32000, 'permission_denied: Permission denied: MeterReading.Update required'));

      expect(response.body.error.message).toContain('MeterReading.Update');
    });
  });

  describe(SCADA_TAGS, () => {
    it('returns tags with limits', async () => {
      const data = parse(await call(SCADA_TAGS, {}, successReply([{
        tagGuid, tag: 'MAV10CP001', pin: 'A12', label: 'Oil pressure', unit: 'bar', pressureBasis: 'gauge',
        tripMinMin: 1.5, alarmMin: 2, normal: 3.5, alarmMax: 5, tripMaxMax: 6, timeDelaySeconds: 2,
      }])));

      expect(data[0].tripMinMin).toBe(1.5);
    });
  });

  describe(PROFILE_LIST, () => {
    it('returns the summary, depth scale and profiles', async () => {
      const data = parse(await call(PROFILE_LIST, { includeArchived: false }, successReply({
        summary: { producing: 4, unfinished: 1, shutIn: 0, closed: 1, notInRegister: 2, hottest: { profileGuid, name: 'FG-05', maxTemperatureC: 250 } },
        maxDepthMd: 640,
        items: [{
          profileGuid, name: 'FG-05', status: 'producing', orificeMm: 100, totalDepthMd: 512, isArchived: false,
          intervals: [{ kind: 'openHole', fromMd: 170, toMd: 512, diameterInch: 6.5 }],
          conflicts: [{ field: 'orificeMm', values: [{ value: '100', source: 'UteamUP' }, { value: '95', source: 'WellSummary.csv' }] }],
          sharesCodeWith: ['FG-06'],
        }],
      })));

      expect(data.summary.hottest.name).toBe('FG-05');
      expect(data.items[0].intervals[0].kind).toBe('openHole');
      expect(data.items[0].conflicts[0].values).toHaveLength(2);
    });

    it('surfaces a company without the borehole module as permission denied', async () => {
      const response = await call(PROFILE_LIST, {}, errorReply(-32000, 'permission_denied: The borehole module is not enabled for this company.'));

      expect(response.body.error.message).toMatch(/^permission_denied:/);
    });

    it('forwards codeGuid to list only the wells on a code and the codes below it', async () => {
      const data = parse(await call(PROFILE_LIST, { includeArchived: false, codeGuid }, successReply({
        summary: { producing: 1, unfinished: 0, shutIn: 1, closed: 0, notInRegister: 1, hottest: { profileGuid, name: 'FG-02', maxTemperatureC: 195 } },
        maxDepthMd: 600,
        items: [
          { profileGuid, name: 'FG-02', codeGuid, displayCode: '1LBA2', status: 'producing', totalDepthMd: 600, intervals: [], conflicts: [], sharesCodeWith: [] },
        ],
      })));

      expect(data.items.map((item) => item.name)).toEqual(['FG-02']);
      expect(data.summary.producing).toBe(1);
    });

    it('surfaces a code filter without code access as permission denied and an empty code GUID as an invalid argument', async () => {
      const denied = await call(PROFILE_LIST, { codeGuid }, errorReply(-32000, 'permission_denied: Industrial Coding and Coding.Read are required to list boreholes by code.'));
      const invalid = await call(PROFILE_LIST, { codeGuid: '00000000-0000-0000-0000-000000000000' }, errorReply(-32000, 'invalid_argument: codeGuid must not be empty'));

      expect(denied.body.error.message).toMatch(/^permission_denied:/);
      expect(invalid.body.error.message).toMatch(/^invalid_argument:/);
    });
  });

  describe(PROFILE_GET, () => {
    it('returns one profile', async () => {
      const data = parse(await call(PROFILE_GET, { profileGuid }, successReply({ profileGuid, name: 'FG-05', intervals: [], conflicts: [], sharesCodeWith: [] })));

      expect(data.name).toBe('FG-05');
    });

    it('surfaces another company profile as not_found', async () => {
      const response = await call(PROFILE_GET, { profileGuid }, errorReply(-32000, 'not_found: Borehole profile not found.'));

      expect(response.body.error.message).toMatch(/^not_found:/);
    });
  });

  describe(PROFILE_SYNC, () => {
    it('returns filled fields and conflicts', async () => {
      const data = parse(await call(PROFILE_SYNC, { profileGuid }, successReply({
        profile: { profileGuid, name: 'FG-05', uosRegisterName: 'FG-05', totalDepthMd: 500 },
        changes: [{ field: 'uosRegisterName', to: 'FG-05' }],
        conflicts: [{ field: 'totalDepthMd', values: [{ value: '500', source: 'UteamUP' }, { value: '512', source: 'UOS' }] }],
      })));

      expect(data.profile.totalDepthMd).toBe(500);
      expect(data.conflicts[0].field).toBe('totalDepthMd');
    });

    it('surfaces a non-Icelandic caller as permission denied', async () => {
      const response = await call(PROFILE_SYNC, { profileGuid },
        errorReply(-32000, 'permission_denied: The borehole registry is only available from Icelandic IP addresses.'));

      expect(response.body.error.message).toContain('Icelandic');
    });
  });

  const tools = [
    { name: TIMELINE_LIST, args: {} },
    { name: TIMELINE_GET, args: { rcaGuid } },
    { name: EVENTS_BY_CODE, args: { codeGuid } },
    { name: EVENT_ADD, args: { rcaGuid, shortLabel: 'x', title: 'x', rowLabel: 'x' } },
    { name: EVENT_UPDATE, args: { rcaGuid, eventGuid, shortLabel: 'x', title: 'x', rowLabel: 'x' } },
    { name: EVENT_REMOVE, args: { rcaGuid, eventGuid } },
    { name: LESSON_LIST, args: { codeGuid } },
    { name: LESSON_ADD, args: { codeGuid, text: 'x' } },
    { name: LESSON_ARCHIVE, args: { lessonGuid } },
    { name: SCADA_IMPORTS, args: {} },
    { name: SCADA_ALARMS, args: { importGuid } },
    { name: SCADA_SYSTEMS, args: {} },
    { name: SCADA_ACK, args: { alarmGuids: [alarmGuid] } },
    { name: SCADA_TAGS, args: {} },
    { name: PROFILE_LIST, args: {} },
    { name: PROFILE_GET, args: { profileGuid } },
    { name: PROFILE_SYNC, args: { profileGuid } },
  ];
  describeJsonRpcCompliance(call, tools);
  describe401Unauthorized(BASE_URL, tools);
  describe503ServiceUnavailable(BASE_URL, tools);
});
