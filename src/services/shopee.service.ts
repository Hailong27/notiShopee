import { createHmac, timingSafeEqual } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import { buildMockWaybillPdf } from '../utils/mock-waybill-pdf.js';
import type { StorageService } from './storage.service.js';

export const SHOPEE_TOKENS_STORAGE_KEY = 'shopee:tokens';

const ACCESS_TOKEN_REFRESH_PATH = '/api/v2/auth/access_token/get';
const ORDER_DETAIL_PATH = '/api/v2/order/get_order_detail';
const GET_TRACKING_NUMBER_PATH = '/api/v2/logistics/get_tracking_number';
const GET_SHIPPING_DOC_PARAM_PATH =
  '/api/v2/logistics/get_shipping_document_parameter';
const CREATE_SHIPPING_DOC_PATH = '/api/v2/logistics/create_shipping_document';
const GET_SHIPPING_DOC_RESULT_PATH =
  '/api/v2/logistics/get_shipping_document_result';
const DOWNLOAD_SHIPPING_DOC_PATH =
  '/api/v2/logistics/download_shipping_document';

const ORDER_DETAIL_OPTIONAL_FIELDS = [
  'buyer_username',
  'item_list',
  'total_amount',
  'shipping_carrier',
  'note',
  'message_to_seller',
  'pay_time',
  'create_time',
  'recipient_address',
  'package_list',
].join(',');

const TOKEN_REFRESH_BUFFER_MS = 10 * 60 * 1000;
const SEEDED_TOKEN_DEFAULT_TTL_MS = 3.5 * 60 * 60 * 1000;
const SHOPEE_HTTP_TIMEOUT_MS = 20_000;
const TRACKING_POLL_ATTEMPTS = 4;
const TRACKING_POLL_INTERVAL_MS = 2_000;
const WAYBILL_READY_POLL_ATTEMPTS = 8;
const WAYBILL_READY_POLL_INTERVAL_MS = 1_500;

export type ShippingDocumentPreference =
  | 'AUTO'
  | 'THERMAL_AIR_WAYBILL'
  | 'NORMAL_AIR_WAYBILL';

export interface ShopeeWaybillResult {
  pdfBuffer: Buffer;
  filename: `${string}.pdf`;
  trackingNumber?: string;
  shippingDocumentType: string;
}

export interface ShopeeTokenState {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  updatedAt: number;
}

export interface ShopeeTokenStatus {
  configured: boolean;
  source: 'storage' | 'env' | 'none';
  hasAccessToken: boolean;
  hasRefreshToken: boolean;
  expiresAt: string | null;
  expiresInSeconds: number | null;
  expired: boolean | null;
  needsRefresh: boolean | null;
  updatedAt: string | null;
}

export interface ShopeeOrderItem {
  item_id: number;
  item_name: string;
  item_sku?: string;
  model_id?: number;
  model_name?: string;
  model_sku?: string;
  model_quantity_purchased: number;
  model_original_price?: number;
  model_discounted_price?: number;
}

export interface ShopeeRecipientAddress {
  name?: string;
  phone?: string;
  town?: string;
  district?: string;
  city?: string;
  state?: string;
  region?: string;
  zipcode?: string;
  full_address?: string;
}

export interface ShopeePackageInfo {
  package_number?: string;
  logistics_status?: string;
  shipping_carrier?: string;
}

export interface ShopeeOrderDetail {
  order_sn: string;
  order_status?: string;
  buyer_username?: string;
  create_time?: number;
  pay_time?: number;
  total_amount?: number;
  currency?: string;
  shipping_carrier?: string;
  note?: string;
  message_to_seller?: string;
  item_list?: ShopeeOrderItem[];
  recipient_address?: ShopeeRecipientAddress;
  package_list?: ShopeePackageInfo[];
}

interface ShopeeBaseApiResponse {
  error?: string;
  message?: string;
  request_id?: string;
}

interface ShopeeRefreshTokenResponse extends ShopeeBaseApiResponse {
  access_token?: string;
  refresh_token?: string;
  expire_in?: number;
}

interface ShopeeOrderDetailApiResponse extends ShopeeBaseApiResponse {
  response?: {
    order_list?: ShopeeOrderDetail[];
  };
}

interface ShopeeTrackingNumberApiResponse extends ShopeeBaseApiResponse {
  response?: {
    tracking_number?: string;
    first_mile_tracking_number?: string;
  };
}

interface ShopeeShippingDocParamItem {
  order_sn?: string;
  package_number?: string;
  suggest_shipping_document_type?: string;
  selectable_shipping_document_type?: string[];
  fail_error?: string;
  fail_message?: string;
}

