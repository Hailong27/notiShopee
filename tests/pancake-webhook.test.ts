import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { FastifyBaseLogger } from 'fastify';
import { buildApp } from '../src/app.js';
import { QueueService } from '../src/services/queue.service.js';
import { StorageService } from '../src/services/storage.service.js';
import type { ZaloService } from '../src/services/zalo.service.js';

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

async function waitForQueueIdle(
  queue: QueueService,
  timeoutMs = 3_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (queue.getLength() === 0) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error('Queue did not drain in time');
}

describe('Pancake POS Webhook integration (/webhooks/pancake)', () => {
  it('enforces PANCAKE_WEBHOOK_SECRET via header X-API-KEY or query ?secret=', async () => {
    const app = buildApp({
      pancakeWebhookSecret: 'pancake-secret-2026',
      logger: false,
    });

    try {
      const noSecretRes = await app.inject({
        method: 'POST',
        url: '/webhooks/pancake',
        payload: { id: 'DH001', status: 0 },
      });
      assert.equal(noSecretRes.statusCode, 401);

      const wrongSecretRes = await app.inject({
        method: 'POST',
        url: '/webhooks/pancake',
        headers: { 'x-api-key': 'wrong-key' },
        payload: { id: 'DH001', status: 0 },
      });
      assert.equal(wrongSecretRes.statusCode, 401);

      const querySecretRes = await app.inject({
        method: 'POST',
        url: '/webhooks/pancake?secret=pancake-secret-2026',
        payload: { id: 'DH001', status: 2, status_name: 'Đã gửi hàng' },
      });
      assert.equal(querySecretRes.statusCode, 200);
    } finally {
      await app.close();
    }
  });

  it('processes full Shopee order lifecycle synced from Pancake POS (New -> Waiting to Ship -> Shipped -> Delivered digest)', async () => {
    const storage = new StorageService();
    const sentMessages: string[] = [];

    const mockZalo = {
      isConnected: () => true,
      sendGroupMessage: async (message: string) => {
        sentMessages.push(message);
        return { message: { msgId: sentMessages.length }, attachment: [] };
      },
    } as unknown as ZaloService;

    const queue = new QueueService({
      zaloService: mockZalo,
      logger: silentLogger,
      minDelayMs: 10,
      maxDelayMs: 20,
    });

    const app = buildApp({
      storage,
      zalo: mockZalo,
      queue,
      pancakeWebhookSecret: 'pos-key-123',
      notifyStatuses: ['READY_TO_SHIP', 'PROCESSED'],
      enableWaybillPdf: true,
      logger: false,
    });

    try {
      const baseOrder = {
        id: 'POS-9988',
        marketplace_order_id: '261209MOCAN001',
        order_sources_name: 'Shopee - Tota Men Mộc An 2',
        total_price_after_sub_discount: 320000,
        note: 'Gói cẩn thận chai thủy tinh',
        inserted_at: new Date().toISOString(),
        items: [
          {
            quantity: 2,
            retail_price: 160000,
            variation_info: {
              name: 'Mật Ong Lên Men Mộc An',
              fields: [{ name: 'Dung tích', value: '500ml' }],
            },
          },
        ],
        partner: {
          partner_name: 'SPX Express',
          extend_code: '',
        },
      };

      // 1. Status 0 (Mới) -> Stage 1 READY_TO_SHIP text alert
      const resNew = await app.inject({
        method: 'POST',
        url: '/webhooks/pancake',
        headers: { 'x-api-key': 'pos-key-123' },
        payload: { event_type: 'orders', data: { ...baseOrder, status: 0 } },
      });
      assert.equal(resNew.statusCode, 200);
      assert.equal(resNew.json().status, 'accepted');
      assert.equal(resNew.json().orderStatus, 'READY_TO_SHIP');

      await waitForQueueIdle(queue);
      assert.equal(sentMessages.length, 1);
      assert.ok(sentMessages[0]?.includes('🛒 ĐƠN HÀNG SHOPEE MỚI'));
      assert.ok(sentMessages[0]?.includes('261209MOCAN001'));
      assert.ok(sentMessages[0]?.includes('Mật Ong Lên Men Mộc An | 500ml | x2'));
      assert.ok(sentMessages[0]?.includes('320.000đ'));
      assert.ok(sentMessages[0]?.includes('Gói cẩn thận chai thủy tinh'));

      // Duplicate status 0 -> blocked
      const resNewDup = await app.inject({
        method: 'POST',
        url: '/webhooks/pancake',
        headers: { 'x-api-key': 'pos-key-123' },
        payload: { event_type: 'orders', data: { ...baseOrder, status: 0 } },
      });
      assert.equal(resNewDup.json().status, 'duplicate');

      // 2. Status 9 (Chờ chuyển hàng) with tracking code -> Stage 2 PROCESSED + tracked in watchlist
      const resProc = await app.inject({
        method: 'POST',
        url: '/webhooks/pancake',
        headers: { 'x-api-key': 'pos-key-123' },
        payload: {
          event_type: 'orders',
          data: {
            ...baseOrder,
            status: 9,
            status_name: 'Chờ chuyển hàng',
            partner: {
              partner_name: 'SPX Express',
              extend_code: 'SPXVN8899001122',
            },
          },
        },
      });
      assert.equal(resProc.statusCode, 200);
      assert.equal(resProc.json().status, 'accepted');
      assert.equal(resProc.json().orderStatus, 'PROCESSED');

      await waitForQueueIdle(queue);
      assert.equal(sentMessages.length, 2);
      assert.ok(sentMessages[1]?.includes('🖨️ PHIẾU GIAO HÀNG SHOPEE'));
      assert.ok(sentMessages[1]?.includes('SPXVN8899001122'));
      assert.equal(
        (await app.orderMonitor.getStatusSummary()).watchingProcessedCount,
        1,
      );

      // 3. Status 2 (Đã gửi hàng / SHIPPED) -> removed from 24h stuck watchlist
      const resShipped = await app.inject({
        method: 'POST',
        url: '/webhooks/pancake',
        headers: { 'x-api-key': 'pos-key-123' },
        payload: {
          event_type: 'orders',
          data: { ...baseOrder, status: 2, status_name: 'Đã gửi hàng' },
        },
      });
      assert.equal(resShipped.statusCode, 200);
      assert.equal(
        (await app.orderMonitor.getStatusSummary()).watchingProcessedCount,
        0,
      );

      // 4. Status 3 (Đã nhận / TO_CONFIRM_RECEIVE) -> immediately notifies Zalo AND records for weekly digest
      const resDelivered = await app.inject({
        method: 'POST',
        url: '/webhooks/pancake',
        headers: { 'x-api-key': 'pos-key-123' },
        payload: {
          event_type: 'orders',
          data: { ...baseOrder, status: 3, status_name: 'Đã nhận' },
        },
      });
      assert.equal(resDelivered.statusCode, 200);
      assert.equal(resDelivered.json().status, 'accepted');
      assert.equal(resDelivered.json().orderStatus, 'TO_CONFIRM_RECEIVE');
      assert.equal(
        (await app.orderMonitor.getStatusSummary()).pendingDeliveredCount,
        1,
      );

      await waitForQueueIdle(queue);
      assert.equal(sentMessages.length, 3);
      assert.ok(sentMessages[2]?.includes('✅ ĐƠN HÀNG SHOPEE ĐÃ GIAO TỚI KHÁCH'));
      assert.ok(sentMessages[2]?.includes('261209MOCAN001'));

      // Duplicate status 3 -> blocked
      const resDeliveredDup = await app.inject({
        method: 'POST',
        url: '/webhooks/pancake',
        headers: { 'x-api-key': 'pos-key-123' },
        payload: {
          event_type: 'orders',
          data: { ...baseOrder, status: 3, status_name: 'Đã nhận' },
        },
      });
      assert.equal(resDeliveredDup.statusCode, 200);
      assert.equal(resDeliveredDup.json().status, 'duplicate');
    } finally {
      await app.close();
    }
  });

  it('filters out non-Shopee orders when PANCAKE_SHOPEE_ONLY=true', async () => {
    const app = buildApp({
      pancakeWebhookSecret: '',
      pancakeShopeeOnly: true,
      logger: false,
    });

    try {
      const fbRes = await app.inject({
        method: 'POST',
        url: '/webhooks/pancake',
        payload: {
          id: 'FB-001',
          status: 0,
          order_sources_name: 'Facebook Page',
        },
      });
      assert.equal(fbRes.statusCode, 200);
      assert.equal(fbRes.json().status, 'ignored');
      assert.equal(fbRes.json().reason, 'non_shopee_order');
    } finally {
      await app.close();
    }
  });

  it('immediately notifies Zalo when a Shopee order is cancelled via Pancake POS and deduplicates repeats', async () => {
    const storage = new StorageService();
    const sent: string[] = [];

    const mockZalo = {
      isConnected: () => true,
      sendGroupMessage: async (msg: string) => {
        sent.push(msg);
        return { message: { msgId: sent.length }, attachment: [] };
      },
      close: () => {},
    } as unknown as ZaloService;

    const queue = new QueueService({
      zaloService: mockZalo,
      logger: silentLogger,
      minDelayMs: 10,
      maxDelayMs: 20,
    });

    const app = buildApp({
      storage,
      zalo: mockZalo,
      queue,
      pancakeWebhookSecret: '',
      notifyStatuses: ['READY_TO_SHIP', 'PROCESSED'],
      enableScheduler: false,
      logger: false,
    });

    try {
      const cancelPayload = {
        id: '261222CANCEL01',
        status: 6,
        status_name: 'Đã hủy',
        marketplace_id: '-3',
        order_sources_name: 'Shopee',
        partner: { partner_name: 'SPX Express' },
        total_price: 326000,
        note: 'Khách yêu cầu hủy',
        items: [
          {
            quantity: 1,
            variation_info: {
              name: 'Mật ong lên men nghệ',
              fields: [{ value: '500ml' }],
            },
          },
        ],
      };

      const res1 = await app.inject({
        method: 'POST',
        url: '/webhooks/pancake',
        payload: cancelPayload,
      });
      assert.equal(res1.statusCode, 200);
      assert.equal(res1.json().status, 'accepted');
      assert.equal(res1.json().orderStatus, 'CANCELLED');

      await waitForQueueIdle(queue);
      assert.equal(sent.length, 1);
      assert.ok(sent[0]?.includes('❌ ĐƠN HÀNG SHOPEE ĐÃ BỊ HỦY'));
      assert.ok(sent[0]?.includes('📦 Mã đơn: 261222CANCEL01'));
      assert.ok(sent[0]?.includes('💰 Giá trị đơn: 326.000đ'));

      // Duplicate cancel webhook must be ignored
      const res2 = await app.inject({
        method: 'POST',
        url: '/webhooks/pancake',
        payload: cancelPayload,
      });
      assert.equal(res2.statusCode, 200);
      assert.equal(res2.json().status, 'duplicate');
    } finally {
      await app.close();
    }
  });
});
