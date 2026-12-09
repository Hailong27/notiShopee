import type {
  ShopeeOrderDetail,
  ShopeeOrderItem,
} from '../services/shopee.service.js';

export interface NormalizedPancakeOrder {
  orderSn: string;
  orderStatus: string;
  rawStatus: string | number | null;
  isShopeeOrder: boolean;
  eventTimeMs: number;
  trackingNumber?: string;
  shippingLabelUrl?: string;
  orderDetail: ShopeeOrderDetail;
}

type UnknownRecord = Record<string, unknown>;

function asRecord(value: unknown): UnknownRecord | null {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as UnknownRecord;
  }
  return null;
}

function asNonEmptyString(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return undefined;
}

function asFiniteNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return undefined;
}

function parseTimestampMs(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    // Distinguish Unix seconds (< 1e12) from milliseconds (>= 1e12)
    return value < 1_000_000_000_000 ? value * 1000 : value;
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const asNum = Number(value);
    if (Number.isFinite(asNum) && asNum > 0) {
      return asNum < 1_000_000_000_000 ? asNum * 1000 : asNum;
    }
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return undefined;
}

function detectShopeeOrder(order: UnknownRecord): boolean {
  const platform = asNonEmptyString(order.platform)?.toLowerCase() ?? '';
  if (platform.includes('shopee')) {
    return true;
  }

  const sourceName =
    asNonEmptyString(order.order_sources_name)?.toLowerCase() ?? '';
  if (sourceName.includes('shopee')) {
    return true;
  }

  if (
    asNonEmptyString(order.shopee_status) ||
    asNonEmptyString(order.shopee_order_sn) ||
    asNonEmptyString(order.marketplace_order_id)
  ) {
    return true;
  }

  const rawSources = order.order_sources;
  if (typeof rawSources === 'string') {
    const lowered = rawSources.toLowerCase();
    if (lowered.includes('shopee') || lowered === '-7') {
      return true;
    }
  } else if (Array.isArray(rawSources)) {
    for (const src of rawSources) {
      const rec = asRecord(src);
      const key = asNonEmptyString(rec?.key)?.toLowerCase() ?? '';
      const name = asNonEmptyString(rec?.name)?.toLowerCase() ?? '';
      if (key.includes('shopee') || name.includes('shopee')) {
        return true;
      }
    }
  }

  return false;
}

const KNOWN_SHOPEE_STATUSES = new Set([
  'UNPAID',
  'READY_TO_SHIP',
  'PROCESSED',
  'SHIPPED',
  'TO_CONFIRM_RECEIVE',
  'COMPLETED',
  'CANCELLED',
  'IN_CANCEL',
  'TO_RETURN',
]);

export function normalizePancakeStatus(order: UnknownRecord): string {
  const explicit = (
    asNonEmptyString(order.shopee_status) ??
    asNonEmptyString(order.marketplace_status) ??
    ''
  ).toUpperCase();

  if (explicit && KNOWN_SHOPEE_STATUSES.has(explicit)) {
    return explicit;
  }

  const numericStatus = asFiniteNumber(order.status);
  switch (numericStatus) {
    case 0:
    case 1:
      return 'READY_TO_SHIP';
    case 4:
    case 5:
    case 6:
    case 8:
      return 'PROCESSED';
    case 9:
      return 'SHIPPED';
    case 11:
      return 'TO_CONFIRM_RECEIVE';
    case 20:
      return 'COMPLETED';
    case 16:
    case 17:
      return 'CANCELLED';
    default:
      return 'UNKNOWN';
  }
}

function extractVariationModelName(item: UnknownRecord): string | undefined {
  const direct = asNonEmptyString(item.variation_name);
  if (direct) {
    return direct;
  }

  const varInfo = asRecord(item.variation_info);
  const fields = varInfo?.fields;
  if (Array.isArray(fields)) {
    const values = fields
      .map((field) => {
        const rec = asRecord(field);
        return asNonEmptyString(rec?.value);
      })
      .filter((v): v is string => Boolean(v));
    if (values.length > 0) {
      return values.join(' - ');
    }
  }

  return undefined;
}

