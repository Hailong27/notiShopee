import type { FastifyBaseLogger } from 'fastify';
import {
  formatCombinedDigestMessage,
  formatShopeeStatusVi,
  getVietnamDateParts,
  getWeeklyReportWindow,
  summarizeOrderItems,
  type DeliveredDigestEntry,
  type DigestOrderItem,
  type ShopeePendingDigestEntry,
  type StuckProcessedDigestEntry,
} from '../utils/format-order.js';
import type { PancakeService } from './pancake.service.js';
import type { QueueService } from './queue.service.js';
import type { ShopeeOrderDetail, ShopeeService } from './shopee.service.js';
import type { StorageService } from './storage.service.js';
import type {
  WooCommerceService,
  WooOrderSummary,
} from './woocommerce.service.js';

export const PROCESSED_WATCHLIST_KEY = 'shopee:watchlist:processed';
export const DELIVERED_BATCH_KEY = 'shopee:batch:delivered';
export const DIGEST_RUN_LOCK_KEY = 'shopee:lock:digest-run';
export const DIGEST_SLOT_KEY_PREFIX = 'shopee:digest:slot:';
export const DELIVERED_RECORDED_PREFIX = 'shopee:delivered:recorded:';

const WATCHLIST_TTL_SECONDS = 14 * 24 * 60 * 60; // 14 days
const DELIVERED_BATCH_TTL_SECONDS = 14 * 24 * 60 * 60; // 14 days
const DELIVERED_RECORDED_TTL_SECONDS = 14 * 24 * 60 * 60; // 14 days
const DIGEST_SLOT_TTL_SECONDS = 48 * 60 * 60; // 48 hours
const DIGEST_RUN_LOCK_TTL_SECONDS = 120; // 120 seconds
const STALE_WATCH_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
const DEFAULT_SCHEDULER_INTERVAL_MS = 60_000;

export const POST_PROCESSED_STATUSES = new Set([
  'SHIPPED',
  'TO_CONFIRM_RECEIVE',
  'COMPLETED',
  'CANCELLED',
  'IN_CANCEL',
  'TO_RETURN',
]);

const TERMINAL_SHOPEE_STATUSES = new Set([
  'TO_CONFIRM_RECEIVE',
  'COMPLETED',
  'CANCELLED',
  'IN_CANCEL',
  'TO_RETURN',
]);

function extractDigestItems(order?: ShopeeOrderDetail): DigestOrderItem[] {
  return (order?.item_list ?? []).map((item) => ({
    name: item.item_name?.trim() || 'Sản phẩm',
    variation: item.model_name?.trim() || undefined,
    quantity: Math.max(1, Math.round(Number(item.model_quantity_purchased ?? 1) || 1)),
  }));
}

export type DeliveredTriggerStatus = 'TO_CONFIRM_RECEIVE' | 'COMPLETED' | 'OFF';

export interface ProcessedWatchRecord {
  orderSn: string;
  processedAt: number;
  remindCount: number;
  lastRemindedAt: number | null;
  trackingNumber?: string;
  carrier?: string;
  totalAmount?: number;
  statusLabel?: string;
  items?: DigestOrderItem[];
  itemSummary?: string;
}

export type ProcessedWatchMap = Record<string, ProcessedWatchRecord>;

export interface OrderMonitorStatus {
  watchingProcessedCount: number;
  pendingDeliveredCount: number;
  deliveredStatusTrigger: DeliveredTriggerStatus;
  deliveredWindowDays: number;
  digestDayOfWeekVn: number;
  digestHoursVn: number[];
  stuckThresholdHours: number;
  stuckCooldownHours: number;
  stuckMaxReminders: number;
  pancakeApiSyncEnabled: boolean;
}

export interface RunDigestResult {
  status: 'enqueued' | 'sent' | 'failed' | 'empty' | 'locked' | 'slot_already_sent';
  jobId?: string;
  slotId?: string;
  rangeLabel?: string;
  deliveryError?: string;
  deliveredCount: number;
  pendingShopeeCount: number;
  stuckCount: number;
  wooCompletedCount: number;
  wooIncompleteCount: number;
  wooProcessingCount: number;
  removedNonStuckCount: number;
  pancakeSync?: {
    configured: boolean;
    fetchedCount: number;
    error?: string;
  };
  wooSync?: {
    configured: boolean;
    fetchedCount: number;
    error?: string;
  };
}

