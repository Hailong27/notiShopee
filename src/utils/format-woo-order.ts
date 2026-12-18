import type { WooOrderSummary } from '../services/woocommerce.service.js';
import { formatVnd, getVietnamDateParts } from './format-order.js';

const WOO_STATUS_LABELS: Record<string, string> = {
  pending: 'Chờ thanh toán',
  'on-hold': 'Tạm giữ (Chờ kiểm tra CK)',
  processing: 'Đang xử lý',
  completed: 'Đã hoàn thành',
  cancelled: 'Đã hủy',
  refunded: 'Đã hoàn tiền',
  failed: 'Thất bại',
};

export function translateWooStatus(status: string): string {
  const key = status.trim().toLowerCase();
  return WOO_STATUS_LABELS[key] ?? status;
}

function parseWooDateMs(order: WooOrderSummary): number {
  if (order.dateCreatedGmt) {
    const hasTz = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(order.dateCreatedGmt);
    const iso = hasTz ? order.dateCreatedGmt : `${order.dateCreatedGmt}Z`;
    const parsed = Date.parse(iso);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  if (order.dateCreated) {
    const parsed = Date.parse(order.dateCreated);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return Date.now();
}

export function formatWooOrderMessage(order: WooOrderSummary): string {
  const timeLabel = getVietnamDateParts(parseWooDateMs(order)).formatted;
  const statusLabel = translateWooStatus(order.status);

  const lines: string[] = [
    '🌐 ĐƠN HÀNG WEBSITE MỚI (WORDPRESS)',
    `📦 Mã đơn: #${order.number}`,
    `🕐 Thời gian đặt: ${timeLabel}`,
    `👤 Khách hàng: ${order.customerName}${order.customerPhone ? ` — ${order.customerPhone}` : ''}`,
  ];

  if (order.shippingAddress) {
    lines.push(`📍 Địa chỉ: ${order.shippingAddress}`);
  }

  if (order.items.length > 0) {
    lines.push('📋 Sản phẩm:');
    for (const item of order.items) {
      if (item.variation) {
        lines.push(`• ${item.name} | ${item.variation} | x${item.quantity}`);
      } else {
        lines.push(`• ${item.name} | x${item.quantity}`);
      }
    }
  } else {
    lines.push('📋 Sản phẩm: (Không có dữ liệu chi tiết)');
  }

  lines.push(`💰 Tổng tiền: ${formatVnd(order.total)}`);
  lines.push(`💳 Thanh toán: ${order.paymentMethodTitle} (${statusLabel})`);

  if (order.customerNote) {
    lines.push(`📝 Ghi chú khách: ${order.customerNote}`);
  }

  if (order.adminUrl) {
    lines.push(`🔗 Xem đơn trên Web: ${order.adminUrl}`);
  }

  return lines.join('\n');
}
