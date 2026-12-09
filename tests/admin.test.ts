import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { FastifyBaseLogger } from 'fastify';
import { buildApp } from '../src/app.js';
import { ShopeeService } from '../src/services/shopee.service.js';
import { StorageService } from '../src/services/storage.service.js';
import type { ZaloService } from '../src/services/zalo.service.js';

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

describe('Admin API security & operational endpoints', () => {
  it('returns 503 when ADMIN_SECRET is not configured', async () => {
    const app = buildApp({
      adminSecret: '',
      logger: false,
    });

    try {
      const res = await app.inject({
        method: 'GET',
        url: '/admin/status',
      });
      assert.equal(res.statusCode, 503);
    } finally {
      await app.close();
    }
  });

  it('returns 401 when x-admin-secret header is missing or wrong', async () => {
    const app = buildApp({
      adminSecret: 'super-secret-admin-key',
      logger: false,
    });

    try {
      const missingRes = await app.inject({
        method: 'GET',
        url: '/admin/status',
      });
      assert.equal(missingRes.statusCode, 401);

      const wrongRes = await app.inject({
        method: 'GET',
        url: '/admin/status',
        headers: { 'x-admin-secret': 'wrong-secret' },
      });
      assert.equal(wrongRes.statusCode, 401);
    } finally {
      await app.close();
    }
  });

  it('supports zalo test, zalo credential reload, shopee token update, and safe status without leaking secrets', async () => {
    const storage = new StorageService();
    const adminSecret = 'super-secret-admin-key-2026';
    let connected = false;
    let reloadedB64 = '';
    let sentTestMessage = '';

    const mockZalo = {
      isConnected: () => connected,
      sendGroupMessage: async (message: string) => {
        sentTestMessage = message;
        return { message: { msgId: 777 }, attachment: [] };
      },
      reloadCredentials: async (b64: string) => {
        reloadedB64 = b64;
        connected = true;
        return true;
      },
    } as unknown as ZaloService;

    const shopee = new ShopeeService({
      storage,
      logger: silentLogger,
      nodeEnv: 'test',
      apiBaseUrl: 'https://partner.shopeemobile.com',
    });

    const app = buildApp({
      storage,
      zalo: mockZalo,
      shopee,
      adminSecret,
      logger: false,
    });

    try {
      // 1. Reload Zalo credentials
      const validCredsB64 = Buffer.from(
        JSON.stringify({
          imei: 'test-imei-123',
          userAgent: 'Mozilla/5.0',
          cookie: [{ key: 'zpw_sek', value: 'secret-cookie-value' }],
        }),
        'utf8',
      ).toString('base64');

      const reloadRes = await app.inject({
        method: 'POST',
        url: '/admin/zalo/credentials',
        headers: { 'x-admin-secret': adminSecret },
        payload: { credentialsB64: validCredsB64 },
      });
      assert.equal(reloadRes.statusCode, 200);
      assert.equal(reloadRes.json().zaloConnected, true);
      assert.equal(reloadedB64, validCredsB64);

      // 2. Send Zalo test message
      const testRes = await app.inject({
        method: 'POST',
        url: '/admin/zalo/test',
        headers: { 'x-admin-secret': adminSecret },
        payload: { message: 'Ping from admin test' },
      });
      assert.equal(testRes.statusCode, 200);
      assert.equal(testRes.json().msgId, 777);
      assert.equal(sentTestMessage, 'Ping from admin test');

      // 3. Seed Shopee OAuth tokens
      const fakeAccess = 'SHOPEE_RAW_ACCESS_TOKEN_SECRET_VALUE';
      const fakeRefresh = 'SHOPEE_RAW_REFRESH_TOKEN_SECRET_VALUE';
      const tokenRes = await app.inject({
        method: 'POST',
        url: '/admin/shopee/tokens',
        headers: { 'x-admin-secret': adminSecret },
        payload: {
          accessToken: fakeAccess,
          refreshToken: fakeRefresh,
          expireInSeconds: 14400,
        },
      });
      assert.equal(tokenRes.statusCode, 200);
      assert.equal(tokenRes.body.includes(fakeAccess), false);
      assert.equal(tokenRes.body.includes(fakeRefresh), false);

      // 4. Inspect /admin/status — must show status without leaking any secret
      const statusRes = await app.inject({
        method: 'GET',
        url: '/admin/status',
        headers: { 'x-admin-secret': adminSecret },
      });
      assert.equal(statusRes.statusCode, 200);

      const statusBody = statusRes.json();
      assert.equal(statusBody.zalo.connected, true);
      assert.equal(statusBody.queue.length, 0);
      assert.equal(statusBody.shopee.tokens.configured, true);
      assert.equal(statusBody.shopee.tokens.expired, false);
      assert.ok(statusBody.shopee.tokens.expiresInSeconds > 14000);

      assert.equal(statusRes.body.includes(fakeAccess), false);
      assert.equal(statusRes.body.includes(fakeRefresh), false);
      assert.equal(statusRes.body.includes('secret-cookie-value'), false);
      assert.equal(statusRes.body.includes(adminSecret), false);
    } finally {
      await app.close();
    }
  });

  it('serves the Web QR Dashboard at GET / and protects /admin/zalo/qr/* endpoints', async () => {
    const adminSecret = 'qr-ui-admin-secret';
    const app = buildApp({
      adminSecret,
      logger: false,
    });

    try {
      const uiRes = await app.inject({ method: 'GET', url: '/' });
      assert.equal(uiRes.statusCode, 200);
      assert.ok((uiRes.headers['content-type'] ?? '').includes('text/html'));
      assert.ok(uiRes.body.includes('NotiShopee'));
      assert.ok(uiRes.body.includes('/admin/zalo/qr/start'));

      const qrUnauth = await app.inject({
        method: 'GET',
        url: '/admin/zalo/qr/status',
      });
      assert.equal(qrUnauth.statusCode, 401);

      const qrStatus = await app.inject({
        method: 'GET',
        url: '/admin/zalo/qr/status',
        headers: { 'x-admin-secret': adminSecret },
      });
      assert.equal(qrStatus.statusCode, 200);
      assert.equal(qrStatus.json().qr.state, 'idle');
    } finally {
      await app.close();
    }
  });
});