interface ShopeeShippingDocParamApiResponse extends ShopeeBaseApiResponse {
  response?: {
    result_list?: ShopeeShippingDocParamItem[];
  };
}

interface ShopeeCreateShippingDocItem {
  order_sn?: string;
  package_number?: string;
  fail_error?: string;
  fail_message?: string;
}

interface ShopeeCreateShippingDocApiResponse extends ShopeeBaseApiResponse {
  response?: {
    result_list?: ShopeeCreateShippingDocItem[];
  };
}

interface ShopeeShippingDocResultItem {
  order_sn?: string;
  package_number?: string;
  status?: 'READY' | 'PROCESSING' | 'FAILED' | string;
  fail_error?: string;
  fail_message?: string;
}

interface ShopeeShippingDocResultApiResponse extends ShopeeBaseApiResponse {
  response?: {
    result_list?: ShopeeShippingDocResultItem[];
  };
}

export class ShopeeApiError extends Error {
  public readonly code?: string;
  public readonly statusCode?: number;
  public readonly requestId?: string;

  constructor(
    message: string,
    details?: {
      code?: string;
      statusCode?: number;
      requestId?: string;
      cause?: unknown;
    },
  ) {
    super(message, { cause: details?.cause });
    this.name = 'ShopeeApiError';
    this.code = details?.code;
    this.statusCode = details?.statusCode;
    this.requestId = details?.requestId;
  }
}

export interface ShopeeServiceOptions {
  storage: StorageService;
  logger: FastifyBaseLogger;
  nodeEnv: 'development' | 'production' | 'test';
  partnerId?: string;
  partnerKey?: string;
  shopId?: string;
  accessToken?: string;
  refreshToken?: string;
  apiBaseUrl: string;
  webhookUrl?: string;
  mockMode?: boolean;
  shippingDocType?: ShippingDocumentPreference;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sanitizeFilenamePart(orderSn: string): string {
  const cleaned = orderSn.replace(/[^a-zA-Z0-9_-]/g, '');
  return cleaned || 'order';
}

function isShopeeAuthError(
  httpStatus: number,
  errorCode?: string,
  message?: string,
): boolean {
  if (httpStatus === 401 || httpStatus === 403) {
    return true;
  }

  const normalizedCode = (errorCode ?? '').toLowerCase();
  if (
    normalizedCode === 'error_auth' ||
    normalizedCode === 'invalid_access_token' ||
    normalizedCode === 'error_invalid_token'
  ) {
    return true;
  }

  const normalizedMessage = (message ?? '').toLowerCase();
  return (
    normalizedMessage.includes('invalid access_token') ||
    (normalizedMessage.includes('access_token') &&
      normalizedMessage.includes('expired'))
  );
}

export class ShopeeService {
  private readonly storage: StorageService;
  private readonly logger: FastifyBaseLogger;
  private readonly nodeEnv: 'development' | 'production' | 'test';
  private readonly partnerId?: string;
  private readonly partnerKey?: string;
  private readonly shopId?: string;
  private readonly seedAccessToken?: string;
  private readonly seedRefreshToken?: string;
  private readonly apiBaseUrl: string;
  private readonly webhookUrl?: string;
  private readonly mockMode: boolean;
  private readonly shippingDocType: ShippingDocumentPreference;

  private refreshPromise: Promise<ShopeeTokenState> | null = null;

  constructor(options: ShopeeServiceOptions) {
    this.storage = options.storage;
    this.logger = options.logger;
    this.nodeEnv = options.nodeEnv;
    this.partnerId = options.partnerId;
    this.partnerKey = options.partnerKey;
    this.shopId = options.shopId;
    this.seedAccessToken = options.accessToken;
    this.seedRefreshToken = options.refreshToken;
    this.apiBaseUrl = options.apiBaseUrl.replace(/\/+$/, '');
    this.webhookUrl = options.webhookUrl;
    this.mockMode = Boolean(options.mockMode && options.nodeEnv !== 'production');
    this.shippingDocType = options.shippingDocType ?? 'THERMAL_AIR_WAYBILL';
  }

  public computeWebhookSignature(rawBody: string, webhookUrl?: string): string {
    const url = webhookUrl ?? this.webhookUrl;
    if (!this.partnerKey || !url) {
      throw new ShopeeApiError(
        'SHOPEE_PARTNER_KEY and SHOPEE_WEBHOOK_URL are required to compute webhook signature',
      );
    }

    const baseString = `${url}|${rawBody}`;
    return createHmac('sha256', this.partnerKey)
      .update(baseString, 'utf8')
      .digest('hex');
  }