function mapPancakeItems(rawItems: unknown): ShopeeOrderItem[] {
  if (!Array.isArray(rawItems)) {
    return [];
  }

  const items: ShopeeOrderItem[] = [];
  rawItems.forEach((raw, index) => {
    const item = asRecord(raw);
    if (!item) {
      return;
    }

    const varInfo = asRecord(item.variation_info);
    const itemName =
      asNonEmptyString(varInfo?.name) ??
      asNonEmptyString(item.name) ??
      asNonEmptyString(item.product_name) ??
      'Sản phẩm';

    const modelName = extractVariationModelName(item);
    const quantity = Math.max(1, Math.round(asFiniteNumber(item.quantity) ?? 1));
    const price =
      asFiniteNumber(item.retail_price) ??
      asFiniteNumber(varInfo?.retail_price) ??
      asFiniteNumber(item.price);

    items.push({
      item_id: index + 1,
      item_name: itemName,
      model_name: modelName,
      model_quantity_purchased: quantity,
      model_discounted_price: price,
    });
  });

  return items;
}

export function parsePancakeWebhookOrder(
  payload: unknown,
): NormalizedPancakeOrder | null {
  const root = asRecord(payload);
  if (!root) {
    return null;
  }

  // Pancake POS may wrap order inside `data` or `order`, or send the order object at root
  const order = asRecord(root.data) ?? asRecord(root.order) ?? root;
  const partner = asRecord(order.partner);
  const address =
    asRecord(order.shipping_address) ?? asRecord(order.shop_customer_address);

  const orderSn =
    asNonEmptyString(order.marketplace_order_id) ??
    asNonEmptyString(order.shopee_order_sn) ??
    asNonEmptyString(order.marketplace_id) ??
    asNonEmptyString(order.ecommerce_id) ??
    asNonEmptyString(order.partner_order_id) ??
    asNonEmptyString(order.display_id) ??
    asNonEmptyString(order.id) ??
    asNonEmptyString(order.system_id);

  if (!orderSn) {
    return null;
  }

  const orderStatus = normalizePancakeStatus(order);
  const rawStatus =
    typeof order.status === 'number' || typeof order.status === 'string'
      ? order.status
      : null;

  const trackingNumber =
    asNonEmptyString(partner?.extend_code) ??
    asNonEmptyString(order.shipping_code) ??
    asNonEmptyString(order.tracking_code) ??
    asNonEmptyString(order.extend_code);

  const rawLabelUrl =
    asNonEmptyString(partner?.print_url) ??
    asNonEmptyString(order.shipping_label_url) ??
    asNonEmptyString(order.label_url) ??
    asNonEmptyString(order.print_url);
  const shippingLabelUrl =
    rawLabelUrl && /^https?:\/\//i.test(rawLabelUrl) ? rawLabelUrl : undefined;

  const carrier =
    asNonEmptyString(partner?.partner_name) ??
    asNonEmptyString(order.shipping_partner_name) ??
    asNonEmptyString(order.carrier_name) ??
    'Đơn vị vận chuyển Shopee';

  const totalAmount =
    asFiniteNumber(order.total_price_after_sub_discount) ??
    asFiniteNumber(order.total_price) ??
    asFiniteNumber(partner?.cod) ??
    asFiniteNumber(order.cod) ??
    asFiniteNumber(order.order_total) ??
    0;

  const note =
    asNonEmptyString(order.note) ??
    asNonEmptyString(order.note_print) ??
    asNonEmptyString(order.customer_note);

  const createdMs =
    parseTimestampMs(order.inserted_at) ??
    parseTimestampMs(order.created_at) ??
    Date.now();
  const eventTimeMs =
    parseTimestampMs(order.updated_at) ??
    parseTimestampMs(root.timestamp) ??
    createdMs;

  const orderDetail: ShopeeOrderDetail = {
    order_sn: orderSn,
    order_status: orderStatus,
    buyer_username:
      asNonEmptyString(order.bill_full_name) ??
      asNonEmptyString(address?.full_name),
    create_time: Math.floor(createdMs / 1000),
    total_amount: totalAmount,
    currency: 'VND',
    shipping_carrier: carrier,
    message_to_seller: note,
    item_list: mapPancakeItems(order.items),
    recipient_address: address
      ? {
          name: asNonEmptyString(address.full_name),
          full_address: asNonEmptyString(address.full_address),
          city: asNonEmptyString(address.province),
        }
      : undefined,
  };

  return {
    orderSn,
    orderStatus,
    rawStatus,
    isShopeeOrder: detectShopeeOrder(order),
    eventTimeMs,
    trackingNumber,
    shippingLabelUrl,
    orderDetail,
  };
}
