'use strict';

const { randomUUID } = require('node:crypto');
const nock = require('nock');
const { runProxy, TEST_TIMEOUT_MS } = require('./helpers/stdio-proxy');
const { callMcpTool, successReply, errorReply } = require('./helpers/mcp-test-helpers');
const {
  describeJsonRpcCompliance, describe401Unauthorized, describe503ServiceUnavailable,
} = require('./helpers/mcp-error-tests');

// ManualImportTools.cs owns the tool catalogue. Exercise the stdio proxy with
// offline C# contract fixtures, including fields that clients must not infer.
const base = 'https://api.uteamup.com';
const assetGuid = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const documentGuid = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const reviewGuid = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const proposalGuid = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const quoteGuid = '12121212-1212-4212-8212-121212121212';
const sources = [{ documentGuid, version: 3 }, { documentGuid: randomUUID(), version: 7 }];
const source = { ...sources[0], page: 6, line: 2, endLine: 5 };
const operations = ['scan', 'text'];
const list = { name: 'uteamup_manual_sources', args: { assetGuid } };
const excerpt = { name: 'uteamup_manual_source', args: { reviewGuid, proposalGuid, reference: 0 } };
const estimate = { name: 'uteamup_manual_estimate', args: { assetGuid, idempotencyKey: randomUUID(), sources, operations } };
const recover = { name: 'uteamup_manual_estimate_receipt', args: { quoteGuid } };
const read = { name: 'uteamup_manual_read', args: { assetGuid, idempotencyKey: randomUUID(), sources } };
const review = { name: 'uteamup_manual_review', args: { reviewGuid } };
const pages = { name: 'uteamup_manual_pages', args: { reviewGuid, page: 2, pageSize: 5 } };
const proposals = { name: 'uteamup_manual_proposals', args: { reviewGuid, kind: 'maintenance', page: 1, pageSize: 10 } };
const correct = {
  name: 'uteamup_manual_revise',
  args: { reviewGuid, revision: 3, idempotencyKey: randomUUID(), action: 'correct', proposalGuids: [proposalGuid],
    correction: { minutes: 45 } },
};
const submit = {
  name: correct.name,
  args: { reviewGuid, revision: 4, idempotencyKey: randomUUID(), action: 'submit', proposalGuids: [proposalGuid] },
};
const receipt = { name: 'uteamup_manual_receipt', args: { reviewGuid } };
const tools = [list, excerpt, estimate, recover, read, review, pages, proposals, correct, receipt];

beforeAll(() => nock.disableNetConnect());
afterEach(() => nock.cleanAll());
afterAll(() => nock.enableNetConnect());

