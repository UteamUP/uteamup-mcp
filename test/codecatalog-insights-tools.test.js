/**
 * Code 360°, code requirements and criticality priority list MCP tools.
 *
 * Backend tools (CodingSystemTools.cs):
 *   - UteamupCodecatalogOverview          → uteamup_codecatalog_overview
 *   - UteamupCodecatalogRequirements      → uteamup_codecatalog_requirements
 *   - UteamupCodecatalogSetRequirements   → uteamup_codecatalog_set_requirements
 *   - UteamupCodecatalogCriticalityQueue  → uteamup_codecatalog_criticality_queue
 *
 * Generic-proxy pattern (nock-mocked backend; no real network calls). The proxy must forward
 * the GUID-only arguments verbatim and pass backend results and errors through unchanged.
 */

'use strict';

const nock = require('nock');
const { callMcpTool, successReply, errorReply } = require('./helpers/mcp-test-helpers');
const {
  describeJsonRpcCompliance,
  describe401Unauthorized,
  describe503ServiceUnavailable,
} = require('./helpers/mcp-error-tests');

describe('Code catalog insight MCP tools', () => {
  const BASE_URL = 'https://api.test.com';
  const ACCESS_TOKEN = 'test_access_token_codecatalog_insights';
  const OVERVIEW = 'uteamup_codecatalog_overview';
  const REQUIREMENTS = 'uteamup_codecatalog_requirements';
  const SET_REQUIREMENTS = 'uteamup_codecatalog_set_requirements';
  const QUEUE = 'uteamup_codecatalog_criticality_queue';

  const entryGuid = 'cccccccc-0000-4000-8000-000000000001';
  const skillGuid = '55555555-0000-4000-8000-000000000001';
  const certificateGuid = '66666666-0000-4000-8000-000000000001';

  beforeEach(() => nock.cleanAll());
  afterEach(() => nock.cleanAll());

  // Passing the args as expectedArgs makes nock match only when the proxy forwards them verbatim.
  const call = (tool, args, reply) => callMcpTool(BASE_URL, ACCESS_TOKEN, tool, args, reply, args);
  const parse = (response) => JSON.parse(response.body.result.content[0].text);

  const inheritedCriticality = {
    criticality: 'A',
    ownCriticality: null,
    isInherited: true,
    sourceEntryGuid: 'cccccccc-0000-4000-8000-000000000000',
    sourceDisplayCode: '=A1',
    rank: 1,
  };

  describe(OVERVIEW, () => {
    it('returns the rolled-up Code 360° for a code GUID', async () => {
      const overview = {
        entryGuid,
        displayCode: '=A1 PU01',
        name: 'Feedwater pump 1',
        subcodeCount: 12,
        linkedAssetCount: 4,
        isProvisional: false,
        criticality: inheritedCriticality,
        requirements: [],
        openWorkorderCount: 3,
        openAlertCount: 1,
        drawingCount: 2,
        hotspotCount: 5,
        meterCount: 1,
        stockItemCount: 7,
        maintenancePlanCount: 2,
        imageCount: 9,
        highlights: [
          { category: 'workorder', guid: 'aaaaaaaa-0000-4000-8000-000000000001', title: 'Replace seal', status: 'Open' },
        ],
      };

      const response = await call(OVERVIEW, { entryGuid }, successReply(overview));

      expect(response.status).toBe(200);
      const data = parse(response);
      expect(data.displayCode).toBe('=A1 PU01');
      expect(data.criticality.isInherited).toBe(true);
      expect(data.criticality.sourceDisplayCode).toBe('=A1');
      expect(data.highlights).toHaveLength(1);
    });

    it('keeps null counts for record kinds the caller may not see', async () => {
      const response = await call(OVERVIEW, { entryGuid }, successReply({
        entryGuid,
        displayCode: '=A1',
        openWorkorderCount: null,
        openAlertCount: null,
        stockItemCount: null,
        maintenancePlanCount: null,
        highlights: [],
      }));

      const data = parse(response);
      expect(data.openWorkorderCount).toBeNull();
      expect(data.openAlertCount).toBeNull();
      expect(data.highlights).toEqual([]);
    });

    it('surfaces a code outside the tenant as a not_found error', async () => {
      const response = await call(OVERVIEW, { entryGuid },
        errorReply(-32000, `not_found: Code catalog entry ${entryGuid} not found.`));

      expect(response.body.error).toBeDefined();
      expect(response.body.error.message).toMatch(/^not_found:/);
    });

    it('forwards only the code GUID and returns no integer id', async () => {
      // Regression guard: the tenant comes from the Bearer token. nock matches the exact
      // arguments, so a proxy that injected a tenant or an integer id would not match.
      const response = await call(OVERVIEW, { entryGuid }, successReply({ entryGuid, displayCode: '=A1' }));

      expect(response.status).toBe(200);
      expect(parse(response)).not.toHaveProperty('id');
    });
  });

  describe(REQUIREMENTS, () => {
    it('returns own and inherited skills and certificates', async () => {
      const requirements = {
        entryGuid,
        requirements: [
          { kind: 'skill', guid: skillGuid, name: 'Welding', minimumProficiencyLevel: 3, isInherited: false, sourceEntryGuid: entryGuid, sourceDisplayCode: '=A1 PU01' },
          { kind: 'certificate', guid: certificateGuid, name: 'High voltage', minimumProficiencyLevel: null, isInherited: true, sourceEntryGuid: inheritedCriticality.sourceEntryGuid, sourceDisplayCode: '=A1' },
        ],
      };

      const data = parse(await call(REQUIREMENTS, { entryGuid }, successReply(requirements)));

      expect(data.requirements).toHaveLength(2);
      expect(data.requirements[1].isInherited).toBe(true);
    });

    it('returns an empty list when nothing is required', async () => {
      const data = parse(await call(REQUIREMENTS, { entryGuid }, successReply({ entryGuid, requirements: [] })));

      expect(data.requirements).toEqual([]);
    });
  });

  describe(SET_REQUIREMENTS, () => {
    it('forwards the skill and certificate lists verbatim', async () => {
      const args = {
        entryGuid,
        model: {
          skills: [{ skillGuid, minimumProficiencyLevel: 3 }],
          certificateGuids: [certificateGuid],
        },
      };

      const response = await call(SET_REQUIREMENTS, args, successReply({ entryGuid, requirements: [] }));

      expect(response.status).toBe(200);
      expect(parse(response).entryGuid).toBe(entryGuid);
    });

    it('forwards empty lists, which clear the code\'s own requirements', async () => {
      const args = { entryGuid, model: { skills: [], certificateGuids: [] } };

      const response = await call(SET_REQUIREMENTS, args, successReply({ entryGuid, requirements: [] }));

      expect(parse(response).requirements).toEqual([]);
    });

    it('surfaces a foreign skill as invalid_argument', async () => {
      const args = { entryGuid, model: { skills: [{ skillGuid }], certificateGuids: [] } };

      const response = await call(SET_REQUIREMENTS, args,
        errorReply(-32000, 'invalid_argument: A skill or certificate does not exist in this company.'));

      expect(response.body.error.message).toMatch(/^invalid_argument:/);
    });

    it('surfaces a read-only caller as permission denied', async () => {
      const args = { entryGuid, model: { skills: [], certificateGuids: [] } };

      const response = await call(SET_REQUIREMENTS, args,
        errorReply(-32000, 'permission_denied: Permission denied: Coding.Update required'));

      expect(response.body.error.message).toContain('Coding.Update');
    });
  });

  describe(QUEUE, () => {
    const queueItem = {
      kind: 'workorder',
      guid: 'aaaaaaaa-0000-4000-8000-000000000002',
      title: 'Bearing noise',
      status: 'Open',
      date: '2026-12-11T08:00:00Z',
      entryGuid,
      displayCode: '=A1 PU01',
      entryName: 'Feedwater pump 1',
      assetGuid: 'bbbbbbbb-0000-4000-8000-000000000001',
      criticality: inheritedCriticality,
    };

    it('forwards every filter verbatim and returns the ranked page', async () => {
      const args = { page: 2, pageSize: 10, criticality: 'A', kind: 'workorder', search: 'pump' };

      const response = await call(QUEUE, args, successReply({
        items: [queueItem],
        totalCount: 11,
        page: 2,
        pageSize: 10,
        countsByRank: { 1: 11, 2: 4, 9: 1 },
        isTruncated: false,
      }));

      const data = parse(response);
      expect(data.items[0].criticality.criticality).toBe('A');
      expect(data.countsByRank['1']).toBe(11);
      expect(data.isTruncated).toBe(false);
    });

    it('works without any filter', async () => {
      const response = await call(QUEUE, {}, successReply({
        items: [], totalCount: 0, page: 1, pageSize: 25, countsByRank: {}, isTruncated: false,
      }));

      expect(parse(response).items).toEqual([]);
    });

    it('surfaces an invalid class filter as invalid_argument', async () => {
      const response = await call(QUEUE, { criticality: 'E' },
        errorReply(-32000, 'invalid_argument: Criticality must be A, B, C, D or none.'));

      expect(response.body.error.message).toMatch(/^invalid_argument:/);
    });
  });

  const tools = [
    { name: OVERVIEW, args: { entryGuid } },
    { name: REQUIREMENTS, args: { entryGuid } },
    { name: SET_REQUIREMENTS, args: { entryGuid, model: { skills: [], certificateGuids: [] } } },
    { name: QUEUE, args: { page: 1, pageSize: 25 } },
  ];
  describeJsonRpcCompliance(call, tools);
  describe401Unauthorized(BASE_URL, tools);
  describe503ServiceUnavailable(BASE_URL, tools);
});