export interface OrderMonitorServiceOptions {
  storage: StorageService;
  shopee: ShopeeService;
  pancake?: PancakeService;
  woo?: WooCommerceService;
  queue: QueueService;
  logger: FastifyBaseLogger;
  deliveredStatusTrigger?: DeliveredTriggerStatus;
  deliveredWindowDays?: number;
  digestDayOfWeekVn?: number;
  digestHoursVn?: number[];
  stuckThresholdHours?: number;
  stuckCooldownHours?: number;
  stuckMaxReminders?: number;
  enableScheduler?: boolean;
  schedulerIntervalMs?: number;
}

export class OrderMonitorService {
  private readonly storage: StorageService;
  private readonly shopee: ShopeeService;
  private readonly pancake?: PancakeService;
  private readonly woo?: WooCommerceService;
  private readonly queue: QueueService;
  private readonly logger: FastifyBaseLogger;
  public readonly deliveredStatusTrigger: DeliveredTriggerStatus;
  public readonly deliveredWindowDays: number;
  public readonly digestDayOfWeekVn: number;
  public readonly digestHoursVn: number[];
  public readonly stuckThresholdHours: number;
  public readonly stuckCooldownHours: number;
  public readonly stuckMaxReminders: number;

  private readonly deliveredWindowMs: number;
  private readonly stuckThresholdMs: number;
  private readonly stuckCooldownMs: number;
  private schedulerTimer: NodeJS.Timeout | null = null;

  constructor(options: OrderMonitorServiceOptions) {
    this.storage = options.storage;
    this.shopee = options.shopee;
    this.pancake = options.pancake;
    this.woo = options.woo;
    this.queue = options.queue;
    this.logger = options.logger;
    this.deliveredStatusTrigger =
      options.deliveredStatusTrigger ?? 'TO_CONFIRM_RECEIVE';
    this.deliveredWindowDays = options.deliveredWindowDays ?? 7;
    this.digestDayOfWeekVn = options.digestDayOfWeekVn ?? 1; // 1 = Monday (Thứ 2)
    this.digestHoursVn = options.digestHoursVn ?? [9];
    this.stuckThresholdHours = options.stuckThresholdHours ?? 24;
    this.stuckCooldownHours = options.stuckCooldownHours ?? 5;
    this.stuckMaxReminders = options.stuckMaxReminders ?? 3;

    this.deliveredWindowMs = this.deliveredWindowDays * 24 * 60 * 60 * 1000;
    this.stuckThresholdMs = this.stuckThresholdHours * 60 * 60 * 1000;
    this.stuckCooldownMs = this.stuckCooldownHours * 60 * 60 * 1000;

    if (options.enableScheduler !== false) {
      const intervalMs =
        options.schedulerIntervalMs ?? DEFAULT_SCHEDULER_INTERVAL_MS;
      this.schedulerTimer = setInterval(() => {
        void this.checkScheduledSlot();
      }, intervalMs);
      this.schedulerTimer.unref();
    }
  }

  public close(): void {
    if (this.schedulerTimer) {
      clearInterval(this.schedulerTimer);
      this.schedulerTimer = null;
    }
  }

  public isDeliveredTrigger(orderStatus: string): boolean {
    if (this.deliveredStatusTrigger === 'OFF') {
      return false;
    }
    const normalized = orderStatus.trim().toUpperCase();
    if (this.deliveredStatusTrigger === 'TO_CONFIRM_RECEIVE') {
      return normalized === 'TO_CONFIRM_RECEIVE' || normalized === 'COMPLETED';
    }
    return normalized === this.deliveredStatusTrigger;
  }

  public isPostProcessedStatus(orderStatus: string): boolean {
    return POST_PROCESSED_STATUSES.has(orderStatus.trim().toUpperCase());
  }

