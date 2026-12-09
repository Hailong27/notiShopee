import { createHmac } from 'node:crypto';
import { config as loadDotenv } from 'dotenv';

loadDotenv({ quiet: true });

interface CliOptions {
  baseUrl: string;
  targetUrl: string;
  webhookUrlForSign: string;
  partnerKey: string;
  adminSecret: string;
  shopId: number;
  orderSn: string;
  orderStatus: string;
  code: number;
  useMock: boolean;
  dryRun: boolean;
  duplicate: boolean;
  bothStages: boolean;
  testDigest: boolean;
  badSignature: boolean;
}

function getArgValue(args: string[], flag: string): string | undefined {
  const prefix = `${flag}=`;
  const inline = args.find((arg) => arg.startsWith(prefix));
  if (inline) {
    return inline.slice(prefix.length);
  }
  const index = args.indexOf(flag);
  if (index !== -1 && index + 1 < args.length) {
    return args[index + 1];
  }
  return undefined;
}

function parseOptions(argv: string[]): CliOptions {
  const port = process.env.PORT?.trim() || '3000';
  const defaultTargetUrl = `http://localhost:${port}/webhooks/shopee`;
  const targetUrl = getArgValue(argv, '--url') ?? defaultTargetUrl;
  const baseUrl = new URL(targetUrl).origin;
  const webhookUrlForSign =
    getArgValue(argv, '--webhook-url') ??
    process.env.SHOPEE_WEBHOOK_URL?.trim() ??
    targetUrl;
  const partnerKey =
    getArgValue(argv, '--partner-key') ??
    process.env.SHOPEE_PARTNER_KEY?.trim() ??
    '';
  const adminSecret =
    getArgValue(argv, '--admin-secret') ??
    process.env.ADMIN_SECRET?.trim() ??
    '';
  const shopIdRaw =
    getArgValue(argv, '--shop-id') ??
    process.env.SHOPEE_SHOP_ID?.trim() ??
    '123456';
  const orderSn =
    getArgValue(argv, '--order-sn') ??
    `TEST${new Date().toISOString().replace(/\D/g, '').slice(2, 14)}`;
  const orderStatus = (
    getArgValue(argv, '--status') ?? 'READY_TO_SHIP'
  ).toUpperCase();
  const code = Number(getArgValue(argv, '--code') ?? '3');

  const hasLiveShopeeTokens = Boolean(
    process.env.SHOPEE_ACCESS_TOKEN?.trim() &&
      process.env.SHOPEE_PARTNER_ID?.trim(),
  );
  const useMock = argv.includes('--no-mock')
    ? false
    : argv.includes('--mock') || !hasLiveShopeeTokens;
  const dryRun = argv.includes('--dry-run');
  const duplicate = argv.includes('--duplicate');
  const bothStages = argv.includes('--both-stages');
  const testDigest = argv.includes('--test-digest');
  const badSignature = argv.includes('--bad-sig');

  return {
    baseUrl,
    targetUrl,
    webhookUrlForSign,
    partnerKey,
    adminSecret,
    shopId: Number.isFinite(Number(shopIdRaw)) ? Number(shopIdRaw) : 123456,
    orderSn,
    orderStatus,
    code: Number.isFinite(code) ? code : 3,
    useMock,
    dryRun,
    duplicate,
    bothStages,
    testDigest,
    badSignature,
  };
}

function computeSignature(
  partnerKey: string,
  webhookUrl: string,
  rawBody: string,
): string {
  return createHmac('sha256', partnerKey)
    .update(`${webhookUrl}|${rawBody}`, 'utf8')
    .digest('hex');
}

