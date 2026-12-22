import Fastify, {
  type FastifyError,
  type FastifyInstance,
} from 'fastify';
import { ZodError } from 'zod';
import { env } from './config/env.js';
import { adminRoute } from './routes/admin.route.js';
import { healthRoute } from './routes/health.route.js';
import { pancakeRoute } from './routes/pancake.route.js';
import { uiRoute } from './routes/ui.route.js';
import { webhookRoute } from './routes/webhook.route.js';
import { woocommerceRoute } from './routes/woocommerce.route.js';
import { zaloBotRoute } from './routes/zalo-bot.route.js';
import { OrderMonitorService } from './services/order-monitor.service.js';
import { PancakeService } from './services/pancake.service.js';
import { QueueService } from './services/queue.service.js';
import { ShopeeService } from './services/shopee.service.js';
import { StorageService } from './services/storage.service.js';
import { WooCommerceService } from './services/woocommerce.service.js';
import { ZaloService } from './services/zalo.service.js';

declare module 'fastify' {
  interface FastifyInstance {
    storage: StorageService;
    zalo: ZaloService;
    shopee: ShopeeService;
    pancake: PancakeService;
    woo: WooCommerceService;
    queue: QueueService;
    orderMonitor: OrderMonitorService;
  }
}

export interface BuildAppOptions {
  storage?: StorageService;
  zalo?: ZaloService;
  shopee?: ShopeeService;
  pancake?: PancakeService;
  woo?: WooCommerceService;
  queue?: QueueService;
  orderMonitor?: OrderMonitorService;
  enableScheduler?: boolean;
  adminSecret?: string;
  adminUsername?: string;
  adminPassword?: string;
  managerSecret?: string;
  managerUsername?: string;
  managerPassword?: string;
  zaloBotWebhookSecret?: string;
  pancakeWebhookSecret?: string;
  pancakeShopeeOnly?: boolean;
  skipSignatureVerify?: boolean;
  notifyStatuses?: string[];
  enableWaybillPdf?: boolean;
  orderLinkTemplate?: string;
  logger?: boolean;
}

const REDACT_PATHS = [
  'authorization',
  'cookie',
  'cookies',
  'token',
  'credentials',
  'credentialsB64',
  'ZALO_CREDENTIALS_B64',
  'ZALO_BOT_TOKEN',
  'ZALO_BOT_WEBHOOK_SECRET',
  'ADMIN_SECRET',
  'ADMIN_PASSWORD',
  'MANAGER_SECRET',
  'MANAGER_PASSWORD',
  'PANCAKE_WEBHOOK_SECRET',
  'PANCAKE_API_KEY',
  'RENDER_API_KEY',
  'WOO_CONSUMER_KEY',
  'WOO_CONSUMER_SECRET',
  'WOO_WEBHOOK_SECRET',
  'x-admin-secret',
  'x-api-key',
  'x-pancake-secret',
  'x-bot-api-secret-token',
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-admin-secret"]',
  'req.headers["x-api-key"]',
  'req.headers["x-pancake-secret"]',
  'req.headers["x-bot-api-secret-token"]',
  'res.headers["set-cookie"]',
  '*.authorization',
  '*.cookie',
  '*.cookies',
  '*.token',
  '*.botToken',
  '*.access_token',
  '*.refresh_token',
  '*.accessToken',
  '*.refreshToken',
  '*.partner_key',
  '*.partnerKey',
  '*.adminSecret',
  '*.pancakeApiKey',
  '*.renderApiKey',
  '*.secret',
  '*.password',
  '*.credentials',
  '*.credentialsB64',
  '*.*.authorization',
  '*.*.cookie',
  '*.*.token',
];

