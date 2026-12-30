'use strict';
const nock = require('nock');
const { callMcpTool, successReply } = require('./helpers/mcp-test-helpers');

describe('stock demand proposal', () => {
  beforeAll(() => nock.disableNetConnect());
  afterAll(() => nock.enableNetConnect());
  afterEach(() => nock.cleanAll());

  test.each([
    { months: 1, lines: [], orderLines: 0, needsReview: 1, totals: [] },
    { months: 6, orderLines: 1, needsReview: 0,
      lines: [
        { shortage: 4, transfer: { quantity: 3 }, purchase: null },
        { shortage: 40, transfer: null, purchase: { currency: 'ISK', amount: 128000 },
          causes: [{ kind: 'workorder', sourceGuid: '11111111-1111-4111-8111-111111111111', name: 'Service' }] },
      ],
      totals: [{ currency: 'ISK', amount: 128000 }],
    },
  ])('keeps transfers and unresolved rows separate for $months months', async report => {
    const args = { months: report.months };
    const result = { maturity: 'Preview', canDraft: false, review: '', ...report };
    const response = await callMcpTool('https://api.test.com', 'test-token', 'UteamupStockGetDemand',
      args, successReply(result), args);
    expect(JSON.parse(response.body.result.content[0].text)).toEqual(result);
    expect(nock.isDone()).toBe(true);
  });

  test('delivery answers retain the selected order and cursor with no confirmation', async () => {
    const args = { orderGuid: '11111111-1111-4111-8111-111111111111', before: '22222222-2222-4222-8222-222222222222' };
    const page = { items: [{ orderGuid: args.orderGuid, checkDelivery: true, answer: { decision: 'later', date: '2027-02-03' } }], before: null };
    const response = await callMcpTool('https://api.test.com', 'test-token', 'UteamupStockGetDeliveryAnswers',
      args, successReply(page), args);
    expect(JSON.parse(response.body.result.content[0].text)).toEqual(page);
    expect(nock.isDone()).toBe(true);
  });
});
