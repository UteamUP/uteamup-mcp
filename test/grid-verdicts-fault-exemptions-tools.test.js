/**
 * Grid verdicts and code-tree fault exceptions MCP tools: the plant mode, risk class and work tone for one industry
 * code or a batch of work orders, and the code-tree faults a company has marked as accepted exceptions.
 *
 * Backend tool names:
 *   - uteamup_grid_state_verdict / uteamup_grid_state_workorder_verdicts
 *   - uteamup_codecatalog_fault_exemption_list / _add / _remove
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

describe('Grid verdict and code-tree fault exception MCP tools', () => {
  const BASE_URL = 'https://api.test.com';
  const ACCESS_TOKEN = 'test_access_token_grid_verdicts_fault_exemptions';
  const VERDICT = 'uteamup_grid_state_verdict';
  const WORKORDER_VERDICTS = 'uteamup_grid_state_workorder_verdicts';
  const EXEMPTION_LIST = 'uteamup_codecatalog_fault_exemption_list';
  const EXEMPTION_ADD = 'uteamup_codecatalog_fault_exemption_add';
  const EXEMPTION_REMOVE = 'uteamup_codecatalog_fault_exemption_remove';

  const codeGuid = '88888888-0000-4000-8000-000000000001';
  const plantGuid = '88888888-0000-4000-8000-000000000002';
  const workorderGuid = '88888888-0000-4000-8000-000000000003';
  const otherWorkorderGuid = '88888888-0000-4000-8000-000000000004';
  const exemptionGuid = '88888888-0000-4000-8000-000000000005';
  const codingSystemGuid = '88888888-0000-4000-8000-000000000006';
  const userGuid = '88888888-0000-4000-8000-000000000007';
  const date = '2026-12-14';

  const verdict = (overrides = {}) => ({
    codeGuid, displayCode: 'FOL 1MAV10', plantGuid, plantShortCode: 'FOL', plantMode: 'weakened',
    riskClass: 'unit', tone: 'plan', reason: 'Weakened: Unit → Plan', ...overrides,
  });

  const exemption = (overrides = {}) => ({
    exemptionGuid, codeGuid, displayCode: 'FOL 1MAV10', faultKind: 'duplicate', reason: 'Legacy code kept on purpose',
    markedByUserGuid: userGuid, markedByName: 'Jónas', markedAt: '2026-12-13T10:00:00Z', ...overrides,
  });

  beforeEach(() => nock.cleanAll());
  afterEach(() => nock.cleanAll());

  // Passing the args as expectedArgs makes nock match only when the proxy forwards them verbatim.
  const call = (tool, args, reply) => callMcpTool(BASE_URL, ACCESS_TOKEN, tool, args, reply, args);
  const parse = (response) => JSON.parse(response.body.result.content[0].text);
  const deny = (tool, args, message) => call(tool, args, errorReply(-32000, `permission_denied: ${message}`));
  const notFound = (tool, args, message) => call(tool, args, errorReply(-32000, `not_found: ${message}`));
  const invalid = (tool, args, message) => call(tool, args, errorReply(-32602, `Invalid params: ${message}`));

  describe(VERDICT, () => {
    it('returns the plant mode, risk class, tone and reason with no integer ids', async () => {
      const data = parse(await call(VERDICT, { codeGuid, date }, successReply(verdict())));

      expect(data).toMatchObject({ plantMode: 'weakened', riskClass: 'unit', tone: 'plan', reason: 'Weakened: Unit → Plan' });
      expect(data).not.toHaveProperty('id');
      expect(data).not.toHaveProperty('plantId');
    });

    it('defaults the date when none is passed', async () => {
      const data = parse(await call(VERDICT, { codeGuid }, successReply(verdict({ plantMode: 'normal', tone: 'free', reason: 'Normal: Unit → Free' }))));

      expect(data.tone).toBe('free');
    });

    it('returns null plant fields, risk class, tone and reason for a code in no plant', async () => {
      const data = parse(await call(VERDICT, { codeGuid }, successReply(verdict({
        plantGuid: null, plantShortCode: null, plantMode: null, riskClass: null, tone: null, reason: null,
      }))));

      expect(data.displayCode).toBe('FOL 1MAV10');
      expect(data.plantGuid).toBeNull();
      expect(data.tone).toBeNull();
    });

    it('surfaces an empty codeGuid as a validation error', async () => {
      const response = await invalid(VERDICT, { codeGuid: '00000000-0000-0000-0000-000000000000' }, 'codeGuid must not be empty');

      expect(response.body.error.message).toContain('codeGuid');
    });

    it('surfaces a malformed date as a validation error', async () => {
      const response = await invalid(VERDICT, { codeGuid, date: '14.12.2026' }, 'date must be YYYY-MM-DD');

      expect(response.body.error.message).toContain('date');
    });

    it('surfaces another company code as not_found', async () => {
      const response = await notFound(VERDICT, { codeGuid }, `Code ${codeGuid} was not found.`);

      expect(response.body.error.message).toMatch(/^not_found:/);
    });

    it('surfaces a tenant without Power Grid Operations as permission denied', async () => {
      const response = await deny(VERDICT, { codeGuid }, 'The Power Grid Operations feature is required.');

      expect(response.body.error.message).toContain('Power Grid Operations');
    });

    it('surfaces a missing Coding.Read as permission denied', async () => {
      const response = await deny(VERDICT, { codeGuid }, 'Permission denied: Coding.Read required');

      expect(response.body.error.message).toContain('Coding.Read');
    });
  });

  describe(WORKORDER_VERDICTS, () => {
    it('returns items in request order with the work order GUID on each', async () => {
      const args = { workorderGuids: [otherWorkorderGuid, workorderGuid], date };
      const data = parse(await call(WORKORDER_VERDICTS, args, successReply({
        items: [
          { workorderGuid: otherWorkorderGuid, ...verdict({ tone: 'forbidden', riskClass: 'plant', reason: 'Weakened: Plant → Forbidden' }) },
          { workorderGuid, ...verdict() },
        ],
      })));

      expect(data.items.map((item) => item.workorderGuid)).toEqual([otherWorkorderGuid, workorderGuid]);
      expect(data.items[0].tone).toBe('forbidden');
      expect(data.items[0]).not.toHaveProperty('id');
      expect(data.items[0]).not.toHaveProperty('workorderId');
    });

    it('leaves out unknown and other-company work orders', async () => {
      const args = { workorderGuids: [workorderGuid, otherWorkorderGuid] };
      const data = parse(await call(WORKORDER_VERDICTS, args, successReply({ items: [{ workorderGuid, ...verdict() }] })));

      expect(data.items).toHaveLength(1);
      expect(data.items[0].workorderGuid).toBe(workorderGuid);
    });

    it('returns null verdict fields for a work order without a code', async () => {
      const data = parse(await call(WORKORDER_VERDICTS, { workorderGuids: [workorderGuid] }, successReply({
        items: [{ workorderGuid, codeGuid: null, displayCode: null, plantGuid: null, plantShortCode: null,
          plantMode: null, riskClass: null, tone: null, reason: null }],
      })));

      expect(data.items[0].codeGuid).toBeNull();
      expect(data.items[0].tone).toBeNull();
    });

    it('forwards a full batch of 200 work orders', async () => {
      const workorderGuids = Array.from({ length: 200 }, () => workorderGuid);
      const data = parse(await call(WORKORDER_VERDICTS, { workorderGuids }, successReply({ items: [{ workorderGuid, ...verdict() }] })));

      expect(data.items).toHaveLength(1);
    });

    it('surfaces more than 200 work orders as a validation error', async () => {
      const workorderGuids = Array.from({ length: 201 }, () => workorderGuid);
      const response = await invalid(WORKORDER_VERDICTS, { workorderGuids }, 'workorderGuids: at most 200 work orders.');

      expect(response.body.error.message).toContain('200');
    });

    it('surfaces an empty list as a validation error', async () => {
      const response = await invalid(WORKORDER_VERDICTS, { workorderGuids: [] }, 'workorderGuids is required.');

      expect(response.body.error.message).toContain('workorderGuids');
    });

    it('surfaces a missing WorkOrder.View as permission denied', async () => {
      const response = await deny(WORKORDER_VERDICTS, { workorderGuids: [workorderGuid] }, 'Permission denied: WorkOrder.View required');

      expect(response.body.error.message).toContain('WorkOrder.View');
    });
  });

  describe(EXEMPTION_LIST, () => {
    it('returns the marked faults with who marked them and no integer ids', async () => {
      const data = parse(await call(EXEMPTION_LIST, {}, successReply([
        exemption(),
        exemption({ exemptionGuid: plantGuid, faultKind: 'invalidFormat', reason: 'Vendor tag format' }),
      ])));

      expect(data.map((row) => row.faultKind)).toEqual(['duplicate', 'invalidFormat']);
      expect(data[0].markedByName).toBe('Jónas');
      expect(data[0]).not.toHaveProperty('id');
      expect(data[0]).not.toHaveProperty('codeCatalogEntryId');
    });

    it('forwards the coding system and code filters', async () => {
      const data = parse(await call(EXEMPTION_LIST, { codingSystemGuid, codeGuid }, successReply([exemption()])));

      expect(data[0].codeGuid).toBe(codeGuid);
    });

    it('returns an empty list when nothing is marked', async () => {
      const data = parse(await call(EXEMPTION_LIST, { codeGuid }, successReply([])));

      expect(data).toEqual([]);
    });

    it('surfaces a tenant without Industrial Coding as permission denied', async () => {
      const response = await deny(EXEMPTION_LIST, {}, 'The Industrial Coding feature is required.');

      expect(response.body.error.message).toContain('Industrial Coding');
    });
  });

  describe(EXEMPTION_ADD, () => {
    it.each(['duplicate', 'invalidFormat', 'misplaced', 'provisional'])('marks a %s fault', async (faultKind) => {
      const args = { codeGuid, faultKind, reason: 'Legacy code kept on purpose' };
      const data = parse(await call(EXEMPTION_ADD, args, successReply(exemption({ faultKind }))));

      expect(data.faultKind).toBe(faultKind);
      expect(data.exemptionGuid).toBe(exemptionGuid);
    });

    it('surfaces an unknown fault kind as a validation error', async () => {
      const response = await invalid(EXEMPTION_ADD, { codeGuid, faultKind: 'orphan', reason: 'x' },
        'faultKind must be duplicate, invalidFormat, misplaced or provisional.');

      expect(response.body.error.message).toContain('faultKind');
    });

    it('surfaces an empty or over-long reason as a validation error', async () => {
      const response = await invalid(EXEMPTION_ADD, { codeGuid, faultKind: 'duplicate', reason: 'x'.repeat(501) },
        'reason must be 1 to 500 characters.');

      expect(response.body.error.message).toContain('reason');
    });

    it('surfaces another company code as not_found', async () => {
      const response = await notFound(EXEMPTION_ADD, { codeGuid, faultKind: 'duplicate', reason: 'x' }, 'Code not found.');

      expect(response.body.error.message).toMatch(/^not_found:/);
    });

    it('surfaces a fault already marked as a duplicate resource', async () => {
      const response = await call(EXEMPTION_ADD, { codeGuid, faultKind: 'duplicate', reason: 'x' },
        errorReply(-32000, 'duplicate_resource: This fault is already marked as an exception.'));

      expect(response.body.error.message).toMatch(/^duplicate_resource:/);
    });

    it('surfaces a missing Coding.Update as permission denied', async () => {
      const response = await deny(EXEMPTION_ADD, { codeGuid, faultKind: 'duplicate', reason: 'x' },
        'Permission denied: Coding.Update required');

      expect(response.body.error.message).toContain('Coding.Update');
    });
  });

  describe(EXEMPTION_REMOVE, () => {
    it('removes the mark and returns true', async () => {
      const data = parse(await call(EXEMPTION_REMOVE, { exemptionGuid }, successReply(true)));

      expect(data).toBe(true);
    });

    it('surfaces another company exemption as not_found', async () => {
      const response = await notFound(EXEMPTION_REMOVE, { exemptionGuid }, `Exemption ${exemptionGuid} was not found.`);

      expect(response.body.error.message).toMatch(/^not_found:/);
    });

    it('surfaces an empty exemptionGuid as a validation error', async () => {
      const response = await invalid(EXEMPTION_REMOVE, { exemptionGuid: '00000000-0000-0000-0000-000000000000' },
        'exemptionGuid must not be empty');

      expect(response.body.error.message).toContain('exemptionGuid');
    });

    it('surfaces a missing Coding.Update as permission denied', async () => {
      const response = await deny(EXEMPTION_REMOVE, { exemptionGuid }, 'Permission denied: Coding.Update required');

      expect(response.body.error.message).toContain('Coding.Update');
    });
  });

  const tools = [
    { name: VERDICT, args: { codeGuid } },
    { name: WORKORDER_VERDICTS, args: { workorderGuids: [workorderGuid] } },
    { name: EXEMPTION_LIST, args: {} },
    { name: EXEMPTION_ADD, args: { codeGuid, faultKind: 'duplicate', reason: 'Legacy code kept on purpose' } },
    { name: EXEMPTION_REMOVE, args: { exemptionGuid } },
  ];
  describeJsonRpcCompliance(call, tools);
  describe401Unauthorized(BASE_URL, tools);
  describe503ServiceUnavailable(BASE_URL, tools);
});
