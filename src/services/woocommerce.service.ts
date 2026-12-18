import { createHmac, timingSafeEqual } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';

const WOO_HTTP_TIMEOUT_MS = 15_000;

export interface WooAddress {
  first_name?: string;
  last_name?: string;
  company?: string;
  address_1?: string;
  address_2?: string;
  city?: string;
  state?: string;
  postcode?: string;
  country?: string;
  email?: string;
  phone?: string;
}

export interface WooLineItemMeta {
  key?: string;
  display_key?: string;
  value?: unknown;
  display_value?: unknown;
}

export interface WooLineItem {
  id?: number;
  name?: string;
  product_id?: number;
  variation_id?: number;
  quantity?: number;
  total?: string;
  subtotal?: string;
  price?: number | string;
  sku?: string;
  meta_data?: WooLineItemMeta[];
}

export interface WooOrderPayload {
  id: number;
  number?: string;
  status?: string;
  currency?: string;
  date_created?: string;
  date_created_gmt?: string;
  total?: string | number;
  payment_method?: string;
  payment_method_title?: string;
  customer_note?: string;
  billing?: WooAddress;
  shipping?: WooAddress;
  line_items?: WooLineItem[];
}

export interface WooOrderSummary {
  id: number;
  number: string;
  status: string;
  total: number;
  currency: string;
  dateCreatedGmt?: string;
  dateCreated?: string;
  paymentMethodTitle: string;
  customerName: string;
  customerPhone: string;
  shippingAddress: string;
  customerNote: string;
  items: Array<{
    name: string;
    variation?: string;
    quantity: number;
  }>;
  adminUrl?: string;
}

export class WooCommerceApiError extends Error {
  public readonly statusCode?: number;

  constructor(message: string, statusCode?: number) {
    super(message);
    this.name = 'WooCommerceApiError';
    this.statusCode = statusCode;
  }
}

export interface WooCommerceServiceOptions {
  logger: FastifyBaseLogger;
  siteUrl?: string;
  consumerKey?: string;
  consumerSecret?: string;
  webhookSecret?: string;
}

function joinNonEmpty(parts: Array<string | undefined>, sep: string): string {
  return parts
    .map((p) => (p ?? '').trim())
    .filter((p) => p.length > 0)
    .join(sep);
}

function extractItemVariation(item: WooLineItem): string | undefined {
  if (!Array.isArray(item.meta_data)) {
    return undefined;
  }

  const values: string[] = [];
  for (const meta of item.meta_data) {
    const key = String(meta.key ?? '');
    if (!key || key.startsWith('_')) {
      continue;
    }
    const rawVal = meta.display_value ?? meta.value;
    if (typeof rawVal === 'string' && rawVal.trim()) {
      const cleaned = rawVal.replace(/<[^>]+>/g, '').trim();
      if (cleaned) {
        values.push(cleaned);
      }
    }
  }

  return values.length > 0 ? values.join(' - ') : undefined;
}

export function normalizeWooOrder(
  order: WooOrderPayload,
  siteUrl?: string,
): WooOrderSummary {
  const billing = order.billing;
  const shipping = order.shipping;

  const customerName =
    joinNonEmpty([billing?.first_name, billing?.last_name], ' ') ||
    joinNonEmpty([shipping?.first_name, shipping?.last_name], ' ') ||
    'Khách hàng Website';

  const customerPhone =
    (billing?.phone ?? shipping?.phone ?? '').trim();

  const shippingAddress =
    joinNonEmpty(
      [
        shipping?.address_1 || billing?.address_1,
        shipping?.address_2 || billing?.address_2,
        shipping?.city || billing?.city,
        shipping?.state || billing?.state,
      ],
      ', ',
    );

  const items = (order.line_items ?? []).map((item) => ({
    name: (item.name ?? 'Sản phẩm').trim(),
    variation: extractItemVariation(item),
    quantity: Math.max(1, Math.round(Number(item.quantity ?? 1) || 1)),
  }));

  const parsedTotal = Number(order.total ?? 0);
  const cleanSiteUrl = siteUrl?.replace(/\/+$/, '');

  return {
    id: order.id,
    number: String(order.number ?? order.id),
    status: (order.status ?? 'pending').toLowerCase(),
    total: Number.isFinite(parsedTotal) ? parsedTotal : 0,
    currency: (order.currency ?? 'VND').toUpperCase(),
    dateCreatedGmt: order.date_created_gmt,
    dateCreated: order.date_created,
    paymentMethodTitle:
      (order.payment_method_title ?? order.payment_method ?? '').trim() ||
      'Chưa rõ phương thức',
    customerName,
    customerPhone,
    shippingAddress,
    customerNote: (order.customer_note ?? '').trim(),
    items,
    adminUrl: cleanSiteUrl
      ? `${cleanSiteUrl}/wp-admin/post.php?post=${order.id}&action=edit`
      : undefined,
  };
}

export class WooCommerceService {
  private readonly logger: FastifyBaseLogger;
  public readonly siteUrl?: string;
  private readonly consumerKey?: string;
  private readonly consumerSecret?: string;
  private readonly webhookSecret?: string;

