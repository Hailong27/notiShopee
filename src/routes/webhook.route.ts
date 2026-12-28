import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import type { OrderMonitorService } from '../services/order-monitor.service.js';
import type {
  QueuePreparedPayload,
  QueueService,
} from '../services/queue.service.js';
import type { ShopeeService } from '../services/shopee.service.js';
import type { StorageService } from '../services/storage.service.js';
import { isTransientZaloError } from '../services/zalo.service.js';
import {
  formatCancelledOrderMessage,
  formatDeliveredOrderMessage,
  formatOrderMessage,
  formatProcessedWaybillMessage,
} from '../utils/format-order.js';

declare module 'fastify' {
  interface FastifyRequest {
    rawBody?: string;
  }
}

const SHOPEE_ORDER_STATUS_PUSH_CODE = 3;
const NOTIFIED_TTL_SECONDS = 7 * 24 * 60 * 60; // 7 days
const LOCK_TTL_SECONDS = 120; // 120 seconds

const shopeeWebhookPayloadSchema = z.object({
  code: z.number().int(),
  shop_id: z.union([z.number(), z.string()]).optional(),
  timestamp: z.number().optional(),
  data: z
    .object({
      ordersn: z.string().optional(),
      order_sn: z.string().optional(),
      package_number: z.string().optional(),
      status: z.string().optional(),
      completed_scenario: z.string().optional(),
      update_time: z.number().optional(),
    })
    .passthrough()
    .optional(),
});

export interface WebhookRouteOptions {
  storage: StorageService;
  shopee: ShopeeService;
  queue: QueueService;
  orderMonitor: OrderMonitorService;
  nodeEnv: 'development' | 'production' | 'test';
  notifyStatuses: string[];
  enableWaybillPdf: boolean;
  orderLinkTemplate: string;
  skipSignatureVerify: boolean;
}

export function getNotifiedKey(orderSn: string, orderStatus: string): string {
  return `shopee:notified:${orderSn}:${orderStatus}`;
}

export function getLockKey(orderSn: string, orderStatus: string): string {
  return `shopee:lock:${orderSn}:${orderStatus}`;
}

