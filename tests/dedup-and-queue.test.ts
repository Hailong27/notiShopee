import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { describe, it } from 'node:test';
import type { FastifyBaseLogger } from 'fastify';
import { buildApp } from '../src/app.js';
import { QueueService } from '../src/services/queue.service.js';
import { ShopeeService } from '../src/services/shopee.service.js';
import { StorageService } from '../src/services/storage.service.js';
import {
  ZaloSessionError,
  type ZaloAttachmentFile,
  type ZaloService,
} from '../src/services/zalo.service.js';

const silentLogger = {
  info() {},
  warn() {},
  error() {},
  debug() {},
  fatal() {},
  trace() {},
  silent() {},
  level: 'silent',
  child() {
    return silentLogger;
  },
} as unknown as FastifyBaseLogger;

const PARTNER_KEY = 'dedup_test_partner_key';
const WEBHOOK_URL = 'https://noti-shopee.onrender.com/webhooks/shopee';

function signWebhook(rawBody: string): string {
  return createHmac('sha256', PARTNER_KEY)
    .update(`${WEBHOOK_URL}|${rawBody}`, 'utf8')
    .digest('hex');
}

async function waitForCondition(
  predicate: () => boolean,
  timeoutMs = 3_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`Condition not met within ${timeoutMs}ms`);
}