  constructor(options: WooCommerceServiceOptions) {
    this.logger = options.logger;
    this.siteUrl = options.siteUrl?.trim().replace(/\/+$/, '') || undefined;
    this.consumerKey = options.consumerKey?.trim() || undefined;
    this.consumerSecret = options.consumerSecret?.trim() || undefined;
    this.webhookSecret = options.webhookSecret?.trim() || undefined;
  }

  public isApiConfigured(): boolean {
    return Boolean(this.siteUrl && this.consumerKey && this.consumerSecret);
  }

  public hasWebhookSecret(): boolean {
    return Boolean(this.webhookSecret);
  }

  /**
   * Verifies WooCommerce `X-WC-Webhook-Signature` header:
   * Base64-encoded HMAC-SHA256 of exact rawBody signed with WOO_WEBHOOK_SECRET.
   */
  public verifyWebhookSignature(
    rawBody: string,
    signatureHeader?: string,
  ): boolean {
    if (!this.webhookSecret) {
      return true;
    }

    if (!signatureHeader) {
      return false;
    }

    const received = signatureHeader.trim();
    if (!received) {
      return false;
    }

    const expected = createHmac('sha256', this.webhookSecret)
      .update(rawBody, 'utf8')
      .digest('base64');

    const expectedBuf = Buffer.from(expected, 'utf8');
    const receivedBuf = Buffer.from(received, 'utf8');

    if (expectedBuf.length !== receivedBuf.length) {
      return false;
    }

    return timingSafeEqual(expectedBuf, receivedBuf);
  }

  public async listOrders(options?: {
    statuses?: string[];
    perPage?: number;
    after?: string;
    before?: string;
  }): Promise<WooOrderSummary[]> {
    const { siteUrl, authHeader } = this.requireApiCredentials();
    const statuses = options?.statuses?.length
      ? options.statuses
      : ['on-hold', 'pending'];
    const perPage = Math.min(50, Math.max(1, options?.perPage ?? 20));

    const url = new URL(`${siteUrl}/wp-json/wc/v3/orders`);
    url.searchParams.set('status', statuses.join(','));
    url.searchParams.set('per_page', String(perPage));
    url.searchParams.set('orderby', 'date');
    url.searchParams.set('order', 'desc');
    if (options?.after) {
      url.searchParams.set('after', options.after);
    }
    if (options?.before) {
      url.searchParams.set('before', options.before);
    }

    const response = await fetch(url, {
      method: 'GET',
      headers: {
        accept: 'application/json',
        authorization: authHeader,
      },
      signal: AbortSignal.timeout(WOO_HTTP_TIMEOUT_MS),
    });

    const data = (await response.json().catch(() => null)) as
      | WooOrderPayload[]
      | { message?: string; code?: string }
      | null;

    if (!response.ok || !Array.isArray(data)) {
      const errMsg =
        data && !Array.isArray(data) && data.message
          ? data.message
          : `HTTP ${response.status}`;
      throw new WooCommerceApiError(
        `WooCommerce listOrders failed: ${errMsg}`,
        response.status,
      );
    }

    return data.map((order) => normalizeWooOrder(order, siteUrl));
  }

  public async updateOrderStatus(
    orderId: number | string,
    status: string,
  ): Promise<WooOrderSummary> {
    const { siteUrl, authHeader } = this.requireApiCredentials();
    const cleanId = String(orderId).trim();
    if (!/^\d+$/.test(cleanId)) {
      throw new WooCommerceApiError('Invalid WooCommerce order ID', 400);
    }

    const url = `${siteUrl}/wp-json/wc/v3/orders/${cleanId}`;
    const response = await fetch(url, {
      method: 'PUT',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        authorization: authHeader,
      },
      body: JSON.stringify({ status: status.trim().toLowerCase() }),
      signal: AbortSignal.timeout(WOO_HTTP_TIMEOUT_MS),
    });

    const data = (await response.json().catch(() => null)) as
      | (WooOrderPayload & { message?: string })
      | null;

    if (!response.ok || !data || typeof data.id !== 'number') {
      const errMsg = data?.message || `HTTP ${response.status}`;
      throw new WooCommerceApiError(
        `WooCommerce updateOrderStatus failed: ${errMsg}`,
        response.status,
      );
    }

    const normalized = normalizeWooOrder(data, siteUrl);
    this.logger.info(
      { orderId: normalized.id, status: normalized.status },
      'Updated WooCommerce order status via REST API v3',
    );
    return normalized;
  }

  private requireApiCredentials(): { siteUrl: string; authHeader: string } {
    if (!this.siteUrl || !this.consumerKey || !this.consumerSecret) {
      throw new WooCommerceApiError(
        'WooCommerce REST API is not configured (set WOO_SITE_URL, WOO_CONSUMER_KEY, WOO_CONSUMER_SECRET)',
        503,
      );
    }

    const encoded = Buffer.from(
      `${this.consumerKey}:${this.consumerSecret}`,
      'utf8',
    ).toString('base64');

    return {
      siteUrl: this.siteUrl,
      authHeader: `Basic ${encoded}`,
    };
  }
}
