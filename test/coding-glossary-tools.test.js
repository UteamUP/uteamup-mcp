/**
 * Industry coding glossary MCP tools.
 *
 * Backend tools (CodingGlossaryTools.cs):
 *   - UteamupCodingglossaryList    → uteamup_codingglossary_list
 *   - UteamupCodingglossaryCreate  → uteamup_codingglossary_create
 *   - UteamupCodingglossaryUpdate  → uteamup_codingglossary_update
 *   - UteamupCodingglossaryRemove  → uteamup_codingglossary_remove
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

describe('Coding glossary MCP tools', () => {
  const BASE_URL = 'https://api.test.com';
  const ACCESS_TOKEN = 'test_access_token_coding_glossary';
  const LIST = 'uteamup_codingglossary_list';
  const CREATE = 'uteamup_codingglossary_create';
  const UPDATE = 'uteamup_codingglossary_update';
  const REMOVE = 'uteamup_codingglossary_remove';

  const termGuid = '77777777-0000-4000-8000-000000000001';
  const lac = {
    guid: termGuid,
    term: 'LAC',
    definition: 'Feedwater pump system',
    updatedAt: '2026-12-10T09:00:00Z',
  };

  beforeEach(() => nock.cleanAll());
  afterEach(() => nock.cleanAll());

  // Passing the args as expectedArgs makes nock match only when the proxy forwards them verbatim.
  const call = (tool, args, reply) => callMcpTool(BASE_URL, ACCESS_TOKEN, tool, args, reply, args);
  const parse = (response) => JSON.parse(response.body.result.content[0].text);

  describe(LIST, () => {
    it('returns the glossary terms in order', async () => {
      const terms = [lac, { ...lac, guid: '77777777-0000-4000-8000-000000000002', term: 'MKA', definition: 'Generator' }];

      const data = parse(await call(LIST, {}, successReply(terms)));

      expect(data.map((t) => t.term)).toEqual(['LAC', 'MKA']);
      expect(data[0]).not.toHaveProperty('id');
    });

    it('forwards the search text verbatim', async () => {
      const data = parse(await call(LIST, { query: 'pump' }, successReply([lac])));

      expect(data).toHaveLength(1);
    });

    it('returns an empty list for an empty glossary', async () => {
      const data = parse(await call(LIST, {}, successReply([])));

      expect(data).toEqual([]);
    });

    it('surfaces a missing Coding.Read as permission denied', async () => {
      const response = await call(LIST, {},
        errorReply(-32000, 'permission_denied: Permission denied: Coding.Read required'));

      expect(response.body.error.message).toContain('Coding.Read');
    });
  });

  describe(CREATE, () => {
    it('forwards term and definition and returns the new term', async () => {
      const args = { term: 'LAC', definition: 'Feedwater pump system' };

      const data = parse(await call(CREATE, args, successReply(lac)));

      expect(data.guid).toBe(termGuid);
      expect(data.term).toBe('LAC');
    });

    it('surfaces a duplicate term as duplicate_resource', async () => {
      const response = await call(CREATE, { term: 'LAC', definition: 'Again' },
        errorReply(-32000, "duplicate_resource: The glossary already has the term 'LAC'."));

      expect(response.body.error.message).toMatch(/^duplicate_resource:/);
    });

    it('surfaces an empty term as invalid_argument', async () => {
      const response = await call(CREATE, { term: '', definition: 'Something' },
        errorReply(-32000, 'invalid_argument: Term is required.'));

      expect(response.body.error.message).toMatch(/^invalid_argument:/);
    });
  });

  describe(UPDATE, () => {
    it('forwards the term GUID with the new values', async () => {
      const args = { termGuid, term: 'LAC', definition: 'Feedwater pumps' };

      const data = parse(await call(UPDATE, args, successReply({ ...lac, definition: 'Feedwater pumps' })));

      expect(data.definition).toBe('Feedwater pumps');
    });

    it('surfaces a term outside the tenant as not_found', async () => {
      const response = await call(UPDATE, { termGuid, term: 'LAC', definition: 'x' },
        errorReply(-32000, `not_found: Glossary term ${termGuid} not found.`));

      expect(response.body.error.message).toMatch(/^not_found:/);
    });
  });

  describe(REMOVE, () => {
    it('removes a glossary line by GUID', async () => {
      const response = await call(REMOVE, { termGuid }, successReply(true));

      expect(parse(response)).toBe(true);
    });

    it('surfaces a read-only caller as permission denied', async () => {
      const response = await call(REMOVE, { termGuid },
        errorReply(-32000, 'permission_denied: Permission denied: Coding.Update required'));

      expect(response.body.error.message).toContain('Coding.Update');
    });
  });

  const tools = [
    { name: LIST, args: { query: 'pump' } },
    { name: CREATE, args: { term: 'LAC', definition: 'Feedwater pump system' } },
    { name: UPDATE, args: { termGuid, term: 'LAC', definition: 'Feedwater pumps' } },
    { name: REMOVE, args: { termGuid } },
  ];
  describeJsonRpcCompliance(call, tools);
  describe401Unauthorized(BASE_URL, tools);
  describe503ServiceUnavailable(BASE_URL, tools);
});
