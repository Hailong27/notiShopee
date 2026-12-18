import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import type { QueueService } from '../services/queue.service.js';
import type { StorageService } from '../services/storage.service.js';
import {
  normalizeWooOrder,
  type WooCommerceService,
  type WooOrderPayload,
} from '../services/woocommerce.service.js';
import { formatWooOrderMessage } from '../utils/format-woo-order.js';

const NOTIFIED_TTL_SECONDS = 7 * 24 * 60 * 60; // 7 days
const LOCK_TTL_SECONDS = 120; // 120 seconds

const wooOrderMinSchema = z
  .object({
    id: z.coerce.number().int().positive(),
  })
  .passthrough();

export interface WooCommerceRouteOptions {
  storage: StorageService;
  woo: WooCommerceService;
  queue: QueueService;
  nodeEnv: 'development' | 'production' | 'test';
}

export function getWooNotifiedKey(orderId: number | string): string {
  return `woo:notified:${orderId}`;
}

export function getWooLockKey(orderId: number | string): string {
  return `woo:lock:${orderId}`;
}

export const woocommerceRoute: FastifyPluginAsync<WooCommerceRouteOptions> =
  async (app, options) => {
    const { storage, woo, queue, nodeEnv } = options;

    // Preserve exact rawBody for WooCommerce X-WC-Webhook-Signature verification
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

    // Handle WooCommerce webhook setup ping (application/x-www-form-urlencoded: webhook_id=123)
    app.addContentTypeParser(
      'application/x-www-form-urlencoded',
      { parseAs: 'string' },
      (request, body, done) => {
        const raw = typeof body === 'string' ? body : body.toString('utf8');
        request.rawBody = raw;
        const params = Object.fromEntries(new URLSearchParams(raw).entries());
        done(null, params);
      },
    );

    // Respond 200 to GET/HEAD probes (some WooCommerce versions / WordPress validators check URL reachability)
    app.get('/webhooks/woocommerce', async (_request, reply) => {
      return reply.code(200).send({
        status: 'ok',
        endpoint: '/webhooks/woocommerce',
      });
    });

    app.post('/webhooks/woocommerce', async (request, reply) => {
      const bodyObj =
        request.body && typeof request.body === 'object'
          ? (request.body as Record<string, unknown>)
          : {};

      // WooCommerce sends `webhook_id=<id>` (without order `id`) when saving/testing a webhook
      if ('webhook_id' in bodyObj && !('id' in bodyObj)) {
        request.log.info(
          { webhookId: bodyObj.webhook_id },
          'Received WooCommerce webhook verification ping',
        );
        return reply.code(200).send({
          status: 'pong',
          webhookId: bodyObj.webhook_id,
        });
      }

      const rawBody = request.rawBody ?? '';
      const signatureHeader =
        typeof request.headers['x-wc-webhook-signature'] === 'string'
          ? request.headers['x-wc-webhook-signature']
          : undefined;

      if (woo.hasWebhookSecret()) {
        const isValid = woo.verifyWebhookSignature(rawBody, signatureHeader);
        if (!isValid) {
          request.log.warn(
            { hasSignature: Boolean(signatureHeader) },
            'Rejected WooCommerce webhook with invalid X-WC-Webhook-Signature',
          );
          return reply.code(401).send({
            statusCode: 401,
            error: 'Unauthorized',
            message: 'Invalid WooCommerce webhook signature',
          });
        }
      }

      const parsed = wooOrderMinSchema.safeParse(request.body);
      if (!parsed.success) {
        request.log.info('Ignored WooCommerce webhook without valid order id');
        return reply.code(200).send({
          status: 'ignored',
          reason: 'invalid_order_payload',
        });
      }

      const orderPayload = parsed.data as unknown as WooOrderPayload;
      const orderId = orderPayload.id;
      const notifiedKey = getWooNotifiedKey(orderId);
      const lockKey = getWooLockKey(orderId);

      const alreadyNotified = await storage.get<unknown>(notifiedKey);
      if (alreadyNotified !== null) {
        request.log.info(
          { orderId },
          'Duplicate WooCommerce order webhook ignored (already notified)',
        );
        return reply.code(200).send({
          status: 'duplicate',
          reason: 'already_notified',
          orderId,
        });
      }

      const lockAcquired = await storage.setIfNotExists(
        lockKey,
        { orderId, lockedAt: new Date().toISOString() },
        LOCK_TTL_SECONDS,
      );

      if (!lockAcquired) {
        request.log.info(
          { orderId },
          'Duplicate WooCommerce order webhook ignored (lock active)',
        );
        return reply.code(200).send({
          status: 'duplicate',
          reason: 'lock_active',
          orderId,
        });
      }

      const dryRun =
        nodeEnv !== 'production' &&
        String(request.headers['x-zalo-dry-run'] ?? '').toLowerCase() === 'true';

      const normalized = normalizeWooOrder(orderPayload, woo.siteUrl);

      let jobId: string;
      try {
        jobId = queue.enqueueTask(
          async () => {
            const notifiedNow = await storage.get<unknown>(notifiedKey);
            if (notifiedNow !== null) {
              return null;
            }
            return formatWooOrderMessage(normalized);
          },
          {
            dryRun,
            meta: {
              source: 'woocommerce',
              orderId,
              orderNumber: normalized.number,
              orderStatus: normalized.status,
              dryRun,
            },
            onSuccess: async () => {
              await storage.set(
                notifiedKey,
                {
                  orderId,
                  orderNumber: normalized.number,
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
        source: 'woocommerce',
        orderId,
        orderNumber: normalized.number,
        jobId,
      });
    });
  };
