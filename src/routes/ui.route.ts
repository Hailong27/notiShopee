import type { FastifyPluginAsync } from 'fastify';

const DASHBOARD_HTML = `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>NotiShopee — Quản trị & Gia hạn Zalo QR</title>
  <style>
    :root {
      --bg: #0f172a;
      --card: #1e293b;
      --card-border: #334155;
      --text: #f1f5f9;
      --muted: #94a3b8;
      --primary: #3b82f6;
      --primary-hover: #2563eb;
      --success: #22c55e;
      --danger: #ef4444;
      --warn: #f59e0b;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: var(--bg);
      color: var(--text);
      min-height: 100vh;
      padding: 24px 16px;
    }
    .container {
      max-width: 720px;
      margin: 0 auto;
      display: grid;
      gap: 16px;
    }
    .card {
      background: var(--card);
      border: 1px solid var(--card-border);
      border-radius: 14px;
      padding: 20px;
    }
    h1 {
      margin: 0 0 6px;
      font-size: 22px;
      display: flex;
      align-items: center;
      gap: 10px;
    }
    h2 {
      margin: 0 0 12px;
      font-size: 16px;
      color: #e2e8f0;
    }
    p.sub {
      margin: 0;
      color: var(--muted);
      font-size: 14px;
      line-height: 1.5;
    }
    .row {
      display: flex;
      gap: 10px;
      flex-wrap: wrap;
      align-items: center;
    }
    input[type="password"], input[type="text"], input[type="date"], select {
      flex: 1;
      min-width: 140px;
      padding: 10px 14px;
      border-radius: 10px;
      border: 1px solid var(--card-border);
      background: #0f172a;
      color: var(--text);
      font-size: 14px;
      outline: none;
    }
    input:focus, select:focus { border-color: var(--primary); }
    label.field-label {
      font-size: 12px;
      color: var(--muted);
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    button {
      padding: 10px 16px;
      border: none;
      border-radius: 10px;
      font-size: 14px;
      font-weight: 600;
      cursor: pointer;
      color: white;
      background: var(--primary);
      transition: background 0.15s, opacity 0.15s;
    }
    button:hover:not(:disabled) { background: var(--primary-hover); }
    button:disabled { opacity: 0.5; cursor: not-allowed; }
    button.secondary { background: #334155; }
    button.secondary:hover:not(:disabled) { background: #475569; }
    button.danger { background: #dc2626; }
    button.danger:hover:not(:disabled) { background: #b91c1c; }
    button.success { background: #16a34a; }
    button.success:hover:not(:disabled) { background: #15803d; }
    .stats {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(145px, 1fr));
      gap: 10px;
      margin-top: 12px;
    }
    .stat {
      background: #0f172a;
      border: 1px solid var(--card-border);
      border-radius: 10px;
      padding: 12px;
    }
    .stat .label {
      font-size: 12px;
      color: var(--muted);
      margin-bottom: 4px;
    }
    .stat .value {
      font-size: 16px;
      font-weight: 700;
    }
    .badge {
      display: inline-block;
      padding: 3px 10px;
      border-radius: 999px;
      font-size: 12px;
      font-weight: 700;
    }
    .badge.ok { background: rgba(34,197,94,0.18); color: #4ade80; }
    .badge.err { background: rgba(239,68,68,0.18); color: #f87171; }
    .badge.warn { background: rgba(245,158,11,0.18); color: #fbbf24; }
    .qr-box {
      margin-top: 16px;
      text-align: center;
      padding: 20px;
      background: #0f172a;
      border: 1px dashed var(--card-border);
      border-radius: 12px;
    }
    .qr-box img {
      width: 240px;
      height: 240px;
      background: white;
      padding: 10px;
      border-radius: 12px;
      display: block;
      margin: 0 auto 12px;
    }
    .alert {
      margin-top: 12px;
      padding: 12px 14px;
      border-radius: 10px;
      font-size: 14px;
      line-height: 1.5;
      display: none;
    }
    .alert.show { display: block; }
    .alert.info { background: rgba(59,130,246,0.16); color: #93c5fd; border: 1px solid rgba(59,130,246,0.35); }
    .alert.ok { background: rgba(34,197,94,0.16); color: #86efac; border: 1px solid rgba(34,197,94,0.35); }
    .alert.err { background: rgba(239,68,68,0.16); color: #fca5a5; border: 1px solid rgba(239,68,68,0.35); }
    .woo-list {
      margin-top: 12px;
      display: grid;
      gap: 10px;
    }
    .woo-item {
      background: #0f172a;
      border: 1px solid var(--card-border);
      border-radius: 10px;
      padding: 12px 14px;
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      flex-wrap: wrap;
    }
    .woo-meta {
      flex: 1;
      min-width: 220px;
      font-size: 13px;
      line-height: 1.5;
      color: #cbd5e1;
    }
    .woo-meta .woo-title {
      font-size: 14px;
      font-weight: 700;
      color: var(--text);
      margin-bottom: 2px;
    }
    .hidden { display: none !important; }
  </style>
</head>
<body>
  <div class="container">
    <div class="card">
      <h1>🛒 NotiShopee — Quản trị & Gia hạn Zalo QR</h1>
      <p class="sub">
        Quét mã QR trực tiếp trên trang này khi nick Zalo bị hết hạn phiên. Hệ thống sẽ tự động kết nối lại ngay lập tức, lưu vào Upstash Redis và cập nhật biến <code>ZALO_CREDENTIALS_B64</code> trên Render.
      </p>
    </div>

    <div class="card">
      <h2>1. Xác thực Quản trị (ADMIN_SECRET)</h2>
      <div class="row">
        <input id="secretInput" type="password" placeholder="Nhập ADMIN_SECRET..." autocomplete="off" />
        <button id="btnCheck">Kết nối & Xem trạng thái</button>
      </div>
      <div id="authAlert" class="alert"></div>
    </div>

    <div id="dashboardSection" class="card hidden">
      <h2>2. Trạng thái Hệ thống</h2>
      <div class="stats">
        <div class="stat">
          <div class="label">Kết nối Zalo</div>
          <div class="value" id="statZalo">—</div>
        </div>
        <div class="stat">
          <div class="label">Bộ nhớ (Storage)</div>
          <div class="value" id="statStorage">—</div>
        </div>
        <div class="stat">
          <div class="label">Hàng đợi tin</div>
          <div class="value" id="statQueue">0</div>
        </div>
        <div class="stat">
          <div class="label">Theo dõi kẹt 24h</div>
          <div class="value" id="statWatch">0</div>
        </div>
        <div class="stat">
          <div class="label">Giao thành công (1 ngày)</div>
          <div class="value" id="statDelivered">0</div>
        </div>
      </div>
      <div class="row" style="margin-top: 14px;">
        <button id="btnRunDigest">📊 Gửi báo cáo ngay</button>
        <button id="btnTestZalo" class="success">Gửi tin test vào nhóm Zalo</button>
        <button id="btnRefresh" class="secondary">Tải lại trạng thái</button>
      </div>
      <div id="actionAlert" class="alert"></div>
    </div>

    <div id="wooSection" class="card hidden">
      <h2>3. Đơn hàng Website (WooCommerce) — Xác nhận chuyển khoản</h2>
      <p class="sub" style="margin-bottom: 12px;">
        Danh sách đơn đang <strong>Tạm giữ / Chờ thanh toán</strong> trên WordPress. Sau khi kiểm tra tài khoản ngân hàng đã nhận tiền, bấm 1 nút để chuyển sang <strong>Đang xử lý</strong>.
      </p>
      <div class="row" style="margin-bottom: 10px;">
        <label class="field-label">
          <span>Khoảng thời gian</span>
          <select id="wooRangePreset" style="min-width: 150px;">
            <option value="all">Tất cả</option>
            <option value="today">Hôm nay</option>
            <option value="3d">3 ngày qua</option>
            <option value="7d">7 ngày qua</option>
            <option value="30d">30 ngày qua</option>
            <option value="custom">Tùy chọn ngày</option>
          </select>
        </label>
        <label class="field-label">
          <span>Từ ngày</span>
          <input id="wooDateFrom" type="date" />
        </label>
        <label class="field-label">
          <span>Đến ngày</span>
          <input id="wooDateTo" type="date" />
        </label>
        <button id="btnLoadWoo" class="secondary" style="align-self: flex-end;">🔄 Lọc đơn chờ CK</button>
      </div>
      <div class="row">
        <input id="wooManualOrderId" type="text" placeholder="Hoặc nhập ID đơn (VD: 1234)..." style="max-width: 230px;" />
        <button id="btnManualWooProcess" class="success">Chuyển sang Đang xử lý</button>
      </div>
      <div id="wooAlert" class="alert"></div>
      <div id="wooOrderList" class="woo-list"></div>
    </div>

    <div id="botSection" class="card hidden">
      <h2>4. Zalo Bot — Chọn Group nhận thông báo</h2>
      <p class="sub" style="margin-bottom: 12px;">
        Bot đang chạy bằng <strong>Zalo Bot API chính thức</strong> (không lo hết hạn phiên hay khóa nick). Để lấy mã nhóm (<code>zgr-...</code>), hãy vào nhóm Zalo đã add bot, gửi 1 tin nhắn bất kỳ có tag <code>@TênBot</code> (hoặc <code>@TênBot /id</code>), rồi bấm nút bên dưới.
      </p>
      <div class="row" style="margin-bottom: 10px;">
        <button id="btnLoadBotChats">🔍 Tìm Group ID từ tin nhắn gần nhất</button>
      </div>
      <div class="row">
        <input id="botChatIdInput" type="text" placeholder="Hoặc dán trực tiếp Group ID (VD: zgr-...)..." />
        <button id="btnSaveBotChatId" class="success">💾 Lưu Group ID</button>
      </div>
      <div id="botAlert" class="alert"></div>
      <div id="botChatList" class="woo-list"></div>
    </div>

    <div id="qrSection" class="card hidden">
      <h2>4. Quét mã QR gia hạn phiên Zalo (Tài khoản cá nhân)</h2>
      <p class="sub" style="margin-bottom: 12px;">
        Bấm nút bên dưới để tạo mã QR mới, mở app Zalo trên điện thoại quét mã rồi bấm <strong>Đăng nhập</strong>.
      </p>
      <div class="row">
        <button id="btnStartQr">Tạo mã QR đăng nhập Zalo</button>
        <button id="btnCancelQr" class="danger hidden">Hủy phiên QR</button>
      </div>
      <div id="qrBox" class="qr-box hidden">
        <img id="qrImg" class="hidden" alt="Zalo Login QR Code" />
        <div id="qrStatusText" style="font-size: 14px; color: #cbd5e1;"></div>
      </div>
      <div id="qrAlert" class="alert"></div>
    </div>
  </div>

  <script>
    const secretInput = document.getElementById('secretInput');
    const btnCheck = document.getElementById('btnCheck');
    const btnTestZalo = document.getElementById('btnTestZalo');
    const btnRunDigest = document.getElementById('btnRunDigest');
    const btnRefresh = document.getElementById('btnRefresh');
    const btnStartQr = document.getElementById('btnStartQr');
    const btnCancelQr = document.getElementById('btnCancelQr');
    const btnLoadWoo = document.getElementById('btnLoadWoo');
    const btnManualWooProcess = document.getElementById('btnManualWooProcess');
    const wooManualOrderId = document.getElementById('wooManualOrderId');
    const wooRangePreset = document.getElementById('wooRangePreset');
    const wooDateFrom = document.getElementById('wooDateFrom');
    const wooDateTo = document.getElementById('wooDateTo');

    const dashboardSection = document.getElementById('dashboardSection');
    const wooSection = document.getElementById('wooSection');
    const wooOrderList = document.getElementById('wooOrderList');
    const botSection = document.getElementById('botSection');
    const btnLoadBotChats = document.getElementById('btnLoadBotChats');
    const botChatIdInput = document.getElementById('botChatIdInput');
    const btnSaveBotChatId = document.getElementById('btnSaveBotChatId');
    const botChatList = document.getElementById('botChatList');
    const qrSection = document.getElementById('qrSection');
    const qrBox = document.getElementById('qrBox');
    const qrImg = document.getElementById('qrImg');
    const qrStatusText = document.getElementById('qrStatusText');

    let pollTimer = null;

    function getSecret() {
      return secretInput.value.trim();
    }

    function showAlert(id, type, text) {
      const el = document.getElementById(id);
      if (!text) {
        el.className = 'alert';
        el.textContent = '';
        return;
      }
      el.className = 'alert show ' + type;
      el.textContent = text;
    }

    async function apiFetch(path, options = {}) {
      const secret = getSecret();
      const headers = Object.assign(
        { 'x-admin-secret': secret },
        options.body ? { 'content-type': 'application/json' } : {},
        options.headers || {}
      );
      const res = await fetch(path, Object.assign({}, options, { headers }));
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.message || ('HTTP ' + res.status));
      }
      return data;
    }

    async function loadStatus() {
      const secret = getSecret();
      if (!secret) {
        showAlert('authAlert', 'err', 'Vui lòng nhập ADMIN_SECRET trước.');
        return false;
      }
      try {
        const data = await apiFetch('/admin/status');
        sessionStorage.setItem('noti_admin_secret', secret);
        showAlert('authAlert', 'ok', 'Xác thực thành công!');
        dashboardSection.classList.remove('hidden');
        wooSection.classList.remove('hidden');

        const isBotMode = data.zalo?.mode === 'bot';
        if (isBotMode) {
          botSection.classList.remove('hidden');
          qrSection.classList.add('hidden');
          if (data.zalo?.activeChatId && !botChatIdInput.value) {
            botChatIdInput.value = data.zalo.activeChatId;
          }
          void loadBotChats(true);
        } else {
          botSection.classList.add('hidden');
          qrSection.classList.remove('hidden');
        }

        const statZalo = document.getElementById('statZalo');
        const modeLabel = isBotMode
          ? (data.zalo?.botInfo?.name ? 'Bot: ' + data.zalo.botInfo.name : 'Zalo Bot')
          : 'Cá nhân';
        statZalo.innerHTML = '';
        const zaloBadge = document.createElement('span');
        zaloBadge.className = data.zalo?.connected ? 'badge ok' : 'badge err';
        zaloBadge.textContent = (data.zalo?.connected ? 'Đã kết nối' : 'Mất kết nối') + ' (' + modeLabel + ')';
        statZalo.appendChild(zaloBadge);
        document.getElementById('statStorage').textContent = (data.storageMode || '—').toUpperCase();
        document.getElementById('statQueue').textContent = String(data.queue?.length ?? 0);
        document.getElementById('statWatch').textContent = String(data.monitor?.watchingProcessedCount ?? 0);
        document.getElementById('statDelivered').textContent = String(data.monitor?.pendingDeliveredCount ?? 0);
        if (data.woo?.configured) {
          void loadWooOrders();
        } else {
          wooOrderList.innerHTML = '';
          showAlert('wooAlert', 'info', 'Chưa cấu hình WOO_SITE_URL / WOO_CONSUMER_KEY / WOO_CONSUMER_SECRET trên Render.');
        }
        return true;
      } catch (err) {
        showAlert('authAlert', 'err', 'Lỗi xác thực: ' + err.message);
        dashboardSection.classList.add('hidden');
        wooSection.classList.add('hidden');
        botSection.classList.add('hidden');
        qrSection.classList.add('hidden');
        return false;
      }
    }

    function formatVndClient(amount) {
      const n = Math.round(Number(amount) || 0);
      return n.toString().replace(/\\B(?=(\\d{3})+(?!\\d))/g, '.') + 'đ';
    }

    function formatOrderDateVn(order) {
      const raw = order.dateCreatedGmt || order.dateCreated;
      if (!raw) return 'Không rõ thời gian';
      const hasTz = /(?:Z|[+-]\\d{2}:?\\d{2})$/i.test(raw);
      const parsed = new Date(hasTz ? raw : raw + 'Z');
      if (Number.isNaN(parsed.getTime())) return raw;
      return new Intl.DateTimeFormat('vi-VN', {
        timeZone: 'Asia/Ho_Chi_Minh',
        hour: '2-digit',
        minute: '2-digit',
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour12: false,
      }).format(parsed);
    }

    function formatDateInputVn(dateObj) {
      const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Ho_Chi_Minh',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).formatToParts(dateObj);
      const get = (t) => parts.find((p) => p.type === t)?.value || '01';
      return get('year') + '-' + get('month') + '-' + get('day');
    }

    function applyWooPreset(preset) {
      if (preset === 'all') {
        wooDateFrom.value = '';
        wooDateTo.value = '';
        return;
      }
      if (preset === 'custom') return;
      const now = new Date();
      const daysMap = { today: 0, '3d': 2, '7d': 6, '30d': 29 };
      const offsetDays = daysMap[preset] ?? 0;
      const from = new Date(now.getTime() - offsetDays * 24 * 60 * 60 * 1000);
      wooDateFrom.value = formatDateInputVn(from);
      wooDateTo.value = formatDateInputVn(now);
    }

    async function markWooProcessing(orderId, triggerBtn) {
      if (triggerBtn) triggerBtn.disabled = true;
      showAlert('wooAlert', 'info', 'Đang chuyển đơn #' + orderId + ' sang trạng thái Đang xử lý...');
      try {
        const res = await apiFetch('/admin/woo/orders/' + encodeURIComponent(orderId) + '/status', {
          method: 'POST',
          body: JSON.stringify({ status: 'processing' }),
        });
        showAlert('wooAlert', 'ok', '✅ ' + (res.message || ('Đã chuyển đơn #' + orderId + ' sang Đang xử lý!')));
        await loadWooOrders(true);
      } catch (err) {
        showAlert('wooAlert', 'err', '❌ Lỗi cập nhật đơn #' + orderId + ': ' + err.message);
        if (triggerBtn) triggerBtn.disabled = false;
      }
    }

    async function loadWooOrders(keepAlert = false) {
      btnLoadWoo.disabled = true;
      if (!keepAlert) showAlert('wooAlert', '', '');
      try {
        const params = new URLSearchParams({ status: 'on-hold,pending' });
        if (wooDateFrom.value) {
          params.set('after', new Date(wooDateFrom.value + 'T00:00:00+07:00').toISOString());
        }
        if (wooDateTo.value) {
          params.set('before', new Date(wooDateTo.value + 'T23:59:59+07:00').toISOString());
        }
        const data = await apiFetch('/admin/woo/orders?' + params.toString());
        wooOrderList.innerHTML = '';
        if (!data.configured) {
          showAlert('wooAlert', 'info', 'Chưa cấu hình WOO_SITE_URL / WOO_CONSUMER_KEY / WOO_CONSUMER_SECRET trên Render.');
          return;
        }
        const orders = data.orders || [];
        if (orders.length === 0) {
          const empty = document.createElement('div');
          empty.className = 'sub';
          empty.textContent = 'Không có đơn Website nào đang chờ xác nhận chuyển khoản trong khoảng thời gian đã chọn.';
          wooOrderList.appendChild(empty);
          return;
        }
        for (const order of orders) {
          const row = document.createElement('div');
          row.className = 'woo-item';

          const meta = document.createElement('div');
          meta.className = 'woo-meta';

          const title = document.createElement('div');
          title.className = 'woo-title';
          title.textContent = '#' + order.number + ' — ' + formatVndClient(order.total) + ' (' + order.status + ')';
          meta.appendChild(title);

          const createdLine = document.createElement('div');
          createdLine.textContent = '🕐 Ngày tạo: ' + formatOrderDateVn(order);
          meta.appendChild(createdLine);

          const customer = document.createElement('div');
          customer.textContent = '👤 ' + order.customerName + (order.customerPhone ? ' — ' + order.customerPhone : '') + ' | 💳 ' + order.paymentMethodTitle;
          meta.appendChild(customer);

          if (order.items && order.items.length > 0) {
            const itemsLine = document.createElement('div');
            const summary = order.items.slice(0, 2).map((i) => i.name + ' x' + i.quantity).join(', ');
            itemsLine.textContent = '📋 ' + summary + (order.items.length > 2 ? ' (+' + (order.items.length - 2) + ' SP)' : '');
            meta.appendChild(itemsLine);
          }

          const btn = document.createElement('button');
          btn.className = 'success';
          btn.textContent = '✅ Đã nhận tiền → Đang xử lý';
          btn.addEventListener('click', () => void markWooProcessing(order.id, btn));

          row.appendChild(meta);
          row.appendChild(btn);
          wooOrderList.appendChild(row);
        }
      } catch (err) {
        showAlert('wooAlert', 'err', '❌ Không tải được đơn Website: ' + err.message);
      } finally {
        btnLoadWoo.disabled = false;
      }
    }

    function stopPolling() {
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
    }

    function renderQrState(qr) {
      if (!qr || qr.state === 'idle') {
        qrBox.classList.add('hidden');
        btnCancelQr.classList.add('hidden');
        btnStartQr.disabled = false;
        stopPolling();
        return;
      }

      qrBox.classList.remove('hidden');

      if (qr.state === 'generating') {
        qrImg.classList.add('hidden');
        qrStatusText.textContent = '⏳ Đang tạo mã QR từ Zalo...';
        btnCancelQr.classList.remove('hidden');
        btnStartQr.disabled = true;
      } else if (qr.state === 'waiting_scan') {
        if (qr.qrImageBase64) {
          qrImg.src = 'data:image/png;base64,' + qr.qrImageBase64;
          qrImg.classList.remove('hidden');
        }
        qrStatusText.textContent = '📱 Mở ứng dụng Zalo trên điện thoại và quét mã QR này.';
        btnCancelQr.classList.remove('hidden');
        btnStartQr.disabled = true;
      } else if (qr.state === 'scanned') {
        qrImg.classList.add('hidden');
        qrStatusText.textContent = '✅ Đã quét bởi "' + (qr.scannedDisplayName || 'Zalo') + '". Hãy bấm "Đăng nhập" trên điện thoại để xác nhận!';
        btnCancelQr.classList.remove('hidden');
        btnStartQr.disabled = true;
      } else if (qr.state === 'success') {
        qrImg.classList.add('hidden');
        qrBox.classList.add('hidden');
        btnCancelQr.classList.add('hidden');
        btnStartQr.disabled = false;
        stopPolling();
        showAlert(
          'qrAlert',
          'ok',
          '🎉 Gia hạn Zalo thành công (UID: ' + (qr.uid || 'OK') + ')! ' + (qr.renderEnvSyncMessage || '')
        );
        void loadStatus();
      } else if (qr.state === 'expired' || qr.state === 'declined' || qr.state === 'error') {
        qrImg.classList.add('hidden');
        qrBox.classList.add('hidden');
        btnCancelQr.classList.add('hidden');
        btnStartQr.disabled = false;
        stopPolling();
        showAlert('qrAlert', 'err', qr.errorMessage || 'Đăng nhập QR thất bại.');
      }
    }

    async function pollQrStatus() {
      try {
        const res = await apiFetch('/admin/zalo/qr/status');
        renderQrState(res.qr);
      } catch (err) {
        stopPolling();
        showAlert('qrAlert', 'err', 'Mất kết nối khi theo dõi QR: ' + err.message);
      }
    }

    async function saveBotChatId(chatId, triggerBtn) {
      const trimmed = (chatId || '').trim();
      if (!trimmed) {
        showAlert('botAlert', 'err', 'Vui lòng nhập hoặc chọn Group ID (VD: zgr-...).');
        return;
      }
      if (triggerBtn) triggerBtn.disabled = true;
      showAlert('botAlert', 'info', 'Đang lưu Group ID ' + trimmed + '...');
      try {
        const res = await apiFetch('/admin/zalo/bot/chat-id', {
          method: 'POST',
          body: JSON.stringify({ chatId: trimmed }),
        });
        botChatIdInput.value = trimmed;
        showAlert('botAlert', 'ok', '✅ ' + (res.message || ('Đã lưu Group ID ' + trimmed)));
        await loadBotChats(true);
      } catch (err) {
        showAlert('botAlert', 'err', '❌ Lỗi lưu Group ID: ' + err.message);
      } finally {
        if (triggerBtn) triggerBtn.disabled = false;
      }
    }

    async function loadBotChats(silent = false) {
      btnLoadBotChats.disabled = true;
      if (!silent) showAlert('botAlert', 'info', 'Đang tìm các nhóm đã nhắn tin với Zalo Bot...');
      try {
        const data = await apiFetch('/admin/zalo/bot/chats');
        botChatList.innerHTML = '';
        const activeChatId = data.activeChatId || null;
        if (activeChatId && !botChatIdInput.value) {
          botChatIdInput.value = activeChatId;
        }
        const chats = data.chats || [];
        if (!silent) {
          if (chats.length > 0) {
            showAlert('botAlert', 'ok', 'Tìm thấy ' + chats.length + ' nhóm/hội thoại gần nhất. Bấm "Chọn nhóm này" để kích hoạt.');
          } else {
            showAlert('botAlert', 'info', 'Chưa thấy tin nhắn nào gửi tới bot. Hãy vào nhóm Zalo nhắn "@TênBot /id" rồi bấm tìm lại.');
          }
        }
        for (const c of chats) {
          const row = document.createElement('div');
          row.className = 'woo-item';

          const meta = document.createElement('div');
          meta.className = 'woo-meta';

          const title = document.createElement('div');
          title.className = 'woo-title';
          title.textContent = c.chatId + ' (' + (c.chatType || 'CHAT') + ')' + (activeChatId === c.chatId ? ' — ĐANG CHỌN' : '');
          meta.appendChild(title);

          const detail = document.createElement('div');
          const senderPart = c.lastSender ? '👤 ' + c.lastSender : '👤 Thành viên';
          const textPart = c.lastText ? ' | 💬 "' + c.lastText + '"' : '';
          detail.textContent = senderPart + textPart;
          meta.appendChild(detail);

          const btn = document.createElement('button');
          btn.className = activeChatId === c.chatId ? 'secondary' : 'success';
          btn.textContent = activeChatId === c.chatId ? '✅ Đang dùng nhóm này' : '✅ Chọn nhóm này';
          btn.disabled = activeChatId === c.chatId;
          btn.addEventListener('click', () => void saveBotChatId(c.chatId, btn));

          row.appendChild(meta);
          row.appendChild(btn);
          botChatList.appendChild(row);
        }
      } catch (err) {
        if (!silent) showAlert('botAlert', 'err', '❌ Không tìm được Group ID: ' + err.message);
      } finally {
        btnLoadBotChats.disabled = false;
      }
    }

    btnLoadBotChats.addEventListener('click', () => void loadBotChats(false));
    btnSaveBotChatId.addEventListener('click', () => void saveBotChatId(botChatIdInput.value, btnSaveBotChatId));

    btnCheck.addEventListener('click', () => void loadStatus());
    btnLoadWoo.addEventListener('click', () => void loadWooOrders(false));
    wooRangePreset.addEventListener('change', () => {
      applyWooPreset(wooRangePreset.value);
      if (wooRangePreset.value !== 'custom') {
        void loadWooOrders(false);
      }
    });
    wooDateFrom.addEventListener('change', () => {
      wooRangePreset.value = 'custom';
    });
    wooDateTo.addEventListener('change', () => {
      wooRangePreset.value = 'custom';
    });
    btnManualWooProcess.addEventListener('click', () => {
      const id = wooManualOrderId.value.trim().replace(/^#/, '');
      if (!/^\\d+$/.test(id)) {
        showAlert('wooAlert', 'err', 'Vui lòng nhập ID đơn hàng hợp lệ (chỉ gồm số, VD: 1234).');
        return;
      }
      void markWooProcessing(id, btnManualWooProcess).then(() => {
        wooManualOrderId.value = '';
        btnManualWooProcess.disabled = false;
      });
    });
    btnRefresh.addEventListener('click', () => {
      showAlert('actionAlert', '', '');
      void loadStatus();
    });

    btnTestZalo.addEventListener('click', async () => {
      showAlert('actionAlert', 'info', 'Đang gửi tin nhắn test vào nhóm Zalo...');
      try {
        const res = await apiFetch('/admin/zalo/test', { method: 'POST', body: '{}' });
        showAlert('actionAlert', 'ok', '✅ Đã gửi tin nhắn test thành công! (msgId: ' + (res.msgId || 'ok') + ')');
      } catch (err) {
        showAlert('actionAlert', 'err', '❌ Gửi test thất bại: ' + err.message);
      }
    });

    btnRunDigest.addEventListener('click', async () => {
      btnRunDigest.disabled = true;
      showAlert('actionAlert', 'info', 'Đang tổng hợp và gửi báo cáo vào nhóm Zalo...');
      try {
        const res = await apiFetch('/admin/orders/run-digest', {
          method: 'POST',
          body: JSON.stringify({ force: true }),
        });
        const d = res.digest || {};
        const syncNote = d.pancakeSync?.error
          ? ' | ⚠️ Lỗi Pancake API: ' + d.pancakeSync.error
          : d.pancakeSync?.configured
            ? ' | Pancake API: ' + d.pancakeSync.fetchedCount + ' đơn'
            : '';
        const wooNote = d.wooSync?.error
          ? ' | ⚠️ Lỗi WooCommerce API: ' + d.wooSync.error
          : '';
        showAlert(
          'actionAlert',
          d.pancakeSync?.error || d.wooSync?.error ? 'err' : 'ok',
          '✅ Đã gửi báo cáo vào nhóm Zalo! (Shopee giao 1 ngày: ' + (d.deliveredCount ?? 0) + ', Shopee trì hoãn >24h: ' + (d.stuckCount ?? 0) + ', Website đang xử lý 1 ngày: ' + (d.wooProcessingCount ?? 0) + ')' + syncNote + wooNote
        );
        void loadStatus();
      } catch (err) {
        showAlert('actionAlert', 'err', '❌ Gửi báo cáo thất bại: ' + err.message);
      } finally {
        btnRunDigest.disabled = false;
      }
    });

    btnStartQr.addEventListener('click', async () => {
      showAlert('qrAlert', '', '');
      try {
        const res = await apiFetch('/admin/zalo/qr/start', { method: 'POST', body: '{}' });
        renderQrState(res.qr);
        stopPolling();
        pollTimer = setInterval(pollQrStatus, 1500);
      } catch (err) {
        showAlert('qrAlert', 'err', 'Không thể tạo mã QR: ' + err.message);
      }
    });

    btnCancelQr.addEventListener('click', async () => {
      stopPolling();
      try {
        const res = await apiFetch('/admin/zalo/qr/cancel', { method: 'POST', body: '{}' });
        renderQrState(res.qr);
        showAlert('qrAlert', 'info', 'Đã hủy phiên quét mã QR.');
      } catch (err) {
        showAlert('qrAlert', 'err', err.message);
      }
    });

    // Auto-restore secret in current browser tab session if previously entered
    const saved = sessionStorage.getItem('noti_admin_secret');
    if (saved) {
      secretInput.value = saved;
      void loadStatus();
    }
  </script>
</body>
</html>
`;

export const uiRoute: FastifyPluginAsync = async (app) => {
  const serveDashboard = async (_request: unknown, reply: { type: (t: string) => { code: (c: number) => { send: (body: string) => unknown } } }) => {
    return reply.type('text/html; charset=utf-8').code(200).send(DASHBOARD_HTML);
  };

  app.get('/', serveDashboard);
  app.get('/zalo-qr', serveDashboard);
};
