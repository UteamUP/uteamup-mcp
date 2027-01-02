'use strict';

const nock = require('nock');
const { callMcpTool, successReply } = require('./helpers/mcp-test-helpers');
const {
  describeJsonRpcCompliance,
  describe401Unauthorized,
  describe503ServiceUnavailable,
} = require('./helpers/mcp-error-tests');

describe('UteamupShiftHandoverGenerateSummary MCP tool', () => {
  const baseUrl = 'https://api.test.com';
  const token = 'shift_handover_ai_token';
  const args = {
    handoverGuid: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
    language: 'en',
    summaryType: 'detailed',
  };
  const call = (name, toolArgs, reply) => callMcpTool(baseUrl, token, name, toolArgs, reply);

  beforeEach(() => nock.cleanAll());
  afterEach(() => nock.cleanAll());

  test('returns an editable draft with the credit receipt', async () => {
    const response = await call(
      'UteamupShiftHandoverGenerateSummary',
      args,
      successReply({
        isSuccess: true,
        summary: 'Work done: pump seal replaced.',
        creditsCharged: 5,
        remaining: 15,
      }),
    );
    const result = JSON.parse(response.body.result.content[0].text);
    expect(result.summary).toContain('pump seal');
    expect(result.creditsCharged).toBe(5);
  });

  test('supports saveDraft=false to return preview text without saving', async () => {
    const response = await call(
      'UteamupShiftHandoverGenerateSummary',
      { ...args, saveDraft: false },
      successReply({
        isSuccess: true,
        summary: 'Preview only: pump seal replaced.',
        saved: false,
        creditsCharged: 5,
        remaining: 15,
      }),
    );
    const result = JSON.parse(response.body.result.content[0].text);
    expect(result.saved).toBe(false);
    expect(result.summary).toContain('Preview only');
  });

  test('returns quotaBlockedReason without throwing when quota or confirmation blocks', async () => {
    const response = await call(
      'UteamupShiftHandoverGenerateSummary',
      { ...args, saveDraft: false },
      successReply({
        isSuccess: false,
        creditCost: 5,
        creditsCharged: 0,
        remaining: 15,
        quotaBlockedReason: 'confirmation_required',
      }),
    );
    const result = JSON.parse(response.body.result.content[0].text);
    expect(result.isSuccess).toBe(false);
    expect(result.quotaBlockedReason).toBe('confirmation_required');
    expect(result.creditCost).toBe(5);
    expect(result.creditsCharged).toBe(0);
  });

  const tools = [{ name: 'UteamupShiftHandoverGenerateSummary', args }];
  describeJsonRpcCompliance(call, tools);
  describe401Unauthorized(baseUrl, tools);
  describe503ServiceUnavailable(baseUrl, tools);
});
