import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { config as loadDotenv } from 'dotenv';
import { z } from 'zod';

const isProdRuntime = process.env.NODE_ENV === 'production';
const localEnvPath = resolve(process.cwd(), '.env.local');
const defaultEnvPath = resolve(process.cwd(), '.env');

if (!isProdRuntime && existsSync(localEnvPath)) {
  // Local dev isolation: when .env.local exists, load ONLY .env.local so production .env values never leak into local
  loadDotenv({ path: localEnvPath, quiet: true });
} else if (existsSync(defaultEnvPath)) {
  loadDotenv({ path: defaultEnvPath, quiet: true });
}

const emptyToUndefined = (value: unknown): unknown => {
  if (typeof value === 'string' && value.trim() === '') {
    return undefined;
  }
  return value;
};

const optionalString = () =>
  z.preprocess(emptyToUndefined, z.string().trim().min(1).optional());

const optionalUrl = () =>
  z.preprocess(emptyToUndefined, z.url().optional());

const nonNegativeIntWithDefault = (defaultValue: number) =>
  z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(0).default(defaultValue),
  );

const booleanWithDefault = (defaultValue: boolean) =>
  z.preprocess((value) => {
    if (typeof value === 'boolean') {
      return value;
    }
    if (typeof value === 'string') {
      const normalized = value.trim().toLowerCase();
      if (normalized === '') {
        return undefined;
      }
      if (normalized === 'true' || normalized === '1' || normalized === 'yes') {
        return true;
      }
      if (normalized === 'false' || normalized === '0' || normalized === 'no') {
        return false;
      }
    }
    return value;
  }, z.boolean().default(defaultValue));

const csvUppercaseListWithDefault = (defaultCsv: string) =>
  z.preprocess(
    emptyToUndefined,
    z
      .string()
      .default(defaultCsv)
      .transform((raw) =>
        raw
          .split(',')
          .map((item) => item.trim().toUpperCase())
          .filter((item) => item.length > 0),
      )
      .refine((list) => list.length > 0, {
        message: 'Must contain at least one status',
      }),
  );

const csvVnHoursWithDefault = (defaultCsv: string) =>
  z.preprocess(
    emptyToUndefined,
    z
      .string()
      .default(defaultCsv)
      .transform((raw) => {
        const hours = raw
          .split(',')
          .map((item) => item.trim())
          .filter((item) => item.length > 0)
          .map((item) => Number(item));
        return Array.from(new Set(hours)).sort((a, b) => a - b);
      })
      .refine(
        (hours) =>
          hours.length > 0 &&
          hours.every((h) => Number.isInteger(h) && h >= 0 && h <= 23),
        {
          message:
            'Must be a comma-separated list of valid hours between 0 and 23 (e.g. "9,17")',
        },
      ),
  );