  public async trackProcessedOrder(params: {
    orderSn: string;
    processedAtMs?: number;
    orderDetail?: ShopeeOrderDetail;
    trackingNumber?: string;
  }): Promise<void> {
    const orderSn = params.orderSn.trim();
    if (!orderSn) {
      return;
    }

    const watchlist =
      (await this.storage.get<ProcessedWatchMap>(PROCESSED_WATCHLIST_KEY)) ?? {};
    const existing = watchlist[orderSn];

    const carrier =
      params.orderDetail?.shipping_carrier?.trim() ||
      params.orderDetail?.package_list?.[0]?.shipping_carrier?.trim() ||
      existing?.carrier;

    const itemSummary =
      summarizeOrderItems(params.orderDetail) || existing?.itemSummary;
    const extractedItems = extractDigestItems(params.orderDetail);
    const items =
      extractedItems.length > 0 ? extractedItems : existing?.items;

    const totalAmount =
      typeof params.orderDetail?.total_amount === 'number'
        ? params.orderDetail.total_amount
        : existing?.totalAmount;

    watchlist[orderSn] = {
      orderSn,
      processedAt:
        existing?.processedAt ?? params.processedAtMs ?? Date.now(),
      remindCount: existing?.remindCount ?? 0,
      lastRemindedAt: existing?.lastRemindedAt ?? null,
      trackingNumber: params.trackingNumber || existing?.trackingNumber,
      carrier,
      totalAmount,
      statusLabel: existing?.statusLabel || 'Đang chuẩn bị',
      items,
      itemSummary,
    };

    await this.storage.set(
      PROCESSED_WATCHLIST_KEY,
      watchlist,
      WATCHLIST_TTL_SECONDS,
    );

    this.logger.info(
      { orderSn, processedAt: watchlist[orderSn]?.processedAt },
      'Tracking PROCESSED Shopee order in stuck-order watchlist',
    );
  }

  public async untrackProcessedOrder(orderSn: string): Promise<boolean> {
    const cleanSn = orderSn.trim();
    if (!cleanSn) {
      return false;
    }

    const watchlist = await this.storage.get<ProcessedWatchMap>(
      PROCESSED_WATCHLIST_KEY,
    );
    if (!watchlist || !(cleanSn in watchlist)) {
      return false;
    }

    delete watchlist[cleanSn];
    await this.storage.set(
      PROCESSED_WATCHLIST_KEY,
      watchlist,
      WATCHLIST_TTL_SECONDS,
    );

    this.logger.info(
      { orderSn: cleanSn },
      'Removed Shopee order from PROCESSED watchlist after status transition',
    );
    return true;
  }

  public async recordDeliveredOrder(params: {
    orderSn: string;
    deliveredAtMs?: number;
    orderDetail?: ShopeeOrderDetail;
  }): Promise<boolean> {
    const orderSn = params.orderSn.trim();
    if (!orderSn) {
      return false;
    }

    const recordedKey = `${DELIVERED_RECORDED_PREFIX}${orderSn}`;
    const isFirstRecord = await this.storage.setIfNotExists(
      recordedKey,
      { orderSn, recordedAt: new Date().toISOString() },
      DELIVERED_RECORDED_TTL_SECONDS,
    );

    if (!isFirstRecord) {
      this.logger.debug(
        { orderSn },
        'Delivered Shopee order already queued for next digest; skipping duplicate',
      );
      return false;
    }

    const currentBatch =
      (await this.storage.get<DeliveredDigestEntry[]>(DELIVERED_BATCH_KEY)) ??
      [];
    const nowMs = Date.now();
    const recentBatch = currentBatch.filter(
      (item) => nowMs - item.deliveredAt <= this.deliveredWindowMs,
    );

    const extractedItems = extractDigestItems(params.orderDetail);
    const entry: DeliveredDigestEntry = {
      orderSn,
      deliveredAt: params.deliveredAtMs ?? nowMs,
      totalAmount:
        typeof params.orderDetail?.total_amount === 'number'
          ? params.orderDetail.total_amount
          : 0,
      carrier:
        params.orderDetail?.shipping_carrier?.trim() ||
        params.orderDetail?.package_list?.[0]?.shipping_carrier?.trim() ||
        'Chưa cập nhật',
      statusLabel: formatShopeeStatusVi(
        params.orderDetail?.order_status || 'TO_CONFIRM_RECEIVE',
      ),
      items: extractedItems.length > 0 ? extractedItems : undefined,
      itemSummary: summarizeOrderItems(params.orderDetail) || undefined,
    };

    recentBatch.push(entry);
    await this.storage.set(
      DELIVERED_BATCH_KEY,
      recentBatch,
      DELIVERED_BATCH_TTL_SECONDS,
    );

    this.logger.info(
      { orderSn, deliveredInWindowCount: recentBatch.length },
      'Recorded delivered Shopee order in rolling 7-day digest window',
    );
    return true;
  }

