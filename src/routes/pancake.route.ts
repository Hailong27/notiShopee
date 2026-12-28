import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyPluginAsync } from 'fastify';
import type { OrderMonitorService } from '../services/order-monitor.service.js';
import type {
  QueuePreparedPayload,
  QueueService,
} from '../services/queue.service.js';
import type { StorageService } from '../services/storage.service.js';
import {
  formatCancelledOrderMessage,
  formatDeliveredOrderMessage,
  formatOrderMessage,
  formatProcessedWaybillMessage,
} from '../utils/format-order.js';
import { parsePancakeWebhookOrder } from '../utils/pancake-mapper.js';
import { getLockKey, getNotifiedKey } from './webhook.route.js';

const NOTIFIED_TTL_SECONDS = 7 * 24 * 60 * 60; // 7 days
const LOCK_TTL_SECONDS = 120; // 120 seconds
const LABEL_DOWNLOAD_TIMEOUT_MS = 12_000;

export interface PancakeRouteOptions {
  storage: StorageService;
  queue: QueueService;
  orderMonitor: OrderMonitorService;
  nodeEnv: 'development' | 'production' | 'test';
  webhookSecret?: string;
  shopeeOnly: boolean;
  notifyStatuses: string[];
  enableWaybillPdf: boolean;
  orderLinkTemplate: string;
}

function verifySecret(provided: string, expected: string): boolean {
  const a = createHash('sha256').update(provided, 'utf8').digest();
  const b = createHash('sha256').update(expected, 'utf8').digest();
  return timingSafeEqual(a, b);
}

function extractProvidedSecret(request: {
  headers: Record<string, string | string[] | undefined>;
  query: unknown;
}): string {
  const headerCandidates = [
    request.headers['x-api-key'],
    request.headers['x-pancake-secret'],
    request.headers.authorization,
  ];

  for (const candidate of headerCandidates) {
    if (typeof candidate === 'string' && candidate.trim()) {
      const cleaned = candidate.trim().replace(/^Bearer\s+/i, '');
      if (cleaned) {
        return cleaned;
      }
    }
  }

  if (request.query && typeof request.query === 'object') {
    const secretParam = (request.query as Record<string, unknown>).secret;
    if (typeof secretParam === 'string' && secretParam.trim()) {
      return secretParam.trim();
    }
  }

  return '';
}

async function tryFetchPdfFromUrl(url: string): Promise<Buffer | null> {
  try {
    const response = await fetch(url, {
      method: 'GET',
      headers: { accept: 'application/pdf' },
      signal: AbortSignal.timeout(LABEL_DOWNLOAD_TIMEOUT_MS),
    });

    if (!response.ok) {
      return null;
    }

    const buffer = Buffer.from(await response.arrayBuffer());
    if (
      buffer.byteLength >= 5 &&
      buffer.subarray(0, 5).toString('ascii') === '%PDF-'
    ) {
      return buffer;
    }

    return null;
  } catch {
    return null;
  }
}

