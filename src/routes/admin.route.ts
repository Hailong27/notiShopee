import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import type { OrderMonitorService } from '../services/order-monitor.service.js';
import type { QueueService } from '../services/queue.service.js';
import type { ShopeeService } from '../services/shopee.service.js';
import type { StorageService } from '../services/storage.service.js';
import {
  WooCommerceApiError,
  type WooCommerceService,
} from '../services/woocommerce.service.js';
import {
  decodeZaloCredentials,
  ZaloPermanentError,
  ZaloSessionError,
  type ZaloService,
} from '../services/zalo.service.js';
import { formatVietnamTime } from '../utils/format-order.js';

export interface AdminRouteOptions {
  adminSecret?: string;
  zaloBotWebhookSecret?: string;
  storage: StorageService;
  zalo: ZaloService;
  shopee: ShopeeService;
  woo: WooCommerceService;
  queue: QueueService;
  orderMonitor: OrderMonitorService;
  nodeEnv: 'development' | 'production' | 'test';
  defaultZaloGroupConfigured: boolean;
  notifyStatuses: string[];
  skipSignatureVerify: boolean;
}

const zaloTestBodySchema = z
  .object({
    message: z.string().trim().min(1).optional(),
    groupId: z.string().trim().min(1).optional(),
  })
  .optional();

const zaloCredentialsBodySchema = z.object({
  credentialsB64: z.string().trim().min(1, 'credentialsB64 is required'),
});

const zaloBotChatIdBodySchema = z.object({
  chatId: z.string().trim().min(1, 'chatId is required'),
});

const shopeeTokensBodySchema = z.object({
  accessToken: z.string().trim().min(1, 'accessToken is required'),
  refreshToken: z.string().trim().min(1, 'refreshToken is required'),
  expireInSeconds: z.coerce.number().int().positive().default(14_400),
});

const runDigestBodySchema = z
  .object({
    force: z.boolean().optional(),
    useMock: z.boolean().optional(),
    dryRun: z.boolean().optional(),
    waitForDelivery: z.boolean().optional(),
  })
  .optional();

const wooStatusBodySchema = z
  .object({
    status: z
      .enum(['processing', 'on-hold', 'pending', 'completed', 'cancelled'])
      .default('processing'),
  })
  .optional();

function verifyAdminSecret(provided: string, expected: string): boolean {
  const providedDigest = createHash('sha256').update(provided, 'utf8').digest();
  const expectedDigest = createHash('sha256').update(expected, 'utf8').digest();
  return timingSafeEqual(providedDigest, expectedDigest);
}

