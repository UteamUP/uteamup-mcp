/**
 * Stock parts-list review and 3D scenes by code MCP tools: read a stored supplier .xlsx parts list for stock
 * without an asset, review the proposed part and code per row, apply the accepted rows or archive the review,
 * and list the 3D scenes that reference an industry code.
 *
 * Backend tool names:
 *   - uteamup_stock_parts_list_review_create / _get / _apply / _archive
 *   - uteamup_environment3d_scene_list_by_code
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

describe('Stock parts-list review and 3D scenes by code MCP tools', () => {
  const BASE_URL = 'https://api.test.com';
  const ACCESS_TOKEN = 'test_access_token_parts_list_review_scenes_by_code';
  const REVIEW_CREATE = 'uteamup_stock_parts_list_review_create';
  const REVIEW_GET = 'uteamup_stock_parts_list_review_get';
  const REVIEW_APPLY = 'uteamup_stock_parts_list_review_apply';
  const REVIEW_ARCHIVE = 'uteamup_stock_parts_list_review_archive';
  const SCENES_BY_CODE = 'uteamup_environment3d_scene_list_by_code';

  const sessionGuid = '99999999-0000-4000-8000-000000000001';
  const documentGuid = '99999999-0000-4000-8000-000000000002';
  const codeGuid = '99999999-0000-4000-8000-000000000003';
  const candidateGuid = '99999999-0000-4000-8000-000000000004';
  const otherCandidateGuid = '99999999-0000-4000-8000-000000000005';
  const partGuid = '99999999-0000-4000-8000-000000000006';
  const pageGuid = '99999999-0000-4000-8000-000000000007';
  const sceneGuid = '99999999-0000-4000-8000-000000000008';
  const otherSceneGuid = '99999999-0000-4000-8000-000000000009';
  const emptyGuid = '00000000-0000-0000-0000-000000000000';

  const sheetRow = (overrides = {}) => ({
    itemNumber: '1', partNumber: 'SEAL-01', description: 'Mechanical seal', quantity: 2,
    otherColumns: { Manufacturer: 'SKF', KKS: '=10LAB20AP001' },
    matchedPartGuid: partGuid, createNewPart: false, uncertaintyAcknowledged: false, ...overrides,
  });

  const candidate = (overrides = {}) => ({
    guid: candidateGuid, sourceRowKey: 'p0001/t0001/r00001', documentGuid, pageGuid, pageNumber: 1, tableNumber: 1,
    sourceRowNumber: 1, row: sheetRow(), originalRow: sheetRow(), matchedPartName: 'Mechanical seal',
    codeGuid, displayCode: '=10LAB20AP001', sourceText: '1 | SEAL-01 | Mechanical seal | 2', confidence: 1.0,
    flags: [], decision: 'pending', ...overrides,
  });

  const review = (overrides = {}) => ({
    sessionGuid, documentGuid, documentName: 'PM_8525_PID Part List - Rev02.xlsx', revision: 1,
    status: 'awaitingReview', applied: false, lastError: null, rows: [candidate()], ...overrides,
  });

  const applyRequest = (overrides = {}) => ({
    revision: 1,
    acknowledged: true,
    rows: [{ candidateGuid, matchedPartGuid: partGuid, createNewPart: false, codeGuid, description: null,
      partNumber: null, uncertaintyAcknowledged: false }],
    ...overrides,
  });

  beforeEach(() => nock.cleanAll());
  afterEach(() => nock.cleanAll());

  // Passing the args as expectedArgs makes nock match only when the proxy forwards them verbatim.
  const call = (tool, args, reply) => callMcpTool(BASE_URL, ACCESS_TOKEN, tool, args, reply, args);
  const parse = (response) => JSON.parse(response.body.result.content[0].text);
  const deny = (tool, args, message) => call(tool, args, errorReply(-32000, `permission_denied: ${message}`));
  const notFound = (tool, args, message) => call(tool, args, errorReply(-32000, `not_found: ${message}`));
  const invalid = (tool, args, message) => call(tool, args, errorReply(-32602, `Invalid params: ${message}`));
  const failed = (tool, args, message) => call(tool, args, errorReply(-32000, message));

  describe(REVIEW_CREATE, () => {
    it('reads a stored parts list into rows with the proposed part and code and no integer ids', async () => {
      const data = parse(await call(REVIEW_CREATE, { documentGuid, codeGuid }, successReply(review())));

      expect(data).toMatchObject({ sessionGuid, documentGuid, revision: 1, status: 'awaitingReview', applied: false });
      expect(data.rows[0]).toMatchObject({ guid: candidateGuid, codeGuid, displayCode: '=10LAB20AP001', decision: 'pending' });
      expect(data.rows[0].row).toMatchObject({ partNumber: 'SEAL-01', matchedPartGuid: partGuid, createNewPart: false });
      expect(data).not.toHaveProperty('id');
      expect(data.rows[0]).not.toHaveProperty('id');
      expect(data.rows[0]).not.toHaveProperty('partId');
    });

    it('reads without a code and proposes a new part when no part number matches', async () => {
      const data = parse(await call(REVIEW_CREATE, { documentGuid }, successReply(review({
        rows: [candidate({
          codeGuid: null, displayCode: null, matchedPartName: null,
          row: sheetRow({ matchedPartGuid: null, createNewPart: true }),
        })],
      }))));

      expect(data.rows[0].codeGuid).toBeNull();
      expect(data.rows[0].row.matchedPartGuid).toBeNull();
      expect(data.rows[0].row.createNewPart).toBe(true);
    });

    it('returns an empty row list for a sheet with a header and no parts', async () => {
      const data = parse(await call(REVIEW_CREATE, { documentGuid }, successReply(review({ rows: [] }))));

      expect(data.rows).toEqual([]);
    });

    it('carries row flags such as a foreign code and a missing quantity', async () => {
      const data = parse(await call(REVIEW_CREATE, { documentGuid, codeGuid }, successReply(review({
        rows: [candidate({ flags: ['foreign-code'] }),
          candidate({ guid: otherCandidateGuid, flags: ['quantity', 'uncertain-extraction'], row: sheetRow({ quantity: null }) })],
      }))));

      expect(data.rows[0].flags).toEqual(['foreign-code']);
      expect(data.rows[1].flags).toEqual(['quantity', 'uncertain-extraction']);
    });

    it('surfaces a document that is not an .xlsx parts list as a validation error', async () => {
      const response = await invalid(REVIEW_CREATE, { documentGuid }, 'The document is not an .xlsx parts list.');

      expect(response.body.error.message).toContain('.xlsx');
    });

    it('surfaces an empty documentGuid as a validation error', async () => {
      const response = await invalid(REVIEW_CREATE, { documentGuid: emptyGuid }, 'documentGuid must not be empty');

      expect(response.body.error.message).toContain('documentGuid');
    });

    it('surfaces a code outside the company as not_found', async () => {
      const response = await notFound(REVIEW_CREATE, { documentGuid, codeGuid }, `Code ${codeGuid} was not found.`);

      expect(response.body.error.message).toMatch(/^not_found:/);
    });

    it('surfaces a missing Document.View as permission denied', async () => {
      const response = await deny(REVIEW_CREATE, { documentGuid }, 'Permission denied: Document.View required');

      expect(response.body.error.message).toContain('Document.View');
    });

    it('surfaces a code without Industrial Coding as permission denied', async () => {
      const response = await deny(REVIEW_CREATE, { documentGuid, codeGuid }, 'The Industrial Coding feature is required.');

      expect(response.body.error.message).toContain('Industrial Coding');
    });

    it('surfaces a missing StockItem.Create as permission denied', async () => {
      const response = await deny(REVIEW_CREATE, { documentGuid }, 'Permission denied: StockItem.Create required');

      expect(response.body.error.message).toContain('StockItem.Create');
    });
  });

  describe(REVIEW_GET, () => {
    it('returns the review with its current revision', async () => {
      const data = parse(await call(REVIEW_GET, { sessionGuid }, successReply(review({ revision: 4 }))));

      expect(data.revision).toBe(4);
      expect(data.rows).toHaveLength(1);
    });

    it('returns the linked code and final part after apply', async () => {
      const data = parse(await call(REVIEW_GET, { sessionGuid }, successReply(review({
        status: 'completed', applied: true, revision: 2, rows: [candidate({ decision: 'approved' })],
      }))));

      expect(data.applied).toBe(true);
      expect(data.rows[0]).toMatchObject({ decision: 'approved', codeGuid });
    });

    it('returns null for a review the backend does not return', async () => {
      const response = await call(REVIEW_GET, { sessionGuid }, successReply(null));

      expect(response.body.error).toBeUndefined();
      expect(parse(response)).toBeNull();
    });

    it('surfaces another company or another review kind as not_found', async () => {
      const response = await notFound(REVIEW_GET, { sessionGuid }, `Review ${sessionGuid} was not found.`);

      expect(response.body.error.message).toMatch(/^not_found:/);
    });

    it('surfaces a missing Stock.View as permission denied', async () => {
      const response = await deny(REVIEW_GET, { sessionGuid }, 'Permission denied: Stock.View required');

      expect(response.body.error.message).toContain('Stock.View');
    });
  });

  describe(REVIEW_APPLY, () => {
    it('forwards the revision, acknowledgement and rows verbatim and returns the new revision', async () => {
      const request = applyRequest({
        rows: [
          ...applyRequest().rows,
          { candidateGuid: otherCandidateGuid, matchedPartGuid: null, createNewPart: true, codeGuid: null,
            description: 'Gasket, corrected', partNumber: 'GSK-02', uncertaintyAcknowledged: true },
        ],
      });
      const data = parse(await call(REVIEW_APPLY, { sessionGuid, request }, successReply({ success: true, revision: 2 })));

      expect(data).toEqual({ success: true, revision: 2 });
    });

    it('returns success without changes when a completed review is replayed', async () => {
      const data = parse(await call(REVIEW_APPLY, { sessionGuid, request: applyRequest({ revision: 2 }) },
        successReply({ success: true, revision: 2 })));

      expect(data.success).toBe(true);
    });

    it('returns success false with the reason for a flagged row without acknowledgement', async () => {
      const data = parse(await call(REVIEW_APPLY, { sessionGuid, request: applyRequest() },
        successReply({ success: false, reason: 'Row 1 has flags that must be acknowledged.', revision: 1 })));

      expect(data.success).toBe(false);
      expect(data.reason).toContain('acknowledged');
    });

    it('surfaces a stale revision as a conflict', async () => {
      const response = await failed(REVIEW_APPLY, { sessionGuid, request: applyRequest() },
        'conflict: The review changed; reload revision 3.');

      expect(response.body.error.message).toMatch(/^conflict:/);
    });

    it('surfaces a missing acknowledgement as a validation error', async () => {
      const response = await invalid(REVIEW_APPLY, { sessionGuid, request: applyRequest({ acknowledged: false }) },
        'acknowledged must be true');

      expect(response.body.error.message).toContain('acknowledged');
    });

    it('surfaces a row with both a matched part and a new part as a validation error', async () => {
      const request = applyRequest({ rows: [{ ...applyRequest().rows[0], createNewPart: true }] });
      const response = await invalid(REVIEW_APPLY, { sessionGuid, request },
        'Each row needs exactly one of matchedPartGuid or createNewPart.');

      expect(response.body.error.message).toContain('matchedPartGuid');
    });

    it('surfaces a candidate listed twice as a validation error', async () => {
      const request = applyRequest({ rows: [applyRequest().rows[0], applyRequest().rows[0]] });
      const response = await invalid(REVIEW_APPLY, { sessionGuid, request }, 'Each candidate may be listed once.');

      expect(response.body.error.message).toContain('once');
    });

    it('surfaces an unknown review as not_found', async () => {
      const response = await notFound(REVIEW_APPLY, { sessionGuid, request: applyRequest() }, `Review ${sessionGuid} was not found.`);

      expect(response.body.error.message).toMatch(/^not_found:/);
    });

    it('surfaces a new part without Part.Create as permission denied', async () => {
      const request = applyRequest({ rows: [{ ...applyRequest().rows[0], matchedPartGuid: null, createNewPart: true }] });
      const response = await deny(REVIEW_APPLY, { sessionGuid, request }, 'Permission denied: Part.Create required');

      expect(response.body.error.message).toContain('Part.Create');
    });

    it('surfaces a row code without Coding.Read as permission denied', async () => {
      const response = await deny(REVIEW_APPLY, { sessionGuid, request: applyRequest() }, 'Permission denied: Coding.Read required');

      expect(response.body.error.message).toContain('Coding.Read');
    });
  });

  describe(REVIEW_ARCHIVE, () => {
    it('archives the staging and returns true', async () => {
      const data = parse(await call(REVIEW_ARCHIVE, { sessionGuid }, successReply(true)));

      expect(data).toBe(true);
    });

    it('surfaces an unknown review as not_found', async () => {
      const response = await notFound(REVIEW_ARCHIVE, { sessionGuid }, `Review ${sessionGuid} was not found.`);

      expect(response.body.error.message).toMatch(/^not_found:/);
    });

    it('surfaces a missing StockItem.Create as permission denied', async () => {
      const response = await deny(REVIEW_ARCHIVE, { sessionGuid }, 'Permission denied: StockItem.Create required');

      expect(response.body.error.message).toContain('StockItem.Create');
    });
  });

  describe(SCENES_BY_CODE, () => {
    it('returns the scenes by name with sceneGuid and no integer ids', async () => {
      const data = parse(await call(SCENES_BY_CODE, { codeGuid }, successReply([
        { sceneGuid: otherSceneGuid, name: 'Hellisheiði field', templateKey: 'geothermal' },
        { sceneGuid, name: 'Reykjanes plant', templateKey: 'plant' },
      ])));

      expect(data.map((scene) => scene.name)).toEqual(['Hellisheiði field', 'Reykjanes plant']);
      expect(data[1]).toEqual({ sceneGuid, name: 'Reykjanes plant', templateKey: 'plant' });
      expect(data[0]).not.toHaveProperty('id');
      expect(data[0]).not.toHaveProperty('sceneId');
    });

    it('returns an empty list for a code no scene in use references', async () => {
      const data = parse(await call(SCENES_BY_CODE, { codeGuid }, successReply([])));

      expect(data).toEqual([]);
    });

    it('surfaces an empty codeGuid as a validation error', async () => {
      const response = await invalid(SCENES_BY_CODE, { codeGuid: emptyGuid }, 'codeGuid must not be empty');

      expect(response.body.error.message).toContain('codeGuid');
    });

    it('surfaces another company code as not_found', async () => {
      const response = await notFound(SCENES_BY_CODE, { codeGuid }, 'Code not found.');

      expect(response.body.error.message).toMatch(/^not_found:/);
    });

    it('surfaces a tenant without 3D Environment as permission denied', async () => {
      const response = await deny(SCENES_BY_CODE, { codeGuid }, 'The 3D Environment feature is required.');

      expect(response.body.error.message).toContain('3D Environment');
    });

    it('surfaces a missing DigitalTwin.View as permission denied', async () => {
      const response = await deny(SCENES_BY_CODE, { codeGuid }, 'Permission denied: DigitalTwin.View required');

      expect(response.body.error.message).toContain('DigitalTwin.View');
    });

    it('surfaces a missing Coding.Read as permission denied', async () => {
      const response = await deny(SCENES_BY_CODE, { codeGuid }, 'Permission denied: Coding.Read required');

      expect(response.body.error.message).toContain('Coding.Read');
    });
  });

  const tools = [
    { name: REVIEW_CREATE, args: { documentGuid } },
    { name: REVIEW_GET, args: { sessionGuid } },
    { name: REVIEW_APPLY, args: { sessionGuid, request: applyRequest() } },
    { name: REVIEW_ARCHIVE, args: { sessionGuid } },
    { name: SCENES_BY_CODE, args: { codeGuid } },
  ];
  describeJsonRpcCompliance(call, tools);
  describe401Unauthorized(BASE_URL, tools);
  describe503ServiceUnavailable(BASE_URL, tools);
});