  public async getStatusSummary(nowMs = Date.now()): Promise<OrderMonitorStatus> {
    const watchlist =
      (await this.storage.get<ProcessedWatchMap>(PROCESSED_WATCHLIST_KEY)) ?? {};
    const deliveredBatch =
      (await this.storage.get<DeliveredDigestEntry[]>(DELIVERED_BATCH_KEY)) ??
      [];
    const recentDeliveredCount = deliveredBatch.filter(
      (item) => nowMs - item.deliveredAt <= this.deliveredWindowMs,
    ).length;

    return {
      watchingProcessedCount: Object.keys(watchlist).length,
      pendingDeliveredCount: recentDeliveredCount,
      deliveredStatusTrigger: this.deliveredStatusTrigger,
      deliveredWindowDays: this.deliveredWindowDays,
      digestDayOfWeekVn: this.digestDayOfWeekVn,
      digestHoursVn: this.digestHoursVn,
      stuckThresholdHours: this.stuckThresholdHours,
      stuckCooldownHours: this.stuckCooldownHours,
      stuckMaxReminders: this.stuckMaxReminders,
      pancakeApiSyncEnabled: Boolean(this.pancake?.isConfigured()),
    };
  }

  public async checkScheduledSlot(nowMs = Date.now()): Promise<RunDigestResult | null> {
    const vnParts = getVietnamDateParts(nowMs);
    if (
      this.digestDayOfWeekVn >= 0 &&
      vnParts.dayOfWeek !== this.digestDayOfWeekVn
    ) {
      return null;
    }
    if (!this.digestHoursVn.includes(vnParts.hour)) {
      return null;
    }

    const slotId = `${vnParts.dateKey}-${String(vnParts.hour).padStart(2, '0')}`;
    const slotKey = `${DIGEST_SLOT_KEY_PREFIX}${slotId}`;

    try {
      const alreadyDone = await this.storage.get<unknown>(slotKey);
      if (alreadyDone !== null) {
        return null;
      }

      this.logger.info(
        { slotId, vnHour: vnParts.hour },
        'Triggering scheduled Shopee combined order digest report',
      );
      return await this.runDigest({ slotId, nowMs });
    } catch (err) {
      this.logger.error(
        { err, slotId },
        'Error checking scheduled Shopee order digest slot',
      );
      return null;
    }
  }

