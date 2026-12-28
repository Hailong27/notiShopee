import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ShopeeOrderDetail } from '../src/services/shopee.service.js';
import {
  buildOrderLink,
  formatCancelledOrderMessage,
  formatDeliveredOrderMessage,
  formatOrderMessage,
  formatProcessedWaybillMessage,
  formatVietnamTime,
  formatVnd,
} from '../src/utils/format-order.js';
import { buildMockWaybillPdf } from '../src/utils/mock-waybill-pdf.js';

const DEFAULT_LINK_TEMPLATE =
  'https://banhang.shopee.vn/portal/sale/order?search_type=order_sn&keyword={order_sn}';

describe('Order formatting utilities', () => {
  it('formats VND amounts with dot thousand separators and đ suffix', () => {
    assert.equal(formatVnd(0), '0đ');
    assert.equal(formatVnd(950), '950đ');
    assert.equal(formatVnd(250000), '250.000đ');
    assert.equal(formatVnd(1250000), '1.250.000đ');
    assert.equal(formatVnd(19999.6), '20.000đ');
  });

  it('formats Unix timestamps accurately in Asia/Ho_Chi_Minh timezone (UTC+7)', () => {
    // 2026-12-08T01:30:00Z -> 08:30 08/12/2026 in UTC+7
    const morningUtc = Math.floor(Date.UTC(2026, 11, 8, 1, 30, 0) / 1000);
    assert.equal(formatVietnamTime(morningUtc), '08:30 08/12/2026');

    // Cross-midnight UTC -> next day in UTC+7: 2026-12-08T18:15:00Z -> 01:15 09/12/2026
    const lateUtc = Math.floor(Date.UTC(2026, 11, 8, 18, 15, 0) / 1000);
    assert.equal(formatVietnamTime(lateUtc), '01:15 09/12/2026');
  });

  it('formats a complete order with multiple items, variations, note, and order link', () => {
    const createTimeSec = Math.floor(Date.UTC(2026, 11, 8, 6, 45, 0) / 1000); // 13:45 08/12/2026 VN
    const order: ShopeeOrderDetail = {
      order_sn: '261208ORDER001',
      create_time: createTimeSec,
      total_amount: 385000,
      shipping_carrier: 'SPX Express',
      message_to_seller: 'Đóng gói kỹ giúp mình nhé',
      item_list: [
        {
          item_id: 1,
          item_name: 'Áo khoác gió 2 lớp',
          model_name: 'Đen - XL',
          model_quantity_purchased: 1,
        },
        {
          item_id: 2,
          item_name: 'Mũ lưỡi trai cotton',
          model_name: '',
          model_quantity_purchased: 2,
        },
      ],
    };

    const message = formatOrderMessage(order, DEFAULT_LINK_TEMPLATE);

    assert.ok(message.includes('🛒 ĐƠN HÀNG SHOPEE MỚI'));
    assert.ok(message.includes('📦 Mã đơn: 261208ORDER001'));
    assert.ok(message.includes('🕐 Thời gian đặt: 13:45 08/12/2026'));
    assert.ok(message.includes('• Áo khoác gió 2 lớp | Đen - XL | x1'));
    assert.ok(message.includes('• Mũ lưỡi trai cotton | x2'));
    assert.ok(message.includes('💰 Tổng tiền: 385.000đ'));
    assert.ok(message.includes('🚚 Vận chuyển: SPX Express'));
    assert.ok(message.includes('📝 Ghi chú khách: Đóng gói kỹ giúp mình nhé'));
    assert.ok(
      message.includes(
        '🔗 Xử lý đơn: https://banhang.shopee.vn/portal/sale/order?search_type=order_sn&keyword=261208ORDER001',
      ),
    );
  });

  it('omits customer note line when neither message_to_seller nor note has content', () => {
    const order: ShopeeOrderDetail = {
      order_sn: '261208NONOTE',
      create_time: Math.floor(Date.UTC(2026, 11, 8, 3, 0, 0) / 1000),
      total_amount: 250000,
      shipping_carrier: 'Giao Hàng Nhanh',
      message_to_seller: '   ',
      note: '',
      item_list: [
        {
          item_id: 10,
          item_name: 'Bình giữ nhiệt 500ml',
          model_name: 'Xanh pastel',
          model_quantity_purchased: 1,
        },
      ],
    };

    const message = formatOrderMessage(order, DEFAULT_LINK_TEMPLATE);

    assert.equal(message.includes('📝 Ghi chú khách'), false);
    assert.ok(message.includes('• Bình giữ nhiệt 500ml | Xanh pastel | x1'));
    assert.ok(message.includes('💰 Tổng tiền: 250.000đ'));
    assert.ok(message.includes('🚚 Vận chuyển: Giao Hàng Nhanh'));
    assert.equal(
      buildOrderLink('261208NONOTE', DEFAULT_LINK_TEMPLATE),
      'https://banhang.shopee.vn/portal/sale/order?search_type=order_sn&keyword=261208NONOTE',
    );
  });

  it('formats PROCESSED stage waybill message and generates valid PDF-1.4 bytes', () => {
    const order: ShopeeOrderDetail = {
      order_sn: '261208PROC01',
      total_amount: 129987,
      shipping_carrier: 'SPX Express',
      item_list: [
        {
          item_id: 1,
          item_name: 'Áo hồng thời trang nữ',
          model_quantity_purchased: 1,
        },
      ],
    };

    const msgWithPdf = formatProcessedWaybillMessage(order, {
      orderLinkTemplate: DEFAULT_LINK_TEMPLATE,
      trackingNumber: 'SPXVN01564628722B',
      shippingDocumentType: 'THERMAL_AIR_WAYBILL',
      hasPdfAttachment: true,
    });
    assert.ok(msgWithPdf.includes('🖨️ PHIẾU GIAO HÀNG SHOPEE'));
    assert.ok(msgWithPdf.includes('🏷️ Mã vận đơn: SPXVN01564628722B'));
    assert.ok(msgWithPdf.includes('📄 File PDF phiếu giao hàng gốc đã gửi kèm'));

    const msgFallback = formatProcessedWaybillMessage(order, {
      orderLinkTemplate: DEFAULT_LINK_TEMPLATE,
      hasPdfAttachment: false,
      pdfErrorReason: 'Carrier busy',
    });
    assert.ok(msgFallback.includes('⚠️ Chưa tải tự động được PDF (Carrier busy)'));

    const pdfBuf = buildMockWaybillPdf(order, 'SPXVN01564628722B');
    assert.equal(pdfBuf.subarray(0, 5).toString('ascii'), '%PDF-');
    assert.ok(pdfBuf.toString('ascii').trimEnd().endsWith('%%EOF'));
  });

  it('formats a cancelled Shopee order alert cleanly', () => {
    const order: ShopeeOrderDetail = {
      order_sn: '26120792XW2APQ',
      create_time: 1797500000,
      total_amount: 326000,
      shipping_carrier: 'SPX Express',
      message_to_seller: 'Khách đổi ý đặt lại đơn khác',
      item_list: [
        {
          item_name: 'Mật ong lên men nghệ',
          model_name: '500ml',
          model_quantity_purchased: 1,
        },
      ],
    };

    const msg = formatCancelledOrderMessage(order, DEFAULT_LINK_TEMPLATE, {
      cancelTimeMs: Date.UTC(2026, 11, 22, 15, 30, 0),
    });

    assert.ok(msg.includes('❌ ĐƠN HÀNG SHOPEE ĐÃ BỊ HỦY'));
    assert.ok(msg.includes('📦 Mã đơn: 26120792XW2APQ'));
    assert.ok(msg.includes('🕐 Thời gian hủy: 22:30 22/12/2026'));
    assert.ok(msg.includes('• Mật ong lên men nghệ | 500ml | x1'));
    assert.ok(msg.includes('💰 Giá trị đơn: 326.000đ'));
    assert.ok(msg.includes('🚚 Vận chuyển: SPX Express'));
    assert.ok(msg.includes('📝 Lý do / Ghi chú: Khách đổi ý đặt lại đơn khác'));
    assert.ok(msg.includes('keyword=26120792XW2APQ'));
  });

  it('formats a delivered Shopee order alert cleanly', () => {
    const order: ShopeeOrderDetail = {
      order_sn: '261228DELIV01',
      create_time: 1798000000,
      total_amount: 326000,
      shipping_carrier: 'SPX Express',
      item_list: [
        {
          item_id: 1,
          item_name: 'Mật ong lên men nghệ',
          model_name: '500ml',
          model_quantity_purchased: 2,
        },
      ],
    };

    const msg = formatDeliveredOrderMessage(order, DEFAULT_LINK_TEMPLATE, {
      deliveredTimeMs: Date.UTC(2026, 11, 28, 7, 15, 0), // 14:15 28/12/2026 VN
    });

    assert.ok(msg.includes('✅ ĐƠN HÀNG SHOPEE ĐÃ GIAO TỚI KHÁCH'));
    assert.ok(msg.includes('📦 Mã đơn: 261228DELIV01'));
    assert.ok(msg.includes('🕐 Thời gian giao: 14:15 28/12/2026'));
    assert.ok(msg.includes('• Mật ong lên men nghệ | 500ml | x2'));
    assert.ok(msg.includes('💰 Tổng tiền: 326.000đ'));
    assert.ok(msg.includes('🚚 Vận chuyển: SPX Express'));
    assert.ok(msg.includes('keyword=261228DELIV01'));
  });
});
