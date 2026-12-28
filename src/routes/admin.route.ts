import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import type { OrderMonitorService } from '../services/order-monitor.service.js';
import type { PancakeService } from '../services/pancake.service.js';
import type { QueueService } from '../services/queue.service.js';
import type {
  ShopeeOrderDetail,
  ShopeeService,
} from '../services/shopee.service.js';
import type { StorageService } from '../services/storage.service.js';
import {
  WooCommerceApiError,
  type WooCommerceService,
} from '../services/woocommerce.service.js';
import {
  decodeZaloCredentials,
  ZaloPermanentError,
  ZaloSessionError,
  type ZaloAttachmentFile,
  type ZaloService,
} from '../services/zalo.service.js';
import {
  formatCancelledOrderMessage,
  formatDeliveredOrderMessage,
  formatOrderMessage,
  formatProcessedWaybillMessage,
  formatVietnamTime,
} from '../utils/format-order.js';

export type DashboardRole = 'admin' | 'manager';

export interface AuthUser {
  username: string;
  role: DashboardRole;
}

export interface AdminRouteOptions {
  adminSecret?: string;
  adminUsername?: string;
  adminPassword?: string;
  managerSecret?: string;
  managerUsername?: string;
  managerPassword?: string;
  zaloBotWebhookSecret?: string;
  storage: StorageService;
  zalo: ZaloService;
  shopee: ShopeeService;
  pancake: PancakeService;
  woo: WooCommerceService;
  queue: QueueService;
  orderMonitor: OrderMonitorService;
  nodeEnv: 'development' | 'production' | 'test';
  defaultZaloGroupConfigured: boolean;
  notifyStatuses: string[];
  orderLinkTemplate: string;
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
      .enum([
        'processing',
        'on-hold',
        'pending',
        'completed',
        'cancelled',
        'refunded',
        'failed',
      ])
      .default('processing'),
  })
  .optional();

const loginBodySchema = z.object({
  username: z.string().trim().min(1, 'Vui lòng nhập tên đăng nhập'),
  password: z.string().min(1, 'Vui lòng nhập mật khẩu'),
});

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function secureEquals(provided: string, expected: string): boolean {
  const providedDigest = createHash('sha256').update(provided, 'utf8').digest();
  const expectedDigest = createHash('sha256').update(expected, 'utf8').digest();
  return timingSafeEqual(providedDigest, expectedDigest);
}

function signSessionToken(user: AuthUser, signingKey: string): string {
  const payload = Buffer.from(
    JSON.stringify({
      u: user.username,
      r: user.role,
      exp: Date.now() + SESSION_TTL_MS,
    }),
    'utf8',
  ).toString('base64url');

  const sig = createHmac('sha256', signingKey)
    .update(payload, 'utf8')
    .digest('base64url');
  return `${payload}.${sig}`;
}

function verifySessionToken(
  token: string,
  signingKey: string,
): AuthUser | null {
  const parts = token.split('.');
  if (parts.length !== 2) {
    return null;
  }
  const [payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) {
    return null;
  }

  const expectedSig = createHmac('sha256', signingKey)
    .update(payloadB64, 'utf8')
    .digest('base64url');

  if (!secureEquals(sigB64, expectedSig)) {
    return null;
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(payloadB64, 'base64url').toString('utf8'),
    ) as { u?: unknown; r?: unknown; exp?: unknown };

    if (
      typeof parsed.u !== 'string' ||
      (parsed.r !== 'admin' && parsed.r !== 'manager') ||
      typeof parsed.exp !== 'number' ||
      parsed.exp <= Date.now()
    ) {
      return null;
    }

    return { username: parsed.u, role: parsed.r };
  } catch {
    return null;
  }
}

function isManagerAllowedRoute(method: string, url: string): boolean {
  const path = url.split('?')[0] ?? '';
  if (method === 'GET' && path === '/auth/me') return true;
  if (method === 'GET' && path === '/admin/shopee/orders') return true;
  if (method === 'POST' && /^\/admin\/shopee\/orders\/[^/]+\/notify$/.test(path)) {
    return true;
  }
  if (method === 'GET' && path === '/admin/woo/orders') return true;
  if (method === 'POST' && /^\/admin\/woo\/orders\/[^/]+\/status$/.test(path)) {
    return true;
  }
  return false;
}