export const adminRoute: FastifyPluginAsync<AdminRouteOptions> = async (
  app,
  options,
) => {
  const {
    adminSecret,
    zaloBotWebhookSecret,
    storage,
    zalo,
    shopee,
    woo,
    queue,
    orderMonitor,
    nodeEnv,
    defaultZaloGroupConfigured,
    notifyStatuses,
    skipSignatureVerify,
  } = options;

  app.addHook('onRequest', async (request, reply) => {
    if (!adminSecret) {
      request.log.warn(
        'Admin endpoint called while ADMIN_SECRET is not configured',
      );
      return reply.code(503).send({
        statusCode: 503,
        error: 'Service Unavailable',
        message: 'Admin API is disabled because ADMIN_SECRET is not configured',
      });
    }

    const headerValue = request.headers['x-admin-secret'];
    const providedSecret =
      typeof headerValue === 'string' ? headerValue.trim() : '';

    if (!providedSecret || !verifyAdminSecret(providedSecret, adminSecret)) {
      request.log.warn(
        { url: request.url, hasHeader: Boolean(providedSecret) },
        'Rejected unauthorized admin API request',
      );
      return reply.code(401).send({
        statusCode: 401,
        error: 'Unauthorized',
        message: 'Invalid or missing x-admin-secret header',
      });
    }
  });

  app.post('/admin/zalo/test', async (request, reply) => {
    const parsed = zaloTestBodySchema.parse(request.body);
    const testMessage =
      parsed?.message ??
      `✅ [NotiShopee] Tin nhắn kiểm tra kết nối Zalo (${formatVietnamTime()})`;

    try {
      const result = await zalo.sendGroupMessage(testMessage, parsed?.groupId);
      return reply.code(200).send({
        status: 'ok',
        message: 'Test message sent to Zalo group',
        msgId: result.message?.msgId ?? null,
      });
    } catch (err) {
      if (err instanceof ZaloSessionError) {
        return reply.code(503).send({
          statusCode: 503,
          error: 'Service Unavailable',
          message: err.message,
          zaloConnected: zalo.isConnected(),
        });
      }

      if (err instanceof ZaloPermanentError) {
        return reply.code(400).send({
          statusCode: 400,
          error: 'Bad Request',
          message: err.message,
        });
      }

      request.log.error({ err }, 'Admin Zalo test send failed');
      return reply.code(502).send({
        statusCode: 502,
        error: 'Bad Gateway',
        message:
          err instanceof Error
            ? err.message
            : 'Failed to send Zalo test message',
      });
    }
  });

  app.post('/admin/zalo/credentials', async (request, reply) => {
    const { credentialsB64 } = zaloCredentialsBodySchema.parse(request.body);

    try {
      decodeZaloCredentials(credentialsB64);
    } catch (err) {
      return reply.code(400).send({
        statusCode: 400,
        error: 'Bad Request',
        message:
          err instanceof Error ? err.message : 'Invalid credentialsB64 payload',
      });
    }

    const connected = await zalo.reloadCredentials(credentialsB64);
    if (!connected) {
      return reply.code(502).send({
        statusCode: 502,
        error: 'Bad Gateway',
        message: 'Failed to log in to Zalo with provided credentials',
        zaloConnected: false,
      });
    }

    return reply.code(200).send({
      status: 'ok',
      message: 'Zalo credentials reloaded and persisted successfully',
      zaloConnected: true,
    });
  });

  app.post('/admin/zalo/qr/start', async (_request, reply) => {
    const qr = zalo.startQrLoginSession();
    return reply.code(200).send({
      status: 'ok',
      zaloConnected: zalo.isConnected(),
      qr,
    });
  });

  app.get('/admin/zalo/qr/status', async (_request, reply) => {
    return reply.code(200).send({
      status: 'ok',
      zaloConnected: zalo.isConnected(),
      qr: zalo.getQrLoginStatus(),
    });
  });

  app.post('/admin/zalo/qr/cancel', async (_request, reply) => {
    zalo.cancelQrLoginSession();
    return reply.code(200).send({
      status: 'ok',
      zaloConnected: zalo.isConnected(),
      qr: zalo.getQrLoginStatus(),
    });
  });

  app.get('/admin/zalo/bot/chats', async (_request, reply) => {
    const chats = await zalo.getDiscoveredBotChats();
    return reply.code(200).send({
      status: 'ok',
      mode: zalo.getMode(),
      botInfo: zalo.getBotInfo(),
      activeChatId: zalo.getActiveBotChatId(),
      chats,
    });
  });

  app.post('/admin/zalo/bot/chat-id', async (request, reply) => {
    const { chatId } = zaloBotChatIdBodySchema.parse(request.body);
    const result = await zalo.setBotChatId(chatId);
    return reply.code(200).send({
      status: 'ok',
      chatId: result.chatId,
      renderSync: result.renderSync,
      message: `Đã chọn Group ID ${result.chatId}. ${result.renderSync.message}`,
    });
  });

  app.post('/admin/zalo/bot/webhook', async (request, reply) => {
    const body = (request.body ?? {}) as { url?: string };
    const host = request.headers.host;
    const derivedUrl =
      body.url?.trim() ||
      (host ? `https://${host}/webhooks/zalo-bot` : '');

    if (!derivedUrl) {
      return reply.code(400).send({
        statusCode: 400,
        error: 'Bad Request',
        message: 'Không xác định được URL webhook HTTPS.',
      });
    }

    try {
      const result = await zalo.setBotWebhook(derivedUrl, zaloBotWebhookSecret);
      return reply.code(200).send({
        status: 'ok',
        ...result,
      });
    } catch (err) {
      return reply.code(400).send({
        statusCode: 400,
        error: 'Bad Request',
        message:
          err instanceof Error
            ? err.message
            : 'Đăng ký Webhook Zalo Bot thất bại.',
      });
    }
  });

  app.post('/admin/shopee/tokens', async (request, reply) => {
    const body = shopeeTokensBodySchema.parse(request.body);
    const shopeeTokens = await shopee.saveTokens({
      accessToken: body.accessToken,
      refreshToken: body.refreshToken,
      expireInSeconds: body.expireInSeconds,
    });

    return reply.code(200).send({
      status: 'ok',
      message: 'Shopee OAuth tokens saved successfully',
      shopeeTokens,
    });
  });

  app.post('/admin/orders/run-digest', async (request, reply) => {
    const parsed = runDigestBodySchema.parse(request.body);
    const allowNonProdFlags = nodeEnv !== 'production';

    const result = await orderMonitor.runDigest({
      force: Boolean(parsed?.force),
      useMock: allowNonProdFlags && Boolean(parsed?.useMock),
      dryRun: allowNonProdFlags && Boolean(parsed?.dryRun),
      waitForDelivery: Boolean(parsed?.waitForDelivery),
    });

    if (result.status === 'failed') {
      return reply.code(502).send({
        statusCode: 502,
        error: 'Bad Gateway',
        message:
          result.deliveryError || 'Gửi báo cáo vào nhóm Zalo thất bại.',
        digest: result,
      });
    }

    return reply.code(200).send({
      status: 'ok',
      digest: result,
    });
  });

  app.get('/admin/woo/orders', async (request, reply) => {
    if (!woo.isApiConfigured()) {
      return reply.code(200).send({
        status: 'ok',
        configured: false,
        orders: [],
      });
    }

    const query = (request.query ?? {}) as Record<string, unknown>;
    const rawStatus =
      typeof query.status === 'string' && query.status.trim()
        ? query.status.trim()
        : 'on-hold,pending';
    const statuses = rawStatus
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);

    const after =
      typeof query.after === 'string' && query.after.trim()
        ? query.after.trim()
        : undefined;
    const before =
      typeof query.before === 'string' && query.before.trim()
        ? query.before.trim()
        : undefined;

    try {
      const orders = await woo.listOrders({
        statuses,
        perPage: 50,
        after,
        before,
      });
      return reply.code(200).send({
        status: 'ok',
        configured: true,
        orders,
      });
    } catch (err) {
      const statusCode =
        err instanceof WooCommerceApiError && err.statusCode
          ? err.statusCode >= 500
            ? 502
            : err.statusCode
          : 502;
      return reply.code(statusCode).send({
        statusCode,
        error: 'WooCommerce API Error',
        message:
          err instanceof Error
            ? err.message
            : 'Failed to fetch WooCommerce orders',
      });
    }
  });

  app.post('/admin/woo/orders/:orderId/status', async (request, reply) => {
    const { orderId } = request.params as { orderId: string };
    const parsed = wooStatusBodySchema.parse(request.body);
    const nextStatus = parsed?.status ?? 'processing';

    try {
      const order = await woo.updateOrderStatus(orderId, nextStatus);
      return reply.code(200).send({
        status: 'ok',
        message: `Đã chuyển đơn #${order.number} sang trạng thái ${order.status}`,
        order,
      });
    } catch (err) {
      const statusCode =
        err instanceof WooCommerceApiError && err.statusCode
          ? err.statusCode === 503
            ? 503
            : err.statusCode === 400
              ? 400
              : 502
          : 502;
      return reply.code(statusCode).send({
        statusCode,
        error: 'WooCommerce API Error',
        message:
          err instanceof Error
            ? err.message
            : 'Failed to update WooCommerce order status',
      });
    }
  });

  app.get('/admin/status', async (_request, reply) => {
    const [shopeeTokens, monitor] = await Promise.all([
      shopee.getTokenStatus(),
      orderMonitor.getStatusSummary(),
    ]);

    return reply.code(200).send({
      status: 'ok',
      uptime: Number(process.uptime().toFixed(2)),
      nodeEnv,
      storageMode: storage.mode,
      zalo: {
        connected: zalo.isConnected(),
        mode: typeof zalo.getMode === 'function' ? zalo.getMode() : 'personal',
        botInfo: typeof zalo.getBotInfo === 'function' ? zalo.getBotInfo() : null,
        activeChatId:
          typeof zalo.getActiveBotChatId === 'function'
            ? zalo.getActiveBotChatId()
            : null,
        defaultGroupConfigured:
          defaultZaloGroupConfigured ||
          (typeof zalo.hasDefaultTarget === 'function'
            ? zalo.hasDefaultTarget()
            : false),
      },
      queue: {
        length: queue.getLength(),
      },
      shopee: {
        tokens: shopeeTokens,
        notifyStatuses,
        skipSignatureVerify,
      },
      woo: {
        configured: woo.isApiConfigured(),
        siteUrl: woo.siteUrl ?? null,
      },
      monitor,
      timestamp: new Date().toISOString(),
    });
  });
};