  public verifyWebhookSignature(
    rawBody: string,
    signatureHeader: string | undefined,
  ): boolean {
    if (!this.partnerKey || !this.webhookUrl) {
      this.logger.warn(
        'Cannot verify Shopee webhook signature: SHOPEE_PARTNER_KEY or SHOPEE_WEBHOOK_URL is not configured',
      );
      return false;
    }

    if (!signatureHeader) {
      return false;
    }

    const receivedHex = signatureHeader.trim().toLowerCase();
    if (
      !receivedHex ||
      receivedHex.length % 2 !== 0 ||
      !/^[0-9a-f]+$/.test(receivedHex)
    ) {
      return false;
    }

    const expectedHex = this.computeWebhookSignature(rawBody);
    const expectedBuf = Buffer.from(expectedHex, 'hex');
    const receivedBuf = Buffer.from(receivedHex, 'hex');

    if (expectedBuf.length !== receivedBuf.length) {
      return false;
    }

    return timingSafeEqual(expectedBuf, receivedBuf);
  }

  public async saveTokens(input: {
    accessToken: string;
    refreshToken: string;
    expireInSeconds?: number;
  }): Promise<ShopeeTokenStatus> {
    const expireIn =
      typeof input.expireInSeconds === 'number' &&
      Number.isFinite(input.expireInSeconds) &&
      input.expireInSeconds > 0
        ? input.expireInSeconds
        : 14_400;

    const now = Date.now();
    const state: ShopeeTokenState = {
      accessToken: input.accessToken.trim(),
      refreshToken: input.refreshToken.trim(),
      expiresAt: now + expireIn * 1000,
      updatedAt: now,
    };

    await this.storage.set(SHOPEE_TOKENS_STORAGE_KEY, state);
    this.logger.info(
      { expireInSeconds: expireIn },
      'Saved Shopee OAuth v2 tokens to storage via admin API',
    );

    return this.getTokenStatus();
  }

  public async getTokenStatus(): Promise<ShopeeTokenStatus> {
    const stored = await this.storage.get<ShopeeTokenState>(
      SHOPEE_TOKENS_STORAGE_KEY,
    );

    if (stored) {
      const remainingMs = stored.expiresAt - Date.now();
      const expiresInSeconds = Math.max(0, Math.floor(remainingMs / 1000));
      return {
        configured: Boolean(stored.accessToken || stored.refreshToken),
        source: 'storage',
        hasAccessToken: Boolean(stored.accessToken),
        hasRefreshToken: Boolean(stored.refreshToken),
        expiresAt:
          stored.expiresAt > 0 ? new Date(stored.expiresAt).toISOString() : null,
        expiresInSeconds,
        expired: remainingMs <= 0,
        needsRefresh: remainingMs <= TOKEN_REFRESH_BUFFER_MS,
        updatedAt:
          stored.updatedAt > 0 ? new Date(stored.updatedAt).toISOString() : null,
      };
    }

    if (this.seedAccessToken || this.seedRefreshToken) {
      return {
        configured: true,
        source: 'env',
        hasAccessToken: Boolean(this.seedAccessToken),
        hasRefreshToken: Boolean(this.seedRefreshToken),
        expiresAt: null,
        expiresInSeconds: null,
        expired: null,
        needsRefresh: !this.seedAccessToken,
        updatedAt: null,
      };
    }

    return {
      configured: false,
      source: 'none',
      hasAccessToken: false,
      hasRefreshToken: false,
      expiresAt: null,
      expiresInSeconds: null,
      expired: null,
      needsRefresh: null,
      updatedAt: null,
    };
  }

  public async getOrderDetail(
    orderSn: string,
    options?: { useMock?: boolean },
  ): Promise<ShopeeOrderDetail> {
    const shouldMock =
      this.nodeEnv !== 'production' && (Boolean(options?.useMock) || this.mockMode);

    if (shouldMock) {
      this.logger.info(
        { orderSn },
        'Returning mock Shopee order detail (non-production mock mode)',
      );
      return this.buildMockOrderDetail(orderSn);
    }

    const payload = await this.requestShopJson<ShopeeOrderDetailApiResponse>({
      method: 'GET',
      path: ORDER_DETAIL_PATH,
      query: {
        order_sn_list: orderSn,
        response_optional_fields: ORDER_DETAIL_OPTIONAL_FIELDS,
      },
      operationName: 'get_order_detail',
    });

    const order = payload.response?.order_list?.[0];
    if (!order) {
      throw new ShopeeApiError(
        `Shopee order detail not found for order_sn=${orderSn}`,
        { requestId: payload.request_id },
      );
    }

    return order;
  }

