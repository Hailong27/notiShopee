import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { FastifyBaseLogger } from 'fastify';
import { buildApp } from '../src/app.js';
import { StorageService } from '../src/services/storage.service.js';
import {
  ZaloPermanentError,
  ZaloService,
} from '../src/services/zalo.service.js';

function createSilentLogger(): FastifyBaseLogger {
  const noop = () => undefined;
  const logger = {
    info: noop,
    warn: noop,
    error: noop,
    debug: noop,
    trace: noop,
    fatal: noop,
    silent: noop,
    level: 'silent',
    child: () => logger,
  };
  return logger as unknown as FastifyBaseLogger;
}

describe('Official Zalo Bot API integration', () => {
  it('initializes in bot mode via getMe and sends group messages via sendMessage', async () => {
    const storage = new StorageService();
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const originalFetch = globalThis.fetch;

    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      calls.push({ url, body });

      if (url.endsWith('/getMe')) {
        return new Response(
          JSON.stringify({
            ok: true,
            result: {
              id: 'bot-123',
              display_name: 'NotiShopee Bot',
              username: 'notishopee_bot',
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      if (url.endsWith('/sendMessage')) {
        return new Response(
          JSON.stringify({
            ok: true,
            result: {
              message_id: 'msg-999',
              chat: { id: body.chat_id },
              text: body.text,
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      return new Response(JSON.stringify({ ok: false }), { status: 404 });
    }) as typeof fetch;

    try {
      const zalo = new ZaloService({
        storage,
        logger: createSilentLogger(),
        botToken: '12345:SECRET_BOT_TOKEN',
        botChatId: 'zgr-test-group-01',
        botApiBaseUrl: 'https://bot-api.zaloplatforms.com',
      });

      assert.equal(zalo.getMode(), 'bot');
      await zalo.init();

      assert.equal(zalo.isConnected(), true);
      assert.deepEqual(zalo.getBotInfo(), {
        id: 'bot-123',
        name: 'NotiShopee Bot',
        username: 'notishopee_bot',
      });

      const res = await zalo.sendGroupMessage('Đơn hàng mới #1234');
      assert.equal(res.message?.msgId, 'msg-999');

      assert.equal(calls.length, 2);
      assert.equal(
        calls[0].url,
        'https://bot-api.zaloplatforms.com/bot12345:SECRET_BOT_TOKEN/getMe',
      );
      assert.equal(
        calls[1].url,
        'https://bot-api.zaloplatforms.com/bot12345:SECRET_BOT_TOKEN/sendMessage',
      );
      assert.deepEqual(calls[1].body, {
        chat_id: 'zgr-test-group-01',
        text: 'Đơn hàng mới #1234',
      });
    } finally {
      globalThis.fetch = originalFetch;
      storage.close();
    }
  });

  it('throws ZaloPermanentError in bot mode when chat_id is missing', async () => {
    const storage = new StorageService();
    try {
      const zalo = new ZaloService({
        storage,
        logger: createSilentLogger(),
        botToken: '12345:SECRET_BOT_TOKEN',
      });

      await assert.rejects(
        () => zalo.sendGroupMessage('Hello'),
        (err: unknown) => err instanceof ZaloPermanentError,
      );
    } finally {
      storage.close();
    }
  });

  it('captures chat_id from /webhooks/zalo-bot, enforces secret, and updates via admin endpoints', async () => {
    const storage = new StorageService();
    const originalFetch = globalThis.fetch;

    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ ok: true, result: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })) as typeof fetch;

    const zalo = new ZaloService({
      storage,
      logger: createSilentLogger(),
      botToken: '12345:SECRET_BOT_TOKEN',
    });

    const app = buildApp({
      storage,
      zalo,
      adminSecret: 'test-admin-secret',
      zaloBotWebhookSecret: 'my-bot-webhook-secret',
      enableScheduler: false,
      logger: false,
    });

    try {
      // 1. GET health probe on webhook
      const getRes = await app.inject({
        method: 'GET',
        url: '/webhooks/zalo-bot',
      });
      assert.equal(getRes.statusCode, 200);
      assert.equal(getRes.json().mode, 'bot');

      // 2. Reject missing/wrong secret
      const unauthRes = await app.inject({
        method: 'POST',
        url: '/webhooks/zalo-bot',
        payload: { message: { chat: { id: 'zgr-abc' }, text: 'hi' } },
      });
      assert.equal(unauthRes.statusCode, 401);

      // 3. Accept valid secret & capture chat_id
      const hookRes = await app.inject({
        method: 'POST',
        url: '/webhooks/zalo-bot',
        headers: {
          'x-bot-api-secret-token': 'my-bot-webhook-secret',
        },
        payload: {
          event_name: 'message.text.received',
          message: {
            message_id: 'm1',
            date: 1733700000,
            from: { id: 'u1', display_name: 'Long' },
            chat: { id: 'zgr-group-98765', chat_type: 'GROUP' },
            text: '@NotiShopee hello',
          },
        },
      });
      assert.equal(hookRes.statusCode, 200);
      assert.equal(hookRes.json().capturedChatId, 'zgr-group-98765');

      // 4. Admin lists discovered chats
      const chatsRes = await app.inject({
        method: 'GET',
        url: '/admin/zalo/bot/chats',
        headers: { 'x-admin-secret': 'test-admin-secret' },
      });
      assert.equal(chatsRes.statusCode, 200);
      const chatsBody = chatsRes.json();
      assert.equal(chatsBody.mode, 'bot');
      assert.equal(chatsBody.chats.length, 1);
      assert.equal(chatsBody.chats[0].chatId, 'zgr-group-98765');
      assert.equal(chatsBody.chats[0].chatType, 'GROUP');
      assert.equal(chatsBody.chats[0].lastSender, 'Long');

      // 5. Admin selects chat_id
      const setRes = await app.inject({
        method: 'POST',
        url: '/admin/zalo/bot/chat-id',
        headers: { 'x-admin-secret': 'test-admin-secret' },
        payload: { chatId: 'zgr-group-98765' },
      });
      assert.equal(setRes.statusCode, 200);
      assert.equal(setRes.json().chatId, 'zgr-group-98765');

      // 6. Admin status reflects mode & activeChatId
      const statusRes = await app.inject({
        method: 'GET',
        url: '/admin/status',
        headers: { 'x-admin-secret': 'test-admin-secret' },
      });
      assert.equal(statusRes.statusCode, 200);
      const statusBody = statusRes.json();
      assert.equal(statusBody.zalo.mode, 'bot');
      assert.equal(statusBody.zalo.activeChatId, 'zgr-group-98765');
      assert.equal(statusBody.zalo.defaultGroupConfigured, true);
    } finally {
      globalThis.fetch = originalFetch;
      await app.close();
    }
  });
});