describe('Webhook deduplication & QueueService anti-spam/retry', () => {
  it('blocks concurrent duplicate webhooks (race condition) and sequential duplicates for the same order_sn', async () => {
    const storage = new StorageService();
    const sentMessages: string[] = [];

    const mockZalo = {
      isConnected: () => true,
      sendGroupMessage: async (message: string) => {
        // Simulate realistic network latency while lock is held
        await new Promise((resolve) => setTimeout(resolve, 80));
        sentMessages.push(message);
        return { message: { msgId: sentMessages.length }, attachment: [] };
      },
    } as unknown as ZaloService;

    const shopee = new ShopeeService({
      storage,
      logger: silentLogger,
      nodeEnv: 'test',
      partnerKey: PARTNER_KEY,
      apiBaseUrl: 'https://partner.shopeemobile.com',
      webhookUrl: WEBHOOK_URL,
      mockMode: true,
    });

    const queue = new QueueService({
      zaloService: mockZalo,
      logger: silentLogger,
      minDelayMs: 50,
      maxDelayMs: 80,
    });

    const app = buildApp({
      storage,
      zalo: mockZalo,
      shopee,
      queue,
      skipSignatureVerify: false,
      notifyStatuses: ['READY_TO_SHIP'],
      logger: false,
    });

    try {
      const orderSn = '261208RACE001';
      const rawBody = JSON.stringify({
        code: 3,
        shop_id: 12345,
        timestamp: 1733640000,
        data: { ordersn: orderSn, status: 'READY_TO_SHIP' },
      });
      const sig = signWebhook(rawBody);

      // Fire two identical webhooks concurrently to simulate race condition
      const [res1, res2] = await Promise.all([
        app.inject({
          method: 'POST',
          url: '/webhooks/shopee',
          headers: { 'content-type': 'application/json', authorization: sig },
          payload: rawBody,
        }),
        app.inject({
          method: 'POST',
          url: '/webhooks/shopee',
          headers: { 'content-type': 'application/json', authorization: sig },
          payload: rawBody,
        }),
      ]);

      assert.equal(res1.statusCode, 200);
      assert.equal(res2.statusCode, 200);

      const statuses = [res1.json().status, res2.json().status].sort();
      assert.deepEqual(statuses, ['accepted', 'duplicate']);

      // Wait until background queue finishes sending & releasing lock
      await waitForCondition(() => queue.getLength() === 0 && sentMessages.length === 1);

      // Lock must be released in finally, while notified marker must be persisted per status
      assert.equal(
        await storage.get(`shopee:lock:${orderSn}:READY_TO_SHIP`),
        null,
      );
      assert.notEqual(
        await storage.get(`shopee:notified:${orderSn}:READY_TO_SHIP`),
        null,
      );

      // A third webhook after completion must be rejected as already_notified
      const res3 = await app.inject({
        method: 'POST',
        url: '/webhooks/shopee',
        headers: { 'content-type': 'application/json', authorization: sig },
        payload: rawBody,
      });
      assert.equal(res3.statusCode, 200);
      assert.equal(res3.json().status, 'duplicate');
      assert.equal(res3.json().reason, 'already_notified');

      assert.equal(sentMessages.length, 1);
      assert.ok(sentMessages[0]?.includes(orderSn));
    } finally {
      await app.close();
    }
  });

  it('releases lock without marking notified when Zalo delivery fails, allowing later retry', async () => {
    const storage = new StorageService();
    let shouldFail = true;
    let sendCount = 0;

    const mockZalo = {
      isConnected: () => !shouldFail,
      sendGroupMessage: async () => {
        if (shouldFail) {
          throw new ZaloSessionError('Zalo session disconnected');
        }
        sendCount++;
        return { message: { msgId: sendCount }, attachment: [] };
      },
    } as unknown as ZaloService;

    const shopee = new ShopeeService({
      storage,
      logger: silentLogger,
      nodeEnv: 'test',
      partnerKey: PARTNER_KEY,
      apiBaseUrl: 'https://partner.shopeemobile.com',
      webhookUrl: WEBHOOK_URL,
      mockMode: true,
    });

    const queue = new QueueService({
      zaloService: mockZalo,
      logger: silentLogger,
      minDelayMs: 10,
      maxDelayMs: 20,
    });

    const app = buildApp({
      storage,
      zalo: mockZalo,
      shopee,
      queue,
      skipSignatureVerify: false,
      notifyStatuses: ['READY_TO_SHIP'],
      logger: false,
    });

    try {
      const orderSn = '261208RETRY001';
      const rawBody = JSON.stringify({
        code: 3,
        shop_id: 12345,
        timestamp: 1733640000,
        data: { ordersn: orderSn, status: 'READY_TO_SHIP' },
      });
      const sig = signWebhook(rawBody);

      const firstRes = await app.inject({
        method: 'POST',
        url: '/webhooks/shopee',
        headers: { 'content-type': 'application/json', authorization: sig },
        payload: rawBody,
      });
      assert.equal(firstRes.statusCode, 200);
      assert.equal(firstRes.json().status, 'accepted');

      await waitForCondition(() => queue.getLength() === 0);
      assert.equal(sendCount, 0);
      assert.equal(
        await storage.get(`shopee:lock:${orderSn}:READY_TO_SHIP`),
        null,
      );
      assert.equal(
        await storage.get(`shopee:notified:${orderSn}:READY_TO_SHIP`),
        null,
      );

      // Now Zalo recovers -> next webhook for same order should succeed
      shouldFail = false;
      const secondRes = await app.inject({
        method: 'POST',
        url: '/webhooks/shopee',
        headers: { 'content-type': 'application/json', authorization: sig },
        payload: rawBody,
      });
      assert.equal(secondRes.statusCode, 200);
      assert.equal(secondRes.json().status, 'accepted');

      await waitForCondition(() => queue.getLength() === 0 && sendCount === 1);
      assert.notEqual(
        await storage.get(`shopee:notified:${orderSn}:READY_TO_SHIP`),
        null,
      );
    } finally {
      await app.close();
    }
  });

  it('delivers 2-stage 1A flow: READY_TO_SHIP text alert followed by PROCESSED waybill PDF attachment for the same order_sn', async () => {
    const storage = new StorageService();
    const deliveries: Array<{
      message: string;
      attachments?: ZaloAttachmentFile[];
    }> = [];

    const mockZalo = {
      isConnected: () => true,
      sendGroupMessage: async (
        message: string,
        _groupId?: string,
        attachments?: ZaloAttachmentFile[],
      ) => {
        deliveries.push({ message, attachments });
        return { message: { msgId: deliveries.length }, attachment: [] };
      },
    } as unknown as ZaloService;

    const shopee = new ShopeeService({
      storage,
      logger: silentLogger,
      nodeEnv: 'test',
      partnerKey: PARTNER_KEY,
      apiBaseUrl: 'https://partner.shopeemobile.com',
      webhookUrl: WEBHOOK_URL,
      mockMode: true,
    });

    const queue = new QueueService({
      zaloService: mockZalo,
      logger: silentLogger,
      minDelayMs: 20,
      maxDelayMs: 30,
    });

    const app = buildApp({
      storage,
      zalo: mockZalo,
      shopee,
      queue,
      skipSignatureVerify: false,
      notifyStatuses: ['READY_TO_SHIP', 'PROCESSED'],
      enableWaybillPdf: true,
      logger: false,
    });

    try {
      const orderSn = '261208FLOW1A';

      // Stage 1: READY_TO_SHIP
      const stage1Body = JSON.stringify({
        code: 3,
        shop_id: 12345,
        timestamp: 1733640000,
        data: { ordersn: orderSn, status: 'READY_TO_SHIP' },
      });
      const res1 = await app.inject({
        method: 'POST',
        url: '/webhooks/shopee',
        headers: {
          'content-type': 'application/json',
          authorization: signWebhook(stage1Body),
        },
        payload: stage1Body,
      });
      assert.equal(res1.statusCode, 200);
      assert.equal(res1.json().status, 'accepted');

      // Stage 2: PROCESSED (must NOT be blocked by Stage 1!)
      const stage2Body = JSON.stringify({
        code: 3,
        shop_id: 12345,
        timestamp: 1733640100,
        data: { ordersn: orderSn, status: 'PROCESSED' },
      });
      const res2 = await app.inject({
        method: 'POST',
        url: '/webhooks/shopee',
        headers: {
          'content-type': 'application/json',
          authorization: signWebhook(stage2Body),
        },
        payload: stage2Body,
      });
      assert.equal(res2.statusCode, 200);
      assert.equal(res2.json().status, 'accepted');

      await waitForCondition(
        () => queue.getLength() === 0 && deliveries.length === 2,
      );

      // Verify Stage 1: New order text alert without PDF
      assert.ok(deliveries[0]?.message.includes('🛒 ĐƠN HÀNG SHOPEE MỚI'));
      assert.equal(deliveries[0]?.attachments, undefined);

      // Verify Stage 2: Waybill message WITH valid PDF attachment
      assert.ok(deliveries[1]?.message.includes('🖨️ PHIẾU GIAO HÀNG SHOPEE'));
      assert.equal(deliveries[1]?.attachments?.length, 1);
      const pdfAttachment = deliveries[1]?.attachments?.[0];
      assert.equal(pdfAttachment?.filename, `Phieu_Giao_Hang_${orderSn}.pdf`);
      assert.equal(
        pdfAttachment?.data.subarray(0, 5).toString('ascii'),
        '%PDF-',
      );

      // Duplicate PROCESSED for same order must now be blocked
      const res2Dup = await app.inject({
        method: 'POST',
        url: '/webhooks/shopee',
        headers: {
          'content-type': 'application/json',
          authorization: signWebhook(stage2Body),
        },
        payload: stage2Body,
      });
      assert.equal(res2Dup.statusCode, 200);
      assert.equal(res2Dup.json().status, 'duplicate');
      assert.equal(res2Dup.json().reason, 'already_notified');
    } finally {
      await app.close();
    }
  });

  it('enforces random anti-spam delay between consecutive messages in QueueService', async () => {
    const timestamps: number[] = [];
    const sent: string[] = [];

    const mockZalo = {
      sendGroupMessage: async (message: string) => {
        timestamps.push(Date.now());
        sent.push(message);
        return { message: { msgId: sent.length }, attachment: [] };
      },
    };

    const minDelayMs = 120;
    const maxDelayMs = 180;
    const queue = new QueueService({
      zaloService: mockZalo,
      logger: silentLogger,
      minDelayMs,
      maxDelayMs,
    });

    try {
      queue.enqueue('message-1');
      queue.enqueue('message-2');

      await waitForCondition(() => queue.getLength() === 0 && sent.length === 2);

      assert.deepEqual(sent, ['message-1', 'message-2']);
      assert.equal(timestamps.length, 2);

      const gapMs = (timestamps[1] ?? 0) - (timestamps[0] ?? 0);
      assert.ok(
        gapMs >= minDelayMs - 15,
        `Expected gap >= ${minDelayMs - 15}ms, got ${gapMs}ms`,
      );
    } finally {
      queue.stop();
    }
  });

  it('retries transient network errors with exponential backoff up to 3 retries', async () => {
    let attempts = 0;
    let successCalled = false;
    let finallyCalled = false;

    const mockZalo = {
      sendGroupMessage: async () => {
        attempts++;
        if (attempts <= 2) {
          const err = new Error('connect ETIMEDOUT') as Error & { code?: string };
          err.code = 'ETIMEDOUT';
          throw err;
        }
        return { message: { msgId: 99 }, attachment: [] };
      },
    };

    const queue = new QueueService({
      zaloService: mockZalo,
      logger: silentLogger,
      minDelayMs: 10,
      maxDelayMs: 20,
      maxRetries: 3,
      baseBackoffMs: 40,
    });

    try {
      queue.enqueue('retry-order-msg', undefined, {
        onSuccess: () => {
          successCalled = true;
        },
        onFinally: () => {
          finallyCalled = true;
        },
      });

      await waitForCondition(() => queue.getLength() === 0 && finallyCalled);

      assert.equal(attempts, 3);
      assert.equal(successCalled, true);
      assert.equal(finallyCalled, true);
    } finally {
      queue.stop();
    }
  });
});
