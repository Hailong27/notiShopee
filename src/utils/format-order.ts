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

export function getVietnamDateParts(timestampMs = Date.now()): {
  dateKey: string;
  hour: number;
  minute: number;
  formatted: string;
} {
  const date = new Date(timestampMs);
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: VIETNAM_TIMEZONE,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);

  const get = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((p) => p.type === type)?.value ?? '00';

  const year = get('year');
  const month = get('month');
  const day = get('day');
  const hourStr = get('hour');
  const minuteStr = get('minute');
  const rawHour = Number(hourStr);
  const hour = rawHour === 24 ? 0 : rawHour;

  return {
    dateKey: `${year}-${month}-${day}`,
    hour,
    minute: Number(minuteStr),
    formatted: `${String(hour).padStart(2, '0')}:${minuteStr} ${day}/${month}/${year}`,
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

export interface DeliveredDigestEntry {
  orderSn: string;
  deliveredAt: number;
  totalAmount: number;
  carrier: string;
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
  itemSummary?: string;
}

export interface CombinedDigestOptions {
  deliveredOrders: DeliveredDigestEntry[];
  stuckOrders: StuckProcessedDigestEntry[];
  wooProcessingOrders?: WooOrderSummary[];
  stuckThresholdHours: number;
  deliveredWindowDays?: number;
  includeEmptySections?: boolean;
  nowMs?: number;
  maxItemsPerSection?: number;
}

const DEFAULT_MAX_DIGEST_ITEMS = 15;
const SHOPEE_TOSHIP_PORTAL_URL =
  'https://banhang.shopee.vn/portal/sale/order?type=toship';

export function formatCombinedDigestMessage(
  options: CombinedDigestOptions,
): string | null {
  const {
    deliveredOrders,
    stuckOrders,
    wooProcessingOrders = [],
    stuckThresholdHours,
    deliveredWindowDays = 1,
    includeEmptySections = true,
    nowMs = Date.now(),
    maxItemsPerSection = DEFAULT_MAX_DIGEST_ITEMS,
  } = options;

  if (
    !includeEmptySections &&
    deliveredOrders.length === 0 &&
    stuckOrders.length === 0 &&
    wooProcessingOrders.length === 0
  ) {
    return null;
  }

  const timeLabel = getVietnamDateParts(nowMs).formatted;
  const lines: string[] = [`📊 BÁO CÁO ĐƠN HÀNG ĐỊNH KỲ (${timeLabel})`];

  // 1. Shopee Delivered Orders (last N days, default 1 day)
  if (deliveredOrders.length > 0 || includeEmptySections) {
    lines.push('');
    if (deliveredOrders.length === 0) {
      lines.push(
        `✅ SHOPEE — ĐƠN GIAO THÀNH CÔNG (${deliveredWindowDays} NGÀY QUA): Không có`,
      );
    } else {
      const totalRevenue = deliveredOrders.reduce(
        (sum, item) =>
          sum + (Number.isFinite(item.totalAmount) ? item.totalAmount : 0),
        0,
      );

      lines.push(
        `✅ SHOPEE — ĐƠN GIAO THÀNH CÔNG (${deliveredWindowDays} NGÀY QUA): ${deliveredOrders.length} đơn (${formatVnd(totalRevenue)})`,
      );

      const visibleDelivered = deliveredOrders.slice(0, maxItemsPerSection);
      visibleDelivered.forEach((item, idx) => {
        const carrierPart = item.carrier ? ` (${item.carrier})` : '';
        lines.push(
          `${idx + 1}. ${item.orderSn} — ${formatVnd(item.totalAmount)}${carrierPart}`,
        );
        if (item.itemSummary) {
          lines.push(`   • ${item.itemSummary}`);
        }
      });

      const hiddenDelivered = deliveredOrders.length - visibleDelivered.length;
      if (hiddenDelivered > 0) {
        lines.push(`... và ${hiddenDelivered} đơn đã giao khác.`);
      }
    }
  }

  // 2. Shopee Delayed / Stuck Orders (> 24h in PROCESSED)
  if (stuckOrders.length > 0 || includeEmptySections) {
    lines.push('');
    if (stuckOrders.length === 0) {
      lines.push(
        `⏰ SHOPEE — ĐƠN TRÌ HOÃN (> ${stuckThresholdHours}H): Không có`,
      );
    } else {
      lines.push(
        `⏰ SHOPEE — ĐƠN TRÌ HOÃN (> ${stuckThresholdHours}H): ${stuckOrders.length} đơn`,
      );

      const visibleStuck = stuckOrders.slice(0, maxItemsPerSection);
      visibleStuck.forEach((item, idx) => {
        const urgentIcon = item.waitedHours >= 36 ? ' ⚠️' : '';
        lines.push(
          `${idx + 1}. ${item.orderSn} — Chờ ${item.waitedHours}h${urgentIcon} (Nhắc lần ${item.nextRemindNumber})`,
        );

        const detailParts: string[] = [];
        if (item.carrier) {
          detailParts.push(
            item.trackingNumber
              ? `${item.carrier} (${item.trackingNumber})`
              : item.carrier,
          );
        } else if (item.trackingNumber) {
          detailParts.push(item.trackingNumber);
        }
        if (typeof item.totalAmount === 'number') {
          detailParts.push(formatVnd(item.totalAmount));
        }
        if (detailParts.length > 0) {
          lines.push(`   • ${detailParts.join(' | ')}`);
        }
        if (item.itemSummary) {
          lines.push(`   • ${item.itemSummary}`);
        }
      });

      const hiddenStuck = stuckOrders.length - visibleStuck.length;
      if (hiddenStuck > 0) {
        lines.push(`... và ${hiddenStuck} đơn trì hoãn khác.`);
      }

      lines.push(
        `👉 Kiểm tra đóng gói / giục bưu tá: ${SHOPEE_TOSHIP_PORTAL_URL}`,
      );
    }
  }

  // 3. WordPress / WooCommerce Processing Orders (created within last 1 day -> remind to pack & ship)
  if (wooProcessingOrders.length > 0 || includeEmptySections) {
    lines.push('');
    if (wooProcessingOrders.length === 0) {
      lines.push(
        '🌐 WEBSITE (WORDPRESS) — ĐƠN "ĐANG XỬ LÝ" (1 NGÀY QUA): Không có',
      );
    } else {
      lines.push(
        `🌐 WEBSITE (WORDPRESS) — ĐƠN "ĐANG XỬ LÝ" (1 NGÀY QUA): ${wooProcessingOrders.length} đơn`,
      );
      lines.push('📦 Nhắc đóng hàng và gửi cho shipper:');

      const visibleWoo = wooProcessingOrders.slice(0, maxItemsPerSection);
      visibleWoo.forEach((order, idx) => {
        const phonePart = order.customerPhone ? ` (${order.customerPhone})` : '';
        lines.push(
          `${idx + 1}. #${order.number} — ${formatVnd(order.total)} — ${order.customerName}${phonePart}`,
        );
        if (order.items.length > 0) {
          const first = order.items[0];
          const extra = order.items.length - 1;
          if (first) {
            const varPart = first.variation ? ` [${first.variation}]` : '';
            const extraPart = extra > 0 ? ` (+${extra} SP khác)` : '';
            lines.push(`   • ${first.name}${varPart} x${first.quantity}${extraPart}`);
          }
        }
        if (order.adminUrl) {
          lines.push(`   • 🔗 ${order.adminUrl}`);
        }
      });

      const hiddenWoo = wooProcessingOrders.length - visibleWoo.length;
      if (hiddenWoo > 0) {
        lines.push(`... và ${hiddenWoo} đơn Website đang xử lý khác.`);
      }
    }
  }

  return lines.join('\n');
}