  public async runDigest(options?: {
    slotId?: string;
    force?: boolean;
    useMock?: boolean;
    dryRun?: boolean;
    waitForDelivery?: boolean;
    nowMs?: number;
  }): Promise<RunDigestResult> {
    const nowMs = options?.nowMs ?? Date.now();
    const slotId = options?.slotId;
    const force = Boolean(options?.force);

    const lockAcquired = await this.storage.setIfNotExists(
      DIGEST_RUN_LOCK_KEY,
      { startedAt: new Date(nowMs).toISOString(), slotId: slotId ?? 'manual' },
      DIGEST_RUN_LOCK_TTL_SECONDS,
    );

    if (!lockAcquired) {
      return {
        status: 'locked',
        slotId,
        deliveredCount: 0,
        pendingShopeeCount: 0,
        stuckCount: 0,
        wooCompletedCount: 0,
        wooIncompleteCount: 0,
        wooProcessingCount: 0,
        removedNonStuckCount: 0,
      };
    }

    let lockOwnedByQueue = false;

    try {
      if (slotId) {
        const slotDone = await this.storage.get<unknown>(
          `${DIGEST_SLOT_KEY_PREFIX}${slotId}`,
        );
        if (slotDone !== null) {
          return {
            status: 'slot_already_sent',
            slotId,
            deliveredCount: 0,
            pendingShopeeCount: 0,
            stuckCount: 0,
            wooCompletedCount: 0,
            wooIncompleteCount: 0,
            wooProcessingCount: 0,
            removedNonStuckCount: 0,
          };
        }
      }

      const reportWindow = getWeeklyReportWindow(nowMs, this.deliveredWindowDays);

      // Live-sync recent orders from Pancake POS Open API & WordPress WooCommerce API in parallel
      const [pancakeResult, wooResult] = await Promise.all([
        this.syncFromPancakeApi(nowMs, reportWindow.startMs),
        this.fetchWeeklyWooOrders(nowMs, reportWindow.startMs),
      ]);
      const pancakeSync = pancakeResult.sync;
      const wooCompletedOrders = wooResult.completedOrders;
      const wooIncompleteOrders = wooResult.incompleteOrders;
      const wooSync = wooResult.sync;

      // 1. Merge Shopee completed orders (live Pancake + cached delivered batch in window)
      const rawDeliveredBatch =
        (await this.storage.get<DeliveredDigestEntry[]>(DELIVERED_BATCH_KEY)) ??
        [];
      const cachedDelivered = rawDeliveredBatch.filter(
        (item) => item.deliveredAt >= reportWindow.startMs && item.deliveredAt <= nowMs,
      );

      if (cachedDelivered.length !== rawDeliveredBatch.length) {
        await this.storage.set(
          DELIVERED_BATCH_KEY,
          cachedDelivered,
          DELIVERED_BATCH_TTL_SECONDS,
        );
      }

      const deliveredMap = new Map<string, DeliveredDigestEntry>();
      for (const item of cachedDelivered) {
        deliveredMap.set(item.orderSn, item);
      }
      for (const item of pancakeResult.completedOrders) {
        deliveredMap.set(item.orderSn, item);
      }
      const deliveredBatch = Array.from(deliveredMap.values()).sort(
        (a, b) => b.deliveredAt - a.deliveredAt,
      );

      // 2. Check cached PROCESSED watchlist (for Shopee Open API webhook shops)
      const watchlist =
        (await this.storage.get<ProcessedWatchMap>(PROCESSED_WATCHLIST_KEY)) ??
        {};

      let watchlistModified = false;
      let removedNonStuckCount = 0;
      const candidateRecords: ProcessedWatchRecord[] = [];

      for (const [orderSn, record] of Object.entries(watchlist)) {
        const ageMs = nowMs - record.processedAt;

        if (ageMs > STALE_WATCH_MAX_AGE_MS || record.remindCount >= this.stuckMaxReminders) {
          delete watchlist[orderSn];
          watchlistModified = true;
          continue;
        }

        const isOverdue = ageMs >= this.stuckThresholdMs;
        const cooldownElapsed =
          force ||
          record.lastRemindedAt === null ||
          nowMs - record.lastRemindedAt >= this.stuckCooldownMs;

        if (isOverdue && cooldownElapsed) {
          candidateRecords.push(record);
        }
      }

      const confirmedStuckEntries: StuckProcessedDigestEntry[] = [];

      if (candidateRecords.length > 0) {
        let liveOrders = new Map<string, ShopeeOrderDetail>();
        try {
          liveOrders = await this.shopee.getOrderDetailsBatch(
            candidateRecords.map((r) => r.orderSn),
            { useMock: options?.useMock },
          );
        } catch (err) {
          this.logger.warn(
            { err, candidateCount: candidateRecords.length },
            'Could not live-verify candidate stuck orders against Shopee API; proceeding with cached watchlist state',
          );
        }

        for (const record of candidateRecords) {
          const liveOrder = liveOrders.get(record.orderSn);
          const liveStatus = liveOrder?.order_status?.trim().toUpperCase();

          if (liveStatus && liveStatus !== 'PROCESSED') {
            delete watchlist[record.orderSn];
            watchlistModified = true;
            removedNonStuckCount++;
            this.logger.info(
              { orderSn: record.orderSn, liveStatus },
              'Auto-removed order from PROCESSED watchlist after live Shopee status verification',
            );
            continue;
          }

          if (liveOrder) {
            record.carrier =
              liveOrder.shipping_carrier?.trim() ||
              liveOrder.package_list?.[0]?.shipping_carrier?.trim() ||
              record.carrier;
            if (typeof liveOrder.total_amount === 'number') {
              record.totalAmount = liveOrder.total_amount;
            }
            const summary = summarizeOrderItems(liveOrder);
            if (summary) {
              record.itemSummary = summary;
            }
            const extracted = extractDigestItems(liveOrder);
            if (extracted.length > 0) {
              record.items = extracted;
            }
            watchlistModified = true;
          }

          const waitedHours = Math.max(
            1,
            Math.floor((nowMs - record.processedAt) / (60 * 60 * 1000)),
          );

          confirmedStuckEntries.push({
            orderSn: record.orderSn,
            processedAt: record.processedAt,
            waitedHours,
            nextRemindNumber: record.remindCount + 1,
            totalAmount: record.totalAmount,
            carrier: record.carrier,
            trackingNumber: record.trackingNumber,
            statusLabel: record.statusLabel || 'Đang chuẩn bị',
            items: record.items,
            itemSummary: record.itemSummary,
          });
        }
      }

      if (watchlistModified) {
        await this.storage.set(
          PROCESSED_WATCHLIST_KEY,
          watchlist,
          WATCHLIST_TTL_SECONDS,
        );
      }

      // Merge Shopee unfinished orders (live Pancake unfinished orders + confirmed watchlist)
      const pendingShopeeMap = new Map<string, ShopeePendingDigestEntry>();
      for (const s of confirmedStuckEntries) {
        pendingShopeeMap.set(s.orderSn, {
          orderSn: s.orderSn,
          eventAt: s.processedAt,
          totalAmount: s.totalAmount ?? 0,
          carrier: s.carrier || 'Chưa cập nhật',
          statusLabel: s.statusLabel || 'Đang chuẩn bị',
          items: s.items,
          itemSummary: s.itemSummary,
        });
      }
      for (const p of pancakeResult.pendingOrders) {
        pendingShopeeMap.set(p.orderSn, p);
      }
      const pendingShopeeOrders = Array.from(pendingShopeeMap.values()).sort(
        (a, b) => b.eventAt - a.eventAt,
      );

      const digestMessage = formatCombinedDigestMessage({
        deliveredOrders: deliveredBatch,
        pendingShopeeOrders,
        wooCompletedOrders,
        wooIncompleteOrders,
        deliveredWindowDays: this.deliveredWindowDays,
        rangeLabel: reportWindow.rangeLabel,
        includeEmptySections: true,
        nowMs,
      });

      if (!digestMessage) {
        if (slotId) {
          await this.storage.set(
            `${DIGEST_SLOT_KEY_PREFIX}${slotId}`,
            { slotId, checkedAt: new Date(nowMs).toISOString(), empty: true },
            DIGEST_SLOT_TTL_SECONDS,
          );
        }

        return {
          status: 'empty',
          slotId,
          rangeLabel: reportWindow.rangeLabel,
          deliveredCount: 0,
          pendingShopeeCount: 0,
          stuckCount: 0,
          wooCompletedCount: 0,
          wooIncompleteCount: 0,
          wooProcessingCount: 0,
          removedNonStuckCount,
          pancakeSync,
          wooSync,
        };
      }

      const alertedStuckSns = confirmedStuckEntries.map((s) => s.orderSn);
      let resolveDelivery: ((outcome: { ok: boolean; error?: string }) => void) | null = null;
      const deliveryPromise = options?.waitForDelivery
        ? new Promise<{ ok: boolean; error?: string }>((resolve) => {
            resolveDelivery = resolve;
          })
        : null;
      let deliverySettled = false;
      const settleDelivery = (outcome: { ok: boolean; error?: string }) => {
        if (!deliverySettled) {
          deliverySettled = true;
          resolveDelivery?.(outcome);
        }
      };

      const jobId = this.queue.enqueue(digestMessage, undefined, {
        dryRun: options?.dryRun,
        meta: {
          type: 'weekly_digest',
          slotId: slotId ?? 'manual',
          rangeLabel: reportWindow.rangeLabel,
          deliveredCount: deliveredBatch.length,
          pendingShopeeCount: pendingShopeeOrders.length,
          wooCompletedCount: wooCompletedOrders.length,
          wooIncompleteCount: wooIncompleteOrders.length,
        },
        onSuccess: async () => {
          settleDelivery({ ok: true });
          const latestDelivered =
            (await this.storage.get<DeliveredDigestEntry[]>(
              DELIVERED_BATCH_KEY,
            )) ?? [];
          const retainedDelivered = latestDelivered.filter(
            (item) => nowMs - item.deliveredAt <= this.deliveredWindowMs,
          );
          if (retainedDelivered.length !== latestDelivered.length) {
            await this.storage.set(
              DELIVERED_BATCH_KEY,
              retainedDelivered,
              DELIVERED_BATCH_TTL_SECONDS,
            );
          }

          if (alertedStuckSns.length > 0) {
            const latestWatchlist =
              (await this.storage.get<ProcessedWatchMap>(
                PROCESSED_WATCHLIST_KEY,
              )) ?? {};
            for (const sn of alertedStuckSns) {
              const item = latestWatchlist[sn];
              if (!item) {
                continue;
              }
              item.remindCount += 1;
              item.lastRemindedAt = nowMs;
              if (item.remindCount >= this.stuckMaxReminders) {
                delete latestWatchlist[sn];
              }
            }
            await this.storage.set(
              PROCESSED_WATCHLIST_KEY,
              latestWatchlist,
              WATCHLIST_TTL_SECONDS,
            );
          }

          if (slotId) {
            await this.storage.set(
              `${DIGEST_SLOT_KEY_PREFIX}${slotId}`,
              {
                slotId,
                sentAt: new Date().toISOString(),
                rangeLabel: reportWindow.rangeLabel,
                deliveredCount: deliveredBatch.length,
                pendingShopeeCount: pendingShopeeOrders.length,
                wooCompletedCount: wooCompletedOrders.length,
                wooIncompleteCount: wooIncompleteOrders.length,
              },
              DIGEST_SLOT_TTL_SECONDS,
            );
          }
        },
        onError: (err) => {
          settleDelivery({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        },
        onFinally: async () => {
          settleDelivery({
            ok: false,
            error: 'Gửi tin nhắn Zalo không thành công (hàng đợi đã dừng hoặc bị hủy).',
          });
          await this.storage.del(DIGEST_RUN_LOCK_KEY);
        },
      });

      lockOwnedByQueue = true;

      if (deliveryPromise) {
        const outcome = await deliveryPromise;
        return {
          status: outcome.ok ? 'sent' : 'failed',
          jobId,
          slotId,
          rangeLabel: reportWindow.rangeLabel,
          deliveryError: outcome.error,
          deliveredCount: deliveredBatch.length,
          pendingShopeeCount: pendingShopeeOrders.length,
          stuckCount: pendingShopeeOrders.length,
          wooCompletedCount: wooCompletedOrders.length,
          wooIncompleteCount: wooIncompleteOrders.length,
          wooProcessingCount: wooIncompleteOrders.length,
          removedNonStuckCount,
          pancakeSync,
          wooSync,
        };
      }

      return {
        status: 'enqueued',
        jobId,
        slotId,
        rangeLabel: reportWindow.rangeLabel,
        deliveredCount: deliveredBatch.length,
        pendingShopeeCount: pendingShopeeOrders.length,
        stuckCount: pendingShopeeOrders.length,
        wooCompletedCount: wooCompletedOrders.length,
        wooIncompleteCount: wooIncompleteOrders.length,
        wooProcessingCount: wooIncompleteOrders.length,
        removedNonStuckCount,
        pancakeSync,
        wooSync,
      };
    } finally {
      if (!lockOwnedByQueue) {
        await this.storage.del(DIGEST_RUN_LOCK_KEY).catch(() => {});
      }
    }
  }

  private async fetchWeeklyWooOrders(
    nowMs: number,
    startMs: number,
  ): Promise<{
    completedOrders: WooOrderSummary[];
    incompleteOrders: WooOrderSummary[];
    sync: { configured: boolean; fetchedCount: number; error?: string };
  }> {
    if (!this.woo?.isApiConfigured()) {
      return {
        completedOrders: [],
        incompleteOrders: [],
        sync: { configured: false, fetchedCount: 0 },
      };
    }

    const afterIso = new Date(startMs).toISOString();

    try {
      const fetched = await this.woo.listOrders({
        statuses: ['completed', 'on-hold', 'processing', 'pending'],
        perPage: 50,
        after: afterIso,
      });

      const inWindow = fetched.filter((order) => {
        const rawDate = order.dateCreatedGmt ?? order.dateCreated;
        if (!rawDate) {
          return true;
        }
        const hasTz = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(rawDate);
        const parsed = Date.parse(hasTz ? rawDate : `${rawDate}Z`);
        return !Number.isFinite(parsed) || (parsed >= startMs && parsed <= nowMs);
      });

      const completedOrders = inWindow.filter(
        (o) => o.status.toLowerCase() === 'completed',
      );
      const incompleteOrders = inWindow.filter((o) => {
        const st = o.status.toLowerCase();
        return st === 'on-hold' || st === 'processing' || st === 'pending';
      });

      return {
        completedOrders,
        incompleteOrders,
        sync: { configured: true, fetchedCount: inWindow.length },
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        { err },
        'Failed to fetch weekly WordPress orders during digest',
      );
      return {
        completedOrders: [],
        incompleteOrders: [],
        sync: { configured: true, fetchedCount: 0, error: message },
      };
    }
  }

  private async syncFromPancakeApi(
    nowMs: number,
    startMs: number,
  ): Promise<{
    completedOrders: DeliveredDigestEntry[];
    pendingOrders: ShopeePendingDigestEntry[];
    sync: { configured: boolean; fetchedCount: number; error?: string };
  }> {
    if (!this.pancake?.isConfigured()) {
      return {
        completedOrders: [],
        pendingOrders: [],
        sync: { configured: false, fetchedCount: 0 },
      };
    }

    try {
      const orders = await this.pancake.fetchRecentOrders({
        lookbackDays: Math.max(14, this.deliveredWindowDays + 2),
        nowMs,
      });

      const completedOrders: DeliveredDigestEntry[] = [];
      const pendingOrders: ShopeePendingDigestEntry[] = [];

      for (const order of orders) {
        if (this.isPostProcessedStatus(order.orderStatus)) {
          await this.untrackProcessedOrder(order.orderSn);
        }

        if (order.orderStatus === 'PROCESSED') {
          await this.trackProcessedOrder({
            orderSn: order.orderSn,
            processedAtMs: order.eventTimeMs,
            orderDetail: order.orderDetail,
            trackingNumber: order.trackingNumber,
          });
        }

        const carrier =
          order.orderDetail.shipping_carrier?.trim() ||
          order.orderDetail.package_list?.[0]?.shipping_carrier?.trim() ||
          'Chưa cập nhật';
        const totalAmount =
          typeof order.orderDetail.total_amount === 'number'
            ? order.orderDetail.total_amount
            : 0;
        const items = extractDigestItems(order.orderDetail);
        const itemSummary = summarizeOrderItems(order.orderDetail) || undefined;

        if (
          this.isDeliveredTrigger(order.orderStatus) &&
          order.eventTimeMs >= startMs &&
          order.eventTimeMs <= nowMs
        ) {
          await this.recordDeliveredOrder({
            orderSn: order.orderSn,
            deliveredAtMs: order.eventTimeMs,
            orderDetail: order.orderDetail,
          });
          completedOrders.push({
            orderSn: order.orderSn,
            deliveredAt: order.eventTimeMs,
            totalAmount,
            carrier,
            statusLabel: formatShopeeStatusVi(order.orderStatus, order.rawStatus),
            items: items.length > 0 ? items : undefined,
            itemSummary,
          });
        } else if (!TERMINAL_SHOPEE_STATUSES.has(order.orderStatus)) {
          pendingOrders.push({
            orderSn: order.orderSn,
            eventAt: order.eventTimeMs,
            totalAmount,
            carrier,
            statusLabel: formatShopeeStatusVi(order.orderStatus, order.rawStatus),
            items: items.length > 0 ? items : undefined,
            itemSummary,
          });
        }
      }

      return {
        completedOrders,
        pendingOrders,
        sync: { configured: true, fetchedCount: orders.length },
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        { err },
        'Failed to sync recent orders from Pancake POS Open API; continuing with cached storage data',
      );
      return {
        completedOrders: [],
        pendingOrders: [],
        sync: { configured: true, fetchedCount: 0, error: message },
      };
    }
  }
}
