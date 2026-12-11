/**
 * Document intake MCP tools (drawings, documents and SharePoint batch intake).
 *
 * Backend tools (DocumentIntakeTools.cs):
 *   - UteamupDocumentimportSharepointPreview → uteamup_documentimport_sharepoint_preview
 *   - UteamupDocumentimportSharepointCommit  → uteamup_documentimport_sharepoint_commit
 *   - UteamupDocumentPhotos                  → uteamup_document_photos
 *   - UteamupDocumentplacementAttachMany     → uteamup_documentplacement_attach_many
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

describe('Document intake MCP tools', () => {
  const BASE_URL = 'https://api.test.com';
  const ACCESS_TOKEN = 'test_access_token_document_intake';
  const PREVIEW = 'uteamup_documentimport_sharepoint_preview';
  const COMMIT = 'uteamup_documentimport_sharepoint_commit';
  const PHOTOS = 'uteamup_document_photos';
  const ATTACH_MANY = 'uteamup_documentplacement_attach_many';

  const codeGuid = '88888888-0000-4000-8000-000000000001';
  const documentGuid = '88888888-0000-4000-8000-000000000002';
  const categoryGuid = '88888888-0000-4000-8000-000000000003';

  beforeEach(() => nock.cleanAll());
  afterEach(() => nock.cleanAll());

  // Passing the args as expectedArgs makes nock match only when the proxy forwards them verbatim.
  const call = (tool, args, reply) => callMcpTool(BASE_URL, ACCESS_TOKEN, tool, args, reply, args);
  const parse = (response) => JSON.parse(response.body.result.content[0].text);

  describe(PREVIEW, () => {
    const previewItem = {
      itemId: 'item-1',
      driveId: 'drive-1',
      name: '2401-1-32001_DW(0BFA01)_2.0.pdf',
      webUrl: 'https://contoso.sharepoint.com/item-1',
      itemPath: 'Projects/Krokur/2401-1-32001_DW(0BFA01)_2.0.pdf',
      sizeBytes: 1024,
      lastModifiedAt: '2026-11-01T00:00:00Z',
      alreadyImported: false,
      existingDocumentGuid: null,
      suggestedTitle: '2401-1-32001 DW(0BFA01)',
      suggestedKind: 'drawing',
      suggestedCategoryGuid: categoryGuid,
      suggestedRevision: '2.0',
      suggestedAuthor: null,
      suggestedLocationGuid: null,
      suggestedLocationName: null,
      codes: [{ text: '0BFA01', codeGuid, inTree: true }],
    };

    it('returns the folder files with parsed suggestions', async () => {
      const data = parse(await call(PREVIEW, { folderPath: 'Projects/Krokur' },
        successReply({ folderPath: 'Projects/Krokur', items: [previewItem] })));

      expect(data.folderPath).toBe('Projects/Krokur');
      expect(data.items[0].suggestedKind).toBe('drawing');
      expect(data.items[0].suggestedRevision).toBe('2.0');
      expect(data.items[0].codes[0]).toEqual({ text: '0BFA01', codeGuid, inTree: true });
      expect(data.items[0]).not.toHaveProperty('id');
    });

    it('lists the library root when no folder is given', async () => {
      const data = parse(await call(PREVIEW, {}, successReply({ folderPath: '', items: [] })));

      expect(data.items).toEqual([]);
    });

    it('surfaces a missing SharePoint connection as not_found', async () => {
      const response = await call(PREVIEW, { folderPath: 'Projects' },
        errorReply(-32000, 'not_found: No SharePoint connection found.'));

      expect(response.body.error.message).toMatch(/^not_found:/);
    });

    it('surfaces a missing Document.Create as permission denied', async () => {
      const response = await call(PREVIEW, { folderPath: 'Projects' },
        errorReply(-32000, 'permission_denied: Permission denied: Document.Create required'));

      expect(response.body.error.message).toContain('Document.Create');
    });
  });

  describe(COMMIT, () => {
    const items = [{ itemId: 'item-1', title: 'Pump drawing', kind: 'drawing', revision: '2.0', codeGuids: [codeGuid] }];

    it('forwards the chosen items and returns created and skipped files', async () => {
      const reply = {
        created: [{ itemId: 'item-1', documentGuid }],
        skipped: [{ itemId: 'item-2', reason: 'alreadyImported' }],
        codesIgnored: false,
      };

      const data = parse(await call(COMMIT, { folderPath: 'Projects/Krokur', items }, successReply(reply)));

      expect(data.created).toEqual([{ itemId: 'item-1', documentGuid }]);
      expect(data.skipped[0].reason).toBe('alreadyImported');
    });

    it('reports codes ignored without Coding.Update', async () => {
      const data = parse(await call(COMMIT, { folderPath: 'Projects/Krokur', items },
        successReply({ created: [{ itemId: 'item-1', documentGuid }], skipped: [], codesIgnored: true })));

      expect(data.codesIgnored).toBe(true);
    });

    it('surfaces a code from another company as invalid_argument', async () => {
      const response = await call(COMMIT, { folderPath: 'Projects/Krokur', items },
        errorReply(-32000, 'invalid_argument: One or more code references were not found in this company.'));

      expect(response.body.error.message).toMatch(/^invalid_argument:/);
    });

    it('surfaces more than 200 items as invalid_argument', async () => {
      const many = Array.from({ length: 201 }, (_, i) => ({ itemId: `item-${i}`, codeGuids: [] }));

      const response = await call(COMMIT, { items: many },
        errorReply(-32000, 'invalid_argument: At most 200 files can be imported at once.'));

      expect(response.body.error.message).toContain('200');
    });
  });

  describe(PHOTOS, () => {
    const photo = {
      documentGuid,
      title: 'Pump house',
      capturedAt: '2026-09-01T10:00:00Z',
      capturedAtSource: 'exif',
      thumbnailUrl: null,
      sha256: 'abc',
      duplicateCount: 2,
      codes: [{ codeGuid, displayCode: '1KRO 0BFA01' }],
    };

    it('forwards the filters and returns a page with counts', async () => {
      const args = { from: '2026-09-01T00:00:00Z', to: '2026-10-01T00:00:00Z', untaggedOnly: false, page: 1, pageSize: 50 };

      const data = parse(await call(PHOTOS, args, successReply({ items: [photo], totalCount: 1, untaggedCount: 0, periods: null })));

      expect(data.totalCount).toBe(1);
      expect(data.items[0].duplicateCount).toBe(2);
      expect(data.items[0].codes[0].codeGuid).toBe(codeGuid);
    });

    it('returns project stages as periods', async () => {
      const periods = [{ stageGuid: '88888888-0000-4000-8000-000000000009', name: 'Foundation', start: '2026-05-01T00:00:00Z', end: '2026-06-01T00:00:00Z' }];

      const data = parse(await call(PHOTOS, { projectGuid: '88888888-0000-4000-8000-000000000008' },
        successReply({ items: [], totalCount: 0, untaggedCount: 0, periods })));

      expect(data.periods[0].name).toBe('Foundation');
    });

    it('surfaces a page size above 200 as invalid_argument', async () => {
      const response = await call(PHOTOS, { pageSize: 500 },
        errorReply(-32000, 'invalid_argument: pageSize must be between 1 and 200.'));

      expect(response.body.error.message).toMatch(/^invalid_argument:/);
    });
  });

  describe(ATTACH_MANY, () => {
    it('forwards the code and documents and returns the counts', async () => {
      const data = parse(await call(ATTACH_MANY, { codeGuid, documentGuids: [documentGuid] },
        successReply({ attached: 1, alreadyAttached: 0, notFound: 0 })));

      expect(data).toEqual({ attached: 1, alreadyAttached: 0, notFound: 0 });
    });

    it('counts documents outside the company as not found', async () => {
      const data = parse(await call(ATTACH_MANY, { codeGuid, documentGuids: [documentGuid] },
        successReply({ attached: 0, alreadyAttached: 0, notFound: 1 })));

      expect(data.notFound).toBe(1);
    });

    it('surfaces a code outside the company as not_found', async () => {
      const response = await call(ATTACH_MANY, { codeGuid, documentGuids: [documentGuid] },
        errorReply(-32000, 'not_found: Industry code not found in your company.'));

      expect(response.body.error.message).toMatch(/^not_found:/);
    });

    it('surfaces a missing Coding.Update as permission denied', async () => {
      const response = await call(ATTACH_MANY, { codeGuid, documentGuids: [documentGuid] },
        errorReply(-32000, 'permission_denied: Permission denied: Coding.Update required'));

      expect(response.body.error.message).toContain('Coding.Update');
    });
  });

  const tools = [
    { name: PREVIEW, args: { folderPath: 'Projects/Krokur' } },
    { name: COMMIT, args: { folderPath: 'Projects/Krokur', items: [{ itemId: 'item-1', codeGuids: [] }] } },
    { name: PHOTOS, args: { untaggedOnly: true } },
    { name: ATTACH_MANY, args: { codeGuid, documentGuids: [documentGuid] } },
  ];
  describeJsonRpcCompliance(call, tools);
  describe401Unauthorized(BASE_URL, tools);
  describe503ServiceUnavailable(BASE_URL, tools);
});
