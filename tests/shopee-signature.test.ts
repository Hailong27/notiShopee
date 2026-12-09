import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { describe, it } from 'node:test';
import type { FastifyBaseLogger } from 'fastify';
import { buildApp } from '../src/app.js';
import { ShopeeService } from '../src/services/shopee.service.js';
import { StorageService } from '../src/services/storage.service.js';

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

const PARTNER_KEY = 'shopee_test_partner_secret_key_2026';
const WEBHOOK_URL = 'https://noti-shopee.onrender.com/webhooks/shopee';

function sign(partnerKey: string, webhookUrl: string, rawBody: string): string {
  return createHmac('sha256', partnerKey)
    .update(`${webhookUrl}|${rawBody}`, 'utf8')
    .digest('hex');
}

describe('ShopeeService HMAC-SHA256 webhook signature verification', () => {
  it('accepts a valid HMAC-SHA256 signature (lowercase and uppercase hex)', () => {
    const storage = new StorageService();
    try {
      const shopee = new ShopeeService({
        storage,
        logger: silentLogger,
        nodeEnv: 'test',
        partnerKey: PARTNER_KEY,
        apiBaseUrl: 'https://partner.shopeemobile.com',
        webhookUrl: WEBHOOK_URL,
      });

      const rawBody = JSON.stringify({
        code: 3,
        shop_id: 999888,
        timestamp: 1733640000,
        data: { ordersn: '261208SIG001', status: 'READY_TO_SHIP' },
      });

      const validSig = sign(PARTNER_KEY, WEBHOOK_URL, rawBody);
      assert.equal(shopee.verifyWebhookSignature(rawBody, validSig), true);
      assert.equal(
        shopee.verifyWebhookSignature(rawBody, validSig.toUpperCase()),
        true,
      );
    } finally {
      storage.close();
    }
  });

  it('rejects wrong, malformed, or missing signatures', () => {
    const storage = new StorageService();
    try {
      const shopee = new ShopeeService({
        storage,
        logger: silentLogger,
        nodeEnv: 'test',
        partnerKey: PARTNER_KEY,
        apiBaseUrl: 'https://partner.shopeemobile.com',
        webhookUrl: WEBHOOK_URL,
      });

      const rawBody = '{"code":3,"data":{"ordersn":"261208SIG002"}}';
      const validSig = sign(PARTNER_KEY, WEBHOOK_URL, rawBody);
      const flippedSig =
        (validSig.startsWith('a') ? 'b' : 'a') + validSig.slice(1);

      assert.equal(shopee.verifyWebhookSignature(rawBody, flippedSig), false);
      assert.equal(shopee.verifyWebhookSignature(rawBody, 'not-hex!!!'), false);
      assert.equal(shopee.verifyWebhookSignature(rawBody, 'abcd'), false);
      assert.equal(shopee.verifyWebhookSignature(rawBody, ''), false);
      assert.equal(shopee.verifyWebhookSignature(rawBody, undefined), false);
    } finally {
      storage.close();
    }
  });

  it('rejects signature computed with a different webhook URL', () => {
    const storage = new StorageService();
    try {
      const shopee = new ShopeeService({
        storage,
        logger: silentLogger,
        nodeEnv: 'test',
        partnerKey: PARTNER_KEY,
        apiBaseUrl: 'https://partner.shopeemobile.com',
        webhookUrl: WEBHOOK_URL,
      });

      const rawBody = '{"code":3,"data":{"ordersn":"261208SIG003"}}';
      const wrongUrlSig = sign(
        PARTNER_KEY,
        'https://wrong-domain.onrender.com/webhooks/shopee',
        rawBody,
      );

      assert.equal(shopee.verifyWebhookSignature(rawBody, wrongUrlSig), false);
    } finally {
      storage.close();
    }
  });

  it('rejects signature when rawBody is modified (even whitespace)', () => {
    const storage = new StorageService();
    try {
      const shopee = new ShopeeService({
        storage,
        logger: silentLogger,
        nodeEnv: 'test',
        partnerKey: PARTNER_KEY,
        apiBaseUrl: 'https://partner.shopeemobile.com',
        webhookUrl: WEBHOOK_URL,
      });

      const originalRaw =
        '{"code":3,"data":{"ordersn":"261208SIG004","status":"READY_TO_SHIP"}}';
      const validSig = sign(PARTNER_KEY, WEBHOOK_URL, originalRaw);

      const tamperedOrder =
        '{"code":3,"data":{"ordersn":"261208SIG999","status":"READY_TO_SHIP"}}';
      const tamperedWhitespace =
        '{ "code": 3, "data": { "ordersn": "261208SIG004", "status": "READY_TO_SHIP" } }';

      assert.equal(shopee.verifyWebhookSignature(tamperedOrder, validSig), false);
      assert.equal(
        shopee.verifyWebhookSignature(tamperedWhitespace, validSig),
        false,
      );
    } finally {
      storage.close();
    }
  });

  it('enforces exact rawBody signature check over HTTP on POST /webhooks/shopee', async () => {
    const storage = new StorageService();
    const shopee = new ShopeeService({
      storage,
      logger: silentLogger,
      nodeEnv: 'test',
      partnerKey: PARTNER_KEY,
      apiBaseUrl: 'https://partner.shopeemobile.com',
      webhookUrl: WEBHOOK_URL,
    });

    const app = buildApp({
      storage,
      shopee,
      skipSignatureVerify: false,
      logger: false,
    });

    try {
      // Non-standard whitespace in raw JSON to prove Fastify preserves exact wire bytes
      const rawPayload = '{  "code": 1,  "shop_id": 12345  }';
      const validSig = sign(PARTNER_KEY, WEBHOOK_URL, rawPayload);

      const okRes = await app.inject({
        method: 'POST',
        url: '/webhooks/shopee',
        headers: {
          'content-type': 'application/json',
          authorization: validSig,
        },
        payload: rawPayload,
      });
      assert.equal(okRes.statusCode, 200);

      const badRes = await app.inject({
        method: 'POST',
        url: '/webhooks/shopee',
        headers: {
          'content-type': 'application/json',
          authorization: validSig,
        },
        payload: '{"code":1,"shop_id":12345}',
      });
      assert.equal(badRes.statusCode, 401);
    } finally {
      await app.close();
    }
  });
});