  /**
   * Fetches multiple Shopee order details in chunks of up to 50 order_sns per request
   * to verify live order_status before sending stuck-order reminders.
   */
  public async getOrderDetailsBatch(
    orderSns: string[],
    options?: { useMock?: boolean },
  ): Promise<Map<string, ShopeeOrderDetail>> {
    const uniqueOrderSns = Array.from(
      new Set(orderSns.map((sn) => sn.trim()).filter(Boolean)),
    );
    const resultMap = new Map<string, ShopeeOrderDetail>();

    if (uniqueOrderSns.length === 0) {
      return resultMap;
    }

    const shouldMock =
      this.nodeEnv !== 'production' &&
      (Boolean(options?.useMock) || this.mockMode);

    if (shouldMock) {
      for (const sn of uniqueOrderSns) {
        const mock = this.buildMockOrderDetail(sn);
        mock.order_status = 'PROCESSED';
        resultMap.set(sn, mock);
      }
      return resultMap;
    }

    const BATCH_LIMIT = 50;
    for (let i = 0; i < uniqueOrderSns.length; i += BATCH_LIMIT) {
      const batch = uniqueOrderSns.slice(i, i + BATCH_LIMIT);
      const payload = await this.requestShopJson<ShopeeOrderDetailApiResponse>({
        method: 'GET',
        path: ORDER_DETAIL_PATH,
        query: {
          order_sn_list: batch.join(','),
          response_optional_fields: ORDER_DETAIL_OPTIONAL_FIELDS,
        },
        operationName: 'get_order_detail_batch',
      });

      for (const order of payload.response?.order_list ?? []) {
        if (order?.order_sn) {
          resultMap.set(order.order_sn, order);
        }
      }
    }

    return resultMap;
  }

  /**
   * Downloads the official Shopee Air Waybill PDF for a PROCESSED order:
   * 1. Poll tracking_number (get_tracking_number)
   * 2. Resolve optimal shipping_document_type (prefers THERMAL_AIR_WAYBILL A6)
   * 3. Trigger async creation (create_shipping_document)
   * 4. Poll until READY (get_shipping_document_result)
   * 5. Download raw PDF bytes (download_shipping_document)
   */
  public async downloadWaybillPdf(
    orderSn: string,
    options?: {
      packageNumber?: string;
      preferredDocType?: ShippingDocumentPreference;
      orderDetail?: ShopeeOrderDetail;
      useMock?: boolean;
    },
  ): Promise<ShopeeWaybillResult> {
    const shouldMock =
      this.nodeEnv !== 'production' && (Boolean(options?.useMock) || this.mockMode);

    const safeOrderPart = sanitizeFilenamePart(orderSn);
    const filename: `${string}.pdf` = `Phieu_Giao_Hang_${safeOrderPart}.pdf`;

    if (shouldMock) {
      const mockOrder = options?.orderDetail ?? this.buildMockOrderDetail(orderSn);
      const mockTracking = `SPXVN${safeOrderPart.slice(-10).padStart(10, '0')}B`;
      const pdfBuffer = buildMockWaybillPdf(mockOrder, mockTracking);
      this.logger.info(
        { orderSn, trackingNumber: mockTracking, bytes: pdfBuffer.byteLength },
        'Generated mock Shopee A6 thermal waybill PDF (non-production mock mode)',
      );
      return {
        pdfBuffer,
        filename,
        trackingNumber: mockTracking,
        shippingDocumentType: 'THERMAL_AIR_WAYBILL',
      };
    }

    const packageNumber = (
      options?.packageNumber ??
      options?.orderDetail?.package_list?.[0]?.package_number ??
      ''
    ).trim() || undefined;

    const trackingNumber = await this.pollTrackingNumber(orderSn, packageNumber);
    const docPreference = options?.preferredDocType ?? this.shippingDocType;
    const shippingDocumentType = await this.resolveShippingDocumentType(
      orderSn,
      packageNumber,
      docPreference,
    );

    await this.createShippingDocument({
      orderSn,
      packageNumber,
      trackingNumber,
      shippingDocumentType,
    });

    await this.waitForShippingDocumentReady({
      orderSn,
      packageNumber,
      shippingDocumentType,
    });

    const pdfBuffer = await this.fetchShippingDocumentPdf({
      orderSn,
      packageNumber,
      shippingDocumentType,
    });

    this.logger.info(
      {
        orderSn,
        trackingNumber: trackingNumber ?? null,
        shippingDocumentType,
        bytes: pdfBuffer.byteLength,
      },
      'Downloaded official Shopee Air Waybill PDF',
    );

    return {
      pdfBuffer,
      filename,
      trackingNumber,
      shippingDocumentType,
    };
  }