export const webhookRoute: FastifyPluginAsync<WebhookRouteOptions> = async (
  app,
  options,
) => {
  const {
    storage,
    shopee,
    queue,
    orderMonitor,
    nodeEnv,
    notifyStatuses,
    enableWaybillPdf,
    orderLinkTemplate,
    skipSignatureVerify,
  } = options;

  const allowedStatuses = new Set([
    ...notifyStatuses.map((status) => status.trim().toUpperCase()),
    'CANCELLED',
    'TO_CONFIRM_RECEIVE',
  ]);

  // Scoped strictly to this encapsulated webhook plugin so rawBody matches exact bytes sent by Shopee
  app.addContentTypeParser(
    'application/json',
    { parseAs: 'string' },
    (request, body, done) => {
      const raw = typeof body === 'string' ? body : body.toString('utf8');
      request.rawBody = raw;

      if (!raw.trim()) {
        done(null, {});
        return;
      }

      try {
        const parsed = JSON.parse(raw) as unknown;
        done(null, parsed);
      } catch {
        const parseError = Object.assign(new Error('Invalid JSON payload'), {
          statusCode: 400,
        });
        done(parseError, undefined);
      }
    },
  );

  app.post('/webhooks/shopee', async (request, reply) => {
    const rawBody = request.rawBody ?? '';
    const signatureHeader =
      typeof request.headers.authorization === 'string'
        ? request.headers.authorization
        : undefined;

    if (skipSignatureVerify) {
      request.log.warn(
        'SHOPEE_SKIP_SIGNATURE_VERIFY is enabled; bypassing HMAC-SHA256 verification',
      );
    } else {
      const isValid = shopee.verifyWebhookSignature(rawBody, signatureHeader);
      if (!isValid) {
        request.log.warn(
          { hasSignature: Boolean(signatureHeader) },
          'Rejected Shopee webhook with invalid HMAC-SHA256 signature',
        );
        return reply.code(401).send({
          statusCode: 401,
          error: 'Unauthorized',
          message: 'Invalid Shopee webhook signature',
        });
      }
    }

    const parsed = shopeeWebhookPayloadSchema.safeParse(request.body);
    if (!parsed.success) {
      request.log.warn(
        { issues: parsed.error.issues },
        'Received Shopee webhook with unexpected payload structure',
      );
      return reply.code(200).send({
        status: 'ignored',
        reason: 'invalid_payload',
      });
    }

    const payload = parsed.data;
    if (payload.code !== SHOPEE_ORDER_STATUS_PUSH_CODE) {
      request.log.info(
        { code: payload.code },
        'Ignored Shopee webhook with non-order-status push code',
      );
      return reply.code(200).send({
        status: 'ignored',
        reason: 'unsupported_code',
        code: payload.code,
      });
    }

    const orderSn = (
      payload.data?.ordersn ??
      payload.data?.order_sn ??
      ''
    ).trim();
    const orderStatus = (payload.data?.status ?? '').trim().toUpperCase();
    const webhookPackageNumber =
      payload.data?.package_number?.trim() || undefined;
    const eventTimeMs =
      typeof payload.data?.update_time === 'number' &&
      payload.data.update_time > 0
        ? payload.data.update_time * 1000
        : Date.now();

    if (!orderSn) {
      request.log.warn('Ignored Shopee order_status_push without order_sn');
      return reply.code(200).send({
        status: 'ignored',
        reason: 'missing_order_sn',
      });
    }

    const useMock =
      nodeEnv !== 'production' &&
      String(request.headers['x-shopee-mock'] ?? '').toLowerCase() === 'true';
    const dryRun =
      nodeEnv !== 'production' &&
      String(request.headers['x-zalo-dry-run'] ?? '').toLowerCase() === 'true';

    // 1. Any transition past PROCESSED immediately removes the order from the stuck-order watchlist
    if (orderMonitor.isPostProcessedStatus(orderStatus)) {
      await orderMonitor.untrackProcessedOrder(orderSn).catch((err) => {
        request.log.warn(
          { err, orderSn, orderStatus },
          'Failed to untrack order from PROCESSED watchlist',
        );
      });
    }

    // 2. Delivered orders (e.g. TO_CONFIRM_RECEIVE) are batched asynchronously for the 9h/17h digest
    const isDeliveredEvent = orderMonitor.isDeliveredTrigger(orderStatus);
    if (isDeliveredEvent) {
      void (async () => {
        try {
          const detail = await shopee
            .getOrderDetail(orderSn, { useMock })
            .catch(() => undefined);
          await orderMonitor.recordDeliveredOrder({
            orderSn,
            deliveredAtMs: eventTimeMs,
            orderDetail: detail,
          });
        } catch (err) {
          request.log.error(
            { err, orderSn },
            'Failed to record delivered Shopee order for periodic digest',
          );
        }
      })();
    }

    // 3. If PROCESSED is not in immediate notifyStatuses, still track it in background for 24h stuck reminders
    if (orderStatus === 'PROCESSED' && !allowedStatuses.has('PROCESSED')) {
      void orderMonitor
        .trackProcessedOrder({ orderSn, processedAtMs: eventTimeMs })
        .catch((err) => {
          request.log.warn(
            { err, orderSn },
            'Failed to track PROCESSED order in watchlist',
          );
        });
    }

    if (!allowedStatuses.has(orderStatus)) {
      if (isDeliveredEvent) {
        return reply.code(200).send({
          status: 'queued_for_digest',
          orderSn,
          orderStatus,
        });
      }

      request.log.info(
        { orderSn, orderStatus },
        'Ignored Shopee order webhook with non-matching immediate status',
      );
      return reply.code(200).send({
        status: 'ignored',
        reason: 'status_filtered',
        orderSn,
        orderStatus,
      });
    }

    const notifiedKey = getNotifiedKey(orderSn, orderStatus);
    const lockKey = getLockKey(orderSn, orderStatus);

    const alreadyNotified = await storage.get<unknown>(notifiedKey);
    if (alreadyNotified !== null) {
      request.log.info(
        { orderSn, orderStatus },
        'Duplicate Shopee order webhook ignored (already notified for this status)',
      );
      return reply.code(200).send({
        status: 'duplicate',
        reason: 'already_notified',
        orderSn,
        orderStatus,
      });
    }

    const lockAcquired = await storage.setIfNotExists(
      lockKey,
      { orderSn, orderStatus, lockedAt: new Date().toISOString() },
      LOCK_TTL_SECONDS,
    );

    if (!lockAcquired) {
      request.log.info(
        { orderSn, orderStatus },
        'Duplicate Shopee order webhook ignored (lock active for this status)',
      );
      return reply.code(200).send({
        status: 'duplicate',
        reason: 'lock_active',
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
            request.log.info(
              { orderSn, orderStatus },
              'Skipping order inside queue because already notified for this status',
            );
            return null;
          }

          const orderDetail = await shopee.getOrderDetail(orderSn, { useMock });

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

          // Stage 2 (PROCESSED): Track in 24h stuck watchlist + attach official Shopee Air Waybill PDF
          if (orderStatus === 'PROCESSED') {
            if (!enableWaybillPdf) {
              await orderMonitor.trackProcessedOrder({
                orderSn,
                processedAtMs: eventTimeMs,
                orderDetail,
              });
              return formatOrderMessage(orderDetail, orderLinkTemplate);
            }

            try {
              const waybill = await shopee.downloadWaybillPdf(orderSn, {
                packageNumber: webhookPackageNumber,
                orderDetail,
                useMock,
              });

              await orderMonitor.trackProcessedOrder({
                orderSn,
                processedAtMs: eventTimeMs,
                orderDetail,
                trackingNumber: waybill.trackingNumber,
              });

              const message = formatProcessedWaybillMessage(orderDetail, {
                orderLinkTemplate,
                trackingNumber: waybill.trackingNumber,
                shippingDocumentType: waybill.shippingDocumentType,
                hasPdfAttachment: true,
              });

              request.log.info(
                {
                  orderSn,
                  trackingNumber: waybill.trackingNumber ?? null,
                  docType: waybill.shippingDocumentType,
                  pdfBytes: waybill.pdfBuffer.byteLength,
                  useMock,
                },
                'Prepared PROCESSED order notification with Air Waybill PDF attachment',
              );

              return {
                message,
                attachments: [
                  {
                    data: waybill.pdfBuffer,
                    filename: waybill.filename,
                  },
                ],
              };
            } catch (waybillErr) {
              if (isTransientZaloError(waybillErr)) {
                throw waybillErr;
              }

              await orderMonitor.trackProcessedOrder({
                orderSn,
                processedAtMs: eventTimeMs,
                orderDetail,
              });

              const reason =
                waybillErr instanceof Error
                  ? waybillErr.message
                  : String(waybillErr);
              request.log.error(
                { err: waybillErr, orderSn },
                'Failed to download Shopee Waybill PDF; sending fallback text notification with print link',
              );

              return formatProcessedWaybillMessage(orderDetail, {
                orderLinkTemplate,
                hasPdfAttachment: false,
                pdfErrorReason: reason,
              });
            }
          }

          // Stage 1 (READY_TO_SHIP or other immediate statuses): Standard text notification
          const message = formatOrderMessage(orderDetail, orderLinkTemplate);

          request.log.info(
            {
              orderSn,
              orderStatus,
              itemCount: orderDetail.item_list?.length ?? 0,
              useMock,
            },
            'Prepared formatted Shopee order notification message',
          );

          return message;
        },
        {
          dryRun,
          meta: { orderSn, orderStatus, useMock, dryRun },
          onSuccess: async () => {
            await storage.set(
              notifiedKey,
              {
                orderSn,
                orderStatus,
                notifiedAt: new Date().toISOString(),
              },
              NOTIFIED_TTL_SECONDS,
            );
            request.log.info(
              { orderSn, orderStatus, ttlSeconds: NOTIFIED_TTL_SECONDS },
              'Recorded notified Shopee order status in storage',
            );
          },
          onFinally: async () => {
            await storage.del(lockKey);
            request.log.debug(
              { orderSn, orderStatus },
              'Released Shopee order processing lock',
            );
          },
        },
      );
    } catch (err) {
      await storage.del(lockKey).catch(() => {});
      throw err;
    }

    return reply.code(200).send({
      status: 'accepted',
      orderSn,
      orderStatus,
      jobId,
    });
  });
};