export const pancakeRoute: FastifyPluginAsync<PancakeRouteOptions> = async (
  app,
  options,
) => {
  const {
    storage,
    queue,
    orderMonitor,
    nodeEnv,
    webhookSecret,
    shopeeOnly,
    notifyStatuses,
    enableWaybillPdf,
    orderLinkTemplate,
  } = options;

  const allowedStatuses = new Set([
    ...notifyStatuses.map((status) => status.trim().toUpperCase()),
    'CANCELLED',
    'TO_CONFIRM_RECEIVE',
  ]);

  app.post('/webhooks/pancake', async (request, reply) => {
    if (webhookSecret) {
      const provided = extractProvidedSecret(request);
      if (!provided || !verifySecret(provided, webhookSecret)) {
        request.log.warn(
          { hasSecret: Boolean(provided) },
          'Rejected Pancake POS webhook with invalid or missing secret',
        );
        return reply.code(401).send({
          statusCode: 401,
          error: 'Unauthorized',
          message: 'Invalid or missing Pancake POS webhook secret',
        });
      }
    }

    const normalized = parsePancakeWebhookOrder(request.body);
    if (!normalized) {
      request.log.info('Ignored Pancake POS webhook without valid order payload');
      return reply.code(200).send({
        status: 'ignored',
        reason: 'invalid_order_payload',
      });
    }

    const {
      orderSn,
      orderStatus,
      rawStatus,
      isShopeeOrder,
      eventTimeMs,
      trackingNumber,
      shippingLabelUrl,
      orderDetail,
    } = normalized;

    if (shopeeOnly && !isShopeeOrder) {
      request.log.info(
        { orderSn },
        'Ignored non-Shopee Pancake POS order (PANCAKE_SHOPEE_ONLY=true)',
      );
      return reply.code(200).send({
        status: 'ignored',
        reason: 'non_shopee_order',
        orderSn,
      });
    }

    const dryRun =
      nodeEnv !== 'production' &&
      String(request.headers['x-zalo-dry-run'] ?? '').toLowerCase() === 'true';

    // 1. Any transition past PROCESSED removes the order from 24h stuck watchlist
    if (orderMonitor.isPostProcessedStatus(orderStatus)) {
      await orderMonitor.untrackProcessedOrder(orderSn).catch((err) => {
        request.log.warn(
          { err, orderSn, orderStatus },
          'Failed to untrack Pancake order from PROCESSED watchlist',
        );
      });
    }

    // 2. Delivered orders (status 11 -> TO_CONFIRM_RECEIVE) are batched for 9h/17h digest
    const isDeliveredEvent = orderMonitor.isDeliveredTrigger(orderStatus);
    if (isDeliveredEvent) {
      await orderMonitor
        .recordDeliveredOrder({
          orderSn,
          deliveredAtMs: eventTimeMs,
          orderDetail,
        })
        .catch((err) => {
          request.log.error(
            { err, orderSn },
            'Failed to record delivered Pancake order for digest',
          );
        });
    }

    // 3. Track PROCESSED orders in 24h stuck-order watchlist
    if (orderStatus === 'PROCESSED') {
      await orderMonitor
        .trackProcessedOrder({
          orderSn,
          processedAtMs: eventTimeMs,
          orderDetail,
          trackingNumber,
        })
        .catch((err) => {
          request.log.warn(
            { err, orderSn },
            'Failed to track PROCESSED Pancake order in watchlist',
          );
        });
    }

    if (!allowedStatuses.has(orderStatus)) {
      if (isDeliveredEvent) {
        return reply.code(200).send({
          status: 'queued_for_digest',
          source: 'pancake',
          orderSn,
          orderStatus,
          rawStatus,
        });
      }

      request.log.info(
        { orderSn, orderStatus, rawStatus },
        'Ignored Pancake POS order with non-matching immediate status',
      );
      return reply.code(200).send({
        status: 'ignored',
        reason: 'status_filtered',
        source: 'pancake',
        orderSn,
        orderStatus,
        rawStatus,
      });
    }

    const notifiedKey = getNotifiedKey(orderSn, orderStatus);
    const lockKey = getLockKey(orderSn, orderStatus);

    const alreadyNotified = await storage.get<unknown>(notifiedKey);
    if (alreadyNotified !== null) {
      request.log.info(
        { orderSn, orderStatus },
        'Duplicate Pancake POS webhook ignored (already notified)',
      );
      return reply.code(200).send({
        status: 'duplicate',
        reason: 'already_notified',
        source: 'pancake',
        orderSn,
        orderStatus,
      });
    }

    const lockAcquired = await storage.setIfNotExists(
      lockKey,
      { orderSn, orderStatus, source: 'pancake', lockedAt: new Date().toISOString() },
      LOCK_TTL_SECONDS,
    );

    if (!lockAcquired) {
      request.log.info(
        { orderSn, orderStatus },
        'Duplicate Pancake POS webhook ignored (lock active)',
      );
      return reply.code(200).send({
        status: 'duplicate',
        reason: 'lock_active',
        source: 'pancake',
        orderSn,
        orderStatus,
      });
    }

    let jobId: string;
    try {
      jobId = queue.enqueueTask(
        async (): Promise<QueuePreparedPayload | string | null> => {
          const notifiedNow = await storage.get<unknown>(notifiedKey);
          if (notifiedNow !== null) {
            return null;
          }

          if (orderStatus === 'CANCELLED') {
            return formatCancelledOrderMessage(orderDetail, orderLinkTemplate, {
              cancelTimeMs: eventTimeMs,
            });
          }

          if (orderStatus === 'TO_CONFIRM_RECEIVE') {
            return formatDeliveredOrderMessage(orderDetail, orderLinkTemplate, {
              deliveredTimeMs: eventTimeMs,
            });
          }

          if (orderStatus === 'PROCESSED') {
            if (enableWaybillPdf && shippingLabelUrl) {
              const pdfBuffer = await tryFetchPdfFromUrl(shippingLabelUrl);
              if (pdfBuffer) {
                const safeSn = orderSn.replace(/[^a-zA-Z0-9_-]/g, '') || 'order';
                const message = formatProcessedWaybillMessage(orderDetail, {
                  orderLinkTemplate,
                  trackingNumber,
                  hasPdfAttachment: true,
                });
                return {
                  message,
                  attachments: [
                    {
                      data: pdfBuffer,
                      filename: `Phieu_Giao_Hang_${safeSn}.pdf`,
                    },
                  ],
                };
              }
            }

            return formatProcessedWaybillMessage(orderDetail, {
              orderLinkTemplate,
              trackingNumber,
              hasPdfAttachment: false,
              pdfErrorReason: 'Đồng bộ qua Pancake POS — bấm link để in phiếu A6',
            });
          }

          return formatOrderMessage(orderDetail, orderLinkTemplate);
        },
        {
          dryRun,
          meta: { source: 'pancake', orderSn, orderStatus, rawStatus, dryRun },
          onSuccess: async () => {
            await storage.set(
              notifiedKey,
              {
                orderSn,
                orderStatus,
                source: 'pancake',
                notifiedAt: new Date().toISOString(),
              },
              NOTIFIED_TTL_SECONDS,
            );
          },
          onFinally: async () => {
            await storage.del(lockKey);
          },
        },
      );
    } catch (err) {
      await storage.del(lockKey).catch(() => {});
      throw err;
    }

    return reply.code(200).send({
      status: 'accepted',
      source: 'pancake',
      orderSn,
      orderStatus,
      jobId,
    });
  });
};