  public buildMockOrderDetail(orderSn: string): ShopeeOrderDetail {
    const nowSec = Math.floor(Date.now() / 1000);
    return {
      order_sn: orderSn,
      order_status: 'READY_TO_SHIP',
      buyer_username: 'khach_hang_test',
      create_time: nowSec - 120,
      pay_time: nowSec - 60,
      total_amount: 250000,
      currency: 'VND',
      shipping_carrier: 'SPX Express',
      message_to_seller: 'Giao giờ hành chính giúp mình nhé!',
      item_list: [
        {
          item_id: 100001,
          item_name: 'Áo thun cotton oversize local brand',
          model_id: 200001,
          model_name: 'Trắng - Size L',
          model_quantity_purchased: 2,
          model_discounted_price: 110000,
        },
        {
          item_id: 100002,
          item_name: 'Tất cổ cao thể thao basic',
          model_quantity_purchased: 1,
          model_discounted_price: 30000,
        },
      ],
      recipient_address: {
        name: 'Nguyễn Văn A',
        city: 'TP. Hồ Chí Minh',
      },
    };
  }

  private async pollTrackingNumber(
    orderSn: string,
    packageNumber?: string,
  ): Promise<string | undefined> {
    for (let attempt = 1; attempt <= TRACKING_POLL_ATTEMPTS; attempt++) {
      const query: Record<string, string> = { order_sn: orderSn };
      if (packageNumber) {
        query.package_number = packageNumber;
      }

      const res = await this.requestShopJson<ShopeeTrackingNumberApiResponse>({
        method: 'GET',
        path: GET_TRACKING_NUMBER_PATH,
        query,
        operationName: 'get_tracking_number',
      });

      const tracking = (
        res.response?.tracking_number ??
        res.response?.first_mile_tracking_number ??
        ''
      ).trim();

      if (tracking) {
        return tracking;
      }

      if (attempt < TRACKING_POLL_ATTEMPTS) {
        this.logger.debug(
          { orderSn, attempt },
          'Tracking number not yet assigned by 3PL; waiting before retry',
        );
        await delay(TRACKING_POLL_INTERVAL_MS);
      }
    }

    return undefined;
  }

  private async resolveShippingDocumentType(
    orderSn: string,
    packageNumber: string | undefined,
    preference: ShippingDocumentPreference,
  ): Promise<string> {
    const orderEntry: Record<string, string> = { order_sn: orderSn };
    if (packageNumber) {
      orderEntry.package_number = packageNumber;
    }

    try {
      const res = await this.requestShopJson<ShopeeShippingDocParamApiResponse>({
        method: 'POST',
        path: GET_SHIPPING_DOC_PARAM_PATH,
        body: { order_list: [orderEntry] },
        operationName: 'get_shipping_document_parameter',
      });

      const item = res.response?.result_list?.[0];
      const selectable = item?.selectable_shipping_document_type ?? [];
      const suggested = item?.suggest_shipping_document_type?.trim();

      if (preference !== 'AUTO') {
        if (selectable.length === 0 || selectable.includes(preference)) {
          return preference;
        }
        this.logger.warn(
          { orderSn, preference, selectable },
          'Preferred shipping document type not supported by carrier; falling back automatically',
        );
      }

      if (selectable.includes('THERMAL_AIR_WAYBILL')) {
        return 'THERMAL_AIR_WAYBILL';
      }

      const thermalVariant = selectable.find((t) =>
        t.toUpperCase().includes('THERMAL'),
      );
      if (thermalVariant) {
        return thermalVariant;
      }

      if (suggested) {
        return suggested;
      }

      if (selectable[0]) {
        return selectable[0];
      }
    } catch (err) {
      this.logger.warn(
        { err, orderSn },
        'get_shipping_document_parameter failed; falling back to default document type',
      );
    }

    return preference === 'NORMAL_AIR_WAYBILL'
      ? 'NORMAL_AIR_WAYBILL'
      : 'THERMAL_AIR_WAYBILL';
  }