const envSchema = z
  .object({
    // Server
    NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
    PORT: z.preprocess(
      emptyToUndefined,
      z.coerce.number().int().min(1).max(65535).default(3000),
    ),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),

    // Upstash Redis (falls back to in-memory storage when omitted)
    UPSTASH_REDIS_REST_URL: optionalUrl(),
    UPSTASH_REDIS_REST_TOKEN: optionalString(),
    STORAGE_KEY_PREFIX: optionalString(),

    // Shopee Open Platform v2 (Phase 3)
    SHOPEE_PARTNER_ID: optionalString(),
    SHOPEE_PARTNER_KEY: optionalString(),
    SHOPEE_SHOP_ID: optionalString(),
    SHOPEE_ACCESS_TOKEN: optionalString(),
    SHOPEE_REFRESH_TOKEN: optionalString(),
    SHOPEE_API_BASE_URL: z.preprocess(
      emptyToUndefined,
      z
        .url()
        .default('https://partner.shopeemobile.com')
        .transform((url) => url.replace(/\/+$/, '')),
    ),
    SHOPEE_WEBHOOK_URL: optionalUrl(),
    SHOPEE_NOTIFY_STATUSES: csvUppercaseListWithDefault(
      'READY_TO_SHIP,PROCESSED',
    ),
    SHOPEE_ENABLE_WAYBILL_PDF: booleanWithDefault(true),
    SHOPEE_SHIPPING_DOC_TYPE: z.preprocess(
      emptyToUndefined,
      z
        .enum(['THERMAL_AIR_WAYBILL', 'NORMAL_AIR_WAYBILL', 'AUTO'])
        .default('THERMAL_AIR_WAYBILL'),
    ),
    SHOPEE_ORDER_LINK_TEMPLATE: z.preprocess(
      emptyToUndefined,
      z
        .string()
        .trim()
        .min(1)
        .default(
          'https://banhang.shopee.vn/portal/sale/order?search_type=order_sn&keyword={order_sn}',
        ),
    ),
    SHOPEE_DELIVERED_STATUS: z.preprocess(
      emptyToUndefined,
      z
        .enum(['TO_CONFIRM_RECEIVE', 'COMPLETED', 'OFF'])
        .default('TO_CONFIRM_RECEIVE'),
    ),
    SHOPEE_DELIVERED_WINDOW_DAYS: z.preprocess(
      emptyToUndefined,
      z.coerce.number().int().min(1).max(30).default(7),
    ),
    SHOPEE_DIGEST_DAY_OF_WEEK_VN: z.preprocess(
      emptyToUndefined,
      z.coerce.number().int().min(-1).max(6).default(1),
    ),
    SHOPEE_DIGEST_HOURS_VN: csvVnHoursWithDefault('9'),
    SHOPEE_STUCK_PROCESSED_HOURS: z.preprocess(
      emptyToUndefined,
      z.coerce.number().positive().default(24),
    ),
    SHOPEE_STUCK_COOLDOWN_HOURS: z.preprocess(
      emptyToUndefined,
      z.coerce.number().positive().default(5),
    ),
    SHOPEE_STUCK_MAX_REMINDERS: z.preprocess(
      emptyToUndefined,
      z.coerce.number().int().min(1).max(20).default(3),
    ),
    SHOPEE_SKIP_SIGNATURE_VERIFY: booleanWithDefault(false),
    SHOPEE_MOCK_MODE: booleanWithDefault(false),

    // Zalo integration (Official Zalo Bot API takes priority over personal zca-js when ZALO_BOT_TOKEN is set)
    ZALO_BOT_TOKEN: optionalString(),
    ZALO_BOT_CHAT_ID: optionalString(),
    ZALO_BOT_WEBHOOK_SECRET: optionalString(),
    ZALO_BOT_API_BASE_URL: z.preprocess(
      emptyToUndefined,
      z
        .url()
        .default('https://bot-api.zaloplatforms.com')
        .transform((url) => url.replace(/\/+$/, '')),
    ),
    ZALO_CREDENTIALS_B64: optionalString(),
    ZALO_GROUP_ID: optionalString(),
    ZALO_MIN_DELAY_MS: nonNegativeIntWithDefault(4000),
    ZALO_MAX_DELAY_MS: nonNegativeIntWithDefault(6000),

    // Fallback alert webhook (Telegram / Discord / Slack) when Zalo session drops
    FALLBACK_WEBHOOK_URL: optionalUrl(),

    // Admin API protection & Dashboard role-based login (Admin + Manager)
    ADMIN_SECRET: optionalString(),
    ADMIN_USERNAME: z.preprocess(
      emptyToUndefined,
      z.string().trim().min(1).default('admin'),
    ),
    ADMIN_PASSWORD: optionalString(),
    MANAGER_SECRET: optionalString(),
    MANAGER_USERNAME: z.preprocess(
      emptyToUndefined,
      z.string().trim().min(1).default('manager'),
    ),
    MANAGER_PASSWORD: optionalString(),

    // Pancake POS Webhook & Open API integration (for Normal Shopee Shops via Pancake POS)
    PANCAKE_WEBHOOK_SECRET: optionalString(),
    PANCAKE_SHOPEE_ONLY: booleanWithDefault(false),
    PANCAKE_API_KEY: optionalString(),
    PANCAKE_SHOP_ID: optionalString(),
    PANCAKE_API_BASE_URL: z.preprocess(
      emptyToUndefined,
      z
        .url()
        .default('https://pos.pages.fm/api/v1')
        .transform((url) => url.replace(/\/+$/, '')),
    ),

    // Optional Render API auto-sync for ZALO_CREDENTIALS_B64 (RENDER_SERVICE_ID is auto-injected by Render)
    RENDER_API_KEY: optionalString(),
    RENDER_SERVICE_ID: optionalString(),

    // WordPress / WooCommerce Webhook & REST API v3 integration
    WOO_SITE_URL: z.preprocess(
      emptyToUndefined,
      z
        .url()
        .transform((url) => url.replace(/\/+$/, ''))
        .optional(),
    ),
    WOO_CONSUMER_KEY: optionalString(),
    WOO_CONSUMER_SECRET: optionalString(),
    WOO_WEBHOOK_SECRET: optionalString(),
  })
  .refine((data) => data.ZALO_MAX_DELAY_MS >= data.ZALO_MIN_DELAY_MS, {
    message:
      'ZALO_MAX_DELAY_MS must be greater than or equal to ZALO_MIN_DELAY_MS',
    path: ['ZALO_MAX_DELAY_MS'],
  });

export type Env = z.infer<typeof envSchema>;

export function parseEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const result = envSchema.safeParse(source);

  if (!result.success) {
    const details = result.error.issues
      .map((issue) => {
        const path = issue.path.length > 0 ? issue.path.join('.') : 'env';
        return `  - ${path}: ${issue.message}`;
      })
      .join('\n');

    throw new Error(`Invalid environment configuration:\n${details}`);
  }

  return result.data;
}

export const env: Env = parseEnv();