export function buildApp(options: BuildAppOptions = {}): FastifyInstance {
  const app = Fastify({
    logger:
      options.logger === false
        ? false
        : {
            level: env.LOG_LEVEL,
            redact: {
              paths: REDACT_PATHS,
              censor: '[REDACTED]',
            },
          },
    trustProxy: true,
  });

  const storageKeyPrefix =
    env.STORAGE_KEY_PREFIX ?? (env.NODE_ENV === 'production' ? '' : 'dev:');

  const storage =
    options.storage ??
    new StorageService({
      upstashUrl: env.UPSTASH_REDIS_REST_URL,
      upstashToken: env.UPSTASH_REDIS_REST_TOKEN,
      keyPrefix: storageKeyPrefix,
    });

  const zalo =
    options.zalo ??
    new ZaloService({
      storage,
      logger: app.log.child({ module: 'zalo' }),
      nodeEnv: env.NODE_ENV,
      botToken: env.ZALO_BOT_TOKEN,
      botChatId: env.ZALO_BOT_CHAT_ID,
      botApiBaseUrl: env.ZALO_BOT_API_BASE_URL,
      credentialsB64: env.ZALO_CREDENTIALS_B64,
      defaultGroupId: env.ZALO_GROUP_ID,
      fallbackWebhookUrl: env.FALLBACK_WEBHOOK_URL,
      renderApiKey: env.RENDER_API_KEY,
      renderServiceId: env.RENDER_SERVICE_ID,
    });

  const shopee =
    options.shopee ??
    new ShopeeService({
      storage,
      logger: app.log.child({ module: 'shopee' }),
      nodeEnv: env.NODE_ENV,
      partnerId: env.SHOPEE_PARTNER_ID,
      partnerKey: env.SHOPEE_PARTNER_KEY,
      shopId: env.SHOPEE_SHOP_ID,
      accessToken: env.SHOPEE_ACCESS_TOKEN,
      refreshToken: env.SHOPEE_REFRESH_TOKEN,
      apiBaseUrl: env.SHOPEE_API_BASE_URL,
      webhookUrl: env.SHOPEE_WEBHOOK_URL,
      mockMode: env.SHOPEE_MOCK_MODE,
      shippingDocType: env.SHOPEE_SHIPPING_DOC_TYPE,
    });

  const pancake =
    options.pancake ??
    new PancakeService({
      logger: app.log.child({ module: 'pancake-api' }),
      apiKey: env.PANCAKE_API_KEY,
      shopId: env.PANCAKE_SHOP_ID,
      apiBaseUrl: env.PANCAKE_API_BASE_URL,
      shopeeOnly: options.pancakeShopeeOnly ?? env.PANCAKE_SHOPEE_ONLY,
    });

  const woo =
    options.woo ??
    new WooCommerceService({
      logger: app.log.child({ module: 'woocommerce' }),
      siteUrl: env.WOO_SITE_URL,
      consumerKey: env.WOO_CONSUMER_KEY,
      consumerSecret: env.WOO_CONSUMER_SECRET,
      webhookSecret: env.WOO_WEBHOOK_SECRET,
    });

  const queue =
    options.queue ??
    new QueueService({
      zaloService: zalo,
      logger: app.log.child({ module: 'queue' }),
      minDelayMs: env.ZALO_MIN_DELAY_MS,
      maxDelayMs: env.ZALO_MAX_DELAY_MS,
    });

  const enableScheduler =
    options.enableScheduler ??
    (options.logger !== false && env.NODE_ENV !== 'test');

  const orderMonitor =
    options.orderMonitor ??
    new OrderMonitorService({
      storage,
      shopee,
      pancake,
      woo,
      queue,
      logger: app.log.child({ module: 'order-monitor' }),
      deliveredStatusTrigger: env.SHOPEE_DELIVERED_STATUS,
      deliveredWindowDays: env.SHOPEE_DELIVERED_WINDOW_DAYS,
      digestDayOfWeekVn: env.SHOPEE_DIGEST_DAY_OF_WEEK_VN,
      digestHoursVn: env.SHOPEE_DIGEST_HOURS_VN,
      stuckThresholdHours: env.SHOPEE_STUCK_PROCESSED_HOURS,
      stuckCooldownHours: env.SHOPEE_STUCK_COOLDOWN_HOURS,
      stuckMaxReminders: env.SHOPEE_STUCK_MAX_REMINDERS,
      enableScheduler,
    });

  app.decorate('storage', storage);
  app.decorate('zalo', zalo);
  app.decorate('shopee', shopee);
  app.decorate('pancake', pancake);
  app.decorate('woo', woo);
  app.decorate('queue', queue);
  app.decorate('orderMonitor', orderMonitor);

  app.addHook('onClose', async () => {
    orderMonitor.close();
    queue.stop();
    if (typeof zalo.close === 'function') {
      zalo.close();
    }
    storage.close();
  });

  const notifyStatuses = options.notifyStatuses ?? env.SHOPEE_NOTIFY_STATUSES;
  const enableWaybillPdf =
    options.enableWaybillPdf ?? env.SHOPEE_ENABLE_WAYBILL_PDF;
  const orderLinkTemplate =
    options.orderLinkTemplate ?? env.SHOPEE_ORDER_LINK_TEMPLATE;
  const skipSignatureVerify =
    options.skipSignatureVerify ?? env.SHOPEE_SKIP_SIGNATURE_VERIFY;
  const adminSecret =
    options.adminSecret !== undefined ? options.adminSecret : env.ADMIN_SECRET;
  const adminUsername =
    options.adminUsername !== undefined
      ? options.adminUsername
      : env.ADMIN_USERNAME;
  const adminPassword =
    options.adminPassword !== undefined
      ? options.adminPassword
      : env.ADMIN_PASSWORD;
  const managerSecret =
    options.managerSecret !== undefined
      ? options.managerSecret
      : env.MANAGER_SECRET;
  const managerUsername =
    options.managerUsername !== undefined
      ? options.managerUsername
      : env.MANAGER_USERNAME;
  const managerPassword =
    options.managerPassword !== undefined
      ? options.managerPassword
      : env.MANAGER_PASSWORD;
  const zaloBotWebhookSecret =
    options.zaloBotWebhookSecret !== undefined
      ? options.zaloBotWebhookSecret
      : env.ZALO_BOT_WEBHOOK_SECRET;
  const pancakeWebhookSecret =
    options.pancakeWebhookSecret !== undefined
      ? options.pancakeWebhookSecret
      : env.PANCAKE_WEBHOOK_SECRET;
  const pancakeShopeeOnly =
    options.pancakeShopeeOnly ?? env.PANCAKE_SHOPEE_ONLY;

  app.register(uiRoute);
  app.register(healthRoute, { storage, zalo, queue });
  app.register(zaloBotRoute, {
    zalo,
    webhookSecret: zaloBotWebhookSecret || undefined,
  });
  app.register(webhookRoute, {
    storage,
    shopee,
    queue,
    orderMonitor,
    nodeEnv: env.NODE_ENV,
    notifyStatuses,
    enableWaybillPdf,
    orderLinkTemplate,
    skipSignatureVerify,
  });
  app.register(pancakeRoute, {
    storage,
    queue,
    orderMonitor,
    nodeEnv: env.NODE_ENV,
    webhookSecret: pancakeWebhookSecret || undefined,
    shopeeOnly: pancakeShopeeOnly,
    notifyStatuses,
    enableWaybillPdf,
    orderLinkTemplate,
  });
  app.register(woocommerceRoute, {
    storage,
    woo,
    queue,
    nodeEnv: env.NODE_ENV,
  });
  app.register(adminRoute, {
    adminSecret: adminSecret || undefined,
    adminUsername,
    adminPassword: adminPassword || undefined,
    managerSecret: managerSecret || undefined,
    managerUsername,
    managerPassword: managerPassword || undefined,
    zaloBotWebhookSecret: zaloBotWebhookSecret || undefined,
    storage,
    zalo,
    shopee,
    pancake,
    woo,
    queue,
    orderMonitor,
    nodeEnv: env.NODE_ENV,
    defaultZaloGroupConfigured: Boolean(env.ZALO_BOT_CHAT_ID || env.ZALO_GROUP_ID),
    notifyStatuses,
    orderLinkTemplate,
    skipSignatureVerify,
  });

  app.setNotFoundHandler((request, reply) => {
    return reply.code(404).send({
      statusCode: 404,
      error: 'Not Found',
      message: `Route ${request.method} ${request.url} not found`,
    });
  });

  app.setErrorHandler((error: FastifyError, request, reply) => {
    if (error instanceof ZodError) {
      request.log.warn({ err: error }, 'Request validation failed');
      return reply.code(400).send({
        statusCode: 400,
        error: 'Bad Request',
        message: 'Validation failed',
        issues: error.issues,
      });
    }

    const statusCode =
      typeof error.statusCode === 'number' && error.statusCode >= 400
        ? error.statusCode
        : 500;

    if (statusCode >= 500) {
      request.log.error({ err: error }, 'Unhandled server error');
    } else {
      request.log.warn({ err: error }, 'Request error');
    }

    const isProd = env.NODE_ENV === 'production';

    return reply.code(statusCode).send({
      statusCode,
      error: statusCode >= 500 ? 'Internal Server Error' : error.name || 'Error',
      message:
        statusCode >= 500 && isProd
          ? 'An unexpected error occurred'
          : error.message || 'An unexpected error occurred',
    });
  });

  return app;
}