  private async createShippingDocument(params: {
    orderSn: string;
    packageNumber?: string;
    trackingNumber?: string;
    shippingDocumentType: string;
  }): Promise<void> {
    const entry: Record<string, string> = {
      order_sn: params.orderSn,
      shipping_document_type: params.shippingDocumentType,
    };
    if (params.packageNumber) {
      entry.package_number = params.packageNumber;
    }
    if (params.trackingNumber) {
      entry.tracking_number = params.trackingNumber;
    }

    const res = await this.requestShopJson<ShopeeCreateShippingDocApiResponse>({
      method: 'POST',
      path: CREATE_SHIPPING_DOC_PATH,
      body: { order_list: [entry] },
      operationName: 'create_shipping_document',
    });

    const item = res.response?.result_list?.[0];
    if (item?.fail_error) {
      throw new ShopeeApiError(
        `Shopee create_shipping_document failed: ${item.fail_message || item.fail_error}`,
        { code: item.fail_error, requestId: res.request_id },
      );
    }
  }

  private async waitForShippingDocumentReady(params: {
    orderSn: string;
    packageNumber?: string;
    shippingDocumentType: string;
  }): Promise<void> {
    const entry: Record<string, string> = {
      order_sn: params.orderSn,
      shipping_document_type: params.shippingDocumentType,
    };
    if (params.packageNumber) {
      entry.package_number = params.packageNumber;
    }

    for (let attempt = 1; attempt <= WAYBILL_READY_POLL_ATTEMPTS; attempt++) {
      const res = await this.requestShopJson<ShopeeShippingDocResultApiResponse>({
        method: 'POST',
        path: GET_SHIPPING_DOC_RESULT_PATH,
        body: { order_list: [entry] },
        operationName: 'get_shipping_document_result',
      });

      const item = res.response?.result_list?.[0];
      const status = (item?.status ?? '').toUpperCase();

      if (status === 'READY') {
        return;
      }

      if (status === 'FAILED' || item?.fail_error) {
        throw new ShopeeApiError(
          `Shopee shipping document generation failed: ${item?.fail_message || item?.fail_error || 'FAILED'}`,
          { code: item?.fail_error, requestId: res.request_id },
        );
      }

      if (attempt < WAYBILL_READY_POLL_ATTEMPTS) {
        await delay(WAYBILL_READY_POLL_INTERVAL_MS);
      }
    }

    throw new ShopeeApiError(
      `Timed out waiting for Shopee shipping document to become READY (order_sn=${params.orderSn})`,
    );
  }

  private async fetchShippingDocumentPdf(params: {
    orderSn: string;
    packageNumber?: string;
    shippingDocumentType: string;
  }): Promise<Buffer> {
    const entry: Record<string, string> = {
      order_sn: params.orderSn,
      shipping_document_type: params.shippingDocumentType,
    };
    if (params.packageNumber) {
      entry.package_number = params.packageNumber;
    }

    const response = await this.executeSignedShopFetch({
      method: 'POST',
      path: DOWNLOAD_SHIPPING_DOC_PATH,
      body: { order_list: [entry] },
      acceptHeader: 'application/pdf, application/json',
      operationName: 'download_shipping_document',
    });

    const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
    const rawBuffer = Buffer.from(await response.arrayBuffer());

    // Verify PDF magic header (%PDF-); if Shopee returned a JSON error body with HTTP 200, surface it cleanly
    const isPdf =
      rawBuffer.byteLength >= 5 &&
      rawBuffer.subarray(0, 5).toString('ascii') === '%PDF-';

    if (!response.ok || contentType.includes('application/json') || !isPdf) {
      let parsedErr: ShopeeBaseApiResponse = {};
      try {
        parsedErr = JSON.parse(rawBuffer.toString('utf8')) as ShopeeBaseApiResponse;
      } catch {
        // Not JSON
      }

      throw new ShopeeApiError(
        `Shopee download_shipping_document failed: ${parsedErr.message || parsedErr.error || `HTTP ${response.status} (invalid PDF response)`}`,
        {
          code: parsedErr.error,
          statusCode: response.status,
          requestId: parsedErr.request_id,
        },
      );
    }

    return rawBuffer;
  }

