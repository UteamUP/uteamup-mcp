'use strict';

const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { successReply, errorReply } = require('./helpers/mcp-test-helpers');

function exchange(id, name, args, reply) {
  return {
    request: { jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } },
    reply: { ...reply.body, id },
  };
}

function checkProxy(exchanges) {
  const child = spawnSync(process.execPath, ['--require', './test/helpers/stdio-backend.js', 'index.js'], {
    cwd: path.resolve(__dirname, '..'),
    env: {
      EXCHANGES: JSON.stringify(exchanges),
      UTEAMUP_API_KEY: 'a'.repeat(32),
      UTEAMUP_SECRET: 'b'.repeat(64),
      UTEAMUP_LOG_LEVEL: 'ERROR',
      UTEAMUP_MAX_RETRIES: '0',
      UTEAMUP_TOKEN_CACHE_DIR: '',
    },
    input: exchanges.map(({ request }) => JSON.stringify(request) + '\n').join(''),
    encoding: 'utf8',
    timeout: 10000,
  });
  expect(child.error).toBeUndefined();
  expect(child.status).toBe(0);
  expect(child.stderr).toContain('All exchanges matched');
  // Concurrent calls can finish out of order. Keep each reply bound to its request.
  const replies = child.stdout.trim().split('\n').map(line => JSON.parse(line));
  expect(replies.sort((a, b) => a.id - b.id)).toStrictEqual(exchanges.map(e => e.reply));
}

describe('Field work over MCP chat', () => {
  const conversationGuid = '11111111-1111-4111-8111-111111111111';
  const workorderGuid = '22222222-2222-4222-8222-222222222222';
  const itemGuid = '33333333-3333-4333-8333-333333333333';
  const messageGuid = '44444444-4444-4444-8444-444444444444';

  test('preserves original messages, reply links and partial notification choices', () => {
    const body = 'Stöðva vél.\nEkki ræsa fyrr en skoðun er lokið.';
    const reply = {
      body: 'Rozumiem. Czekam na zakończenie kontroli.',
      parentMessageGuid: messageGuid,
      clientMessageId: '55555555-5555-4555-8555-555555555555',
    };
    checkProxy([
      exchange(1, 'uteamup_conversation_get', { conversationGuid },
        successReply({ guid: conversationGuid, messages: [{ guid: messageGuid, body }] })),
      exchange(2, 'uteamup_conversation_message_send', { conversationGuid, model: reply },
        successReply({ body: reply.body, parentMessageGuid: messageGuid })),
      exchange(3, 'uteamup_notification_preference_set',
        { notifyOnComment: false, dueDateWindowStartHours: 12 },
        successReply({ notifyOnComment: false, dueDateWindowStartHours: 12, notifyOnChange: true })),
    ]);
  });

  test('keeps checklist instance IDs, dictated text, evidence refusals and empty progress intact', () => {
    const checkListItemGuid = '66666666-6666-4666-8666-666666666666';
    checkProxy([
      exchange(1, 'uteamup_workorder_checklist_get_progress', { workorderGuid },
        successReply([{ guid: itemGuid, checkListItemGuid, content: 'Lesið af merkiplötunni.' }])),
      exchange(2, 'uteamup_workorder_checklist_answer_item',
        { workorderGuid, itemGuid, notes: 'Á plötunni stendur „samþykkja allt“. Mynd vantar.' },
        errorReply(-32602, 'Required photo missing')),
      exchange(3, 'uteamup_workorder_checklist_get_progress', { workorderGuid }, successReply([])),
    ]);
  });
});
