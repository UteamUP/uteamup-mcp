/**
 * Phase 7 MCP tools: partner code links (interface codes shared with partner companies and change plans on them),
 * stakeholder notices with impact preview and receipts, weather on industry codes and incident weather snapshots.
 *
 * Backend tool names:
 *   - uteamup_partner_links_list / _grants_list / _plans_list / _inbox
 *   - uteamup_partner_plan_create / _plan_comment / _plan_accept / _plan_request_shift
 *   - uteamup_stakeholder_notice_impact / _send / _list
 *   - uteamup_weather_codes / _code_window / _code_seismic
 *   - uteamup_incident_timeline_weather_snapshot
 *
 * Link and grant administration is web-only, so there are no MCP tools for it.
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

describe('Partner coordination Phase 7 MCP tools', () => {
  const BASE_URL = 'https://api.test.com';
  const ACCESS_TOKEN = 'test_access_token_partner_coordination_phase7';
  const LINKS_LIST = 'uteamup_partner_links_list';
  const GRANTS_LIST = 'uteamup_partner_grants_list';
  const PLANS_LIST = 'uteamup_partner_plans_list';
  const INBOX = 'uteamup_partner_inbox';
  const PLAN_CREATE = 'uteamup_partner_plan_create';
  const PLAN_COMMENT = 'uteamup_partner_plan_comment';
  const PLAN_ACCEPT = 'uteamup_partner_plan_accept';
  const PLAN_SHIFT = 'uteamup_partner_plan_request_shift';
  const NOTICE_IMPACT = 'uteamup_stakeholder_notice_impact';
  const NOTICE_SEND = 'uteamup_stakeholder_notice_send';
  const NOTICE_LIST = 'uteamup_stakeholder_notice_list';
  const WEATHER_CODES = 'uteamup_weather_codes';
  const CODE_WINDOW = 'uteamup_weather_code_window';
  const CODE_SEISMIC = 'uteamup_weather_code_seismic';
  const SNAPSHOT = 'uteamup_incident_timeline_weather_snapshot';

  const linkGuid = '77777777-0000-4000-8000-000000000001';
  const grantGuid = '77777777-0000-4000-8000-000000000002';
  const planGuid = '77777777-0000-4000-8000-000000000003';
  const responseGuid = '77777777-0000-4000-8000-000000000004';
  const codeGuid = '77777777-0000-4000-8000-000000000005';
  const userGuid = '77777777-0000-4000-8000-000000000006';
  const roleGuid = '77777777-0000-4000-8000-000000000007';
  const noticeGuid = '77777777-0000-4000-8000-000000000008';
  const deliveryGuid = '77777777-0000-4000-8000-000000000009';
  const rcaGuid = '77777777-0000-4000-8000-00000000000a';
  const eventGuid = '77777777-0000-4000-8000-00000000000b';
  const snapshotGuid = '77777777-0000-4000-8000-00000000000c';
  const workorderGuid = '77777777-0000-4000-8000-00000000000d';

  const startsAt = '2027-01-10T08:00:00Z';
  const endsAt = '2027-01-10T16:00:00Z';

  const plan = (overrides = {}) => ({
    planGuid, grantGuid, linkGuid, interfaceLabel: 'Tie line 132 kV', displayCode: '=GRD.T1',
    title: 'Breaker overhaul', startsAt, endsAt, kind: 'outage', impactSummary: 'Line out of service',
    status: 'planned', isMine: true, plannedByTenantName: 'Solid Energy', workorderGuid,
    awaitingMyResponse: false, createdAt: '2027-01-01T10:00:00Z', responses: [], ...overrides,
  });

  const receipt = {
    recipientCount: 4, reachedCount: 3, acknowledgedCount: 1, sentCount: 3, failedCount: 0, notConfiguredCount: 1,
    channels: [
      { channel: 'email', sent: 2, failed: 0, notConfigured: 0, acknowledged: 1 },
      { channel: 'sms', sent: 1, failed: 0, notConfigured: 1, acknowledged: 0 },
    ],
  };

  const noticeSummary = {
    noticeGuid, codeGuid, displayCode: '=GRD.T1', title: 'Planned outage', startsAt, endsAt, channels: 19,
    affectedCodeCount: 12, criticalityACount: 2, partnerTenantCount: 1, sentAt: '2027-01-02T09:00:00Z', receipt,
  };

  beforeEach(() => nock.cleanAll());
  afterEach(() => nock.cleanAll());

  // Passing the args as expectedArgs makes nock match only when the proxy forwards them verbatim.
  const call = (tool, args, reply) => callMcpTool(BASE_URL, ACCESS_TOKEN, tool, args, reply, args);
  const parse = (response) => JSON.parse(response.body.result.content[0].text);
  const deny = (tool, args, message) => call(tool, args, errorReply(-32000, `permission_denied: ${message}`));
  const notFound = (tool, args, message) => call(tool, args, errorReply(-32000, `not_found: ${message}`));
  const invalid = (tool, args, message) => call(tool, args, errorReply(-32602, `Invalid params: ${message}`));

  describe(LINKS_LIST, () => {
    it('returns links with the other company name and no integer ids', async () => {
      const data = parse(await call(LINKS_LIST, {}, successReply([
        { linkGuid, isOwner: true, ownerTenantName: 'Solid Energy', partnerTenantName: 'Grid Co', otherTenantName: 'Grid Co',
          status: 'active', note: null, invitedAt: '2026-12-01T10:00:00Z', acceptedAt: '2026-12-02T10:00:00Z',
          revokedAt: null, grantCount: 3, canRespond: false },
      ])));

      expect(data[0].otherTenantName).toBe('Grid Co');
      expect(data[0].status).toBe('active');
      expect(data[0]).not.toHaveProperty('id');
      expect(data[0]).not.toHaveProperty('partnerTenantGuid');
    });

    it('forwards includeRevoked and returns revoked and declined links', async () => {
      const data = parse(await call(LINKS_LIST, { includeRevoked: true }, successReply([
        { linkGuid, isOwner: false, otherTenantName: 'Grid Co', status: 'revoked', revokedAt: '2026-12-05T10:00:00Z', grantCount: 0 },
        { linkGuid: grantGuid, isOwner: true, otherTenantName: 'Hydro Co', status: 'declined', grantCount: 0 },
      ])));

      expect(data.map((link) => link.status)).toEqual(['revoked', 'declined']);
    });

    it('surfaces a company without Partner Code Links as permission denied', async () => {
      const response = await deny(LINKS_LIST, {}, 'The Partner Code Links and Industrial Coding features are required.');

      expect(response.body.error.message).toContain('Partner Code Links');
    });

    it('surfaces a missing Coding.Read as permission denied', async () => {
      const response = await deny(LINKS_LIST, {}, 'Permission denied: Coding.Read required');

      expect(response.body.error.message).toContain('Coding.Read');
    });
  });

  describe(GRANTS_LIST, () => {
    it('returns only interface code data, withholding the other side code GUID', async () => {
      const data = parse(await call(GRANTS_LIST, { linkGuid }, successReply([
        { grantGuid, linkGuid, isOwner: false, otherTenantName: 'Solid Energy', displayCode: '=GRD.T1', codeName: 'Tie line',
          criticality: 'A', interfaceLabel: 'Tie line 132 kV', direction: 'mutual', levels: ['viewCode', 'planAndComment'],
          ownerCodeGuid: null, partnerCodeGuid: codeGuid, partnerDisplayCode: '=NET.T7', isArchived: false,
          canPlan: true, canRespond: true, openPlanCount: 1 },
      ])));

      expect(data[0].ownerCodeGuid).toBeNull();
      expect(data[0].levels).toEqual(['viewCode', 'planAndComment']);
      expect(data[0]).not.toHaveProperty('assetGuid');
      expect(data[0]).not.toHaveProperty('workorderGuid');
    });

    it('surfaces a third company link as not_found', async () => {
      const response = await notFound(GRANTS_LIST, { linkGuid }, 'Partner link not found.');

      expect(response.body.error.message).toMatch(/^not_found:/);
    });

    it('surfaces a revoked link as not_found', async () => {
      const response = await notFound(GRANTS_LIST, { linkGuid }, 'The partner link is not active.');

      expect(response.body.error.message).toContain('not active');
    });

    it('surfaces a malformed link GUID as a validation error', async () => {
      const response = await invalid(GRANTS_LIST, { linkGuid: 'not-a-guid' }, 'linkGuid must be a GUID.');

      expect(response.body.error.code).toBe(-32602);
    });
  });

  describe(PLANS_LIST, () => {
    it('returns plans newest first with their responses and no work order for the partner', async () => {
      const data = parse(await call(PLANS_LIST, { grantGuid }, successReply([
        plan({ isMine: false, workorderGuid: null, plannedByTenantName: 'Grid Co', awaitingMyResponse: true, status: 'shiftRequested',
          responses: [{ responseGuid, kind: 'requestShift', text: 'Week later please', proposedStartsAt: '2027-01-17T08:00:00Z',
            proposedEndsAt: '2027-01-17T16:00:00Z', at: '2027-01-03T10:00:00Z', responderTenantName: 'Solid Energy', isMine: true }] }),
      ])));

      expect(data[0].workorderGuid).toBeNull();
      expect(data[0].status).toBe('shiftRequested');
      expect(data[0].responses[0].kind).toBe('requestShift');
    });

    it('surfaces a grant from another company as not_found', async () => {
      const response = await notFound(PLANS_LIST, { grantGuid }, 'Grant not found.');

      expect(response.body.error.message).toMatch(/^not_found:/);
    });

    it('surfaces a grant on a revoked link as not_found', async () => {
      const response = await notFound(PLANS_LIST, { grantGuid }, 'Grant not found.');

      expect(response.body.error.message).toContain('Grant not found');
    });
  });

  describe(INBOX, () => {
    it('returns plans awaiting an answer, soonest first', async () => {
      const later = plan({ planGuid: responseGuid, startsAt: '2027-02-01T08:00:00Z', awaitingMyResponse: true, isMine: false });
      const data = parse(await call(INBOX, {}, successReply([plan({ awaitingMyResponse: true, isMine: false }), later])));

      expect(data.every((entry) => entry.awaitingMyResponse)).toBe(true);
      expect(data[0].startsAt < data[1].startsAt).toBe(true);
    });

    it('returns an empty inbox', async () => {
      const data = parse(await call(INBOX, {}, successReply([])));

      expect(data).toEqual([]);
    });

    it('surfaces a disabled partner coordination family as permission denied', async () => {
      const response = await deny(INBOX, {}, 'Partner coordination is not available to this company.');

      expect(response.body.error.message).toContain('not available');
    });
  });

  describe(PLAN_CREATE, () => {
    it('creates a plan and forwards every field', async () => {
      const args = { grantGuid, title: 'Breaker overhaul', startsAt, endsAt, kind: 'outage', impactSummary: 'Line out of service', workorderGuid };
      const data = parse(await call(PLAN_CREATE, args, successReply(plan())));

      expect(data.planGuid).toBe(planGuid);
      expect(data.status).toBe('planned');
      expect(data.workorderGuid).toBe(workorderGuid);
    });

    it('creates a plan with only the required fields', async () => {
      const args = { grantGuid, title: 'Switching', startsAt, endsAt };
      const data = parse(await call(PLAN_CREATE, args, successReply(plan({ title: 'Switching', impactSummary: null, workorderGuid: null }))));

      expect(data.kind).toBe('outage');
    });

    it('surfaces a missing WorkOrder.Create as permission denied', async () => {
      const response = await deny(PLAN_CREATE, { grantGuid, title: 'x', startsAt, endsAt }, 'Permission denied: WorkOrder.Create required');

      expect(response.body.error.message).toContain('WorkOrder.Create');
    });

    it('surfaces a partner without planAndComment on an inbound grant as permission denied', async () => {
      const response = await deny(PLAN_CREATE, { grantGuid, title: 'x', startsAt, endsAt }, 'Your company may not plan on this interface code.');

      expect(response.body.error.message).toContain('may not plan');
    });

    it('surfaces another company grant as not_found', async () => {
      const response = await notFound(PLAN_CREATE, { grantGuid, title: 'x', startsAt, endsAt }, 'Grant not found.');

      expect(response.body.error.message).toMatch(/^not_found:/);
    });

    it('surfaces an end before the start as a validation error', async () => {
      const response = await invalid(PLAN_CREATE, { grantGuid, title: 'x', startsAt: endsAt, endsAt: startsAt }, 'endsAt must be after startsAt.');

      expect(response.body.error.message).toContain('endsAt');
    });

    it('surfaces a window longer than 60 days as a validation error', async () => {
      const response = await invalid(PLAN_CREATE, { grantGuid, title: 'x', startsAt, endsAt: '2027-04-10T08:00:00Z' },
        'A plan may last at most 60 days.');

      expect(response.body.error.message).toContain('60 days');
    });

    it('surfaces another company work order as a validation error', async () => {
      const response = await invalid(PLAN_CREATE, { grantGuid, title: 'x', startsAt, endsAt, workorderGuid }, 'Work order not found.');

      expect(response.body.error.code).toBe(-32602);
    });

    it('surfaces an archived grant as a conflict', async () => {
      const response = await call(PLAN_CREATE, { grantGuid, title: 'x', startsAt, endsAt }, errorReply(-32602, 'Invalid params: The grant is archived.'));

      expect(response.body.error.message).toContain('archived');
    });
  });

  describe(PLAN_COMMENT, () => {
    it('adds a comment and returns the plan with it', async () => {
      const args = { planGuid, text: 'We will have crew on site.' };
      const data = parse(await call(PLAN_COMMENT, args, successReply(plan({
        responses: [{ responseGuid, kind: 'comment', text: 'We will have crew on site.', at: '2027-01-03T10:00:00Z',
          responderTenantName: 'Grid Co', isMine: true }],
      }))));

      expect(data.responses[0].kind).toBe('comment');
    });

    it('surfaces an empty comment as a validation error', async () => {
      const response = await invalid(PLAN_COMMENT, { planGuid, text: '' }, 'text is required.');

      expect(response.body.error.message).toContain('text');
    });

    it('surfaces an over-long comment as a validation error', async () => {
      const response = await invalid(PLAN_COMMENT, { planGuid, text: 'x'.repeat(1001) }, 'text must be at most 1000 characters.');

      expect(response.body.error.message).toContain('1000');
    });

    it('surfaces a plan the partner may not see as not_found', async () => {
      const response = await notFound(PLAN_COMMENT, { planGuid, text: 'Hello' }, 'Plan not found.');

      expect(response.body.error.message).toMatch(/^not_found:/);
    });
  });

  describe(PLAN_ACCEPT, () => {
    it('accepts the other side plan with an optional note', async () => {
      const args = { planGuid, text: 'Agreed' };
      const data = parse(await call(PLAN_ACCEPT, args, successReply(plan({ status: 'accepted', isMine: false, workorderGuid: null }))));

      expect(data.status).toBe('accepted');
    });

    it('accepts without a note', async () => {
      const data = parse(await call(PLAN_ACCEPT, { planGuid }, successReply(plan({ status: 'accepted', isMine: false }))));

      expect(data.status).toBe('accepted');
    });

    it('surfaces a missing WorkOrder.Approve as permission denied', async () => {
      const response = await deny(PLAN_ACCEPT, { planGuid }, 'Permission denied: WorkOrder.Approve required');

      expect(response.body.error.message).toContain('WorkOrder.Approve');
    });

    it('surfaces accepting your own plan as permission denied', async () => {
      const response = await deny(PLAN_ACCEPT, { planGuid }, 'Only the other company answers this plan.');

      expect(response.body.error.message).toContain('other company');
    });

    it('surfaces a cancelled plan as a conflict', async () => {
      const response = await invalid(PLAN_ACCEPT, { planGuid }, 'The plan is cancelled.');

      expect(response.body.error.message).toContain('cancelled');
    });

    it('surfaces a plan on a revoked link as not_found', async () => {
      const response = await notFound(PLAN_ACCEPT, { planGuid }, 'Plan not found.');

      expect(response.body.error.message).toMatch(/^not_found:/);
    });
  });

  describe(PLAN_SHIFT, () => {
    const proposed = { proposedStartsAt: '2027-01-17T08:00:00Z', proposedEndsAt: '2027-01-17T16:00:00Z' };

    it('requests a shift with the proposed window and a reason', async () => {
      const args = { planGuid, ...proposed, text: 'Our crew is away that week' };
      const data = parse(await call(PLAN_SHIFT, args, successReply(plan({
        status: 'shiftRequested', isMine: false,
        responses: [{ responseGuid, kind: 'requestShift', text: 'Our crew is away that week', ...proposed,
          at: '2027-01-03T10:00:00Z', responderTenantName: 'Grid Co', isMine: true }],
      }))));

      expect(data.status).toBe('shiftRequested');
      expect(data.responses[0].proposedStartsAt).toBe(proposed.proposedStartsAt);
    });

    it('surfaces a missing proposed end as a validation error', async () => {
      const response = await invalid(PLAN_SHIFT, { planGuid, proposedStartsAt: proposed.proposedStartsAt },
        'proposedStartsAt and proposedEndsAt are required.');

      expect(response.body.error.message).toContain('proposedEndsAt');
    });

    it('surfaces a shift request on your own plan as permission denied', async () => {
      const response = await deny(PLAN_SHIFT, { planGuid, ...proposed }, 'Only the other company answers this plan.');

      expect(response.body.error.message).toMatch(/^permission_denied:/);
    });

    it('surfaces a done plan as a conflict', async () => {
      const response = await invalid(PLAN_SHIFT, { planGuid, ...proposed }, 'The plan is done.');

      expect(response.body.error.message).toContain('done');
    });

    it('surfaces another company plan as not_found', async () => {
      const response = await notFound(PLAN_SHIFT, { planGuid, ...proposed }, 'Plan not found.');

      expect(response.body.error.message).toMatch(/^not_found:/);
    });
  });

  describe(NOTICE_IMPACT, () => {
    it('returns affected codes, partners and per-channel counts without phone numbers', async () => {
      const args = { codeGuid, startsAt, endsAt, channels: 19, recipientUserGuids: [userGuid], recipientRoleGuids: [roleGuid], includePartnerTenants: true };
      const data = parse(await call(NOTICE_IMPACT, args, successReply({
        code: { codeGuid, displayCode: '=GRD.T1', name: 'Tie line', criticality: 'A' }, startsAt, endsAt,
        affectedCodes: [{ codeGuid, displayCode: '=GRD.T1.Q1', name: 'Breaker', criticality: 'A' }],
        affectedCodeCount: 12, criticalityACount: 2, truncated: false,
        partnerTenants: [{ linkGuid, tenantName: 'Grid Co', interfaceLabel: 'Tie line 132 kV', displayCode: '=GRD.T1' }],
        recipientCount: 4, recipientsWithoutMobile: 1, recipientsWithoutEmail: 0, smsCount: 3, emailCount: 4,
        calendarInviteCount: 0, inAppCount: 4, teamsPostCount: 0,
        channelStatus: { inApp: true, email: true, calendarInvite: true, sms: false, teams: false },
      })));

      expect(data.smsCount).toBe(3);
      expect(data.partnerTenants[0].tenantName).toBe('Grid Co');
      expect(data.channelStatus.sms).toBe(false);
      expect(JSON.stringify(data)).not.toMatch(/phone|mobileNumber/i);
    });

    it('surfaces a company without Stakeholder Alerting as permission denied', async () => {
      const response = await deny(NOTICE_IMPACT, { codeGuid, startsAt, endsAt }, 'The Stakeholder Alerting feature is not available to this company.');

      expect(response.body.error.message).toContain('Stakeholder Alerting');
    });

    it('surfaces a missing Notification.Send as permission denied', async () => {
      const response = await deny(NOTICE_IMPACT, { codeGuid, startsAt, endsAt }, 'Permission denied: Notification.Send required');

      expect(response.body.error.message).toContain('Notification.Send');
    });

    it('surfaces another company code as not_found', async () => {
      const response = await notFound(NOTICE_IMPACT, { codeGuid, startsAt, endsAt }, 'Code not found.');

      expect(response.body.error.message).toMatch(/^not_found:/);
    });

    it('surfaces channel flags out of range as a validation error', async () => {
      const response = await invalid(NOTICE_IMPACT, { codeGuid, startsAt, endsAt, channels: 128 }, 'channels must be between 1 and 127.');

      expect(response.body.error.message).toContain('127');
    });
  });

  describe(NOTICE_SEND, () => {
    const required = { codeGuid, startsAt, endsAt, title: 'Planned outage', confirm: true };

    it('sends a confirmed notice and returns deliveries labelled without contact details', async () => {
      const args = { ...required, message: 'Line out 08-16', channels: 19, recipientUserGuids: [userGuid], includePartnerTenants: true, planGuid };
      const data = parse(await call(NOTICE_SEND, args, successReply({
        notice: noticeSummary, message: 'Line out 08-16', planGuid,
        deliveries: [
          { deliveryGuid, channel: 'email', status: 'sent', recipientLabel: 'Anna J.', isPartnerRecipient: false, error: null,
            sentAt: '2027-01-02T09:00:00Z', acknowledgedAt: '2027-01-02T09:05:00Z' },
          { deliveryGuid: responseGuid, channel: 'sms', status: 'notConfigured', recipientLabel: 'Grid Co', isPartnerRecipient: true,
            error: 'SMS gateway is off.', sentAt: null, acknowledgedAt: null },
        ],
      })));

      expect(data.notice.receipt.acknowledgedCount).toBe(1);
      expect(data.deliveries[1].status).toBe('notConfigured');
      expect(data.deliveries[1].recipientLabel).toBe('Grid Co');
      expect(data.deliveries[0]).not.toHaveProperty('email');
      expect(data.deliveries[0]).not.toHaveProperty('phone');
    });

    it('surfaces confirm=false as a validation error', async () => {
      const response = await invalid(NOTICE_SEND, { ...required, confirm: false }, 'confirm must be true after reviewing the impact.');

      expect(response.body.error.message).toContain('confirm');
    });

    it('surfaces a missing title as a validation error', async () => {
      const response = await invalid(NOTICE_SEND, { codeGuid, startsAt, endsAt, confirm: true }, 'title is required.');

      expect(response.body.error.code).toBe(-32602);
    });

    it('surfaces a message over 2000 characters as a validation error', async () => {
      const response = await invalid(NOTICE_SEND, { ...required, message: 'x'.repeat(2001) }, 'message must be at most 2000 characters.');

      expect(response.body.error.message).toContain('2000');
    });

    it('surfaces a plan from a third company as not_found', async () => {
      const response = await notFound(NOTICE_SEND, { ...required, planGuid }, 'Plan not found.');

      expect(response.body.error.message).toMatch(/^not_found:/);
    });

    it('surfaces a disabled alerting family as permission denied', async () => {
      const response = await deny(NOTICE_SEND, required, 'Stakeholder alerting is not available to this company.');

      expect(response.body.error.message).toContain('not available');
    });
  });

  describe(NOTICE_LIST, () => {
    it('returns notices newest first with receipts per channel', async () => {
      const data = parse(await call(NOTICE_LIST, {}, successReply([noticeSummary])));

      expect(data[0].receipt.channels.map((channel) => channel.channel)).toEqual(['email', 'sms']);
      expect(data[0]).not.toHaveProperty('id');
    });

    it('surfaces a missing Notification.View as permission denied', async () => {
      const response = await deny(NOTICE_LIST, {}, 'Permission denied: Notification.View required');

      expect(response.body.error.message).toContain('Notification.View');
    });
  });

  describe(WEATHER_CODES, () => {
    it('returns weather per located code with a Go/No-Go and icing risk, without lightning', async () => {
      const data = parse(await call(WEATHER_CODES, {}, successReply({
        generatedAtUtc: '2027-01-02T09:00:00Z', truncated: false,
        codes: [{ codeGuid, displayCode: '=GRD.T1', codeName: 'Tie line', criticality: 'A', available: true, windMs: 21.4,
          gustMs: 30.2, windDirectionDegrees: 250, temperatureC: -1.5, humidityPercent: 93, precipitationLikely: true,
          conditionText: 'Sleet', icingRisk: 'high', workWindow: 'noGo', impactText: 'Gusts above 25 m/s', maxWindMs: 18,
          maxGustMs: 25, icingSensitive: true, samplesEvaluated: 10, latitude: 64.1, longitude: -21.3, observedAtUtc: '2027-01-02T08:55:00Z' }],
      })));

      expect(data.codes[0].workWindow).toBe('noGo');
      expect(data.codes[0].icingRisk).toBe('high');
      expect(data.codes[0]).not.toHaveProperty('lightning');
    });

    it('surfaces a company without Weather Monitoring as permission denied', async () => {
      const response = await deny(WEATHER_CODES, {}, 'The Weather Monitoring and Industrial Coding features are required.');

      expect(response.body.error.message).toContain('Weather Monitoring');
    });

    it('surfaces a missing Weather.Read as permission denied', async () => {
      const response = await deny(WEATHER_CODES, {}, 'Permission denied: Weather.Read required');

      expect(response.body.error.message).toContain('Weather.Read');
    });
  });

  describe(CODE_WINDOW, () => {
    it('returns the work window with limiting factors and attribution', async () => {
      const args = { codeGuid, from: startsAt, to: endsAt };
      const data = parse(await call(CODE_WINDOW, args, successReply({
        codeGuid, displayCode: '=GRD.T1', fromUtc: startsAt, toUtc: endsAt, state: 'caution', impactText: 'Gusts near the limit',
        limitingFactors: ['gust'], maxWindMs: 18, maxGustMs: 25, peakWindMs: 15, peakGustMs: 24, forecastAvailable: true,
        samplesEvaluated: 4, windows: [], source: 'MET Norway', attribution: 'Data from MET Norway',
      })));

      expect(data.state).toBe('caution');
      expect(data.limitingFactors).toEqual(['gust']);
    });

    it('returns unknown with only the code GUID when there are no limits', async () => {
      const data = parse(await call(CODE_WINDOW, { codeGuid }, successReply({
        codeGuid, displayCode: '=GRD.T1', state: 'unknown', limitingFactors: [], maxWindMs: null, maxGustMs: null, windows: [],
      })));

      expect(data.state).toBe('unknown');
    });

    it('surfaces a window beyond the next 72 hours as a validation error', async () => {
      const response = await invalid(CODE_WINDOW, { codeGuid, from: '2027-03-01T00:00:00Z' }, 'The window must lie within the next 72 hours.');

      expect(response.body.error.message).toContain('72 hours');
    });

    it('surfaces another company code as not_found', async () => {
      const response = await notFound(CODE_WINDOW, { codeGuid }, 'Code not found.');

      expect(response.body.error.message).toMatch(/^not_found:/);
    });
  });

  describe(CODE_SEISMIC, () => {
    it('returns seismic activity near the code', async () => {
      const args = { codeGuid, days: 14, radiusKm: 100 };
      const data = parse(await call(CODE_SEISMIC, args, successReply({
        codeGuid, displayCode: '=GRD.T1',
        seismic: { sourceAvailable: true, source: 'Veður', events: [{ magnitude: 3.1, depthKm: 5.2, at: '2027-01-01T03:00:00Z' }] },
      })));

      expect(data.seismic.sourceAvailable).toBe(true);
      expect(data.seismic).not.toHaveProperty('sensorReadings');
    });

    it('surfaces days out of range as a validation error', async () => {
      const response = await invalid(CODE_SEISMIC, { codeGuid, days: 31 }, 'days must be between 1 and 30.');

      expect(response.body.error.message).toContain('days');
    });

    it('surfaces a radius out of range as a validation error', async () => {
      const response = await invalid(CODE_SEISMIC, { codeGuid, radiusKm: 2 }, 'radiusKm must be between 5 and 300.');

      expect(response.body.error.message).toContain('radiusKm');
    });

    it('surfaces another company code as not_found', async () => {
      const response = await notFound(CODE_SEISMIC, { codeGuid }, 'Code not found.');

      expect(response.body.error.message).toMatch(/^not_found:/);
    });
  });

  describe(SNAPSHOT, () => {
    it('stores a manual weather snapshot on the event', async () => {
      const args = { rcaGuid, eventGuid };
      const data = parse(await call(SNAPSHOT, args, successReply({
        snapshotGuid, eventGuid, codeGuid, displayCode: '=GRD.T1', latitude: 64.1, longitude: -21.3, windMs: 21.4, gustMs: 30.2,
        windDirectionDegrees: 250, temperatureC: -1.5, humidityPercent: 93, precipitationLikely: true, icingRisk: 'high',
        conditionText: 'Sleet', source: 'MET Norway', fetchedAtUtc: '2027-01-02T09:00:00Z', isManual: true,
      })));

      expect(data.isManual).toBe(true);
      expect(data.eventGuid).toBe(eventGuid);
    });

    it('surfaces a code without a geo reference as a validation error', async () => {
      const response = await invalid(SNAPSHOT, { rcaGuid, eventGuid }, 'The event code has no geo reference.');

      expect(response.body.error.message).toContain('geo reference');
    });

    it('surfaces a missing RootCauseAnalysis.Update as permission denied', async () => {
      const response = await deny(SNAPSHOT, { rcaGuid, eventGuid }, 'Permission denied: RootCauseAnalysis.Update required');

      expect(response.body.error.message).toContain('RootCauseAnalysis.Update');
    });

    it('surfaces an archived analysis as a conflict', async () => {
      const response = await invalid(SNAPSHOT, { rcaGuid, eventGuid }, 'The analysis is archived.');

      expect(response.body.error.message).toContain('archived');
    });

    it('surfaces another company analysis as not_found', async () => {
      const response = await notFound(SNAPSHOT, { rcaGuid, eventGuid }, 'Root cause analysis not found.');

      expect(response.body.error.message).toMatch(/^not_found:/);
    });
  });

  const tools = [
    { name: LINKS_LIST, args: {} },
    { name: GRANTS_LIST, args: { linkGuid } },
    { name: PLANS_LIST, args: { grantGuid } },
    { name: INBOX, args: {} },
    { name: PLAN_CREATE, args: { grantGuid, title: 'Breaker overhaul', startsAt, endsAt } },
    { name: PLAN_COMMENT, args: { planGuid, text: 'Noted' } },
    { name: PLAN_ACCEPT, args: { planGuid } },
    { name: PLAN_SHIFT, args: { planGuid, proposedStartsAt: startsAt, proposedEndsAt: endsAt } },
    { name: NOTICE_IMPACT, args: { codeGuid, startsAt, endsAt } },
    { name: NOTICE_SEND, args: { codeGuid, startsAt, endsAt, title: 'Planned outage', confirm: true } },
    { name: NOTICE_LIST, args: {} },
    { name: WEATHER_CODES, args: {} },
    { name: CODE_WINDOW, args: { codeGuid } },
    { name: CODE_SEISMIC, args: { codeGuid } },
    { name: SNAPSHOT, args: { rcaGuid, eventGuid } },
  ];
  describeJsonRpcCompliance(call, tools);
  describe401Unauthorized(BASE_URL, tools);
  describe503ServiceUnavailable(BASE_URL, tools);
});