  private async requestShopJson<T extends ShopeeBaseApiResponse>(params: {
    method: 'GET' | 'POST';
    path: string;
    query?: Record<string, string>;
    body?: Record<string, unknown>;
    operationName: string;
  }): Promise<T> {
    const { partnerId, partnerKey, shopId } = this.requireShopCredentials();
    let tokenState = await this.getValidTokens();

    for (let attempt = 0; attempt < 2; attempt++) {
      const url = this.buildSignedShopUrl(
        partnerId,
        partnerKey,
        shopId,
        tokenState.accessToken,
        params.path,
        params.query,
      );

      const response = await fetch(url, {
        method: params.method,
        headers: {
          accept: 'application/json',
          ...(params.body ? { 'content-type': 'application/json' } : {}),
        },
        body: params.body ? JSON.stringify(params.body) : undefined,
        signal: AbortSignal.timeout(SHOPEE_HTTP_TIMEOUT_MS),
      });

      const payload = (await response.json().catch(() => ({}))) as T;

      if (
        attempt === 0 &&
        isShopeeAuthError(response.status, payload.error, payload.message)
      ) {
        this.logger.warn(
          {
            operation: params.operationName,
            status: response.status,
            shopeeError: payload.error,
          },
          'Shopee access token rejected; refreshing token and retrying request',
        );
        tokenState = await this.refreshAccessToken(tokenState.refreshToken);
        continue;
      }

      if (!response.ok || (payload.error && payload.error !== '')) {
        throw new ShopeeApiError(
          `Shopee ${params.operationName} failed: ${payload.message || payload.error || `HTTP ${response.status}`}`,
          {
            code: payload.error,
            statusCode: response.status,
            requestId: payload.request_id,
          },
        );
      }

      return payload;
    }

    throw new ShopeeApiError(
      `Shopee ${params.operationName} failed after token refresh`,
    );
  }

  private async executeSignedShopFetch(params: {
    method: 'GET' | 'POST';
    path: string;
    query?: Record<string, string>;
    body?: Record<string, unknown>;
    acceptHeader?: string;
    operationName: string;
  }): Promise<Response> {
    const { partnerId, partnerKey, shopId } = this.requireShopCredentials();
    let tokenState = await this.getValidTokens();

    for (let attempt = 0; attempt < 2; attempt++) {
      const url = this.buildSignedShopUrl(
        partnerId,
        partnerKey,
        shopId,
        tokenState.accessToken,
        params.path,
        params.query,
      );

      const response = await fetch(url, {
        method: params.method,
        headers: {
          accept: params.acceptHeader ?? 'application/json',
          ...(params.body ? { 'content-type': 'application/json' } : {}),
        },
        body: params.body ? JSON.stringify(params.body) : undefined,
        signal: AbortSignal.timeout(SHOPEE_HTTP_TIMEOUT_MS),
      });

      if (attempt === 0 && (response.status === 401 || response.status === 403)) {
        this.logger.warn(
          { operation: params.operationName, status: response.status },
          'Shopee binary request unauthorized; refreshing token and retrying',
        );
        tokenState = await this.refreshAccessToken(tokenState.refreshToken);
        continue;
      }

      return response;
    }

    throw new ShopeeApiError(
      `Shopee ${params.operationName} failed after token refresh`,
    );
  }

  private buildSignedShopUrl(
    partnerId: string,
    partnerKey: string,
    shopId: string,
    accessToken: string,
    path: string,
    query?: Record<string, string>,
  ): URL {
    const timestamp = Math.floor(Date.now() / 1000);
    const sign = this.signShopApi(
      partnerId,
      partnerKey,
      path,
      timestamp,
      accessToken,
      shopId,
    );

    const url = new URL(`${this.apiBaseUrl}${path}`);
    url.searchParams.set('partner_id', partnerId);
    url.searchParams.set('timestamp', String(timestamp));
    url.searchParams.set('access_token', accessToken);
    url.searchParams.set('shop_id', shopId);
    url.searchParams.set('sign', sign);

    if (query) {
      for (const [k, v] of Object.entries(query)) {
        url.searchParams.set(k, v);
      }
    }

    return url;
  }

  private async getValidTokens(): Promise<ShopeeTokenState> {
    let stored = await this.storage.get<ShopeeTokenState>(
      SHOPEE_TOKENS_STORAGE_KEY,
    );

    if (!stored) {
      if (!this.seedRefreshToken && !this.seedAccessToken) {
        throw new ShopeeApiError(
          'Shopee OAuth tokens are not configured (set SHOPEE_ACCESS_TOKEN and SHOPEE_REFRESH_TOKEN)',
        );
      }

      stored = {
        accessToken: this.seedAccessToken ?? '',
        refreshToken: this.seedRefreshToken ?? '',
        expiresAt: this.seedAccessToken
          ? Date.now() + SEEDED_TOKEN_DEFAULT_TTL_MS
          : 0,
        updatedAt: Date.now(),
      };

      await this.storage.set(SHOPEE_TOKENS_STORAGE_KEY, stored);
      this.logger.info('Seeded Shopee OAuth tokens into storage');
    }

    const remainingMs = stored.expiresAt - Date.now();
    if (!stored.accessToken || remainingMs <= TOKEN_REFRESH_BUFFER_MS) {
      if (!stored.refreshToken) {
        throw new ShopeeApiError(
          'Shopee access token is expiring/missing and refresh_token is unavailable',
        );
      }
      return this.refreshAccessToken(stored.refreshToken);
    }

    return stored;
  }

