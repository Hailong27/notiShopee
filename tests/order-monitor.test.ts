import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { FastifyBaseLogger } from 'fastify';
import { OrderMonitorService } from '../src/services/order-monitor.service.js';
import type { PancakeService } from '../src/services/pancake.service.js';
import { QueueService } from '../src/services/queue.service.js';
import type {
  ShopeeOrderDetail,
  ShopeeService,
} from '../src/services/shopee.service.js';
import { StorageService } from '../src/services/storage.service.js';
import type {
  WooCommerceService,
  WooOrderSummary,
} from '../src/services/woocommerce.service.js';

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

const HOUR_MS = 60 * 60 * 1000;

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

function makeOrder(
  orderSn: string,
  status: string,
  amount: number,
  carrier = 'SPX Express',
): ShopeeOrderDetail {
  return {
    order_sn: orderSn,
    order_status: status,
    total_amount: amount,
    shipping_carrier: carrier,
    item_list: [
      {
        item_id: 1,
        item_name: 'Áo thun cotton',
        model_quantity_purchased: 2,
      },
    ],
  };
}

describe('OrderMonitorService combined digest & anti-spam watchdog', () => {
  it('sends daily report with explicit "Không có" when there are 0 delivered, 0 delayed Shopee, and 0 WordPress processing orders', async () => {
    const storage = new StorageService();
    const sent: string[] = [];

    const queue = new QueueService({
      zaloService: {
        sendGroupMessage: async (msg) => {
          sent.push(msg);
          return { message: { msgId: 1 }, attachment: [] };
        },
      },
      logger: silentLogger,
      minDelayMs: 10,
      maxDelayMs: 20,
    });

    const mockShopee = {
      getOrderDetailsBatch: async () => new Map(),
    } as unknown as ShopeeService;

    const monitor = new OrderMonitorService({
      storage,
      shopee: mockShopee,
      queue,
      logger: silentLogger,
      enableScheduler: false,
    });

    try {
      const nowMs = Date.now();
      // Track a recent PROCESSED order (only 5 hours old -> NOT delayed yet)
      await monitor.trackProcessedOrder({
        orderSn: '261208FRESH01',
        processedAtMs: nowMs - 5 * HOUR_MS,
        orderDetail: makeOrder('261208FRESH01', 'PROCESSED', 150000),
      });

      const res = await monitor.runDigest({ nowMs });
      assert.equal(res.status, 'enqueued');
      assert.equal(res.deliveredCount, 0);
      assert.equal(res.stuckCount, 0);
      assert.equal(res.wooProcessingCount, 0);

      await waitForQueueIdle(queue);
      assert.equal(sent.length, 1);
      const msg = sent[0] ?? '';
      assert.ok(msg.includes('✅ SHOPEE — ĐƠN GIAO THÀNH CÔNG (1 NGÀY QUA): Không có'));
      assert.ok(msg.includes('⏰ SHOPEE — ĐƠN TRÌ HOÃN (> 24H): Không có'));
      assert.ok(msg.includes('🌐 WEBSITE (WORDPRESS) — ĐƠN "ĐANG XỬ LÝ" (1 NGÀY QUA): Không có'));
    } finally {
      monitor.close();
      queue.stop();
      storage.close();
    }
  });

  it('combines 1-day Shopee delivered orders, Shopee delayed orders (>24h), and 1-day WordPress processing orders into ONE message', async () => {
    const storage = new StorageService();
    const sent: string[] = [];

    const queue = new QueueService({
      zaloService: {
        sendGroupMessage: async (msg) => {
          sent.push(msg);
          return { message: { msgId: sent.length }, attachment: [] };
        },
      },
      logger: silentLogger,
      minDelayMs: 10,
      maxDelayMs: 20,
    });

    const liveOrders = new Map<string, ShopeeOrderDetail>([
      ['261207STUCK01', makeOrder('261207STUCK01', 'PROCESSED', 250000, 'SPX Express')],
      ['261207STUCK02', makeOrder('261207STUCK02', 'PROCESSED', 400000, 'GHN')],
    ]);

    const mockShopee = {
      getOrderDetailsBatch: async () => liveOrders,
    } as unknown as ShopeeService;

    const nowMs = Date.now();
    const recentWooOrder: WooOrderSummary = {
      id: 3001,
      number: '3001',
      status: 'processing',
      total: 420000,
      currency: 'VND',
      dateCreatedGmt: new Date(nowMs - 4 * HOUR_MS).toISOString(),
      paymentMethodTitle: 'Chuyển khoản ngân hàng',
      customerName: 'Nguyễn Minh',
      customerPhone: '0912345678',
      shippingAddress: 'Hà Nội',
      customerNote: '',
      items: [{ name: 'Mật ong lên men Mộc An', variation: '500ml', quantity: 2 }],
      adminUrl: 'https://mocan.vn/wp-admin/post.php?post=3001&action=edit',
    };
    const oldWooOrder: WooOrderSummary = {
      ...recentWooOrder,
      id: 2999,
      number: '2999',
      dateCreatedGmt: new Date(nowMs - 30 * HOUR_MS).toISOString(),
    };

    const mockWoo = {
      isApiConfigured: () => true,
      listOrders: async () => [recentWooOrder, oldWooOrder],
    } as unknown as WooCommerceService;

    const monitor = new OrderMonitorService({
      storage,
      shopee: mockShopee,
      woo: mockWoo,
      queue,
      logger: silentLogger,
      deliveredWindowDays: 1,
      enableScheduler: false,
    });

    try {
      // Record 2 delivered orders within last 1 day + 1 duplicate + 1 old order (> 1 day, must be pruned!)
      await monitor.recordDeliveredOrder({
        orderSn: '261206DELIV01',
        deliveredAtMs: nowMs - 6 * HOUR_MS,
        orderDetail: makeOrder('261206DELIV01', 'TO_CONFIRM_RECEIVE', 200000),
      });
      await monitor.recordDeliveredOrder({
        orderSn: '261206DELIV01',
        deliveredAtMs: nowMs - 6 * HOUR_MS,
        orderDetail: makeOrder('261206DELIV01', 'TO_CONFIRM_RECEIVE', 200000),
      });
      await monitor.recordDeliveredOrder({
        orderSn: '261206DELIV02',
        deliveredAtMs: nowMs - 30 * 60_000,
        orderDetail: makeOrder('261206DELIV02', 'TO_CONFIRM_RECEIVE', 350000, 'GHN'),
      });
      await monitor.recordDeliveredOrder({
        orderSn: '261129OLD000',
        deliveredAtMs: nowMs - 30 * HOUR_MS,
        orderDetail: makeOrder('261129OLD000', 'TO_CONFIRM_RECEIVE', 999000),
      });

      // Track 2 stuck PROCESSED orders (> 24h)
      await monitor.trackProcessedOrder({
        orderSn: '261207STUCK01',
        processedAtMs: nowMs - 26 * HOUR_MS,
        trackingNumber: 'SPXVN111',
      });
      await monitor.trackProcessedOrder({
        orderSn: '261207STUCK02',
        processedAtMs: nowMs - 38 * HOUR_MS,
        trackingNumber: 'GHNVN222',
      });

      const res = await monitor.runDigest({ nowMs });
      assert.equal(res.status, 'enqueued');
      assert.equal(res.deliveredCount, 2);
      assert.equal(res.stuckCount, 2);
      assert.equal(res.wooProcessingCount, 1);

      await waitForQueueIdle(queue);

      // Must emit strictly ONE combined Zalo message with all 3 sections
      assert.equal(sent.length, 1);
      const msg = sent[0] ?? '';
      assert.ok(msg.includes('📊 BÁO CÁO ĐƠN HÀNG ĐỊNH KỲ'));
      assert.ok(msg.includes('✅ SHOPEE — ĐƠN GIAO THÀNH CÔNG (1 NGÀY QUA): 2 đơn (550.000đ)'));
      assert.ok(msg.includes('261206DELIV01'));
      assert.ok(msg.includes('261206DELIV02'));
      assert.equal(msg.includes('261129OLD000'), false);
      assert.ok(msg.includes('⏰ SHOPEE — ĐƠN TRÌ HOÃN (> 24H): 2 đơn'));
      assert.ok(msg.includes('261207STUCK02 — Chờ 38h ⚠️ (Nhắc lần 1)'));
      assert.ok(msg.includes('261207STUCK01 — Chờ 26h (Nhắc lần 1)'));
      assert.ok(msg.includes('🌐 WEBSITE (WORDPRESS) — ĐƠN "ĐANG XỬ LÝ" (1 NGÀY QUA): 1 đơn'));
      assert.ok(msg.includes('Nhắc đóng hàng và gửi cho shipper'));
      assert.ok(msg.includes('#3001 — 420.000đ — Nguyễn Minh (0912345678)'));
      assert.equal(msg.includes('#2999'), false);
    } finally {
      monitor.close();
      queue.stop();
      storage.close();
    }
  });

  it('auto-removes orders that already transitioned to SHIPPED (via webhook or live Shopee API check)', async () => {
    const storage = new StorageService();
    const sent: string[] = [];

    const queue = new QueueService({
      zaloService: {
        sendGroupMessage: async (msg) => {
          sent.push(msg);
          return { message: { msgId: 1 }, attachment: [] };
        },
      },
      logger: silentLogger,
      minDelayMs: 10,
      maxDelayMs: 20,
    });

    const mockShopee = {
      getOrderDetailsBatch: async () =>
        new Map<string, ShopeeOrderDetail>([
          [
            '261207SILENT_SHIPPED02',
            makeOrder('261207SILENT_SHIPPED02', 'SHIPPED', 300000),
          ],
        ]),
    } as unknown as ShopeeService;

    const monitor = new OrderMonitorService({
      storage,
      shopee: mockShopee,
      queue,
      logger: silentLogger,
      enableScheduler: false,
    });

    try {
      const nowMs = Date.now();

      await monitor.trackProcessedOrder({
        orderSn: '261207WEBHOOK_SHIPPED01',
        processedAtMs: nowMs - 30 * HOUR_MS,
      });
      await monitor.trackProcessedOrder({
        orderSn: '261207SILENT_SHIPPED02',
        processedAtMs: nowMs - 30 * HOUR_MS,
      });

      await monitor.untrackProcessedOrder('261207WEBHOOK_SHIPPED01');

      const res = await monitor.runDigest({ nowMs });
      assert.equal(res.status, 'enqueued');
      assert.equal(res.stuckCount, 0);
      assert.equal(res.removedNonStuckCount, 1);

      await waitForQueueIdle(queue);
      assert.ok(sent[0]?.includes('⏰ SHOPEE — ĐƠN TRÌ HOÃN (> 24H): Không có'));

      const summary = await monitor.getStatusSummary(nowMs);
      assert.equal(summary.watchingProcessedCount, 0);
    } finally {
      monitor.close();
      queue.stop();
      storage.close();
    }
  });

  it('enforces 5h cooldown (9h -> 15h slot) and retires stuck order after maxReminders=3, plus prevents duplicate slot firing', async () => {
    const storage = new StorageService();
    const sent: string[] = [];

    const queue = new QueueService({
      zaloService: {
        sendGroupMessage: async (msg) => {
          sent.push(msg);
          return { message: { msgId: sent.length }, attachment: [] };
        },
      },
      logger: silentLogger,
      minDelayMs: 10,
      maxDelayMs: 20,
    });

    const mockShopee = {
      getOrderDetailsBatch: async () =>
        new Map<string, ShopeeOrderDetail>([
          ['261206STUCK99', makeOrder('261206STUCK99', 'PROCESSED', 199000)],
        ]),
    } as unknown as ShopeeService;

    const monitor = new OrderMonitorService({
      storage,
      shopee: mockShopee,
      queue,
      logger: silentLogger,
      digestHoursVn: [9, 15],
      stuckThresholdHours: 24,
      stuckCooldownHours: 5,
      stuckMaxReminders: 3,
      enableScheduler: false,
    });

    try {
      // 09:05 VN on 2026-12-18 = 02:05 UTC
      const slot9Am = Date.UTC(2026, 11, 18, 2, 5, 0);

      await monitor.trackProcessedOrder({
        orderSn: '261206STUCK99',
        processedAtMs: slot9Am - 25 * HOUR_MS,
      });

      // 1st scheduled run at 09:05 VN -> Remind #1
      const r1 = await monitor.checkScheduledSlot(slot9Am);
      assert.equal(r1?.status, 'enqueued');
      assert.equal(r1?.stuckCount, 1);
      await waitForQueueIdle(queue);
      assert.ok(sent[0]?.includes('(Nhắc lần 1)'));

      // Duplicate check in the same 09:xx VN hour (09:30 VN) -> must NOT fire again!
      const sameSlot = await monitor.checkScheduledSlot(slot9Am + 25 * 60_000);
      assert.equal(sameSlot, null);

      // Manual run only 3 hours later (< 5h cooldown) -> stuckCount is 0!
      const tooSoon = await monitor.runDigest({ nowMs: slot9Am + 3 * HOUR_MS });
      assert.equal(tooSoon.stuckCount, 0);
      await waitForQueueIdle(queue);

      // 2nd scheduled run at 15:05 VN (6 hours later >= 5h cooldown) -> Remind #2
      const slot3Pm = slot9Am + 6 * HOUR_MS;
      const r2 = await monitor.checkScheduledSlot(slot3Pm);
      assert.equal(r2?.stuckCount, 1);
      await waitForQueueIdle(queue);
      assert.ok(sent.at(-1)?.includes('(Nhắc lần 2)'));

      // 3rd scheduled run next morning 09:05 VN (+18 hours) -> Remind #3 (final!)
      const nextDay9Am = slot3Pm + 18 * HOUR_MS;
      const r3 = await monitor.checkScheduledSlot(nextDay9Am);
      assert.equal(r3?.stuckCount, 1);
      await waitForQueueIdle(queue);
      assert.ok(sent.at(-1)?.includes('(Nhắc lần 3)'));

      // Next 15:05 VN -> retired after 3 reminders, stuckCount is 0!
      const afterMax = await monitor.checkScheduledSlot(nextDay9Am + 6 * HOUR_MS);
      assert.equal(afterMax?.stuckCount, 0);
      await waitForQueueIdle(queue);
      assert.equal((await monitor.getStatusSummary(nextDay9Am + 6 * HOUR_MS)).watchingProcessedCount, 0);
    } finally {
      monitor.close();
      queue.stop();
      storage.close();
    }
  });

  it('live-syncs historical delivered and stuck PROCESSED orders from Pancake Open API when running digest', async () => {
    const storage = new StorageService();
    const sent: string[] = [];

    const queue = new QueueService({
      zaloService: {
        sendGroupMessage: async (msg) => {
          sent.push(msg);
          return { message: { msgId: sent.length }, attachment: [] };
        },
      },
      logger: silentLogger,
      minDelayMs: 10,
      maxDelayMs: 20,
    });

    const mockShopee = {
      getOrderDetailsBatch: async () => new Map(),
    } as unknown as ShopeeService;

    const nowMs = Date.now();
    const mockPancake = {
      isConfigured: () => true,
      fetchRecentOrders: async () => [
        {
          orderSn: '2612042EFVNCN5',
          orderStatus: 'TO_CONFIRM_RECEIVE',
          rawStatus: 3,
          isShopeeOrder: true,
          eventTimeMs: nowMs - 4 * HOUR_MS,
          orderDetail: makeOrder('2612042EFVNCN5', 'TO_CONFIRM_RECEIVE', 326000),
        },
        {
          orderSn: '26120792XW2APQ',
          orderStatus: 'SHIPPED',
          rawStatus: 2,
          isShopeeOrder: true,
          eventTimeMs: nowMs - 4 * HOUR_MS,
          orderDetail: makeOrder('26120792XW2APQ', 'SHIPPED', 326000),
        },
        {
          orderSn: '261207STUCKAPI',
          orderStatus: 'PROCESSED',
          rawStatus: 9,
          isShopeeOrder: true,
          eventTimeMs: nowMs - 28 * HOUR_MS,
          trackingNumber: 'SPXVN777888',
          orderDetail: makeOrder('261207STUCKAPI', 'PROCESSED', 210000),
        },
      ],
    } as unknown as PancakeService;

    const monitor = new OrderMonitorService({
      storage,
      shopee: mockShopee,
      pancake: mockPancake,
      queue,
      logger: silentLogger,
      deliveredWindowDays: 1,
      enableScheduler: false,
    });

    try {
      const res = await monitor.runDigest({ nowMs, force: true });
      assert.equal(res.status, 'enqueued');
      assert.equal(res.deliveredCount, 1);
      assert.equal(res.stuckCount, 1);

      await waitForQueueIdle(queue);
      assert.equal(sent.length, 1);
      const msg = sent[0] ?? '';
      assert.ok(msg.includes('✅ SHOPEE — ĐƠN GIAO THÀNH CÔNG (1 NGÀY QUA): 1 đơn (326.000đ)'));
      assert.ok(msg.includes('2612042EFVNCN5'));
      assert.ok(msg.includes('261207STUCKAPI'));
      assert.equal(msg.includes('26120792XW2APQ'), false);
    } finally {
      monitor.close();
      queue.stop();
      storage.close();
    }
  });
});