async function sendStatusPush(
  label: string,
  options: CliOptions,
  statusToSend: string,
  overrides?: { orderSn?: string; updateTimeSec?: number },
): Promise<void> {
  const nowSec = Math.floor(Date.now() / 1000);
  const updateTime = overrides?.updateTimeSec ?? nowSec;
  const orderSn = overrides?.orderSn ?? options.orderSn;

  const payload = {
    code: options.code,
    shop_id: options.shopId,
    timestamp: nowSec,
    data: {
      ordersn: orderSn,
      status: statusToSend,
      completed_scenario: '',
      update_time: updateTime,
    },
  };

  const rawBody = JSON.stringify(payload);
  const signature = options.badSignature
    ? 'deadbeef'.repeat(8)
    : options.partnerKey
      ? computeSignature(options.partnerKey, options.webhookUrlForSign, rawBody)
      : '';

  const headers: Record<string, string> = {
    'content-type': 'application/json',
    authorization: signature,
  };

  if (options.useMock) {
    headers['x-shopee-mock'] = 'true';
  }
  if (options.dryRun) {
    headers['x-zalo-dry-run'] = 'true';
  }

  const startedAt = performance.now();
  const response = await fetch(options.targetUrl, {
    method: 'POST',
    headers,
    body: rawBody,
  });
  const elapsedMs = Math.round(performance.now() - startedAt);
  const responseText = await response.text();

  console.log(
    `\n[${label} | order=${orderSn} | status=${statusToSend}] HTTP ${response.status} (${elapsedMs}ms)`,
  );
  console.log(`Response: ${responseText}`);
}

async function runDigestTest(options: CliOptions): Promise<void> {
  if (!options.adminSecret) {
    console.error(
      '\n[LỖI] Cần có ADMIN_SECRET trong file .env để kích hoạt /admin/orders/run-digest.',
    );
    process.exit(1);
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const suffix = String(nowSec).slice(-5);

  // 1. Simulate 2 delivered orders (TO_CONFIRM_RECEIVE)
  await sendStatusPush('Delivered #1', options, 'TO_CONFIRM_RECEIVE', {
    orderSn: `261208GIAO1${suffix}`,
  });
  await sendStatusPush('Delivered #2', options, 'TO_CONFIRM_RECEIVE', {
    orderSn: `261208GIAO2${suffix}`,
  });

  // 2. Simulate 1 stuck PROCESSED order backdated 27 hours ago
  await sendStatusPush('Stuck PROCESSED (>24h)', options, 'PROCESSED', {
    orderSn: `261207KET${suffix}`,
    updateTimeSec: nowSec - 27 * 3600,
  });

  console.log('\nĐang chờ server ghi nhận dữ liệu (2s) rồi kích hoạt bản tin gộp...');
  await new Promise((resolve) => setTimeout(resolve, 2000));

  const digestRes = await fetch(`${options.baseUrl}/admin/orders/run-digest`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-admin-secret': options.adminSecret,
    },
    body: JSON.stringify({
      useMock: options.useMock,
      dryRun: options.dryRun,
    }),
  });

  const digestText = await digestRes.text();
  console.log(`\n[Trigger Combined Digest] HTTP ${digestRes.status}`);
  console.log(`Response: ${digestText}`);
}

async function main(): Promise<void> {
  const options = parseOptions(process.argv.slice(2));

  console.log('============================================================');
  console.log('  NotiShopee - Shopee Webhook Test CLI');
  console.log('============================================================');
  console.log(`Target URL       : ${options.targetUrl}`);
  console.log(`Sign Webhook URL : ${options.webhookUrlForSign}`);
  console.log(
    `Mode             : ${
      options.testDigest
        ? 'Combined Digest (Delivered + Stuck PROCESSED >24h)'
        : options.bothStages
          ? '2-Stage (READY_TO_SHIP -> PROCESSED + PDF)'
          : `Single (${options.orderStatus})`
    }`,
  );
  console.log(
    `Mock Order Mode  : ${options.useMock ? 'ON (x-shopee-mock)' : 'OFF (live Shopee API)'}`,
  );
  console.log(
    `Zalo Dry-Run     : ${options.dryRun ? 'ON (x-zalo-dry-run)' : 'OFF (live Zalo)'}`,
  );

  if (options.testDigest) {
    await runDigestTest(options);
    return;
  }

  if (options.bothStages) {
    await sendStatusPush('Stage 1 (New Order)', options, 'READY_TO_SHIP');
    await new Promise((resolve) => setTimeout(resolve, 600));
    await sendStatusPush('Stage 2 (Waybill PDF)', options, 'PROCESSED');
    return;
  }

  await sendStatusPush('Attempt #1', options, options.orderStatus);

  if (options.duplicate) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    await sendStatusPush('Attempt #2 (duplicate)', options, options.orderStatus);
  }
}

void main().catch((err) => {
  console.error('[LỖI] Gửi webhook test thất bại:', err);
  process.exit(1);
});
