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
      adminPassword: '',
      managerSecret: '',
      managerPassword: '',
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
      assert.ok(uiRes.body.includes('Mộc An'));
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

  it('supports role-based login for admin and manager and restricts manager to Shopee & WordPress orders', async () => {
    const app = buildApp({
      adminSecret: 'root-admin-secret',
      adminUsername: 'admin',
      adminPassword: 'admin-pass-123',
      managerUsername: 'manager',
      managerSecret: 'manager-pass-123',
      logger: false,
    });

    try {
      // Wrong password rejected
      const badLogin = await app.inject({
        method: 'POST',
        url: '/auth/login',
        payload: { username: 'manager', password: 'wrong' },
      });
      assert.equal(badLogin.statusCode, 401);

      // Manager login succeeds
      const managerLogin = await app.inject({
        method: 'POST',
        url: '/auth/login',
        payload: { username: 'manager', password: 'manager-pass-123' },
      });
      assert.equal(managerLogin.statusCode, 200);
      const managerBody = managerLogin.json();
      assert.equal(managerBody.user.role, 'manager');
      const managerToken = managerBody.token as string;

      // Manager CAN access /auth/me, /admin/shopee/orders, /admin/woo/orders
      const meRes = await app.inject({
        method: 'GET',
        url: '/auth/me',
        headers: { authorization: `Bearer ${managerToken}` },
      });
      assert.equal(meRes.statusCode, 200);
      assert.equal(meRes.json().user.role, 'manager');

      const shopeeRes = await app.inject({
        method: 'GET',
        url: '/admin/shopee/orders',
        headers: { authorization: `Bearer ${managerToken}` },
      });
      assert.equal(shopeeRes.statusCode, 200);

      const wooRes = await app.inject({
        method: 'GET',
        url: '/admin/woo/orders',
        headers: { authorization: `Bearer ${managerToken}` },
      });
      assert.equal(wooRes.statusCode, 200);

      // Manager CANNOT access system settings (/admin/status, /admin/zalo/test)
      const forbiddenStatus = await app.inject({
        method: 'GET',
        url: '/admin/status',
        headers: { authorization: `Bearer ${managerToken}` },
      });
      assert.equal(forbiddenStatus.statusCode, 403);

      const forbiddenZalo = await app.inject({
        method: 'POST',
        url: '/admin/zalo/test',
        headers: { authorization: `Bearer ${managerToken}` },
        payload: {},
      });
      assert.equal(forbiddenZalo.statusCode, 403);

      // Admin login succeeds and can access /admin/status
      const adminLogin = await app.inject({
        method: 'POST',
        url: '/auth/login',
        payload: { username: 'admin', password: 'admin-pass-123' },
      });
      assert.equal(adminLogin.statusCode, 200);
      const adminToken = adminLogin.json().token as string;

      const adminStatus = await app.inject({
        method: 'GET',
        url: '/admin/status',
        headers: { authorization: `Bearer ${adminToken}` },
      });
      assert.equal(adminStatus.statusCode, 200);
    } finally {
      await app.close();
    }
  });

  it('sends Shopee order notification via POST /admin/shopee/orders/:orderSn/notify for new, cancelled, and processed orders (manager allowed)', async () => {
    const sentMessages: string[] = [];
    const mockZalo = {
      isConnected: () => true,
      getMode: () => 'bot',
      sendGroupMessage: async (message: string) => {
        sentMessages.push(message);
        return { message: { msgId: `bot-${sentMessages.length}` }, attachment: [] };
      },
      sendGroupMessageWithAttachment: async (message: string) => {
        sentMessages.push(message);
        return { message: { msgId: `att-${sentMessages.length}` }, attachment: [] };
      },
    } as unknown as ZaloService;

    const app = buildApp({
      zalo: mockZalo,
      adminSecret: 'root-admin-secret',
      managerUsername: 'manager',
      managerSecret: 'manager-pass-123',
      logger: false,
    });

    try {
      const loginRes = await app.inject({
        method: 'POST',
        url: '/auth/login',
        payload: { username: 'manager', password: 'manager-pass-123' },
      });
      assert.equal(loginRes.statusCode, 200);
      const managerToken = loginRes.json().token as string;

      const baseOrder = {
        totalAmount: 326000,
        carrier: 'SPX Express',
        buyerUsername: 'nguyenvana',
        createdAtMs: Date.now(),
        items: [{ name: 'Mật ong lên men nghệ', modelName: '500ml', quantity: 1 }],
      };

      // 1. READY_TO_SHIP -> new_order
      const resNew = await app.inject({
        method: 'POST',
        url: '/admin/shopee/orders/261207NEW001/notify',
        headers: { authorization: `Bearer ${managerToken}` },
        payload: { ...baseOrder, status: 'READY_TO_SHIP' },
      });
      assert.equal(resNew.statusCode, 200);
      assert.equal(resNew.json().notifyType, 'new_order');
      assert.ok(sentMessages[0]?.includes('ĐƠN HÀNG SHOPEE MỚI'));
      assert.ok(sentMessages[0]?.includes('261207NEW001'));

      // 2. CANCELLED -> cancelled
      const resCancel = await app.inject({
        method: 'POST',
        url: '/admin/shopee/orders/261207CAN002/notify',
        headers: { authorization: `Bearer ${managerToken}` },
        payload: { ...baseOrder, status: 'CANCELLED', cancelReason: 'Khách đổi ý' },
      });
      assert.equal(resCancel.statusCode, 200);
      assert.equal(resCancel.json().notifyType, 'cancelled');
      assert.ok(sentMessages[1]?.includes('ĐƠN HÀNG SHOPEE ĐÃ BỊ HỦY'));
      assert.ok(sentMessages[1]?.includes('261207CAN002'));

      // 3. PROCESSED -> waybill (Bot mode includes shipping label link in text)
      const resProcessed = await app.inject({
        method: 'POST',
        url: '/admin/shopee/orders/261207PRO003/notify',
        headers: { authorization: `Bearer ${managerToken}` },
        payload: {
          ...baseOrder,
          status: 'PROCESSED',
          shippingLabelUrl: 'https://example.com/waybill/261207PRO003.pdf',
        },
      });
      assert.equal(resProcessed.statusCode, 200);
      assert.equal(resProcessed.json().notifyType, 'waybill');
      assert.ok(sentMessages[2]?.includes('PHIẾU GIAO HÀNG SHOPEE'));
      assert.ok(sentMessages[2]?.includes('https://example.com/waybill/261207PRO003.pdf'));

      // 4. TO_CONFIRM_RECEIVE -> delivered
      const resDelivered = await app.inject({
        method: 'POST',
        url: '/admin/shopee/orders/261207DEL004/notify',
        headers: { authorization: `Bearer ${managerToken}` },
        payload: { ...baseOrder, status: 'TO_CONFIRM_RECEIVE' },
      });
      assert.equal(resDelivered.statusCode, 200);
      assert.equal(resDelivered.json().notifyType, 'delivered');
      assert.ok(sentMessages[3]?.includes('ĐƠN HÀNG SHOPEE ĐÃ GIAO TỚI KHÁCH'));
      assert.ok(sentMessages[3]?.includes('261207DEL004'));
    } finally {
      await app.close();
    }
  });
});
