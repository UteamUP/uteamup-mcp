'use strict';
const nock = require('nock');
const { callMcpTool, successReply } = require('./helpers/mcp-test-helpers');

describe('work order date preview', () => {
  beforeAll(() => nock.disableNetConnect());
  afterAll(() => nock.enableNetConnect());
  afterEach(() => nock.cleanAll());
  test('carries both day filters without adding work orders or confirming', async () => {
    const args = {
      targetDate: '2027-01-18', sourceDate: '2027-01-14',
      tagGuid: '77fdf746-8a87-4977-a779-00930057ad7c',
      locationGuid: 'd3abbf29-149f-4e60-ae7b-4932676c9dae'
    };
    const result = { maturity: 'Preview', operation: 'workorder.move.preview',
      lines: [], receiptGuid: null, eligible: 0, applied: 0 };
    const reply = await callMcpTool('https://api.test.com', 'test-token', 'UteamupWorkorderBulkPreview',
      args, successReply(result), args);
    expect(JSON.parse(reply.body.result.content[0].text)).toEqual(result);
    expect(nock.isDone()).toBe(true);
  });
  test('keeps the selected order, company date and specific exclusions without an apply handle', async () => {
    const workorderGuids = ['0ef0c81d-0c85-4372-b818-459d26874db4', '00fd0f20-57af-4c08-9201-407cf8ec1a9a'];
    const args = { workorderGuids, targetDate: '2027-01-18' };
    const result = {
      maturity: 'Preview', operation: 'workorder.move.preview', timeZoneId: 'Atlantic/Reykjavik',
      eligible: 1, applied: 0, receiptGuid: null, confirmBeforeUtc: null,
      lines: [{ workorderGuid: workorderGuids[0], proposedStartUtc: '2027-01-18T08:00:00Z' },
        { workorderGuid: workorderGuids[1], blockedReason: 'ReviewSchedule' }]
    };
    const reply = await callMcpTool('https://api.test.com', 'test-token', 'UteamupWorkorderBulkPreview',
      args, successReply(result), args);
    expect(JSON.parse(reply.body.result.content[0].text)).toEqual(result);
    expect(nock.isDone()).toBe(true);
  });
});
