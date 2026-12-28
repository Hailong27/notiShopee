import type { ShopeeOrderDetail } from '../services/shopee.service.js';
import type { WooOrderSummary } from '../services/woocommerce.service.js';

const VIETNAM_TIMEZONE = 'Asia/Ho_Chi_Minh';

export function formatVnd(amount: number): string {
  const safeAmount = Number.isFinite(amount) ? Math.round(amount) : 0;
  const formatted = safeAmount
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${formatted}đ`;
}

const WEEKDAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

export function getVietnamDateParts(timestampMs = Date.now()): {
  dateKey: string;
  dateLabel: string;
  dayOfWeek: number;
  hour: number;
  minute: number;
  formatted: string;
} {
  const date = new Date(timestampMs);
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: VIETNAM_TIMEZONE,
    weekday: 'short',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);

  const get = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((p) => p.type === type)?.value ?? '00';

  const weekdayStr = get('weekday');
  const year = get('year');
  const month = get('month');
  const day = get('day');
  const hourStr = get('hour');
  const minuteStr = get('minute');
  const rawHour = Number(hourStr);
  const hour = rawHour === 24 ? 0 : rawHour;

  return {
    dateKey: `${year}-${month}-${day}`,
    dateLabel: `${day}/${month}/${year}`,
    dayOfWeek: WEEKDAY_MAP[weekdayStr] ?? 0,
    hour,
    minute: Number(minuteStr),
    formatted: `${String(hour).padStart(2, '0')}:${minuteStr} ${day}/${month}/${year}`,
  };
}

export function getWeeklyReportWindow(
  nowMs = Date.now(),
  windowDays = 7,
): {
  startMs: number;
  endMs: number;
  startLabel: string;
  endLabel: string;
  rangeLabel: string;
} {
  const days = Math.max(1, Math.round(windowDays));
  const todayParts = getVietnamDateParts(nowMs);
  const todayMidnightVnMs = Date.parse(`${todayParts.dateKey}T00:00:00+07:00`);
  const dayMs = 24 * 60 * 60 * 1000;

  const startMs = todayMidnightVnMs - days * dayMs;
  const endMs = todayMidnightVnMs - 1; // 23:59:59.999 of yesterday in VN
  const startLabel = getVietnamDateParts(startMs).dateLabel;
  const endLabel = getVietnamDateParts(endMs).dateLabel;

  return {
    startMs,
    endMs,
    startLabel,
    endLabel,
    rangeLabel: `${startLabel} - ${endLabel}`,
  };
}

export function formatVietnamTime(unixSeconds?: number): string {
  const ms =
    typeof unixSeconds === 'number' &&
    Number.isFinite(unixSeconds) &&
    unixSeconds > 0
      ? unixSeconds * 1000
      : Date.now();

  return getVietnamDateParts(ms).formatted;
}

export function summarizeOrderItems(order?: ShopeeOrderDetail): string {
  const items = order?.item_list ?? [];
  if (items.length === 0) {
    return '';
  }

  const first = items[0];
  if (!first) {
    return '';
  }

  const firstName = first.item_name?.trim() || 'Sản phẩm';
  const qty = first.model_quantity_purchased ?? 1;
  const extraCount = items.length - 1;

  if (extraCount > 0) {
    return `${firstName} x${qty} (+${extraCount} SP khác)`;
  }
  return `${firstName} x${qty}`;
}

export function buildOrderLink(orderSn: string, template: string): string {
  return template.replaceAll('{order_sn}', encodeURIComponent(orderSn));
}

function appendItemLines(lines: string[], order: ShopeeOrderDetail): void {
  const items = order.item_list ?? [];
  if (items.length > 0) {
    lines.push('📋 Sản phẩm:');
    for (const item of items) {
      const name = item.item_name?.trim() || 'Sản phẩm không rõ tên';
      const model = item.model_name?.trim();
      const qty = item.model_quantity_purchased ?? 1;

      if (model) {
        lines.push(`• ${name} | ${model} | x${qty}`);
      } else {
        lines.push(`• ${name} | x${qty}`);
      }
    }
  } else {
    lines.push('📋 Sản phẩm: (Không có dữ liệu chi tiết)');
  }
}

export function formatOrderMessage(
  order: ShopeeOrderDetail,
  orderLinkTemplate: string,
): string {
  const lines: string[] = [
    '🛒 ĐƠN HÀNG SHOPEE MỚI',
    `📦 Mã đơn: ${order.order_sn}`,
    `🕐 Thời gian đặt: ${formatVietnamTime(order.create_time ?? order.pay_time)}`,
  ];

  appendItemLines(lines, order);

  const totalAmount =
    typeof order.total_amount === 'number' ? order.total_amount : 0;
  lines.push(`💰 Tổng tiền: ${formatVnd(totalAmount)}`);

  const carrier =
    order.shipping_carrier?.trim() ||
    order.package_list?.[0]?.shipping_carrier?.trim() ||
    'Chưa cập nhật';
  lines.push(`🚚 Vận chuyển: ${carrier}`);

  const buyerNote = order.message_to_seller?.trim() || order.note?.trim();
  if (buyerNote) {
    lines.push(`📝 Ghi chú khách: ${buyerNote}`);
  }

  lines.push(`🔗 Xử lý đơn: ${buildOrderLink(order.order_sn, orderLinkTemplate)}`);

  return lines.join('\n');
}

export interface FormatProcessedWaybillOptions {
  orderLinkTemplate: string;
  trackingNumber?: string;
  shippingDocumentType?: string;
  hasPdfAttachment: boolean;
  pdfErrorReason?: string;
}

export function formatProcessedWaybillMessage(
  order: ShopeeOrderDetail,
  options: FormatProcessedWaybillOptions,
): string {
  const carrier =
    order.shipping_carrier?.trim() ||
    order.package_list?.[0]?.shipping_carrier?.trim() ||
    'Chưa cập nhật';

  const lines: string[] = [
    '🖨️ PHIẾU GIAO HÀNG SHOPEE (SẴN SÀNG IN)',
    `📦 Mã đơn: ${order.order_sn}`,
    `🏷️ Mã vận đơn: ${options.trackingNumber || 'Đang cấp mã vận đơn'}`,
    `🚚 Vận chuyển: ${carrier}`,
  ];

  appendItemLines(lines, order);

  const buyerNote = order.message_to_seller?.trim() || order.note?.trim();
  if (buyerNote) {
    lines.push(`📝 Ghi chú khách: ${buyerNote}`);
  }

  if (options.hasPdfAttachment) {
    lines.push('📄 File PDF phiếu giao hàng gốc đã gửi kèm — tải về để in ngay!');
  } else {
    lines.push(
      `⚠️ Chưa tải tự động được PDF (${options.pdfErrorReason ?? 'Shopee đang tạo phiếu'}). In tại: ${buildOrderLink(order.order_sn, options.orderLinkTemplate)}`,
    );
  }

  return lines.join('\n');
}

export interface FormatCancelledOrderOptions {
  cancelTimeMs?: number;
  cancelReason?: string;
}

export function formatCancelledOrderMessage(
  order: ShopeeOrderDetail,
  orderLinkTemplate: string,
  options?: FormatCancelledOrderOptions,
): string {
  const cancelTimeText = options?.cancelTimeMs
    ? getVietnamDateParts(options.cancelTimeMs).formatted
    : formatVietnamTime(order.create_time ?? order.pay_time);

  const lines: string[] = [
    '❌ ĐƠN HÀNG SHOPEE ĐÃ BỊ HỦY',
    `📦 Mã đơn: ${order.order_sn}`,
    `🕐 Thời gian hủy: ${cancelTimeText}`,
  ];

  appendItemLines(lines, order);

  const totalAmount =
    typeof order.total_amount === 'number' ? order.total_amount : 0;
  lines.push(`💰 Giá trị đơn: ${formatVnd(totalAmount)}`);

  const carrier =
    order.shipping_carrier?.trim() ||
    order.package_list?.[0]?.shipping_carrier?.trim() ||
    'Chưa cập nhật';
  lines.push(`🚚 Vận chuyển: ${carrier}`);

  const reason =
    options?.cancelReason?.trim() ||
    order.message_to_seller?.trim() ||
    order.note?.trim();
  if (reason) {
    lines.push(`📝 Lý do / Ghi chú: ${reason}`);
  }

  lines.push(
    `🔗 Xem chi tiết: ${buildOrderLink(order.order_sn, orderLinkTemplate)}`,
  );

  return lines.join('\n');
}

export interface FormatDeliveredOrderOptions {
  deliveredTimeMs?: number;
}

export function formatDeliveredOrderMessage(
  order: ShopeeOrderDetail,
  orderLinkTemplate: string,
  options?: FormatDeliveredOrderOptions,
): string {
  const deliveredTimeText = options?.deliveredTimeMs
    ? getVietnamDateParts(options.deliveredTimeMs).formatted
    : formatVietnamTime(order.create_time ?? order.pay_time);

  const lines: string[] = [
    '✅ ĐƠN HÀNG SHOPEE ĐÃ GIAO TỚI KHÁCH',
    `📦 Mã đơn: ${order.order_sn}`,
    `🕐 Thời gian giao: ${deliveredTimeText}`,
  ];

  appendItemLines(lines, order);

  const totalAmount =
    typeof order.total_amount === 'number' ? order.total_amount : 0;
  lines.push(`💰 Tổng tiền: ${formatVnd(totalAmount)}`);

  const carrier =
    order.shipping_carrier?.trim() ||
    order.package_list?.[0]?.shipping_carrier?.trim() ||
    'Chưa cập nhật';
  lines.push(`🚚 Vận chuyển: ${carrier}`);

  const buyerNote = order.message_to_seller?.trim() || order.note?.trim();
  if (buyerNote) {
    lines.push(`📝 Ghi chú khách: ${buyerNote}`);
  }

  lines.push(
    `🔗 Xem chi tiết: ${buildOrderLink(order.order_sn, orderLinkTemplate)}`,
  );

  return lines.join('\n');
}

export interface DigestOrderItem {
  name: string;
  variation?: string;
  quantity: number;
}

export interface DeliveredDigestEntry {
  orderSn: string;
  deliveredAt: number;
  totalAmount: number;
  carrier: string;
  statusLabel?: string;
  items?: DigestOrderItem[];
  itemSummary?: string;
}

export interface ShopeePendingDigestEntry {
  orderSn: string;
  eventAt: number;
  totalAmount: number;
  carrier: string;
  statusLabel: string;
  items?: DigestOrderItem[];
  itemSummary?: string;
}

export interface StuckProcessedDigestEntry {
  orderSn: string;
  processedAt: number;
  waitedHours: number;
  nextRemindNumber: number;
  totalAmount?: number;
  carrier?: string;
  trackingNumber?: string;
  statusLabel?: string;
  items?: DigestOrderItem[];
  itemSummary?: string;
}

export function formatShopeeStatusVi(
  orderStatus: string,
  rawStatus?: string | number | null,
): string {
  const normalized = orderStatus.trim().toUpperCase();
  const cleanRaw = typeof rawStatus === 'string' ? rawStatus.trim() : '';
  const hasVietnameseRaw =
    Boolean(cleanRaw) &&
    !/^\d+$/.test(cleanRaw!) &&
    !/^[A-Z0-9_]+$/.test(cleanRaw!);

  switch (normalized) {
    case 'TO_CONFIRM_RECEIVE':
      return 'Đã giao thành công';
    case 'COMPLETED':
      return 'Đã hoàn thành';
    case 'READY_TO_SHIP':
      return hasVietnameseRaw ? cleanRaw! : 'Chờ xác nhận';
    case 'PROCESSED':
      return hasVietnameseRaw ? cleanRaw! : 'Đang chuẩn bị';
    case 'SHIPPED':
    case 'IN_TRANSIT':
      return hasVietnameseRaw ? cleanRaw! : 'Đang giao hàng';
    case 'UNPAID':
      return 'Chờ thanh toán';
    case 'CANCELLED':
    case 'IN_CANCEL':
      return 'Đã hủy';
    case 'TO_RETURN':
      return 'Trả hàng / Hoàn';
    default:
      return hasVietnameseRaw ? cleanRaw! : normalized || 'Đang xử lý';
  }
}

export function formatWooStatusVi(status: string): string {
  switch (status.trim().toLowerCase()) {
    case 'completed':
      return 'Đã hoàn thành';
    case 'processing':
      return 'Đang xử lý';
    case 'on-hold':
      return 'Tạm giữ';
    case 'pending':
      return 'Chờ thanh toán';
    case 'cancelled':
      return 'Đã hủy';
    case 'refunded':
      return 'Đã hoàn tiền';
    case 'failed':
      return 'Thất bại';
    default:
      return status || 'Đang xử lý';
  }
}

export interface CombinedDigestOptions {
  deliveredOrders: DeliveredDigestEntry[];
  pendingShopeeOrders?: ShopeePendingDigestEntry[];
  stuckOrders?: StuckProcessedDigestEntry[];
  wooCompletedOrders?: WooOrderSummary[];
  wooIncompleteOrders?: WooOrderSummary[];
  wooProcessingOrders?: WooOrderSummary[];
  stuckThresholdHours?: number;
  deliveredWindowDays?: number;
  rangeLabel?: string;
  includeEmptySections?: boolean;
  nowMs?: number;
  maxItemsPerSection?: number;
}

const DEFAULT_MAX_DIGEST_ITEMS = 30;

function appendProductLines(
  lines: string[],
  items?: DigestOrderItem[],
  itemSummary?: string,
): void {
  if (items && items.length > 0) {
    for (const item of items) {
      const name = item.name?.trim() || 'Sản phẩm';
      const varPart = item.variation?.trim() ? ` (${item.variation.trim()})` : '';
      const qty = Math.max(1, Math.round(Number(item.quantity) || 1));
      lines.push(`   - ${name}${varPart} x${qty}`);
    }
    return;
  }

  if (itemSummary?.trim()) {
    lines.push(`   - ${itemSummary.trim()}`);
  }
}

export function formatCombinedDigestMessage(
  options: CombinedDigestOptions,
): string | null {
  const {
    deliveredOrders,
    pendingShopeeOrders,
    stuckOrders = [],
    wooCompletedOrders = [],
    wooIncompleteOrders,
    wooProcessingOrders = [],
    deliveredWindowDays = 7,
    includeEmptySections = true,
    nowMs = Date.now(),
    maxItemsPerSection = DEFAULT_MAX_DIGEST_ITEMS,
  } = options;

  const shopeeIncomplete: ShopeePendingDigestEntry[] =
    pendingShopeeOrders ??
    stuckOrders.map((s) => ({
      orderSn: s.orderSn,
      eventAt: s.processedAt,
      totalAmount: s.totalAmount ?? 0,
      carrier: s.carrier || 'Chưa cập nhật',
      statusLabel: s.statusLabel || 'Đang chuẩn bị',
      items: s.items,
      itemSummary: s.itemSummary,
    }));

  const websiteIncomplete = wooIncompleteOrders ?? wooProcessingOrders;

  if (
    !includeEmptySections &&
    deliveredOrders.length === 0 &&
    shopeeIncomplete.length === 0 &&
    wooCompletedOrders.length === 0 &&
    websiteIncomplete.length === 0
  ) {
    return null;
  }

  const rangeLabel =
    options.rangeLabel ?? getWeeklyReportWindow(nowMs, deliveredWindowDays).rangeLabel;

  const lines: string[] = [`BÁO CÁO ĐƠN HÀNG ĐỊNH KỲ (${rangeLabel})`];

  // 1. SHOPEE — ĐƠN ĐÃ HOÀN THÀNH (1 TUẦN QUA)
  if (deliveredOrders.length > 0 || includeEmptySections) {
    lines.push('');
    if (deliveredOrders.length === 0) {
      lines.push('SHOPEE — ĐƠN ĐÃ HOÀN THÀNH (1 TUẦN QUA): Không có');
    } else {
      const totalRevenue = deliveredOrders.reduce(
        (sum, item) =>
          sum + (Number.isFinite(item.totalAmount) ? item.totalAmount : 0),
        0,
      );
      lines.push(
        `SHOPEE — ĐƠN ĐÃ HOÀN THÀNH (1 TUẦN QUA): ${deliveredOrders.length} đơn (${formatVnd(totalRevenue)})`,
      );

      const visible = deliveredOrders.slice(0, maxItemsPerSection);
      visible.forEach((item, idx) => {
        const carrierPart = item.carrier ? ` (${item.carrier})` : '';
        const statusLabel = item.statusLabel || 'Đã giao thành công';
        lines.push(
          `${idx + 1}. ${item.orderSn} - ${formatVnd(item.totalAmount)}${carrierPart} - ${statusLabel}`,
        );
        appendProductLines(lines, item.items, item.itemSummary);
      });

      const hidden = deliveredOrders.length - visible.length;
      if (hidden > 0) {
        lines.push(`... và ${hidden} đơn khác.`);
      }
    }
  }

  // 2. SHOPEE — ĐƠN CHƯA HOÀN THÀNH
  if (shopeeIncomplete.length > 0 || includeEmptySections) {
    lines.push('');
    if (shopeeIncomplete.length === 0) {
      lines.push('SHOPEE — ĐƠN CHƯA HOÀN THÀNH: Không có');
    } else {
      lines.push(
        `SHOPEE — ĐƠN CHƯA HOÀN THÀNH: ${shopeeIncomplete.length} đơn`,
      );

      const visible = shopeeIncomplete.slice(0, maxItemsPerSection);
      visible.forEach((item, idx) => {
        const carrierPart = item.carrier ? ` (${item.carrier})` : '';
        const statusLabel = item.statusLabel || 'Đang chuẩn bị';
        lines.push(
          `${idx + 1}. ${item.orderSn} - ${formatVnd(item.totalAmount)}${carrierPart} - ${statusLabel}`,
        );
        appendProductLines(lines, item.items, item.itemSummary);
      });

      const hidden = shopeeIncomplete.length - visible.length;
      if (hidden > 0) {
        lines.push(`... và ${hidden} đơn khác.`);
      }
    }
  }

  // 3. WEBSITE — ĐƠN ĐÃ HOÀN THÀNH (1 TUẦN QUA)
  if (wooCompletedOrders.length > 0 || includeEmptySections) {
    lines.push('');
    if (wooCompletedOrders.length === 0) {
      lines.push('WEBSITE — ĐƠN ĐÃ HOÀN THÀNH (1 TUẦN QUA): Không có');
    } else {
      const totalRevenue = wooCompletedOrders.reduce(
        (sum, order) => sum + (Number.isFinite(order.total) ? order.total : 0),
        0,
      );
      lines.push(
        `WEBSITE — ĐƠN ĐÃ HOÀN THÀNH (1 TUẦN QUA): ${wooCompletedOrders.length} đơn (${formatVnd(totalRevenue)})`,
      );

      const visible = wooCompletedOrders.slice(0, maxItemsPerSection);
      visible.forEach((order, idx) => {
        const payPart = order.paymentMethodTitle
          ? ` (${order.paymentMethodTitle})`
          : '';
        lines.push(
          `${idx + 1}. #${order.number} - ${formatVnd(order.total)}${payPart} - ${formatWooStatusVi(order.status)}`,
        );
        appendProductLines(lines, order.items);
      });

      const hidden = wooCompletedOrders.length - visible.length;
      if (hidden > 0) {
        lines.push(`... và ${hidden} đơn khác.`);
      }
    }
  }

  // 4. WEBSITE — ĐƠN CHƯA HOÀN THÀNH (1 TUẦN QUA)
  if (websiteIncomplete.length > 0 || includeEmptySections) {
    lines.push('');
    if (websiteIncomplete.length === 0) {
      lines.push('WEBSITE — ĐƠN CHƯA HOÀN THÀNH (1 TUẦN QUA): Không có');
    } else {
      lines.push(
        `WEBSITE — ĐƠN CHƯA HOÀN THÀNH (1 TUẦN QUA): ${websiteIncomplete.length} đơn`,
      );

      const visible = websiteIncomplete.slice(0, maxItemsPerSection);
      visible.forEach((order, idx) => {
        const payPart = order.paymentMethodTitle
          ? ` (${order.paymentMethodTitle})`
          : '';
        lines.push(
          `${idx + 1}. #${order.number} - ${formatVnd(order.total)}${payPart} - ${formatWooStatusVi(order.status)}`,
        );
        appendProductLines(lines, order.items);
      });

      const hidden = websiteIncomplete.length - visible.length;
      if (hidden > 0) {
        lines.push(`... và ${hidden} đơn khác.`);
      }
    }
  }

  lines.push('');
  lines.push(
    'Truy cập vào https://noti-shopee.onrender.com để tra cứu, cập nhật trạng thái đơn hàng',
  );

  return lines.join('\n');
}
