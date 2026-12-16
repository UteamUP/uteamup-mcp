/**
 * Industry coding Phase 3 MCP tools (journal measurement suggestions, email intake,
 * cost baseline, spare parts used-on codes and the maintenance book).
 *
 * Backend tool names:
 *   - uteamup_journal_measurement_suggestions_list
 *   - uteamup_journal_measurement_suggestion_confirm
 *   - uteamup_journal_measurement_suggestion_reject
 *   - uteamup_documentimport_email_inbox
 *   - uteamup_documentimport_email_take_in
 *   - uteamup_documentimport_email_list_by_code
 *   - uteamup_costbaseline_list / _create / _update / _archive / _restore
 *   - uteamup_stock_item_used_on_codes
 *   - uteamup_maintenanceplan_book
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

describe('Industry coding Phase 3 MCP tools', () => {
  const BASE_URL = 'https://api.test.com';
  const ACCESS_TOKEN = 'test_access_token_industry_coding_phase3';
  const SUGGESTIONS_LIST = 'uteamup_journal_measurement_suggestions_list';
  const SUGGESTION_CONFIRM = 'uteamup_journal_measurement_suggestion_confirm';
  const SUGGESTION_REJECT = 'uteamup_journal_measurement_suggestion_reject';
  const EMAIL_INBOX = 'uteamup_documentimport_email_inbox';
  const EMAIL_TAKE_IN = 'uteamup_documentimport_email_take_in';
  const EMAIL_BY_CODE = 'uteamup_documentimport_email_list_by_code';
  const COST_LIST = 'uteamup_costbaseline_list';
  const COST_CREATE = 'uteamup_costbaseline_create';
  const COST_UPDATE = 'uteamup_costbaseline_update';
  const COST_ARCHIVE = 'uteamup_costbaseline_archive';
  const COST_RESTORE = 'uteamup_costbaseline_restore';
  const USED_ON_CODES = 'uteamup_stock_item_used_on_codes';
  const BOOK = 'uteamup_maintenanceplan_book';

  const suggestionGuid = '99999999-0000-4000-8000-000000000001';
  const journalGuid = '99999999-0000-4000-8000-000000000002';
  const codeGuid = '99999999-0000-4000-8000-000000000003';
  const assetGuid = '99999999-0000-4000-8000-000000000004';
  const attributeGuid = '99999999-0000-4000-8000-000000000005';
  const meterReadingGuid = '99999999-0000-4000-8000-000000000006';
  const documentGuid = '99999999-0000-4000-8000-000000000007';
  const observationGuid = '99999999-0000-4000-8000-000000000008';
  const partGuid = '99999999-0000-4000-8000-000000000009';
  const vendorGuid = '99999999-0000-4000-8000-00000000000a';
  const stockItemGuid = '99999999-0000-4000-8000-00000000000b';
  const itemGuid = '99999999-0000-4000-8000-00000000000c';

  beforeEach(() => nock.cleanAll());
  afterEach(() => nock.cleanAll());

  // Passing the args as expectedArgs makes nock match only when the proxy forwards them verbatim.
  const call = (tool, args, reply) => callMcpTool(BASE_URL, ACCESS_TOKEN, tool, args, reply, args);
  const parse = (response) => JSON.parse(response.body.result.content[0].text);

  describe(SUGGESTIONS_LIST, () => {
    const suggestion = {
      suggestionGuid,
      journalGuid,
      journalTitle: 'Night shift',
      journalDate: '2026-12-01T00:00:00Z',
      codeGuid,
      displayCode: '1KRO 0LAC10 AP001',
      assetGuid,
      assetName: 'Feed pump 1',
      attributeGuid,
      attributeName: 'Discharge pressure',
      value: 12.5,
      unit: 'bar',
      rawText: '0LAC10 AP001 discharge 12.5 bar',
      status: 'pending',
    };

    it('forwards the filters and returns a page of pending suggestions', async () => {
      const args = { status: 'pending', journalGuid, page: 1, pageSize: 50 };

      const data = parse(await call(SUGGESTIONS_LIST, args, successReply({ items: [suggestion], totalCount: 1 })));

      expect(data.totalCount).toBe(1);
      expect(data.items[0].value).toBe(12.5);
      expect(data.items[0].unit).toBe('bar');
      expect(data.items[0].codeGuid).toBe(codeGuid);
      expect(data.items[0]).not.toHaveProperty('id');
    });

    it('returns an empty page when nothing matches', async () => {
      const data = parse(await call(SUGGESTIONS_LIST, { status: 'all' }, successReply({ items: [], totalCount: 0 })));

      expect(data).toEqual({ items: [], totalCount: 0 });
    });

    it('surfaces an unknown status as invalid_argument', async () => {
      const response = await call(SUGGESTIONS_LIST, { status: 'maybe' },
        errorReply(-32000, 'invalid_argument: status must be pending, confirmed, rejected or all.'));

      expect(response.body.error.message).toMatch(/^invalid_argument:/);
    });

    it('surfaces a missing Journal.View as permission denied', async () => {
      const response = await call(SUGGESTIONS_LIST, { status: 'pending' },
        errorReply(-32000, 'permission_denied: Permission denied: Journal.View required'));

      expect(response.body.error.message).toContain('Journal.View');
    });
  });

  describe(SUGGESTION_CONFIRM, () => {
    it('confirms with a corrected value and returns the new reading', async () => {
      const args = { suggestionGuid, value: 12.7, readingAt: '2026-12-01T06:00:00Z' };

      const data = parse(await call(SUGGESTION_CONFIRM, args, successReply({ suggestionGuid, meterReadingGuid })));

      expect(data).toEqual({ suggestionGuid, meterReadingGuid });
    });

    it('confirms the parsed value when no correction is given', async () => {
      const data = parse(await call(SUGGESTION_CONFIRM, { suggestionGuid },
        successReply({ suggestionGuid, meterReadingGuid })));

      expect(data.meterReadingGuid).toBe(meterReadingGuid);
    });

    it('surfaces a suggestion that is no longer pending as a conflict', async () => {
      const response = await call(SUGGESTION_CONFIRM, { suggestionGuid },
        errorReply(-32000, 'conflict: The suggestion is no longer pending.'));

      expect(response.body.error.message).toMatch(/^conflict:/);
    });

    it('surfaces a suggestion from another company as not_found', async () => {
      const response = await call(SUGGESTION_CONFIRM, { suggestionGuid },
        errorReply(-32000, 'not_found: Measurement suggestion not found.'));

      expect(response.body.error.message).toMatch(/^not_found:/);
    });

    it('surfaces a missing MeterReading.Update as permission denied', async () => {
      const response = await call(SUGGESTION_CONFIRM, { suggestionGuid },
        errorReply(-32000, 'permission_denied: Permission denied: MeterReading.Update required'));

      expect(response.body.error.message).toContain('MeterReading.Update');
    });
  });

  describe(SUGGESTION_REJECT, () => {
    it('rejects the suggestion and returns its status', async () => {
      const data = parse(await call(SUGGESTION_REJECT, { suggestionGuid },
        successReply({ suggestionGuid, status: 'rejected' })));

      expect(data).toEqual({ suggestionGuid, status: 'rejected' });
    });

    it('surfaces a suggestion that is no longer pending as a conflict', async () => {
      const response = await call(SUGGESTION_REJECT, { suggestionGuid },
        errorReply(-32000, 'conflict: The suggestion is no longer pending.'));

      expect(response.body.error.message).toMatch(/^conflict:/);
    });

    it('surfaces a missing Journal.Update as permission denied', async () => {
      const response = await call(SUGGESTION_REJECT, { suggestionGuid },
        errorReply(-32000, 'permission_denied: Permission denied: Journal.Update required'));

      expect(response.body.error.message).toContain('Journal.Update');
    });
  });

  describe(EMAIL_INBOX, () => {
    const email = {
      documentGuid,
      subject: 'Quote for 0LAC10 AP001 seal kit',
      senderName: 'Vendor Sales',
      senderEmail: 'sales@vendor.example',
      sentAt: '2026-11-30T09:00:00Z',
      attachmentCount: 2,
      detectedCodes: [{ text: '0LAC10 AP001', codeGuid, inTree: true }, { text: '0XYZ99', codeGuid: null, inTree: false }],
      status: 'pending',
    };

    it('lists pending emails with detected codes', async () => {
      const data = parse(await call(EMAIL_INBOX, { status: 'pending' }, successReply([email])));

      expect(data).toHaveLength(1);
      expect(data[0].attachmentCount).toBe(2);
      expect(data[0].detectedCodes[0]).toEqual({ text: '0LAC10 AP001', codeGuid, inTree: true });
      expect(data[0].detectedCodes[1].inTree).toBe(false);
    });

    it('lists every email when status is all', async () => {
      const data = parse(await call(EMAIL_INBOX, { status: 'all' }, successReply([{ ...email, status: 'takenIn' }])));

      expect(data[0].status).toBe('takenIn');
    });

    it('surfaces a missing Document.View as permission denied', async () => {
      const response = await call(EMAIL_INBOX, { status: 'pending' },
        errorReply(-32000, 'permission_denied: Permission denied: Document.View required'));

      expect(response.body.error.message).toContain('Document.View');
    });
  });

  describe(EMAIL_BY_CODE, () => {
    it('lists the emails taken in onto a code and the codes below it', async () => {
      const data = parse(await call(EMAIL_BY_CODE, { codeGuid }, successReply([
        { documentGuid, subject: 'Quote for 0LAC10 AP001 seal kit', senderName: 'Vendor Sales', senderEmail: 'sales@vendor.example',
          sentAt: '2026-11-30T09:00:00Z', attachmentCount: 2, detectedCodes: [], status: 'takenIn' },
      ])));

      expect(data).toHaveLength(1);
      expect(data[0]).toMatchObject({ documentGuid, attachmentCount: 2, status: 'takenIn' });
      expect(data[0]).not.toHaveProperty('id');
    });

    it('returns an empty list for a code outside the company', async () => {
      expect(parse(await call(EMAIL_BY_CODE, { codeGuid }, successReply([])))).toEqual([]);
    });

    it('surfaces a missing Coding.Read as permission denied and an empty code GUID as invalid_argument', async () => {
      const denied = await call(EMAIL_BY_CODE, { codeGuid }, errorReply(-32000, 'permission_denied: Coding.Read is required to list emails by code.'));
      const invalid = await call(EMAIL_BY_CODE, { codeGuid: '00000000-0000-0000-0000-000000000000' }, errorReply(-32000, 'invalid_argument: Code GUID must not be empty.'));

      expect(denied.body.error.message).toMatch(/^permission_denied:/);
      expect(invalid.body.error.message).toMatch(/^invalid_argument:/);
    });
  });

  describe(EMAIL_TAKE_IN, () => {
    it('forwards the codes and returns the taken-in email', async () => {
      const data = parse(await call(EMAIL_TAKE_IN, { documentGuid, codeGuids: [codeGuid] },
        successReply({ documentGuid, status: 'takenIn', attachedCodes: 1 })));

      expect(data.documentGuid).toBe(documentGuid);
      expect(data.status).toBe('takenIn');
    });

    it('surfaces a code from another company as invalid_argument', async () => {
      const response = await call(EMAIL_TAKE_IN, { documentGuid, codeGuids: [codeGuid] },
        errorReply(-32000, 'invalid_argument: One or more code references were not found in this company.'));

      expect(response.body.error.message).toMatch(/^invalid_argument:/);
    });

    it('surfaces an email that is not an intake document as not_found', async () => {
      const response = await call(EMAIL_TAKE_IN, { documentGuid, codeGuids: [codeGuid] },
        errorReply(-32000, 'not_found: Email intake document not found.'));

      expect(response.body.error.message).toMatch(/^not_found:/);
    });

    it('surfaces a missing Coding.Update as permission denied', async () => {
      const response = await call(EMAIL_TAKE_IN, { documentGuid, codeGuids: [codeGuid] },
        errorReply(-32000, 'permission_denied: Permission denied: Coding.Update required'));

      expect(response.body.error.message).toContain('Coding.Update');
    });
  });

  const observation = {
    observationGuid,
    description: 'Mechanical seal kit',
    partGuid,
    partName: 'Seal kit 45 mm',
    vendorGuid,
    vendorName: 'Vendor ehf.',
    codeGuid,
    displayCode: '1KRO 0LAC10 AP001',
    unitPrice: 1250.5,
    currency: 'EUR',
    unit: 'pcs',
    sourceDocumentGuid: documentGuid,
    observedAt: '2026-11-30T00:00:00Z',
    isArchived: false,
  };
  const observationBody = {
    description: 'Mechanical seal kit',
    unitPrice: 1250.5,
    currency: 'EUR',
    unit: 'pcs',
    observedAt: '2026-11-30T00:00:00Z',
    partGuid,
    vendorGuid,
    codeGuid,
    sourceDocumentGuid: documentGuid,
  };

  describe(COST_LIST, () => {
    it('forwards the filters and returns a page of observations', async () => {
      const args = { codeGuid, includeChildCodes: true, q: 'seal', includeArchived: false, page: 1, pageSize: 50 };

      const data = parse(await call(COST_LIST, args, successReply({ items: [observation], totalCount: 1 })));

      expect(data.totalCount).toBe(1);
      expect(data.items[0].unitPrice).toBe(1250.5);
      expect(data.items[0].currency).toBe('EUR');
      expect(data.items[0]).not.toHaveProperty('id');
    });

    it('returns archived rows only when asked', async () => {
      const data = parse(await call(COST_LIST, { includeArchived: true },
        successReply({ items: [{ ...observation, isArchived: true }], totalCount: 1 })));

      expect(data.items[0].isArchived).toBe(true);
    });

    it('surfaces a missing Part.View as permission denied', async () => {
      const response = await call(COST_LIST, {},
        errorReply(-32000, 'permission_denied: Permission denied: Part.View required'));

      expect(response.body.error.message).toContain('Part.View');
    });
  });

  describe(COST_CREATE, () => {
    it('creates an observation and returns it', async () => {
      const data = parse(await call(COST_CREATE, observationBody, successReply(observation)));

      expect(data.observationGuid).toBe(observationGuid);
      expect(data.description).toBe('Mechanical seal kit');
    });

    it('accepts a free-text vendor name without a vendor record', async () => {
      const args = { description: 'Gasket', unitPrice: 12.0, currency: 'ISK', unit: 'pcs', vendorName: 'Local shop' };

      const data = parse(await call(COST_CREATE, args,
        successReply({ ...observation, description: 'Gasket', vendorGuid: null, vendorName: 'Local shop' })));

      expect(data.vendorGuid).toBeNull();
      expect(data.vendorName).toBe('Local shop');
    });

    it('surfaces a negative price as invalid_argument', async () => {
      const response = await call(COST_CREATE, { ...observationBody, unitPrice: -1 },
        errorReply(-32000, 'invalid_argument: unitPrice must be zero or more.'));

      expect(response.body.error.message).toMatch(/^invalid_argument:/);
    });

    it('surfaces a missing Part.Create as permission denied', async () => {
      const response = await call(COST_CREATE, observationBody,
        errorReply(-32000, 'permission_denied: Permission denied: Part.Create required'));

      expect(response.body.error.message).toContain('Part.Create');
    });
  });

  describe(COST_UPDATE, () => {
    it('forwards the observation and the new fields', async () => {
      const data = parse(await call(COST_UPDATE, { observationGuid, ...observationBody, unitPrice: 1300.0 },
        successReply({ ...observation, unitPrice: 1300 })));

      expect(data.unitPrice).toBe(1300);
    });

    it('surfaces an observation from another company as not_found', async () => {
      const response = await call(COST_UPDATE, { observationGuid, ...observationBody },
        errorReply(-32000, 'not_found: Cost observation not found.'));

      expect(response.body.error.message).toMatch(/^not_found:/);
    });

    it('surfaces a missing Part.Update as permission denied', async () => {
      const response = await call(COST_UPDATE, { observationGuid, ...observationBody },
        errorReply(-32000, 'permission_denied: Permission denied: Part.Update required'));

      expect(response.body.error.message).toContain('Part.Update');
    });
  });

  describe(COST_ARCHIVE, () => {
    it('archives the observation', async () => {
      const data = parse(await call(COST_ARCHIVE, { observationGuid },
        successReply({ ...observation, isArchived: true })));

      expect(data.isArchived).toBe(true);
    });

    it('surfaces a missing Part.Update as permission denied', async () => {
      const response = await call(COST_ARCHIVE, { observationGuid },
        errorReply(-32000, 'permission_denied: Permission denied: Part.Update required'));

      expect(response.body.error.message).toContain('Part.Update');
    });
  });

  describe(COST_RESTORE, () => {
    it('restores the observation', async () => {
      const data = parse(await call(COST_RESTORE, { observationGuid }, successReply(observation)));

      expect(data.isArchived).toBe(false);
    });

    it('surfaces an observation from another company as not_found', async () => {
      const response = await call(COST_RESTORE, { observationGuid },
        errorReply(-32000, 'not_found: Cost observation not found.'));

      expect(response.body.error.message).toMatch(/^not_found:/);
    });
  });

  describe(USED_ON_CODES, () => {
    it('returns the codes with the first drawing link', async () => {
      const row = {
        codeGuid,
        displayCode: '1KRO 0LAC10 AP001',
        name: 'Feed pump 1',
        assetGuid,
        assetName: 'Feed pump 1',
        drawing: { documentGuid, pageNumber: 3 },
      };

      const data = parse(await call(USED_ON_CODES, { stockItemGuid }, successReply([row])));

      expect(data[0].drawing).toEqual({ documentGuid, pageNumber: 3 });
      expect(data[0]).not.toHaveProperty('id');
    });

    it('returns codes without a drawing as null', async () => {
      const data = parse(await call(USED_ON_CODES, { stockItemGuid },
        successReply([{ codeGuid, displayCode: '0LAC10', name: 'Pump', assetGuid, assetName: 'Pump', drawing: null }])));

      expect(data[0].drawing).toBeNull();
    });

    it('surfaces a stock item from another company as not_found', async () => {
      const response = await call(USED_ON_CODES, { stockItemGuid },
        errorReply(-32000, 'not_found: Stock item not found.'));

      expect(response.body.error.message).toMatch(/^not_found:/);
    });

    it('surfaces a missing Coding.Read as permission denied', async () => {
      const response = await call(USED_ON_CODES, { stockItemGuid },
        errorReply(-32000, 'permission_denied: Permission denied: Coding.Read required'));

      expect(response.body.error.message).toContain('Coding.Read');
    });
  });

  describe(BOOK, () => {
    const book = {
      codeGuid,
      displayCode: '1KRO 0LAC10 AP001',
      name: 'Feed pump 1',
      assetGuid,
      assetName: 'Feed pump 1',
      manufacturer: 'Grundfos',
      model: 'CR 45',
      keySpecs: [{ name: 'Flow', value: '45 m3/h' }],
      groups: [{
        key: 'operatingHours',
        label: 'Operating hours',
        items: [{
          itemGuid,
          name: 'Replace mechanical seal',
          frequencyLabel: 'Every 8000 h',
          meterIntervalValue: 8000,
          meterUnit: 'h',
          calendarIntervalDays: null,
          manualDocumentGuid: documentGuid,
          manualDocumentTitle: 'CR 45 manual',
          manualPageNumber: 42,
          parts: [{ partGuid, name: 'Seal kit', partNumber: null, inStock: false, missingPartNumber: true }],
          nextDueAt: '2027-03-01T00:00:00Z',
        }],
      }],
    };

    it('returns the grouped maintenance book for the code', async () => {
      const data = parse(await call(BOOK, { codeGuid }, successReply(book)));

      expect(data.groups[0].key).toBe('operatingHours');
      expect(data.groups[0].items[0].manualPageNumber).toBe(42);
      expect(data.groups[0].items[0].parts[0].missingPartNumber).toBe(true);
      expect(data.keySpecs[0]).toEqual({ name: 'Flow', value: '45 m3/h' });
    });

    it('returns empty groups for a code without plans', async () => {
      const data = parse(await call(BOOK, { codeGuid },
        successReply({ ...book, assetGuid: null, assetName: null, keySpecs: [], groups: [] })));

      expect(data.groups).toEqual([]);
      expect(data.assetGuid).toBeNull();
    });

    it('surfaces a code from another company as not_found', async () => {
      const response = await call(BOOK, { codeGuid },
        errorReply(-32000, 'not_found: Industry code not found in your company.'));

      expect(response.body.error.message).toMatch(/^not_found:/);
    });

    it('surfaces a missing MaintenancePlan.View as permission denied', async () => {
      const response = await call(BOOK, { codeGuid },
        errorReply(-32000, 'permission_denied: Permission denied: MaintenancePlan.View required'));

      expect(response.body.error.message).toContain('MaintenancePlan.View');
    });
  });

  const tools = [
    { name: SUGGESTIONS_LIST, args: { status: 'pending' } },
    { name: SUGGESTION_CONFIRM, args: { suggestionGuid } },
    { name: SUGGESTION_REJECT, args: { suggestionGuid } },
    { name: EMAIL_INBOX, args: { status: 'pending' } },
    { name: EMAIL_BY_CODE, args: { codeGuid } },
    { name: EMAIL_TAKE_IN, args: { documentGuid, codeGuids: [codeGuid] } },
    { name: COST_LIST, args: { includeChildCodes: true } },
    { name: COST_CREATE, args: observationBody },
    { name: COST_UPDATE, args: { observationGuid, ...observationBody } },
    { name: COST_ARCHIVE, args: { observationGuid } },
    { name: COST_RESTORE, args: { observationGuid } },
    { name: USED_ON_CODES, args: { stockItemGuid } },
    { name: BOOK, args: { codeGuid } },
  ];
  describeJsonRpcCompliance(call, tools);
  describe401Unauthorized(BASE_URL, tools);
  describe503ServiceUnavailable(BASE_URL, tools);
});
