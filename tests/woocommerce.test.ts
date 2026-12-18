import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { describe, it } from 'node:test';
import type { FastifyBaseLogger } from 'fastify';
import { buildApp } from '../src/app.js';
import { QueueService } from '../src/services/queue.service.js';
import { StorageService } from '../src/services/storage.service.js';
import {
  WooCommerceService,
  type WooOrderSummary,
} from '../src/services/woocommerce.service.js';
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

function signWoo(secret: string, rawBody: string): string {
  return createHmac('sha256', secret).update(rawBody, 'utf8').digest('base64');
}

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

describe('WordPress / WooCommerce Webhook & Order Status API', () => {
  it('responds 200 pong to WooCommerce webhook setup ping (application/x-www-form-urlencoded)', async () => {
    const woo = new WooCommerceService({
      logger: silentLogger,
      siteUrl: 'https://mocan.vn',
      webhookSecret: 'woo-secret-2026',
    });

    const app = buildApp({ woo, logger: false });
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/webhooks/woocommerce',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        payload: 'webhook_id=42',
      });
      assert.equal(res.statusCode, 200);
      assert.equal(res.json().status, 'pong');
      assert.equal(res.json().webhookId, '42');
    } finally {
      await app.close();
    }
  });

  it('verifies X-WC-Webhook-Signature, sends clearly distinct Website order to Zalo, and deduplicates repeats', async () => {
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

    const secret = 'woo-webhook-secret-123';
    const woo = new WooCommerceService({
      logger: silentLogger,
      siteUrl: 'https://mocan.vn',
      webhookSecret: secret,
    });

    const app = buildApp({
      storage,
      zalo: mockZalo,
      woo,
      queue,
      logger: false,
    });

    try {
      const orderPayload = {
        id: 1045,
        number: '1045',
        status: 'on-hold',
        currency: 'VND',
        date_created_gmt: '2026-12-18T03:00:00',
        total: '450000',
        payment_method: 'bacs',
        payment_method_title: 'Chuyển khoản ngân hàng',
        customer_note: 'Gọi trước khi giao 15 phút',
        billing: {
          first_name: 'Trần',
          last_name: 'Minh Anh',
          phone: '0987654321',
          address_1: '123 Nguyễn Trãi',
          city: 'Hà Nội',
        },
        line_items: [
          {
            id: 1,
            name: 'Mật ong lên men nghệ Mộc An',
            quantity: 2,
            meta_data: [
              { key: 'pa_dung-tich', display_value: '500ml' },
              { key: '_reduced_stock', value: '2' },
            ],
          },
        ],
      };

      const rawBody = JSON.stringify(orderPayload);

      // Invalid signature -> 401
      const badRes = await app.inject({
        method: 'POST',
        url: '/webhooks/woocommerce',
        headers: {
          'content-type': 'application/json',
          'x-wc-webhook-signature': 'invalid-base64-sig',
        },
        payload: rawBody,
      });
      assert.equal(badRes.statusCode, 401);

      // Valid signature -> 200 accepted
      const validSig = signWoo(secret, rawBody);
      const okRes = await app.inject({
        method: 'POST',
        url: '/webhooks/woocommerce',
        headers: {
          'content-type': 'application/json',
          'x-wc-webhook-signature': validSig,
        },
        payload: rawBody,
      });
      assert.equal(okRes.statusCode, 200);
      assert.equal(okRes.json().status, 'accepted');
      assert.equal(okRes.json().source, 'woocommerce');

      await waitForQueueIdle(queue);
      assert.equal(sentMessages.length, 1);

      const msg = sentMessages[0] ?? '';
      assert.ok(msg.includes('🌐 ĐƠN HÀNG WEBSITE MỚI (WORDPRESS)'));
      assert.equal(msg.includes('🛒 ĐƠN HÀNG SHOPEE MỚI'), false);
      assert.ok(msg.includes('📦 Mã đơn: #1045'));
      assert.ok(msg.includes('👤 Khách hàng: Trần Minh Anh — 0987654321'));
      assert.ok(msg.includes('📍 Địa chỉ: 123 Nguyễn Trãi, Hà Nội'));
      assert.ok(msg.includes('• Mật ong lên men nghệ Mộc An | 500ml | x2'));
      assert.ok(msg.includes('💰 Tổng tiền: 450.000đ'));
      assert.ok(msg.includes('Chuyển khoản ngân hàng (Tạm giữ (Chờ kiểm tra CK))'));
      assert.ok(msg.includes('📝 Ghi chú khách: Gọi trước khi giao 15 phút'));
      assert.ok(
        msg.includes('https://mocan.vn/wp-admin/post.php?post=1045&action=edit'),
      );

      // Duplicate webhook for same order -> blocked
      const dupRes = await app.inject({
        method: 'POST',
        url: '/webhooks/woocommerce',
        headers: {
          'content-type': 'application/json',
          'x-wc-webhook-signature': validSig,
        },
        payload: rawBody,
      });
      assert.equal(dupRes.statusCode, 200);
      assert.equal(dupRes.json().status, 'duplicate');
    } finally {
      await app.close();
    }
  });

  it('lists pending WooCommerce orders and updates order status to processing via protected admin API', async () => {
    const adminSecret = 'woo-admin-secret-2026';
    let updatedCall: { id: string | number; status: string } | null = null;

    const sampleOrder: WooOrderSummary = {
      id: 2088,
      number: '2088',
      status: 'on-hold',
      total: 326000,
      currency: 'VND',
      paymentMethodTitle: 'Chuyển khoản ngân hàng',
      customerName: 'Lê Văn B',
      customerPhone: '0901122334',
      shippingAddress: 'Quận 1, TP.HCM',
      customerNote: '',
      items: [{ name: 'Mật ong lên men', quantity: 1 }],
      adminUrl: 'https://mocan.vn/wp-admin/post.php?post=2088&action=edit',
    };

    const mockWoo = {
      siteUrl: 'https://mocan.vn',
      isApiConfigured: () => true,
      hasWebhookSecret: () => false,
      listOrders: async () => [sampleOrder],
      updateOrderStatus: async (id: string | number, status: string) => {
        updatedCall = { id, status };
        return { ...sampleOrder, status };
      },
    } as unknown as WooCommerceService;

    const app = buildApp({
      woo: mockWoo,
      adminSecret,
      logger: false,
    });

    try {
      const listRes = await app.inject({
        method: 'GET',
        url: '/admin/woo/orders',
        headers: { 'x-admin-secret': adminSecret },
      });
      assert.equal(listRes.statusCode, 200);
      assert.equal(listRes.json().configured, true);
      assert.equal(listRes.json().orders.length, 1);
      assert.equal(listRes.json().orders[0].number, '2088');

      const updateRes = await app.inject({
        method: 'POST',
        url: '/admin/woo/orders/2088/status',
        headers: { 'x-admin-secret': adminSecret },
        payload: { status: 'processing' },
      });
      assert.equal(updateRes.statusCode, 200);
      assert.equal(updateRes.json().order.status, 'processing');
      assert.deepEqual(updatedCall, { id: '2088', status: 'processing' });
    } finally {
      await app.close();
    }
  });
});