const SHOPEE_STATUS_GROUPS: Record<string, Set<string>> = {
  pending: new Set(['READY_TO_SHIP', 'PROCESSED', 'UNPAID']),
  shipping: new Set(['SHIPPED', 'IN_TRANSIT']),
  delivered: new Set(['TO_CONFIRM_RECEIVE', 'COMPLETED']),
  cancelled: new Set(['CANCELLED', 'IN_CANCEL', 'TO_RETURN']),
};

export const adminRoute: FastifyPluginAsync<AdminRouteOptions> = async (
  app,
  options,
) => {
  const {
    adminSecret,
    adminUsername = 'admin',
    adminPassword,
    managerSecret,
    managerUsername = 'manager',
    managerPassword,
    zaloBotWebhookSecret,
    storage,
    zalo,
    shopee,
    pancake,
    woo,
    queue,
    orderMonitor,
    nodeEnv,
    defaultZaloGroupConfigured,
    notifyStatuses,
    orderLinkTemplate,
    skipSignatureVerify,
  } = options;

  const effectiveAdminPassword = adminPassword?.trim() || adminSecret?.trim() || undefined;
  const effectiveManagerPassword = managerPassword?.trim() || managerSecret?.trim() || undefined;
  const sessionSigningKey =
    adminSecret?.trim() || effectiveAdminPassword || effectiveManagerPassword;

  app.post('/auth/login', async (request, reply) => {
    if (!sessionSigningKey) {
      return reply.code(503).send({
        statusCode: 503,
        error: 'Service Unavailable',
        message: 'Chưa cấu hình tài khoản đăng nhập (ADMIN_SECRET / ADMIN_PASSWORD).',
      });
    }

    const { username, password } = loginBodySchema.parse(request.body);
    const normalizedUser = username.trim().toLowerCase();
    let matchedUser: AuthUser | null = null;

    if (
      effectiveAdminPassword &&
      normalizedUser === adminUsername.trim().toLowerCase() &&
      secureEquals(password, effectiveAdminPassword)
    ) {
      matchedUser = { username: adminUsername.trim(), role: 'admin' };
    } else if (
      effectiveManagerPassword &&
      normalizedUser === managerUsername.trim().toLowerCase() &&
      secureEquals(password, effectiveManagerPassword)
    ) {
      matchedUser = { username: managerUsername.trim(), role: 'manager' };
    }

    if (!matchedUser) {
      request.log.warn(
        { username: normalizedUser },
        'Rejected invalid dashboard login attempt',
      );
      return reply.code(401).send({
        statusCode: 401,
        error: 'Unauthorized',
        message: 'Sai tên đăng nhập hoặc mật khẩu.',
      });
    }

    const token = signSessionToken(matchedUser, sessionSigningKey);
    return reply.code(200).send({
      status: 'ok',
      token,
      user: matchedUser,
      nodeEnv,
    });
  });

  app.addHook('onRequest', async (request, reply) => {
    const path = (request.url.split('?')[0] ?? '');
    if (request.method === 'POST' && path === '/auth/login') {
      return;
    }

    if (!sessionSigningKey) {
      request.log.warn(
        'Admin endpoint called while ADMIN_SECRET is not configured',
      );
      return reply.code(503).send({
        statusCode: 503,
        error: 'Service Unavailable',
        message: 'Admin API is disabled because ADMIN_SECRET is not configured',
      });
    }

    let authUser: AuthUser | null = null;

    const authHeader = request.headers.authorization;
    if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
      const token = authHeader.slice(7).trim();
      if (token) {
        authUser = verifySessionToken(token, sessionSigningKey);
      }
    }

    if (!authUser && adminSecret) {
      const headerValue = request.headers['x-admin-secret'];
      const providedSecret =
        typeof headerValue === 'string' ? headerValue.trim() : '';
      if (providedSecret && secureEquals(providedSecret, adminSecret)) {
        authUser = { username: adminUsername.trim(), role: 'admin' };
      }
    }

    if (!authUser) {
      request.log.warn(
        { url: request.url },
        'Rejected unauthorized admin API request',
      );
      return reply.code(401).send({
        statusCode: 401,
        error: 'Unauthorized',
        message: 'Phiên đăng nhập không hợp lệ hoặc đã hết hạn. Vui lòng đăng nhập lại.',
      });
    }

    (request as unknown as { authUser?: AuthUser }).authUser = authUser;

    if (
      authUser.role === 'manager' &&
      !isManagerAllowedRoute(request.method, request.url)
    ) {
      request.log.warn(
        { url: request.url, role: authUser.role },
        'Forbidden manager access to admin-only endpoint',
      );
      return reply.code(403).send({
        statusCode: 403,
        error: 'Forbidden',
        message: 'Tài khoản Manager không có quyền truy cập mục Thiết lập hệ thống.',
      });
    }
  });

  app.get('/auth/me', async (request, reply) => {
    const authUser = (request as unknown as { authUser?: AuthUser }).authUser;
    return reply.code(200).send({
      status: 'ok',
      user: authUser ?? null,
      nodeEnv,
    });
  });

  app.get('/admin/shopee/orders', async (request, reply) => {
    if (!pancake.isConfigured()) {
      return reply.code(200).send({
        status: 'ok',
        configured: false,
        orders: [],
      });
    }

    const query = (request.query ?? {}) as Record<string, unknown>;
    const afterStr =
      typeof query.after === 'string' && query.after.trim()
        ? query.after.trim()
        : undefined;
    const beforeStr =
      typeof query.before === 'string' && query.before.trim()
        ? query.before.trim()
        : undefined;
    const statusFilter =
      typeof query.status === 'string' && query.status.trim()
        ? query.status.trim().toLowerCase()
        : 'all';

    const afterMs = afterStr ? Date.parse(afterStr) : Number.NaN;
    const beforeMs = beforeStr ? Date.parse(beforeStr) : Number.NaN;
    const nowMs = Date.now();
    const lookbackDays = Number.isFinite(afterMs)
      ? Math.min(30, Math.max(1, Math.ceil((nowMs - afterMs) / (24 * 60 * 60 * 1000)) + 1))
      : 14;

    try {
      const fetched = await pancake.fetchRecentOrders({ lookbackDays, nowMs });
      const allowedStatuses = SHOPEE_STATUS_GROUPS[statusFilter];

      const filtered = fetched
        .map((order) => {
          const createdAtMs =
            typeof order.orderDetail.create_time === 'number' &&
            order.orderDetail.create_time > 0
              ? order.orderDetail.create_time * 1000
              : order.eventTimeMs;
          return { order, createdAtMs };
        })
        .filter(({ order, createdAtMs }) => {
          if (Number.isFinite(afterMs) && createdAtMs < afterMs) return false;
          if (Number.isFinite(beforeMs) && createdAtMs > beforeMs) return false;
          if (allowedStatuses && !allowedStatuses.has(order.orderStatus)) {
            return false;
          }
          return true;
        })
        .sort((a, b) => b.createdAtMs - a.createdAtMs)
        .map(({ order, createdAtMs }) => ({
          orderSn: order.orderSn,
          status: order.orderStatus,
          rawStatus: order.rawStatus,
          createdAtMs,
          eventTimeMs: order.eventTimeMs,
          buyerUsername: order.orderDetail.buyer_username || 'Khách Shopee',
          totalAmount: order.orderDetail.total_amount ?? 0,
          carrier:
            order.orderDetail.shipping_carrier ||
            order.orderDetail.package_list?.[0]?.shipping_carrier ||
            'Chưa cập nhật',
          trackingNumber: order.trackingNumber ?? null,
          shippingLabelUrl: order.shippingLabelUrl ?? null,
          note:
            order.orderDetail.message_to_seller ||
            order.orderDetail.note ||
            null,
          items: (order.orderDetail.item_list ?? []).map((item) => ({
            name: item.item_name || 'Sản phẩm',
            modelName: item.model_name || null,
            quantity: item.model_quantity_purchased ?? 1,
          })),
          orderUrl: orderLinkTemplate.replace(
            '{order_sn}',
            encodeURIComponent(order.orderSn),
          ),
        }));

      return reply.code(200).send({
        status: 'ok',
        configured: true,
        orders: filtered,
      });
    } catch (err) {
      request.log.error({ err }, 'Failed to fetch Shopee orders via Pancake API');
      return reply.code(502).send({
        statusCode: 502,
        error: 'Pancake API Error',
        message:
          err instanceof Error
            ? err.message
            : 'Không lấy được danh sách đơn Shopee từ Pancake POS.',
      });
    }
  });

  app.post('/admin/shopee/orders/:orderSn/notify', async (request, reply) => {
    const rawSn = (request.params as { orderSn?: string }).orderSn ?? '';
    const orderSn = decodeURIComponent(rawSn).trim();
    if (!orderSn) {
      return reply.code(400).send({
        statusCode: 400,
        error: 'Bad Request',
        message: 'Thiếu mã đơn hàng Shopee.',
      });
    }

    const body = (request.body ?? {}) as {
      status?: string;
      createdAtMs?: number;
      eventTimeMs?: number;
      buyerUsername?: string;
      totalAmount?: number;
      carrier?: string;
      trackingNumber?: string | null;
      shippingLabelUrl?: string | null;
      note?: string | null;
      items?: Array<{
        name?: string;
        modelName?: string | null;
        quantity?: number;
      }>;
    };

    let orderStatus = (body.status ?? '').trim().toUpperCase();
    let eventTimeMs =
      typeof body.eventTimeMs === 'number' && body.eventTimeMs > 0
        ? body.eventTimeMs
        : typeof body.createdAtMs === 'number' && body.createdAtMs > 0
          ? body.createdAtMs
          : Date.now();
    let trackingNumber = body.trackingNumber?.trim() || undefined;
    let shippingLabelUrl = body.shippingLabelUrl?.trim() || undefined;
    let orderDetail: ShopeeOrderDetail = {
      order_sn: orderSn,
      order_status: orderStatus || undefined,
      buyer_username: body.buyerUsername?.trim() || undefined,
      create_time:
        typeof body.createdAtMs === 'number' && body.createdAtMs > 0
          ? Math.floor(body.createdAtMs / 1000)
          : undefined,
      total_amount:
        typeof body.totalAmount === 'number' ? body.totalAmount : 0,
      shipping_carrier: body.carrier?.trim() || undefined,
      message_to_seller: body.note?.trim() || undefined,
      item_list: Array.isArray(body.items)
        ? body.items.map((i, idx) => ({
            item_id: idx + 1,
            item_name: i.name?.trim() || 'Sản phẩm',
            model_name: i.modelName?.trim() || undefined,
            model_quantity_purchased: Math.max(
              1,
              Math.round(Number(i.quantity ?? 1) || 1),
            ),
          }))
        : [],
    };

    // Fallback: if caller didn't send order body, try fetching from Pancake Open API
    if (!orderStatus && pancake.isConfigured()) {
      try {
        const recent = await pancake.fetchRecentOrders({ lookbackDays: 30 });
        const found = recent.find((o) => o.orderSn === orderSn);
        if (found) {
          orderStatus = found.orderStatus;
          eventTimeMs = found.eventTimeMs;
          trackingNumber = found.trackingNumber;
          shippingLabelUrl = found.shippingLabelUrl;
          orderDetail = found.orderDetail;
        }
      } catch (err) {
        request.log.warn(
          { err, orderSn },
          'Could not look up Shopee order from Pancake API during manual notify',
        );
      }
    }

    const isCancelled =
      orderStatus === 'CANCELLED' || orderStatus === 'IN_CANCEL';
    const isDelivered =
      orderStatus === 'TO_CONFIRM_RECEIVE' || orderStatus === 'COMPLETED';
    const isConfirmedWaybill =
      orderStatus === 'PROCESSED' ||
      orderStatus === 'SHIPPED' ||
      orderStatus === 'IN_TRANSIT';

    let messageText: string;
    let attachments: ZaloAttachmentFile[] | undefined;
    let hasPdfAttachment = false;
    let notifyType: 'cancelled' | 'delivered' | 'waybill' | 'new_order' =
      'new_order';

    if (isCancelled) {
      notifyType = 'cancelled';
      messageText = formatCancelledOrderMessage(orderDetail, orderLinkTemplate, {
        cancelTimeMs: eventTimeMs,
      });
    } else if (isDelivered) {
      notifyType = 'delivered';
      messageText = formatDeliveredOrderMessage(orderDetail, orderLinkTemplate, {
        deliveredTimeMs: eventTimeMs,
      });
    } else if (isConfirmedWaybill) {
      notifyType = 'waybill';
      let pdfBuffer: Buffer | null = null;
      let resolvedTracking = trackingNumber;
      let pdfErrorReason: string | undefined;

      if (shippingLabelUrl) {
        try {
          const res = await fetch(shippingLabelUrl, {
            method: 'GET',
            headers: { accept: 'application/pdf' },
            signal: AbortSignal.timeout(12_000),
          });
          if (res.ok) {
            const buf = Buffer.from(await res.arrayBuffer());
            if (
              buf.byteLength >= 5 &&
              buf.subarray(0, 5).toString('ascii') === '%PDF-'
            ) {
              pdfBuffer = buf;
            }
          }
        } catch {
          // Ignore PDF fetch timeout; fall back to link
        }
      }

      if (!pdfBuffer) {
        try {
          const waybill = await shopee.downloadWaybillPdf(orderSn, {
            orderDetail,
          });
          pdfBuffer = waybill.pdfBuffer;
          resolvedTracking = waybill.trackingNumber || resolvedTracking;
        } catch (err) {
          pdfErrorReason =
            shippingLabelUrl
              ? `Tải PDF trực tiếp: ${shippingLabelUrl}`
              : err instanceof Error
                ? 'Chưa kết nối Shopee Open API để tải PDF tự động'
                : 'Chưa có file PDF';
        }
      }

      const isBotMode =
        typeof zalo.getMode === 'function' && zalo.getMode() === 'bot';

      if (pdfBuffer && !isBotMode) {
        const safeSn = orderSn.replace(/[^a-zA-Z0-9_-]/g, '') || 'order';
        attachments = [
          {
            data: pdfBuffer,
            filename: `Phieu_Giao_Hang_${safeSn}.pdf`,
          },
        ];
        hasPdfAttachment = true;
      } else if (pdfBuffer && isBotMode) {
        pdfErrorReason = shippingLabelUrl
          ? `Zalo Bot chỉ hỗ trợ gửi chữ — tải PDF tại: ${shippingLabelUrl}`
          : 'Zalo Bot chưa hỗ trợ đính kèm file PDF trực tiếp';
      }

      messageText = formatProcessedWaybillMessage(orderDetail, {
        orderLinkTemplate,
        trackingNumber: resolvedTracking,
        hasPdfAttachment,
        pdfErrorReason,
      });
    } else {
      notifyType = 'new_order';
      messageText = formatOrderMessage(orderDetail, orderLinkTemplate);
    }

    try {
      const result = await zalo.sendGroupMessage(
        messageText,
        undefined,
        attachments,
      );
      return reply.code(200).send({
        status: 'ok',
        orderSn,
        orderStatus: orderStatus || 'READY_TO_SHIP',
        notifyType,
        hasPdfAttachment,
        msgId: result.message?.msgId ?? null,
        message: `Đã gửi thông báo đơn #${orderSn} vào nhóm Zalo!`,
      });
    } catch (err) {
      if (err instanceof ZaloSessionError) {
        return reply.code(503).send({
          statusCode: 503,
          error: 'Service Unavailable',
          message: err.message,
        });
      }
      if (err instanceof ZaloPermanentError) {
        return reply.code(400).send({
          statusCode: 400,
          error: 'Bad Request',
          message: err.message,
        });
      }
      request.log.error({ err, orderSn }, 'Manual Shopee order notify failed');
      return reply.code(502).send({
        statusCode: 502,
        error: 'Bad Gateway',
        message:
          err instanceof Error
            ? err.message
            : 'Gửi thông báo đơn vào Zalo thất bại.',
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
        : 'any';
    const statuses =
      rawStatus.toLowerCase() === 'all' || rawStatus.toLowerCase() === 'any'
        ? ['any']
        : rawStatus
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