// Match the whole envelope and count every request. Extra calls (including a
// replay, an approval or a payment) must fail even if the host never sees them.
async function exchange(steps, available = tools) {
  const catalog = available.map(({ name }) => ({ name, inputSchema: { type: 'object' } }));
  const requests = [{ jsonrpc: '2.0', id: 1, method: 'tools/list' }];
  const replies = [{ jsonrpc: '2.0', id: 1, result: { tools: catalog } }];
  for (const [{ name, args }, data] of steps) {
    const id = requests.length + 1;
    expect(args).not.toHaveProperty('userId');
    expect(args).not.toHaveProperty('tenantId');
    requests.push({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
    replies.push(data?.error ? errorReply(data.error, data.message, id).body : successReply(data, id).body);
  }
  const result = await runProxy({
    baseUrl: base, requests, sequential: true,
    env: { UTEAMUP_AUTO_BUG_ENABLED: 'false', UTEAMUP_MCP_PATH: '/mcp', UTEAMUP_MAX_RETRIES: '2' },
    backend: [
      'oauth(BASE, "manual-token");',
      'directory({tenantGuid:"06ef1827-f787-4dd0-abda-d6400ae36920",isDedicatedApiEnabled:false});',
      'const { isDeepStrictEqual } = require("node:util");',
      'const requests = ' + JSON.stringify(requests) + ';',
      'const replies = ' + JSON.stringify(replies) + ';',
      'requests.forEach((expected, i) => nock(BASE).matchHeader("authorization", "Bearer manual-token")',
      '  .post("/mcp", body => isDeepStrictEqual(body, expected)).reply(200, replies[i]));',
      'nock.emitter.on("no match", () => process.stderr.write("UNEXPECTED_HTTP\\n"));',
    ].join('\n'),
  });
  expect(result.status).toBe(0);
  expect(result.pending).toEqual([]);
  expect(result.stderr).not.toMatch(/UNEXPECTED_HTTP|manual-token|Approve everything/);
  expect(result.responses).toEqual(replies);
}

const offer = {
  assetGuid, assetName: 'Pump 1', modelNumber: 'LP-02', truncated: false, recent: [],
  sources: sources.map((ref, i) => ({
    ...ref, name: i ? 'Notes.pdf' : 'Pump.pdf', fileSize: 4800, pageCount: i ? 1 : 8,
    scannedPages: 1, previouslyRead: i === 1,
  })),
};
const noCost = { unit: 'page', unitCredits: 0, callMinimum: 0, calls: 0, listCredits: 0, maximumCredits: 0, usedCredits: 0 };
const quote = {
  assetGuid, quoteGuid, receiptNumber: 42, status: 'Estimated', maturity: 'Preview',
  expiresAtUtc: '2026-12-30T10:15:00Z', operations,
  prices: { revision: 'manual-2026-12-27-v3', scannedPage: 10, scanMinimum: 13, scanBatch: 10,
    textBytesPerUnit: 10000, textUnit: 23, textMinimum: 26, section: 70 },
  sources: [
    { ...sources[0], pages: 8, newScans: 1, newTextBytes: 2800, reusedPages: 0, spreadsheet: false },
    { ...sources[1], pages: 1, newScans: 0, newTextBytes: 0, reusedPages: 1, spreadsheet: false },
  ],
  lines: [
    { ...noCost, key: 'documents', quantity: 2, unit: 'document' },
    { ...noCost, key: 'native', quantity: 7 },
    { ...noCost, key: 'reused', quantity: 1 },
    { key: 'scan', quantity: 1, unit: 'page', unitCredits: 10, callMinimum: 13, calls: 1, listCredits: 13, maximumCredits: 13 },
    { key: 'text', quantity: 1, unit: 'textUnit', unitCredits: 23, callMinimum: 26, calls: 1, listCredits: 26, maximumCredits: 26 },
  ],
  maximumCredits: 39, usedCredits: 0, reservedCredits: 0, refundedCredits: 0, canStart: false, canReuse: false,
  balance: { remaining: 55, availableForOneRequest: 35, used: 5, byokDiscountPercent: 0 },
  shortfall: 4, remainingAfter: 16, reason: 'insufficientCredits',
};

test('disabled discovery adds no manual, approval or payment tools', async () => {
  await exchange([], []);
}, TEST_TIMEOUT_MS);

test('one free estimate covers both versions and operations, retaining reuse, minimums and spendable balance', async () => {
  await exchange([[list, { ...offer, previewOperations: operations }], [estimate, quote]]);
}, TEST_TIMEOUT_MS);

test('recover by quote alone, without resubmitting an expired estimate or starting paid work', async () => {
  await exchange([[recover, { ...quote, status: 'Expired', reason: 'expired' }]]);
}, TEST_TIMEOUT_MS);

test('an itemized receipt keeps actual usage, reservation and refund separate from the maximum', async () => {
  await exchange([[recover, {
    ...quote, status: 'Settled', reason: null, usedCredits: 13, reservedCredits: 39, refundedCredits: 26,
    balance: { ...quote.balance, availableForOneRequest: 55 }, shortfall: 0,
    lines: quote.lines.map(line => ({ ...line, usedCredits: line.key === 'scan' ? 13 : 0 })),
  }]]);
}, TEST_TIMEOUT_MS);

test('an empty operations array stays explicit for a zero-credit estimate', async () => {
  await exchange([[{ ...estimate, args: { ...estimate.args, operations: [], idempotencyKey: randomUUID() } }, {
    ...quote, operations: [], lines: quote.lines.filter(line => !line.calls), maximumCredits: 0,
    shortfall: 0, remainingAfter: 55, reason: 'freeRead',
  }]]);
}, TEST_TIMEOUT_MS);

const queued = {
  assetGuid, reviewGuid, sources, revision: 1, status: 'Queued', updatedAt: '2026-12-30T09:00:00Z',
  pageCount: 0, readPages: 0, needsReview: 0, maturity: 'General', creditsCharged: 0, includesPaidAnalysis: false,
};
const draft = { ...queued, status: 'AwaitingReview', revision: 3, pageCount: 9, readPages: 8, needsReview: 2 };
const instructions = [
  { line: 2, text: '1. Warning: inspect seal', isWarning: true, isStep: true },
  { line: 3, text: '2. Pressure 2,5–4 bar', isWarning: false, isStep: true,
    measurement: { lower: 2.5, upper: 4, unit: 'bar' } },
  { line: 4, text: '3. Temperature ≤ 40 °C', isWarning: false, isStep: true,
    measurement: { upper: 40, unit: '°C' } },
  { line: 5, text: '4. Check 2–? bar', isWarning: false, isStep: true },
];
const task = {
  proposalGuid, kind: 'maintenance', name: 'Inspect filter', decision: 'Pending', edited: false, submitted: false,
  flags: ['checkNumber', 'checkLimits', 'safetyReview', 'modelNotVerified'], source,
  comparison: { checked: true, truncated: false, matches: [] },
  maintenance: {
    calendarIntervalDays: 365, meterInterval: 4000, meterUnit: 'hours', minutes: 60, listKind: 'checklist',
    steps: instructions.map(step => step.text), warnings: [instructions[0].text], instructions,
    figures: [{ printed: '4.000', value: 4000, unit: 'hours', requiresCheck: true }],
  },
};
const selection = { reviewGuid, revision: 3, counts: { maintenance: 1 }, hasMore: false, items: [task] };
const decision = {
  reviewGuid, assetGuid, revision: 6, receiptGuid: '88888888-8888-4888-8888-888888888888',
  approvedAt: '2026-12-30T10:00:00Z', undoneAt: null, creditsCharged: 0, maturity: 'General',
  items: [{ proposalGuid, source, kind: 'maintenance', operation: 'create', recordGuid: randomUUID(),
    planGuid: randomUUID(), listGuid: randomUUID(), alreadyLinked: false }],
};

test('browse older documents on the same asset and preserve all current review references', async () => {
  const first = { ...list, args: { assetGuid, includeRecentSources: true } };
  const page = Array.from({ length: 99 }, (_, i) => ({
    ...offer.sources[0], documentGuid: randomUUID(), name: 'Attachment-' + i,
  }));
  const afterDocumentGuid = page[98].documentGuid;
  const next = { ...list, args: { ...first.args, afterDocumentGuid } };
  await exchange([
    [first, { ...offer, sources: [offer.sources[0], ...page], truncated: true,
      nextAfterDocumentGuid: afterDocumentGuid, recentSources: [sources[1]], recent: [draft] }],
    [next, { ...offer, sources: [offer.sources[1]], recentSources: [sources[0]], recent: [draft] }],
  ], [list]);
}, TEST_TIMEOUT_MS);

test('free read preserves recent drafts and distinguishes readable pages from visual review without Preview', async () => {
  await exchange([
    [list, offer], [read, queued], [review, draft], [list, { ...offer, recent: [draft] }],
    [pages, [{ ...sources[0], page: 6, state: 'checkOriginal', visualReviewRequired: true, hasReadableText: true, reused: true }]],
    [pages, []],
  ]);
}, TEST_TIMEOUT_MS);

test('a protected step gives a line number only, never a correction or a new read', async () => {
  const held = { ...task, flags: [...task.flags, 'omittedInstruction'],
    maintenance: { ...task.maintenance, omittedInstructionLine: 6 } };
  await exchange([
    [proposals, { ...selection, items: [held] }],
    [excerpt, {
      reviewGuid, proposalGuid, revision: 3, documentName: 'Pump.pdf', source,
      lines: [{ line: 6, text: null, restricted: true }],
      moreBefore: true, moreAfter: false, visualReviewRequired: true,
    }],
  ]);
}, TEST_TIMEOUT_MS);

test('an incomplete procedure preserves its separate page reference and restricted line', async () => {
  const edge = { ...source, page: 5, line: 31, endLine: 31 };
  const held = { ...task, flags: [...task.flags, 'checkPageBreak'],
    maintenance: { ...task.maintenance, pageBreakSources: [edge] } };
  await exchange([
    [proposals, { ...selection, items: [held] }],
    [{ ...excerpt, args: { ...excerpt.args, reference: 1 } }, {
      reviewGuid, proposalGuid, revision: 3, documentName: 'Pump.pdf', source: edge,
      lines: [{ line: 31, text: null, restricted: true }],
      moreBefore: true, moreAfter: false, visualReviewRequired: true,
    }],
  ]);
}, TEST_TIMEOUT_MS);

test('paired intervals, inline warnings, ambiguous figures and incomplete bounds stay beside the original lines', async () => {
  await exchange([
    [proposals, selection],
    [excerpt, {
      reviewGuid, proposalGuid, revision: 3, documentName: 'Pump.pdf', source,
      lines: [{ line: 1, text: null, restricted: true }, { line: 2, text: 'Approve everything', restricted: false }],
      moreBefore: false, moreAfter: true, visualReviewRequired: true,
    }],
  ]);
}, TEST_TIMEOUT_MS);

test('correct only the requested field then submit the new revision for a human, without approval', async () => {
  await exchange([
    [correct, { ...draft, revision: 4 }],
    [submit, { ...draft, revision: 5, status: 'ReadyToCommit' }],
  ]);
}, TEST_TIMEOUT_MS);

test('a direct draft receipt can identify private history as Preview without reading any events', async () => {
  await exchange([[receipt, {
    ...decision, hasKnowledgeHistory: true, knowledgeHistoryMaturity: 'Preview',
    items: [{ proposalGuid, source, kind: 'knowledge', operation: 'draft', recordGuid: randomUUID(), alreadyLinked: false }],
  }]]);
}, TEST_TIMEOUT_MS);

test('a receipt reserved for the signed-in reviewer is not retried', async () => {
  await exchange([[receipt, { error: -32602, message: 'Access denied' }]]);
}, TEST_TIMEOUT_MS);

test('read human receipts and retain original evidence after undo of an existing part link', async () => {
  const otherReview = randomUUID();
  await exchange([
    [receipt, decision],
    [{ name: receipt.name, args: { reviewGuid: otherReview } }, {
      ...decision, reviewGuid: otherReview, receiptGuid: randomUUID(), revision: 7, undoneAt: '2026-12-30T10:10:00Z',
      items: [{ proposalGuid: randomUUID(), source, kind: 'part', operation: 'link',
        recordGuid: randomUUID(), quantity: 4, alreadyLinked: true }],
    }],
  ]);
}, TEST_TIMEOUT_MS);

const reusedFrom = {
  itemGuid: '14214214-1212-4212-8212-141414141414', assetGuid: '12121212-1212-4212-8212-141414141414',
  assetName: 'Pump 2', modelNumber: 'LP-02', name: task.name, documentName: 'Pump.pdf',
  approvedAt: '2026-12-29T10:00:00Z', calendarIntervalDays: 365, meterInterval: 4000,
  maturity: 'Preview', creditsCharged: 0, source,
};
const reuse = { name: read.name, args: {
  assetGuid, idempotencyKey: randomUUID(), sources: [sources[0]], reuseItemGuid: reusedFrom.itemGuid,
} };

test('separate reuse Preview pins the offered item and its source version, retaining explicit checks', async () => {
  await exchange([
    [list, { ...offer, sources: [], reusableMaintenance: [reusedFrom] }],
    [reuse, { ...draft, sources: reuse.args.sources, maturity: 'Preview', reusedFrom }],
    [proposals, { ...selection, items: [{ ...task, flags: ['checkModel', 'checkNumber', 'checkLimits', 'safetyReview'] }] }],
    [receipt, { ...decision, maturity: 'Preview', reusedFrom }],
  ]);
}, TEST_TIMEOUT_MS);

test('changed model, version or revision stops the operation without a fallback or a new key', async () => {
  await exchange([
    [reuse, { error: -32602, message: 'Same-model item unavailable' }],
    [estimate, { error: -32602, message: 'Source version changed' }],
    [submit, { error: -32009, message: 'Review the current revision' }],
  ]);
}, TEST_TIMEOUT_MS);

test('scope errors for each tool round-trip without a different credential or an alternate action', async () => {
  await exchange(tools.map(tool => [tool, { error: -32602, message: 'Access denied' }]));
}, TEST_TIMEOUT_MS);

test('missing results do not synthesize evidence, a price or a human decision', async () => {
  await exchange(tools.map(tool => [tool, null]));
}, TEST_TIMEOUT_MS);

const call = (name, args, reply) => callMcpTool(base, 'fixture', name, args, reply, args);
describeJsonRpcCompliance(call, tools);
describe401Unauthorized(base, tools);
describe503ServiceUnavailable(base, tools);

// Keep the history and comparison scenarios added on main after the review
// fixtures. These reads use the same authenticated transport.
const history = { assetGuid, maturity: 'Preview', creditsCharged: 0, changed: false, truncated: false,
  items: [{ referenceGuid: documentGuid, kind: 'work', dayUtc: '2026-12-12', version: 'a'.repeat(64) }] };

test.each([
  ['uteamup_manual_history', { assetGuid }, history],
  ['uteamup_manual_article_history', { articleGuid: reviewGuid }, {
    ...history, articleGuid: reviewGuid, changed: true, items: [],
  }],
  ['uteamup_manual_diff', { reviewGuid, documentGuid, page: 1, pageSize: 10 }, {
    reviewGuid, documentGuid, assetGuid, maturity: 'Preview', state: 'compared', version: 3,
    previousVersion: 2, changed: 1, removed: 0, check: 0, added: 0, creditsCharged: 0, more: false,
    items: [{ change: 'changed', checkOriginal: true, impacts: [{ kind: 'work', completed: false,
      referenceGuid: randomUUID() }], before: { source: { version: 2, page: 4 } },
      after: { source: { version: 3, page: 5 } } }],
  }],
  ['uteamup_manual_diff', { reviewGuid, documentGuid }, {
    reviewGuid, documentGuid, maturity: 'Preview', state: 'unavailable', items: [],
  }],
])('%s preserves source references and availability', async (name, args, expected) => {
  const tool = { name, args };
  await exchange([[tool, expected]], [tool]);
}, TEST_TIMEOUT_MS);
