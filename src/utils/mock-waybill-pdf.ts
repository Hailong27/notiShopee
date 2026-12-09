import type { ShopeeOrderDetail } from '../services/shopee.service.js';

function toAsciiSafe(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .replace(/[^\x20-\x7E]/g, '')
    .replace(/([()\\])/g, '\\$1');
}

/**
 * Generates a valid, printable 1-page A6 (100x150mm = 283.46 x 425.20 pt) PDF-1.4
 * Air Waybill for local development & Zalo attachment testing without external dependencies.
 */
export function buildMockWaybillPdf(
  order: ShopeeOrderDetail,
  trackingNumber: string,
): Buffer {
  const ops: string[] = [];

  // Outer border (A6 thermal label frame)
  ops.push('1.2 w 10 10 263.46 405.20 re S');
  ops.push('0.6 w 10 355 263.46 0 re S');
  ops.push('0.6 w 10 295 263.46 0 re S');
  ops.push('0.6 w 10 250 263.46 0 re S');
  ops.push('0.6 w 10 95 263.46 0 re S');

  // Simulated barcode bars in top-right
  let barX = 128;
  const barWidths = [2, 1, 3, 1, 2, 1, 1, 3, 2, 1, 2, 3, 1, 2, 1, 3, 1, 2, 2, 1, 3, 1, 2];
  for (let i = 0; i < barWidths.length; i++) {
    const w = barWidths[i] ?? 1;
    if (i % 2 === 0) {
      ops.push(`${barX} 382 ${w} 26 re f`);
    }
    barX += w + 1.4;
  }

  const textLines: Array<{ font: 'F1' | 'F2'; size: number; x: number; y: number; text: string }> = [
    { font: 'F2', size: 13, x: 18, y: 392, text: 'Shopee XPRESS' },
    { font: 'F1', size: 7, x: 18, y: 380, text: '(MOCK THERMAL A6 100x150mm)' },
    { font: 'F2', size: 8, x: 125, y: 370, text: `Ma van don: ${trackingNumber}` },
    { font: 'F1', size: 8, x: 125, y: 360, text: `Ma don hang: ${order.order_sn}` },

    // Sender / Recipient block
    { font: 'F2', size: 8, x: 18, y: 342, text: 'Tu: Shopee Shop (Kho Tong)' },
    {
      font: 'F2',
      size: 8,
      x: 18,
      y: 326,
      text: `Den: ${order.recipient_address?.name || order.buyer_username || 'Khach hang Shopee'}`,
    },
    {
      font: 'F1',
      size: 8,
      x: 18,
      y: 312,
      text: `Khu vuc: ${order.recipient_address?.city || 'TP. Ho Chi Minh'}`,
    },

    // Sort code banner
    { font: 'F2', size: 24, x: 112, y: 264, text: 'ABC-01' },

    // Item list header
    {
      font: 'F2',
      size: 9,
      x: 18,
      y: 235,
      text: `Noi dung hang (SL: ${(order.item_list ?? []).reduce((sum, i) => sum + (i.model_quantity_purchased ?? 1), 0)}):`,
    },
  ];

  const items = order.item_list ?? [];
  let itemY = 220;
  items.slice(0, 5).forEach((item, idx) => {
    const modelPart = item.model_name ? ` [${item.model_name}]` : '';
    const line = `${idx + 1}. ${item.item_name}${modelPart} - SL: ${item.model_quantity_purchased}`.slice(
      0,
      58,
    );
    textLines.push({ font: 'F1', size: 8, x: 18, y: itemY, text: line });
    itemY -= 14;
  });

  // Inspection mark (DK) & COD footer
  textLines.push({ font: 'F2', size: 26, x: 95, y: 120, text: 'DK' });
  textLines.push({
    font: 'F1',
    size: 8,
    x: 18,
    y: 80,
    text: 'Tien thu Nguoi nhan (COD):',
  });

  const codFormatted = Math.round(order.total_amount ?? 0)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  textLines.push({
    font: 'F2',
    size: 16,
    x: 18,
    y: 58,
    text: `${codFormatted} VND`,
  });
  textLines.push({
    font: 'F2',
    size: 10,
    x: 18,
    y: 25,
    text: 'Chi dan giao hang: DUOC DONG KIEM',
  });

  for (const line of textLines) {
    ops.push(
      `BT /${line.font} ${line.size} Tf ${line.x} ${line.y} Td (${toAsciiSafe(line.text)}) Tj ET`,
    );
  }

  const streamContent = ops.join('\n');
  const streamLength = Buffer.byteLength(streamContent, 'utf8');

  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 283.46 425.20] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>\nendobj\n',
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj\n',
    `6 0 obj\n<< /Length ${streamLength} >>\nstream\n${streamContent}\nendstream\nendobj\n`,
  ];

  const chunks: Buffer[] = [];
  const header = Buffer.from('%PDF-1.4\n', 'utf8');
  chunks.push(header);

  let offset = header.byteLength;
  const offsets: number[] = [];

  for (const objStr of objects) {
    offsets.push(offset);
    const buf = Buffer.from(objStr, 'utf8');
    chunks.push(buf);
    offset += buf.byteLength;
  }

  const xrefOffset = offset;
  const xrefLines = [
    'xref',
    `0 ${objects.length + 1}`,
    '0000000000 65535 f ',
    ...offsets.map((off) => `${String(off).padStart(10, '0')} 00000 n `),
  ];
  const trailer = [
    ...xrefLines,
    'trailer',
    `<< /Size ${objects.length + 1} /Root 1 0 R >>`,
    'startxref',
    String(xrefOffset),
    '%%EOF\n',
  ].join('\n');

  chunks.push(Buffer.from(trailer, 'utf8'));
  return Buffer.concat(chunks);
}
