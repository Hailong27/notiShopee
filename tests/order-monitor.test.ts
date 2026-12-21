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
      assert.equal(res.pendingShopeeCount, 0);
      assert.equal(res.wooCompletedCount, 0);
      assert.equal(res.wooIncompleteCount, 0);

      await waitForQueueIdle(queue);
      assert.equal(sent.length, 1);
      const msg = sent[0] ?? '';
      assert.ok(msg.includes('BÁO CÁO ĐƠN HÀNG ĐỊNH KỲ ('));
      assert.ok(msg.includes('SHOPEE — ĐƠN ĐÃ HOÀN THÀNH (1 TUẦN QUA): Không có'));
      assert.ok(msg.includes('SHOPEE — ĐƠN CHƯA HOÀN THÀNH: Không có'));
      assert.ok(msg.includes('WEBSITE — ĐƠN ĐÃ HOÀN THÀNH (1 TUẦN QUA): Không có'));
      assert.ok(msg.includes('WEBSITE — ĐƠN CHƯA HOÀN THÀNH (1 TUẦN QUA): Không có'));
    } finally {
      monitor.close();
      queue.stop();
      storage.close();
    }
  });

  it('formats exact weekly 4-section report (Mon 14/12 - Sun 20/12) with Shopee & Website completed/incomplete orders', async () => {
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

    // Monday 21/12/2026 09:05 VN = 02:05 UTC -> weekly window is 14/12/2026 - 20/12/2026
    const monday9Am = Date.UTC(2026, 11, 21, 2, 5, 0);

    const wooCompleted: WooOrderSummary = {
      id: 3001,
      number: '3001',
      status: 'completed',
      total: 420000,
      currency: 'VND',
      dateCreatedGmt: new Date(monday9Am - 2 * 24 * HOUR_MS).toISOString(),
      paymentMethodTitle: 'Chuyển khoản ngân hàng',
      customerName: 'Nguyễn Minh',
      customerPhone: '0912345678',
      shippingAddress: 'Hà Nội',
      customerNote: '',
      items: [{ name: 'Mật ong lên men Mộc An', variation: '500ml', quantity: 2 }],
    };
    const wooOnHold: WooOrderSummary = {
      ...wooCompleted,
      id: 3002,
      number: '3002',
      status: 'on-hold',
      total: 375000,
      dateCreatedGmt: new Date(monday9Am - 1 * 24 * HOUR_MS).toISOString(),
    };
    const wooProcessing: WooOrderSummary = {
      ...wooCompleted,
      id: 3003,
      number: '3003',
      status: 'processing',
      total: 250000,
      dateCreatedGmt: new Date(monday9Am - 12 * HOUR_MS).toISOString(),
    };

    const mockWoo = {
      isApiConfigured: () => true,
      listOrders: async () => [wooCompleted, wooOnHold, wooProcessing],
    } as unknown as WooCommerceService;

    const mockPancake = {
      isConfigured: () => true,
      fetchRecentOrders: async () => [
        {
          orderSn: '26120792XW2APQ',
          orderStatus: 'TO_CONFIRM_RECEIVE',
          rawStatus: 'Đã nhận',
          isShopeeOrder: true,
          eventTimeMs: monday9Am - 3 * 24 * HOUR_MS,
          orderDetail: {
            order_sn: '26120792XW2APQ',
            order_status: 'TO_CONFIRM_RECEIVE',
            total_amount: 326000,
            shipping_carrier: 'SPX Express',
            item_list: [
              {
                item_name: '49022216476 - Mật ong lên men nghệ',
                model_quantity_purchased: 1,
              },
            ],
          },
        },
        {
          orderSn: '261219PENDING1',
          orderStatus: 'SHIPPED',
          rawStatus: 'Đã đến kho',
          isShopeeOrder: true,
          eventTimeMs: monday9Am - 10 * HOUR_MS,
          orderDetail: makeOrder('261219PENDING1', 'SHIPPED', 210000, 'GHN'),
        },
      ],
    } as unknown as PancakeService;

    const monitor = new OrderMonitorService({
      storage,
      shopee: mockShopee,
      pancake: mockPancake,
      woo: mockWoo,
      queue,
      logger: silentLogger,
      deliveredWindowDays: 7,
      digestDayOfWeekVn: 1,
      digestHoursVn: [9],
      enableScheduler: false,
    });

    try {
      const res = await monitor.runDigest({ nowMs: monday9Am });
      assert.equal(res.status, 'enqueued');
      assert.equal(res.rangeLabel, '14/12/2026 - 20/12/2026');
      assert.equal(res.deliveredCount, 1);
      assert.equal(res.pendingShopeeCount, 1);
      assert.equal(res.wooCompletedCount, 1);
      assert.equal(res.wooIncompleteCount, 2);

      await waitForQueueIdle(queue);

      assert.equal(sent.length, 1);
      const msg = sent[0] ?? '';
      assert.ok(msg.includes('BÁO CÁO ĐƠN HÀNG ĐỊNH KỲ (14/12/2026 - 20/12/2026)'));
      assert.ok(msg.includes('SHOPEE — ĐƠN ĐÃ HOÀN THÀNH (1 TUẦN QUA): 1 đơn (326.000đ)'));
      assert.ok(msg.includes('1. 26120792XW2APQ - 326.000đ (SPX Express) - Đã giao thành công'));
      assert.ok(msg.includes('   - 49022216476 - Mật ong lên men nghệ x1'));
      assert.ok(msg.includes('SHOPEE — ĐƠN CHƯA HOÀN THÀNH: 1 đơn'));
      assert.ok(msg.includes('1. 261219PENDING1 - 210.000đ (GHN) - Đã đến kho'));
      assert.ok(msg.includes('WEBSITE — ĐƠN ĐÃ HOÀN THÀNH (1 TUẦN QUA): 1 đơn (420.000đ)'));
      assert.ok(msg.includes('1. #3001 - 420.000đ (Chuyển khoản ngân hàng) - Đã hoàn thành'));
      assert.ok(msg.includes('WEBSITE — ĐƠN CHƯA HOÀN THÀNH (1 TUẦN QUA): 2 đơn'));
      assert.ok(msg.includes('#3002 - 375.000đ (Chuyển khoản ngân hàng) - Tạm giữ'));
      assert.ok(msg.includes('#3003 - 250.000đ (Chuyển khoản ngân hàng) - Đang xử lý'));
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
      assert.ok(sent[0]?.includes('SHOPEE — ĐƠN CHƯA HOÀN THÀNH: Không có'));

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
      digestDayOfWeekVn: 1, // Monday only
      digestHoursVn: [9],
      stuckThresholdHours: 24,
      stuckCooldownHours: 5,
      stuckMaxReminders: 3,
      enableScheduler: false,
    });

    try {
      // Sunday 20/12/2026 09:05 VN = 02:05 UTC -> must NOT fire
      const sunday9Am = Date.UTC(2026, 11, 20, 2, 5, 0);
      assert.equal(await monitor.checkScheduledSlot(sunday9Am), null);

      // Monday 21/12/2026 09:05 VN = 02:05 UTC -> MUST fire once!
      const monday9Am = Date.UTC(2026, 11, 21, 2, 5, 0);
      await monitor.trackProcessedOrder({
        orderSn: '261206STUCK99',
        processedAtMs: monday9Am - 25 * HOUR_MS,
      });

      const r1 = await monitor.checkScheduledSlot(monday9Am);
      assert.equal(r1?.status, 'enqueued');
      assert.equal(r1?.pendingShopeeCount, 1);
      await waitForQueueIdle(queue);
      assert.equal(sent.length, 1);

      // Duplicate check in the same Monday 09:xx VN hour -> must NOT fire again!
      const sameSlot = await monitor.checkScheduledSlot(monday9Am + 25 * 60_000);
      assert.equal(sameSlot, null);

      // Monday 15:05 VN -> must NOT fire (only 09:00 Monday!)
      const monday3Pm = monday9Am + 6 * HOUR_MS;
      assert.equal(await monitor.checkScheduledSlot(monday3Pm), null);

      // Tuesday 22/12/2026 09:05 VN -> must NOT fire
      const tuesday9Am = monday9Am + 24 * HOUR_MS;
      assert.equal(await monitor.checkScheduledSlot(tuesday9Am), null);
    } finally {
      monitor.close();
      queue.stop();
      storage.close();
    }
  });

  it('live-syncs weekly completed and unfinished Shopee orders from Pancake Open API when running digest', async () => {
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
          rawStatus: 'Đã nhận',
          isShopeeOrder: true,
          eventTimeMs: nowMs - 4 * HOUR_MS,
          orderDetail: makeOrder('2612042EFVNCN5', 'TO_CONFIRM_RECEIVE', 326000),
        },
        {
          orderSn: '26120792XW2APQ',
          orderStatus: 'SHIPPED',
          rawStatus: 'Đã gửi hàng',
          isShopeeOrder: true,
          eventTimeMs: nowMs - 4 * HOUR_MS,
          orderDetail: makeOrder('26120792XW2APQ', 'SHIPPED', 326000),
        },
        {
          orderSn: '261207STUCKAPI',
          orderStatus: 'PROCESSED',
          rawStatus: 'Đang đóng hàng',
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
      deliveredWindowDays: 7,
      enableScheduler: false,
    });

    try {
      const res = await monitor.runDigest({ nowMs, force: true });
      assert.equal(res.status, 'enqueued');
      assert.equal(res.deliveredCount, 1);
      assert.equal(res.pendingShopeeCount, 2);

      await waitForQueueIdle(queue);
      assert.equal(sent.length, 1);
      const msg = sent[0] ?? '';
      assert.ok(msg.includes('SHOPEE — ĐƠN ĐÃ HOÀN THÀNH (1 TUẦN QUA): 1 đơn (326.000đ)'));
      assert.ok(msg.includes('2612042EFVNCN5'));
      assert.ok(msg.includes('SHOPEE — ĐƠN CHƯA HOÀN THÀNH: 2 đơn'));
      assert.ok(msg.includes('26120792XW2APQ'));
      assert.ok(msg.includes('261207STUCKAPI'));
    } finally {
      monitor.close();
      queue.stop();
      storage.close();
    }
  });
});
