'use strict';

const nock = require('nock');
const { callMcpTool, successReply } = require('./helpers/mcp-test-helpers');

describe('document placement preview', () => {
  beforeAll(() => nock.disableNetConnect());
  afterAll(() => nock.enableNetConnect());
  afterEach(() => nock.cleanAll());

  it('forwards public references only and preserves uncertainty and first-page provenance', async () => {
    const sources = [
      { documentGuid: '03a35ec1-5cc1-432f-b305-be71239e0b93', version: 2 },
      { documentGuid: 'f69ab001-88b3-48e2-85bd-2b046b46c051', version: 1 }
    ];
    const report = { maturity: 'Preview', codingIncluded: false, requiresReview: true, suggested: 1, needsReview: 1,
      documents: [
        { ...sources[0], outcome: 'Suggested', assetGuid: 'f3b8ccaf-f57e-49d7-9636-bcb4a515b049',
          assetName: 'Pump', usedFirstPage: true, evidence: [{ field: 'SerialNumber', origin: 'CachedPage', page: 1 }] },
        { ...sources[1], outcome: 'Ambiguous', usedFirstPage: false, assetGuid: null, evidence: [] }
      ] };
    const response = await callMcpTool('https://api.test.com', 'test-key', 'UteamupDocumentPlacePreview',
      { sources }, successReply(report), { sources });
    expect(response.status).toBe(200);
    expect(JSON.parse(response.body.result.content[0].text)).toEqual(report);
    expect(nock.isDone()).toBe(true);
  });
});