  private async refreshAccessToken(
    refreshToken: string,
  ): Promise<ShopeeTokenState> {
    if (this.refreshPromise) {
      return this.refreshPromise;
    }

    this.refreshPromise = this.executeTokenRefresh(refreshToken).finally(() => {
      this.refreshPromise = null;
    });

    return this.refreshPromise;
  }

  private async executeTokenRefresh(
    refreshToken: string,
  ): Promise<ShopeeTokenState> {
    const { partnerId, partnerKey, shopId } = this.requireShopCredentials();
    const partnerIdNum = Number(partnerId);
    const shopIdNum = Number(shopId);

    if (!Number.isSafeInteger(partnerIdNum) || !Number.isSafeInteger(shopIdNum)) {
      throw new ShopeeApiError(
        'SHOPEE_PARTNER_ID and SHOPEE_SHOP_ID must be valid integer IDs',
      );
    }

    const timestamp = Math.floor(Date.now() / 1000);
    const sign = this.signPublicApi(
      partnerId,
      partnerKey,
      ACCESS_TOKEN_REFRESH_PATH,
      timestamp,
    );

    const url = new URL(`${this.apiBaseUrl}${ACCESS_TOKEN_REFRESH_PATH}`);
    url.searchParams.set('partner_id', partnerId);
    url.searchParams.set('timestamp', String(timestamp));
    url.searchParams.set('sign', sign);

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify({
        refresh_token: refreshToken,
        partner_id: partnerIdNum,
        shop_id: shopIdNum,
      }),
      signal: AbortSignal.timeout(SHOPEE_HTTP_TIMEOUT_MS),
    });

    const payload = (await response
      .json()
      .catch(() => ({}))) as ShopeeRefreshTokenResponse;

    if (
      !response.ok ||
      (payload.error && payload.error !== '') ||
      !payload.access_token ||
      !payload.refresh_token
    ) {
      throw new ShopeeApiError(
        `Shopee token refresh failed: ${payload.message || payload.error || `HTTP ${response.status}`}`,
        {
          code: payload.error,
          statusCode: response.status,
          requestId: payload.request_id,
        },
      );
    }

    const expireInSeconds =
      typeof payload.expire_in === 'number' && payload.expire_in > 0
        ? payload.expire_in
        : 14_400;

    const updated: ShopeeTokenState = {
      accessToken: payload.access_token,
      refreshToken: payload.refresh_token,
      expiresAt: Date.now() + expireInSeconds * 1000,
      updatedAt: Date.now(),
    };

    await this.storage.set(SHOPEE_TOKENS_STORAGE_KEY, updated);
    this.logger.info(
      { expireInSeconds },
      'Refreshed and persisted Shopee OAuth v2 tokens',
    );

    return updated;
  }

  private requireShopCredentials(): {
    partnerId: string;
    partnerKey: string;
    shopId: string;
  } {
    if (!this.partnerId || !this.partnerKey || !this.shopId) {
      throw new ShopeeApiError(
        'Missing Shopee credentials (SHOPEE_PARTNER_ID, SHOPEE_PARTNER_KEY, SHOPEE_SHOP_ID)',
      );
    }

    return {
      partnerId: this.partnerId,
      partnerKey: this.partnerKey,
      shopId: this.shopId,
    };
  }

  private signPublicApi(
    partnerId: string,
    partnerKey: string,
    path: string,
    timestamp: number,
  ): string {
    const baseString = `${partnerId}${path}${timestamp}`;
    return createHmac('sha256', partnerKey)
      .update(baseString, 'utf8')
      .digest('hex');
  }

  private signShopApi(
    partnerId: string,
    partnerKey: string,
    path: string,
    timestamp: number,
    accessToken: string,
    shopId: string,
  ): string {
    const baseString = `${partnerId}${path}${timestamp}${accessToken}${shopId}`;
    return createHmac('sha256', partnerKey)
      .update(baseString, 'utf8')
      .digest('hex');
  }
}
