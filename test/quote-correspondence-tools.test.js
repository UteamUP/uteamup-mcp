'use strict';

const nock = require('nock');
const { TEST_BASE_URL, callMcpTool, successReply, errorReply } = require('./helpers/mcp-test-helpers');

describe('Quote correspondence over the generic MCP proxy', () => {
  const projectGuid = '327526aa-3100-44d7-9e58-963ecd49f97c';
  const workorderGuid = '59efb4cd-f52d-48be-b30e-4a0230705180';
  const quoteGuid = 'cb4fcbb4-be1c-4c7e-a6e8-4c71c8e7700f';
  const documentGuid = 'b46c9c9a-8d76-4500-92b1-0e8ff7a9541c';
  const call = (action, args, response) => callMcpTool(TEST_BASE_URL, 'fixture-only',
    'uteamup_workorder_quote_request_' + action, args, response, args);
  const result = response => JSON.parse(response.body.result.content[0].text);

  afterEach(() => nock.cleanAll());

  it.each([{ workorderGuid }, { projectGuid }])('links a purchase to the right quote for %j', async args => {
    const purchase = { quoteGuid, orderNumber: 'PO-20', workorderGuid, totalAmount: 100, currencyCode: 'ISK' };
    const quote = { externalGuid: quoteGuid, customerReplies: [
      { senderEmail: 'client@example.com', bodyText: 'Can you deliver on Friday?', isInboundEmail: true, attachmentNames: ['plan.pdf'] },
    ] };
    const orders = result(await call('orders', args, successReply([purchase])));
    const list = result(await call('list', args, successReply([quote])));
    expect(orders[0].quoteGuid).toEqual(list[0].externalGuid);
    expect(list[0].customerReplies).toEqual(quote.customerReplies);
  });

  it.each([{}, { projectGuid }])('keeps saved and skipped files distinct on a quote reply %j', async source => {
    const file = { documentGuid, fileName: 'offer.pdf', fileSize: 612, contentType: 'application/pdf' };
    const reply = { isInboundEmail: true, attachmentNames: ['offer.pdf', 'archive.zip'],
      attachments: [file], skippedAttachmentCount: 1 };
    const quote = { externalGuid: quoteGuid, suppliers: [{ replies: [reply] }] };
    const record = result(await call('get', { quoteRequestGuid: quoteGuid, ...source }, successReply(quote)));
    const saved = record.suppliers[0].replies[0];
    expect(saved.attachments).toEqual([file]);
    expect(saved.skippedAttachmentCount).toBe(1);
    expect(saved.attachments[0]).not.toHaveProperty('downloadUrl');
    const request = { documentGuid: saved.attachments[0].documentGuid };
    const denied = await callMcpTool(TEST_BASE_URL, 'fixture-only', 'uteamup_document_create_download_link',
      request, errorReply(-32003, 'Permission denied'), request);
    expect(denied.body.error.code).toBe(-32003);
    expect(denied.body.result).toBeUndefined();
  });

  it('confirms only the revision displayed by the preview', async () => {
    const args = { quoteRequestGuid: quoteGuid, projectGuid };
    const revision = '2dae7cae-fef5-4ba6-8c99-f0c37acbac81';
    const preview = result(await call('send', { ...args, confirmed: false },
      successReply({ sent: false, requiresConfirmation: true, quoteRequest: { revision } })));
    expect(preview.requiresConfirmation).toBe(true);
    const send = { ...args, confirmed: true, reviewedRevision: preview.quoteRequest.revision };
    expect(result(await call('send', send, successReply({ sent: true })))).toEqual({ sent: true });
  });

  it('records an existing customer response with no new price or sender', async () => {
    const model = { bodyText: 'Tuesday works.' };
    const args = { quoteRequestGuid: quoteGuid, projectGuid, model };
    const received = { ...model, isInboundEmail: false };
    const offer = { externalGuid: quoteGuid, customerReplies: [received] };
    expect(result(await call('record_customer_reply', args, successReply(offer)))).toEqual(offer);
  });

  it('forwards read-only routing switches', async () => {
    const routes = { supplierQuotes: true, customerOffers: false, captureReplies: true, saveAttachments: true, scheduledReports: false };
    expect(result(await call('mail_routes', {}, successReply(routes)))).toEqual(routes);
  });

  it('preserves a denied purchase lookup', async () => {
    const response = await call('orders', { projectGuid }, errorReply(-32003, 'Permission denied'));
    expect(response.body.error.code).toBe(-32003);
    expect(response.body.result).toBeUndefined();
  });
});
