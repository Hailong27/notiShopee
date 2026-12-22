import type { FastifyPluginAsync } from 'fastify';

const DASHBOARD_HTML = `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Mộc An — Quản lý Đơn hàng</title>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Montserrat:wght@400;500;600;700;800&display=swap" rel="stylesheet" />
  <link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/antd@5.22.5/dist/reset.css" />
  <script src="https://cdn.tailwindcss.com"></script>
  <script>
    tailwind.config = {
      corePlugins: { preflight: false },
      theme: {
        extend: {
          fontFamily: {
            sans: ['Montserrat', '-apple-system', 'BlinkMacSystemFont', 'Segoe UI', 'Roboto', 'sans-serif'],
          },
          colors: {
            mocan: {
              bg: '#FAF7F0',
              gold: '#d69f31',
              goldDark: '#B8801A',
              leaf: '#38b208',
              shopee: '#ee4d2d',
              border: '#EAE2D2',
            },
          },
        },
      },
    };
  </script>
  <style>
    html, body, #root {
      height: 100%;
      margin: 0;
      font-family: 'Montserrat', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      background: #FAF7F0;
      color: #1F2937;
    }

    .login-bg {
      background:
        radial-gradient(900px 460px at 8% -6%, rgba(214, 159, 49, 0.16), transparent 60%),
        radial-gradient(760px 440px at 94% 2%, rgba(56, 178, 8, 0.09), transparent 55%),
        linear-gradient(180deg, #FFFDF9 0%, #FAF6EC 100%);
    }

    .ant-layout {
      background: #FAF7F0 !important;
    }

    .app-sider {
      background: #FFFFFF !important;
      border-right: 1px solid #EAE2D2;
      box-shadow: 4px 0 24px -18px rgba(120, 82, 18, 0.14);
      position: sticky !important;
      top: 0;
      height: 100vh;
    }

    .app-sider .ant-layout-sider-children {
      display: flex;
      flex-direction: column;
      height: 100%;
      padding: 20px 14px 16px;
    }

    .sider-menu {
      border-inline-end: none !important;
    }

    .sider-menu .ant-menu-item {
      border-radius: 10px !important;
      font-weight: 600;
      margin-bottom: 6px !important;
    }

    .app-header {
      background: rgba(255, 255, 255, 0.94) !important;
      backdrop-filter: blur(10px);
      border-bottom: 1px solid #EAE2D2;
      position: sticky;
      top: 0;
      z-index: 20;
      height: 60px !important;
      line-height: normal !important;
      padding: 0 20px !important;
    }

    .date-native {
      height: 36px;
      padding: 4px 11px;
      border-radius: 8px;
      border: 1px solid #d9d9d9;
      background: #fff;
      font-family: inherit;
      font-size: 14px;
      color: #1F2937;
      outline: none;
      width: 100%;
      transition: border-color 0.2s, box-shadow 0.2s;
    }

    .date-native:focus {
      border-color: #d69f31;
      box-shadow: 0 0 0 2px rgba(214, 159, 49, 0.16);
    }

    .mocan-card {
      border-radius: 14px !important;
      border: 1px solid #EAE2D2 !important;
      box-shadow: 0 10px 28px -18px rgba(120, 82, 18, 0.14) !important;
    }

    .stat-card {
      border-radius: 12px !important;
      border: 1px solid #EAE2D2 !important;
      border-top: 3px solid #d69f31 !important;
      background: #FFFDF8 !important;
    }

    .ant-table-wrapper .ant-table-thead > tr > th {
      background: #FBF4E4 !important;
      color: #9A6B12 !important;
      font-size: 11.5px;
      font-weight: 800;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      border-bottom: 2px solid rgba(214, 159, 49, 0.35) !important;
    }

    .ant-table-wrapper .ant-table-tbody > tr:hover > td {
      background: #FFFBF2 !important;
    }

    .btn-leaf {
      background: #38b208 !important;
      border-color: #38b208 !important;
      color: #FFFFFF !important;
    }
    .btn-leaf:hover:not(:disabled) {
      background: #2f9607 !important;
      border-color: #2f9607 !important;
    }

    .btn-shopee {
      background: #ee4d2d !important;
      border-color: #ee4d2d !important;
      color: #FFFFFF !important;
    }
    .btn-shopee:hover:not(:disabled) {
      background: #d73d1e !important;
      border-color: #d73d1e !important;
    }

    @media screen and (max-width: 767px) {
      .date-native,
      .ant-input,
      .ant-select-selection-search-input {
        font-size: 16px !important;
      }
    }
  </style>
</head>
<body>
  <div id="root"></div>

  <script crossorigin src="https://cdn.jsdelivr.net/npm/react@18/umd/react.production.min.js"></script>
  <script crossorigin src="https://cdn.jsdelivr.net/npm/react-dom@18/umd/react-dom.production.min.js"></script>
  <script src="https://cdn.jsdelivr.net/npm/dayjs@1/dayjs.min.js"></script>
  <script src="https://cdn.jsdelivr.net/npm/antd@5.22.5/dist/antd.min.js"></script>

  <script>
    (function () {
      const h = React.createElement;
      const { useState, useEffect, useRef, useCallback } = React;
      const {
        ConfigProvider,
        Layout,
        Drawer,
        Menu,
        Card,
        Row,
        Col,
        Statistic,
        Button,
        Checkbox,
        Input,
        Select,
        Table,
        Tag,
        Alert,
        Form,
        Space,
        Typography,
        Divider,
        Grid,
        Modal,
        Tooltip,
        message,
      } = antd;

      const { Sider, Header, Content } = Layout;
      const { Title, Text } = Typography;
      const TOKEN_KEY = 'noti_auth_token';
      const SAVED_USER_KEY = 'noti_saved_username';
      const LOGO_URL = 'https://matonglenmen.vn/wp-content/uploads/2026/11/logo-moc-an-e1793869201898-300x151.png';

      function getStoredToken() {
        return localStorage.getItem(TOKEN_KEY) || sessionStorage.getItem(TOKEN_KEY) || '';
      }

      function saveStoredToken(token, remember) {
        if (remember) {
          localStorage.setItem(TOKEN_KEY, token);
          sessionStorage.removeItem(TOKEN_KEY);
        } else {
          sessionStorage.setItem(TOKEN_KEY, token);
          localStorage.removeItem(TOKEN_KEY);
        }
      }

      function clearStoredToken() {
        localStorage.removeItem(TOKEN_KEY);
        sessionStorage.removeItem(TOKEN_KEY);
      }

      function formatVnd(amount) {
        const n = Math.round(Number(amount) || 0);
        return n.toString().replace(/\\B(?=(\\d{3})+(?!\\d))/g, '.') + 'đ';
      }

      function formatDateTimeVn(input) {
        if (!input) return '—';
        let parsed;
        if (typeof input === 'number') {
          parsed = new Date(input);
        } else {
          const hasTz = /(?:Z|[+-]\\d{2}:?\\d{2})$/i.test(input);
          parsed = new Date(hasTz ? input : input + 'Z');
        }
        if (Number.isNaN(parsed.getTime())) return String(input);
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

      function computeDateRange(preset) {
        if (preset === 'all') return { from: '', to: '' };
        const now = new Date();
        const daysMap = { today: 0, '3d': 2, '7d': 6, '14d': 13, '30d': 29 };
        const offsetDays = daysMap[preset] ?? 6;
        const from = new Date(now.getTime() - offsetDays * 24 * 60 * 60 * 1000);
        return { from: formatDateInputVn(from), to: formatDateInputVn(now) };
      }

      function getShopeeStatusTag(status) {
        switch (status) {
          case 'READY_TO_SHIP': return { label: 'Chờ xác nhận', color: 'gold' };
          case 'PROCESSED': return { label: 'Chuẩn bị hàng', color: 'blue' };
          case 'SHIPPED': return { label: 'Đang giao hàng', color: 'volcano' };
          case 'TO_CONFIRM_RECEIVE': return { label: 'Đã giao tới khách', color: 'green' };
          case 'COMPLETED': return { label: 'Hoàn thành', color: 'green' };
          case 'CANCELLED':
          case 'IN_CANCEL': return { label: 'Đã hủy', color: 'red' };
          case 'TO_RETURN': return { label: 'Trả hàng / Hoàn', color: 'red' };
          default: return { label: status || 'Khác', color: 'default' };
        }
      }

      const WOO_STATUS_OPTIONS = [
        { value: 'on-hold', label: 'Tạm giữ (Chờ CK)' },
        { value: 'pending', label: 'Chờ thanh toán' },
        { value: 'processing', label: 'Đang xử lý' },
        { value: 'completed', label: 'Đã hoàn thành' },
        { value: 'cancelled', label: 'Đã hủy' },
        { value: 'refunded', label: 'Đã hoàn tiền' },
        { value: 'failed', label: 'Thất bại' },
      ];

      function getWooStatusTag(status) {
        switch (String(status || '').toLowerCase()) {
          case 'on-hold': return { label: 'Tạm giữ (Chờ CK)', color: 'gold' };
          case 'pending': return { label: 'Chờ thanh toán', color: 'orange' };
          case 'processing': return { label: 'Đang xử lý', color: 'blue' };
          case 'completed': return { label: 'Đã hoàn thành', color: 'green' };
          case 'cancelled': return { label: 'Đã hủy', color: 'red' };
          case 'refunded': return { label: 'Đã hoàn tiền', color: 'purple' };
          case 'failed': return { label: 'Thất bại', color: 'volcano' };
          default: return { label: status || 'Khác', color: 'default' };
        }
      }

      function BrandLogo(props) {
        const [imgFailed, setImgFailed] = useState(false);
        return h('div', { className: 'flex items-center gap-3' },
          h('div', {
            className: (props.compact ? 'w-11 h-11' : 'w-12 h-12') + ' rounded-xl bg-white border border-amber-400/40 flex items-center justify-center p-1 shrink-0 overflow-hidden shadow-sm',
          },
            imgFailed
              ? h('span', { className: 'font-extrabold text-amber-600 text-base' }, 'MA')
              : h('img', { src: LOGO_URL, alt: 'Mộc An', className: 'w-full h-full object-contain', onError: () => setImgFailed(true) })
          ),
          h('div', { className: 'min-w-0' },
            h('div', { className: (props.compact ? 'text-base' : 'text-lg') + ' font-extrabold text-gray-800 leading-tight truncate' },
              'Quản lý ', h('span', { className: 'text-mocan-gold' }, 'đơn hàng')
            ),
            h('div', { className: 'text-[10.5px] font-bold tracking-wider uppercase text-mocan-leaf mt-0.5 truncate' }, props.subtitle || 'Mật Ong Lên Men Mộc An')
          )
        );
      }

      function App() {
        const screens = Grid.useBreakpoint();
        const isDesktop = Boolean(screens.lg);
        const [drawerOpen, setDrawerOpen] = useState(false);
        const tableBoxRef = useRef(null);
        const [tableScrollY, setTableScrollY] = useState(360);

        const [user, setUser] = useState(null);
        const [envMode, setEnvMode] = useState('production');
        const [authChecked, setAuthChecked] = useState(false);
        const [loginLoading, setLoginLoading] = useState(false);
        const [loginError, setLoginError] = useState('');
        const [activeTab, setActiveTab] = useState('shopee');
        const [clockText, setClockText] = useState('');

        // Admin status & Zalo state
        const [statusData, setStatusData] = useState(null);
        const [statusLoading, setStatusLoading] = useState(false);
        const [digestLoading, setDigestLoading] = useState(false);
        const [testZaloLoading, setTestZaloLoading] = useState(false);
        const [actionBanner, setActionBanner] = useState(null);

        // Zalo Bot state
        const [botChats, setBotChats] = useState([]);
        const [botActiveChatId, setBotActiveChatId] = useState('');
        const [botChatInput, setBotChatInput] = useState('');
        const [botLoading, setBotLoading] = useState(false);
        const [webhookLoading, setWebhookLoading] = useState(false);
        const [saveChatLoading, setSaveChatLoading] = useState(false);
        const [botBanner, setBotBanner] = useState(null);

        // Personal Zalo QR fallback state
        const [qrState, setQrState] = useState(null);
        const [qrBanner, setQrBanner] = useState(null);
        const qrTimerRef = useRef(null);

        // Shopee orders state (loads on button click only)
        const initialShopeeRange = computeDateRange('7d');
        const [shopeePreset, setShopeePreset] = useState('7d');
        const [shopeeFrom, setShopeeFrom] = useState(initialShopeeRange.from);
        const [shopeeTo, setShopeeTo] = useState(initialShopeeRange.to);
        const [shopeeStatus, setShopeeStatus] = useState('all');
        const [shopeeOrders, setShopeeOrders] = useState([]);
        const [shopeeLoaded, setShopeeLoaded] = useState(false);
        const [shopeeLoading, setShopeeLoading] = useState(false);
        const [shopeeNotifyingSn, setShopeeNotifyingSn] = useState(null);
        const [shopeeBanner, setShopeeBanner] = useState({
          type: 'info',
          text: 'Chọn khoảng thời gian và trạng thái rồi bấm "Lọc đơn Shopee" để tải danh sách đơn hàng.',
        });

        // WordPress orders state (loads on button click only)
        const [wooPreset, setWooPreset] = useState('all');
        const [wooFrom, setWooFrom] = useState('');
        const [wooTo, setWooTo] = useState('');
        const [wooStatusFilter, setWooStatusFilter] = useState('any');
        const [wooOrders, setWooOrders] = useState([]);
        const [wooLoaded, setWooLoaded] = useState(false);
        const [wooLoading, setWooLoading] = useState(false);
        const [wooModalOrder, setWooModalOrder] = useState(null);
        const [wooModalNextStatus, setWooModalNextStatus] = useState('processing');
        const [wooModalSaving, setWooModalSaving] = useState(false);
        const [wooBanner, setWooBanner] = useState({
          type: 'info',
          text: 'Chọn khoảng thời gian và trạng thái rồi bấm "Lọc đơn WordPress" để tải danh sách đơn hàng.',
        });

        const stopQrPolling = useCallback(() => {
          if (qrTimerRef.current) {
            clearInterval(qrTimerRef.current);
            qrTimerRef.current = null;
          }
        }, []);

        const handleLogout = useCallback((notice) => {
          stopQrPolling();
          clearStoredToken();
          setDrawerOpen(false);
          setUser(null);
          setStatusData(null);
          setShopeeOrders([]);
          setShopeeLoaded(false);
          setWooOrders([]);
          setWooLoaded(false);
          if (notice) setLoginError(notice);
        }, [stopQrPolling]);

        const apiFetch = useCallback(async (path, options = {}) => {
          const token = getStoredToken();
          const headers = Object.assign(
            token ? { authorization: 'Bearer ' + token } : {},
            options.body ? { 'content-type': 'application/json' } : {},
            options.headers || {}
          );
          const res = await fetch(path, Object.assign({}, options, { headers }));
          const data = await res.json().catch(() => ({}));
          if (res.status === 401 && path !== '/auth/login') {
            handleLogout('Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.');
            throw new Error(data.message || 'Unauthorized');
          }
          if (!res.ok) {
            throw new Error(data.message || ('HTTP ' + res.status));
          }
          return data;
        }, [handleLogout]);

        const loadBotChats = useCallback(async (silent = false) => {
          setBotLoading(true);
          if (!silent) setBotBanner({ type: 'info', text: 'Đang tìm các nhóm đã nhắn tin với Zalo Bot...' });
          try {
            const data = await apiFetch('/admin/zalo/bot/chats');
            const active = data.activeChatId || '';
            setBotActiveChatId(active);
            if (active) setBotChatInput((prev) => prev || active);
            const list = data.chats || [];
            setBotChats(list);
            if (!silent) {
              if (list.length > 0) {
                setBotBanner({ type: 'success', text: 'Tìm thấy ' + list.length + ' nhóm/hội thoại gần nhất. Bấm "Chọn nhóm này" để kích hoạt.' });
              } else {
                setBotBanner({ type: 'info', text: 'Chưa thấy tin nhắn nào gửi tới bot. Hãy bấm "Bật Webhook nhận tin nhóm", sau đó nhắn "@TênBot /id" trong nhóm Zalo rồi tìm lại.' });
              }
            }
          } catch (err) {
            if (!silent) setBotBanner({ type: 'error', text: err.message });
          } finally {
            setBotLoading(false);
          }
        }, [apiFetch]);

        const loadAdminStatus = useCallback(async () => {
          setStatusLoading(true);
          try {
            const data = await apiFetch('/admin/status');
            setStatusData(data);
            if (data.zalo?.mode === 'bot') {
              if (data.zalo?.activeChatId) {
                setBotActiveChatId(data.zalo.activeChatId);
                setBotChatInput((prev) => prev || data.zalo.activeChatId);
              }
              void loadBotChats(true);
            }
          } catch (err) {
            setActionBanner({ type: 'error', text: 'Không tải được trạng thái hệ thống: ' + err.message });
          } finally {
            setStatusLoading(false);
          }
        }, [apiFetch, loadBotChats]);

        useEffect(() => {
          const tick = () => {
            setClockText(new Intl.DateTimeFormat('vi-VN', {
              timeZone: 'Asia/Ho_Chi_Minh',
              weekday: 'short',
              day: '2-digit',
              month: '2-digit',
              year: 'numeric',
              hour: '2-digit',
              minute: '2-digit',
              hour12: false,
            }).format(new Date()));
          };
          tick();
          const id = setInterval(tick, 30000);
          return () => clearInterval(id);
        }, []);

        useEffect(() => {
          const saved = getStoredToken();
          if (!saved) {
            setAuthChecked(true);
            return;
          }
          apiFetch('/auth/me')
            .then((res) => {
              if (res.user) {
                setUser(res.user);
                if (res.nodeEnv) setEnvMode(res.nodeEnv);
                setActiveTab('shopee');
                if (res.user.role === 'admin') void loadAdminStatus();
              }
            })
            .catch(() => {})
            .finally(() => setAuthChecked(true));
        }, [apiFetch, loadAdminStatus]);

        useEffect(() => {
          const el = tableBoxRef.current;
          if (!el) return;
          const measure = () => {
            const rect = el.getBoundingClientRect();
            const nextY = Math.max(150, Math.floor(rect.height - 112));
            setTableScrollY(nextY);
          };
          measure();
          if (typeof ResizeObserver !== 'undefined') {
            const ro = new ResizeObserver(measure);
            ro.observe(el);
            return () => ro.disconnect();
          }
          window.addEventListener('resize', measure);
          return () => window.removeEventListener('resize', measure);
        }, [user, activeTab, shopeeLoaded, wooLoaded, shopeeBanner, wooBanner]);

        const onLoginFinish = async (values) => {
          setLoginLoading(true);
          setLoginError('');
          try {
            const cleanUsername = String(values.username || '').trim();
            const remember = Boolean(values.remember);
            const res = await apiFetch('/auth/login', {
              method: 'POST',
              body: JSON.stringify({
                username: cleanUsername,
                password: String(values.password || ''),
              }),
            });
            saveStoredToken(res.token, remember);
            if (remember) {
              localStorage.setItem(SAVED_USER_KEY, cleanUsername);
            } else {
              localStorage.removeItem(SAVED_USER_KEY);
            }
            setUser(res.user);
            if (res.nodeEnv) setEnvMode(res.nodeEnv);
            setActiveTab('shopee');
            message.success('Đăng nhập thành công');
            if (res.user.role === 'admin') {
              void loadAdminStatus();
            }
          } catch (err) {
            setLoginError(err.message || 'Đăng nhập thất bại');
          } finally {
            setLoginLoading(false);
          }
        };

        const handleRunDigest = async () => {
          setDigestLoading(true);
          setActionBanner({ type: 'info', text: 'Đang tổng hợp và gửi báo cáo vào nhóm Zalo...' });
          try {
            const res = await apiFetch('/admin/orders/run-digest', {
              method: 'POST',
              body: JSON.stringify({ force: true, waitForDelivery: true }),
            });
            const d = res.digest || {};
            const syncNote = d.pancakeSync?.error
              ? ' | Lỗi Pancake API: ' + d.pancakeSync.error
              : d.pancakeSync?.configured
                ? ' | Pancake API: ' + d.pancakeSync.fetchedCount + ' đơn'
                : '';
            const wooNote = d.wooSync?.error ? ' | Lỗi WooCommerce API: ' + d.wooSync.error : '';
            setActionBanner({
              type: d.pancakeSync?.error || d.wooSync?.error ? 'warning' : 'success',
              text: 'Đã gửi báo cáo tuần (' + (d.rangeLabel || '1 tuần qua') + ') vào nhóm Zalo — Shopee hoàn thành: ' + (d.deliveredCount ?? 0) + ', Shopee chưa hoàn thành: ' + (d.pendingShopeeCount ?? d.stuckCount ?? 0) + ', Website hoàn thành: ' + (d.wooCompletedCount ?? 0) + ', Website chưa hoàn thành: ' + (d.wooIncompleteCount ?? d.wooProcessingCount ?? 0) + syncNote + wooNote,
            });
            void loadAdminStatus();
          } catch (err) {
            setActionBanner({ type: 'error', text: 'Gửi báo cáo thất bại: ' + err.message });
          } finally {
            setDigestLoading(false);
          }
        };

        const handleTestZalo = async () => {
          setTestZaloLoading(true);
          setActionBanner({ type: 'info', text: 'Đang gửi tin nhắn thử nghiệm vào nhóm Zalo...' });
          try {
            const res = await apiFetch('/admin/zalo/test', { method: 'POST', body: '{}' });
            setActionBanner({ type: 'success', text: 'Đã gửi tin nhắn test thành công (msgId: ' + (res.msgId || 'ok') + ').' });
          } catch (err) {
            setActionBanner({ type: 'error', text: 'Gửi test thất bại: ' + err.message });
          } finally {
            setTestZaloLoading(false);
          }
        };

        const handleSetBotWebhook = async () => {
          setWebhookLoading(true);
          setBotBanner({ type: 'info', text: 'Đang đăng ký Webhook với Zalo Bot API...' });
          try {
            const res = await apiFetch('/admin/zalo/bot/webhook', { method: 'POST', body: '{}' });
            setBotBanner({ type: 'success', text: res.message || 'Đã bật Webhook Zalo Bot thành công.' });
          } catch (err) {
            setBotBanner({ type: 'error', text: err.message });
          } finally {
            setWebhookLoading(false);
          }
        };

        const handleSaveBotChatId = async (chatIdToSave) => {
          const trimmed = String(chatIdToSave || '').trim();
          if (!trimmed) {
            setBotBanner({ type: 'error', text: 'Vui lòng nhập hoặc chọn Group ID (VD: zgr-...).' });
            return;
          }
          setSaveChatLoading(true);
          setBotBanner({ type: 'info', text: 'Đang lưu Group ID ' + trimmed + '...' });
          try {
            const res = await apiFetch('/admin/zalo/bot/chat-id', {
              method: 'POST',
              body: JSON.stringify({ chatId: trimmed }),
            });
            setBotActiveChatId(trimmed);
            setBotChatInput(trimmed);
            setBotBanner({ type: 'success', text: res.message || ('Đã lưu Group ID ' + trimmed) });
            await loadBotChats(true);
          } catch (err) {
            setBotBanner({ type: 'error', text: err.message });
          } finally {
            setSaveChatLoading(false);
          }
        };

        const handleStartQr = async () => {
          setQrBanner(null);
          try {
            const res = await apiFetch('/admin/zalo/qr/start', { method: 'POST', body: '{}' });
            setQrState(res.qr);
            stopQrPolling();
            qrTimerRef.current = setInterval(async () => {
              try {
                const st = await apiFetch('/admin/zalo/qr/status');
                setQrState(st.qr);
                if (!st.qr || ['idle', 'success', 'expired', 'declined', 'error'].includes(st.qr.state)) {
                  stopQrPolling();
                  if (st.qr?.state === 'success') {
                    setQrBanner({ type: 'success', text: 'Gia hạn Zalo thành công (UID: ' + (st.qr.uid || 'OK') + '). ' + (st.qr.renderEnvSyncMessage || '') });
                    void loadAdminStatus();
                  } else if (st.qr && st.qr.state !== 'idle') {
                    setQrBanner({ type: 'error', text: st.qr.errorMessage || 'Đăng nhập QR thất bại.' });
                  }
                }
              } catch (pollErr) {
                stopQrPolling();
                setQrBanner({ type: 'error', text: pollErr.message });
              }
            }, 1500);
          } catch (err) {
            setQrBanner({ type: 'error', text: err.message });
          }
        };

        const handleCancelQr = async () => {
          stopQrPolling();
          try {
            const res = await apiFetch('/admin/zalo/qr/cancel', { method: 'POST', body: '{}' });
            setQrState(res.qr);
            setQrBanner({ type: 'info', text: 'Đã hủy phiên quét mã QR.' });
          } catch (err) {
            setQrBanner({ type: 'error', text: err.message });
          }
        };

        const handleLoadShopee = async () => {
          setShopeeLoading(true);
          setShopeeBanner({ type: 'info', text: 'Đang tải danh sách đơn hàng Shopee...' });
          try {
            const params = new URLSearchParams();
            if (shopeeFrom) params.set('after', new Date(shopeeFrom + 'T00:00:00+07:00').toISOString());
            if (shopeeTo) params.set('before', new Date(shopeeTo + 'T23:59:59+07:00').toISOString());
            if (shopeeStatus && shopeeStatus !== 'all') params.set('status', shopeeStatus);

            const data = await apiFetch('/admin/shopee/orders?' + params.toString());
            setShopeeLoaded(true);
            if (!data.configured) {
              setShopeeOrders([]);
              setShopeeBanner({ type: 'warning', text: 'Chưa cấu hình PANCAKE_API_KEY / PANCAKE_SHOP_ID trên server.' });
              return;
            }
            const list = data.orders || [];
            setShopeeOrders(list);
            setShopeeBanner({ type: 'success', text: 'Tìm thấy ' + list.length + ' đơn hàng Shopee trong khoảng thời gian đã chọn.' });
          } catch (err) {
            setShopeeBanner({ type: 'error', text: 'Không tải được đơn Shopee: ' + err.message });
          } finally {
            setShopeeLoading(false);
          }
        };

        const handleNotifyShopeeOrder = async (order) => {
          setShopeeNotifyingSn(order.orderSn);
          try {
            const res = await apiFetch('/admin/shopee/orders/' + encodeURIComponent(order.orderSn) + '/notify', {
              method: 'POST',
              body: JSON.stringify({
                status: order.status,
                createdAtMs: order.createdAtMs,
                eventTimeMs: order.eventTimeMs,
                buyerUsername: order.buyerUsername,
                totalAmount: order.totalAmount,
                carrier: order.carrier,
                trackingNumber: order.trackingNumber,
                shippingLabelUrl: order.shippingLabelUrl,
                note: order.note,
                items: order.items,
              }),
            });
            message.success(res.message || ('Đã gửi thông báo đơn #' + order.orderSn + ' vào nhóm Zalo!'));
          } catch (err) {
            message.error('Gửi thông báo đơn #' + order.orderSn + ' thất bại: ' + err.message);
          } finally {
            setShopeeNotifyingSn(null);
          }
        };

        const handleLoadWoo = async (keepBanner = false) => {
          setWooLoading(true);
          if (!keepBanner) setWooBanner({ type: 'info', text: 'Đang tải danh sách đơn hàng từ WordPress...' });
          try {
            const params = new URLSearchParams({ status: wooStatusFilter || 'any' });
            if (wooFrom) params.set('after', new Date(wooFrom + 'T00:00:00+07:00').toISOString());
            if (wooTo) params.set('before', new Date(wooTo + 'T23:59:59+07:00').toISOString());

            const data = await apiFetch('/admin/woo/orders?' + params.toString());
            setWooLoaded(true);
            if (!data.configured) {
              setWooOrders([]);
              setWooBanner({ type: 'warning', text: 'Chưa cấu hình WOO_SITE_URL / WOO_CONSUMER_KEY / WOO_CONSUMER_SECRET trên server.' });
              return;
            }
            const list = data.orders || [];
            setWooOrders(list);
            if (!keepBanner) {
              setWooBanner({ type: 'success', text: 'Tìm thấy ' + list.length + ' đơn hàng WordPress khớp điều kiện lọc.' });
            }
          } catch (err) {
            setWooBanner({ type: 'error', text: 'Không tải được đơn WordPress: ' + err.message });
          } finally {
            setWooLoading(false);
          }
        };

        const handleSaveWooStatus = async () => {
          if (!wooModalOrder) return;
          const orderId = wooModalOrder.id;
          const orderNumber = wooModalOrder.number;
          const nextStatus = wooModalNextStatus;
          setWooModalSaving(true);
          try {
            const res = await apiFetch('/admin/woo/orders/' + encodeURIComponent(orderId) + '/status', {
              method: 'POST',
              body: JSON.stringify({ status: nextStatus }),
            });
            const tagInfo = getWooStatusTag(nextStatus);
            setWooModalOrder(null);
            setWooBanner({
              type: 'success',
              text: res.message || ('Đã chuyển đơn #' + orderNumber + ' sang trạng thái "' + tagInfo.label + '".'),
            });
            message.success('Đã cập nhật đơn #' + orderNumber);
            await handleLoadWoo(true);
          } catch (err) {
            message.error('Lỗi cập nhật đơn #' + orderNumber + ': ' + err.message);
            setWooBanner({ type: 'error', text: 'Lỗi cập nhật đơn #' + orderNumber + ': ' + err.message });
          } finally {
            setWooModalSaving(false);
          }
        };

        const shopeeColumns = [
          {
            title: 'Mã đơn',
            dataIndex: 'orderSn',
            key: 'orderSn',
            width: 175,
            fixed: isDesktop ? 'left' : undefined,
            render: (val) => h('strong', { className: 'whitespace-nowrap' }, '#' + val),
          },
          {
            title: 'Ngày tạo',
            dataIndex: 'createdAtMs',
            key: 'createdAtMs',
            width: 150,
            render: (val) => h('span', { className: 'whitespace-nowrap tabular-nums' }, formatDateTimeVn(val)),
          },
          {
            title: 'Khách hàng',
            dataIndex: 'buyerUsername',
            key: 'buyerUsername',
            width: 185,
            render: (val, rec) => h('div', null,
              h('div', { className: 'font-semibold text-gray-800' }, val || 'Khách Shopee'),
              rec.note ? h('div', { className: 'text-xs text-gray-500 mt-0.5' }, 'Ghi chú: ' + rec.note) : null
            ),
          },
          {
            title: 'Sản phẩm',
            dataIndex: 'items',
            key: 'items',
            width: 280,
            render: (items) => {
              if (!items || !items.length) return '—';
              const text = items
                .slice(0, 3)
                .map((i) => i.name + (i.modelName ? ' (' + i.modelName + ')' : '') + ' ×' + i.quantity)
                .join('; ');
              return text + (items.length > 3 ? ' (+' + (items.length - 3) + ' SP)' : '');
            },
          },
          {
            title: 'Tổng tiền',
            dataIndex: 'totalAmount',
            key: 'totalAmount',
            width: 130,
            align: 'right',
            render: (val) => h('strong', { className: 'text-mocan-goldDark whitespace-nowrap tabular-nums' }, formatVnd(val)),
          },
          {
            title: 'Vận chuyển',
            dataIndex: 'carrier',
            key: 'carrier',
            width: 175,
            render: (val, rec) => h('div', null,
              h('div', null, val || 'Chưa cập nhật'),
              rec.trackingNumber ? h('div', { className: 'text-xs text-gray-500' }, rec.trackingNumber) : null
            ),
          },
          {
            title: 'Trạng thái',
            dataIndex: 'status',
            key: 'status',
            width: 150,
            render: (val) => {
              const t = getShopeeStatusTag(val);
              return h(Tag, { color: t.color, style: { margin: 0, fontWeight: 600 } }, t.label);
            },
          },
          {
            title: 'Thao tác',
            key: 'action',
            width: 230,
            fixed: isDesktop ? 'right' : undefined,
            render: (_, rec) => h(Space, { size: 6 },
              h(Button, {
                size: 'small',
                type: 'primary',
                loading: shopeeNotifyingSn === rec.orderSn,
                onClick: () => void handleNotifyShopeeOrder(rec),
              }, 'Thông báo đơn'),
              rec.orderUrl
                ? h(Button, {
                    size: 'small',
                    href: rec.orderUrl,
                    target: '_blank',
                    rel: 'noopener noreferrer',
                  }, 'Mở Shopee')
                : null
            ),
          },
        ];

        const wooColumns = [
          {
            title: 'Mã đơn',
            dataIndex: 'number',
            key: 'number',
            width: 110,
            fixed: isDesktop ? 'left' : undefined,
            render: (val) => h('strong', { className: 'whitespace-nowrap' }, '#' + val),
          },
          {
            title: 'Ngày tạo',
            key: 'created',
            width: 150,
            render: (_, rec) => h('span', { className: 'whitespace-nowrap tabular-nums' }, formatDateTimeVn(rec.dateCreatedGmt || rec.dateCreated)),
          },
          {
            title: 'Khách hàng',
            dataIndex: 'customerName',
            key: 'customerName',
            width: 185,
            render: (val, rec) => h('div', null,
              h('div', { className: 'font-semibold text-gray-800' }, val || 'Khách hàng'),
              rec.customerPhone ? h('div', { className: 'text-xs text-gray-500' }, rec.customerPhone) : null
            ),
          },
          {
            title: 'Sản phẩm',
            dataIndex: 'items',
            key: 'items',
            width: 280,
            render: (items) => {
              if (!items || !items.length) return '—';
              const text = items.slice(0, 3).map((i) => i.name + ' ×' + i.quantity).join('; ');
              return text + (items.length > 3 ? ' (+' + (items.length - 3) + ' SP)' : '');
            },
          },
          {
            title: 'Tổng tiền',
            dataIndex: 'total',
            key: 'total',
            width: 130,
            align: 'right',
            render: (val) => h('strong', { className: 'text-mocan-goldDark whitespace-nowrap tabular-nums' }, formatVnd(val)),
          },
          {
            title: 'Thanh toán',
            dataIndex: 'paymentMethodTitle',
            key: 'paymentMethodTitle',
            width: 175,
            render: (val) => val || 'Chuyển khoản',
          },
          {
            title: 'Trạng thái',
            dataIndex: 'status',
            key: 'status',
            width: 165,
            fixed: isDesktop ? 'right' : undefined,
            render: (val, rec) => {
              const t = getWooStatusTag(val);
              return h(Tooltip, { title: 'Bấm để cập nhật trạng thái đơn hàng' },
                h(Tag, {
                  color: t.color,
                  style: { margin: 0, fontWeight: 600, cursor: 'pointer', userSelect: 'none' },
                  onClick: () => {
                    setWooModalOrder(rec);
                    setWooModalNextStatus(String(rec.status || 'processing').toLowerCase());
                  },
                }, t.label)
              );
            },
          },
        ];

        const botChatColumns = [
          {
            title: 'Group / Chat ID',
            dataIndex: 'chatId',
            key: 'chatId',
            render: (val) => h('strong', { className: 'whitespace-nowrap' }, val),
          },
          {
            title: 'Loại',
            dataIndex: 'chatType',
            key: 'chatType',
            width: 135,
            render: (val, rec) => h(Tag, { color: botActiveChatId === rec.chatId ? 'green' : 'gold', style: { margin: 0 } }, (val || 'CHAT') + (botActiveChatId === rec.chatId ? ' • Đang chọn' : '')),
          },
          {
            title: 'Tin nhắn gần nhất',
            key: 'last',
            render: (_, rec) => (rec.lastSender || 'Thành viên') + (rec.lastText ? ' — "' + rec.lastText + '"' : ''),
          },
          {
            title: 'Thao tác',
            key: 'select',
            width: 165,
            render: (_, rec) => h(Button, {
              size: 'small',
              type: botActiveChatId === rec.chatId ? 'default' : 'primary',
              className: botActiveChatId === rec.chatId ? undefined : 'btn-leaf',
              disabled: botActiveChatId === rec.chatId,
              loading: saveChatLoading,
              onClick: () => void handleSaveBotChatId(rec.chatId),
            }, botActiveChatId === rec.chatId ? 'Đang dùng nhóm này' : 'Chọn nhóm này'),
          },
        ];

        const themeConfig = {
          token: {
            colorPrimary: '#d69f31',
            colorSuccess: '#38b208',
            colorWarning: '#dd9933',
            colorError: '#ec162c',
            colorBgLayout: '#FAF7F0',
            colorBgContainer: '#FFFFFF',
            colorBorderSecondary: '#EAE2D2',
            borderRadius: 8,
            fontFamily: "'Montserrat', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
          },
          components: {
            Button: { fontWeight: 600 },
            Menu: {
              itemSelectedBg: '#FDF4E1',
              itemSelectedColor: '#B8801A',
              itemHoverBg: '#F6F1E5',
            },
          },
        };

        if (!authChecked) {
          return h(ConfigProvider, { theme: themeConfig },
            h('div', { className: 'login-bg min-h-screen flex items-center justify-center p-4' },
              h(Text, { type: 'secondary' }, 'Đang tải phiên làm việc...')
            )
          );
        }

        if (!user) {
          return h(ConfigProvider, { theme: themeConfig },
            h('div', { className: 'login-bg min-h-screen flex items-center justify-center px-4 py-8' },
              h(Card, { className: 'w-full max-w-md rounded-2xl border border-amber-400/40 shadow-xl overflow-hidden', bordered: false },
                h('div', { className: 'h-1 -mx-6 -mt-6 mb-5 bg-gradient-to-r from-[#d69f31] via-[#dd9933] to-[#38b208]' }),
                h(BrandLogo, { subtitle: 'Mật Ong Lên Men Mộc An' }),
                h(Divider, { className: 'my-4' }),
                h(Form, {
                  layout: 'vertical',
                  onFinish: onLoginFinish,
                  requiredMark: false,
                  initialValues: {
                    username: localStorage.getItem(SAVED_USER_KEY) || '',
                    remember: true,
                  },
                },
                  h(Form.Item, {
                    label: 'Tên đăng nhập',
                    name: 'username',
                    rules: [{ required: true, message: 'Vui lòng nhập tên đăng nhập' }],
                  }, h(Input, { size: 'large', placeholder: 'admin hoặc manager', autoComplete: 'username' })),
                  h(Form.Item, {
                    label: 'Mật khẩu',
                    name: 'password',
                    rules: [{ required: true, message: 'Vui lòng nhập mật khẩu' }],
                  }, h(Input.Password, { size: 'large', placeholder: 'Nhập mật khẩu truy cập...', autoComplete: 'current-password' })),
                  h(Form.Item, {
                    name: 'remember',
                    valuePropName: 'checked',
                    style: { marginBottom: 16 },
                  }, h(Checkbox, null, 'Lưu mật khẩu (tự động đăng nhập trong 30 ngày)')),
                  loginError ? h(Alert, { type: 'error', showIcon: true, message: loginError, className: 'mb-4' }) : null,
                  h(Button, {
                    type: 'primary',
                    htmlType: 'submit',
                    size: 'large',
                    block: true,
                    loading: loginLoading,
                  }, 'Đăng nhập')
                ),
                h('div', { className: 'mt-4 pt-3.5 border-t border-mocan-border flex items-center justify-between text-xs text-gray-500' },
                  h('span', null, 'Phân quyền Admin & Manager'),
                  h('span', { className: 'text-mocan-goldDark font-bold' }, 'matonglenmen.vn')
                )
              )
            )
          );
        }

        const isAdmin = user.role === 'admin';
        const menuItems = [
          { key: 'shopee', label: 'Đơn hàng Shopee' },
          { key: 'wordpress', label: 'Đơn hàng WordPress' },
        ];

        const sectionTitleMap = {
          settings: 'MỘC AN • THIẾT LẬP HỆ THỐNG',
          shopee: 'MỘC AN • ĐƠN HÀNG SHOPEE',
          wordpress: 'MỘC AN • ĐƠN HÀNG WORDPRESS',
        };

        const isBotMode = statusData?.zalo?.mode === 'bot';
        const zaloModeLabel = isBotMode
          ? (statusData?.zalo?.botInfo?.name || 'Zalo Bot')
          : 'Cá nhân';

        const openSettingsTab = () => {
          setActiveTab('settings');
          setDrawerOpen(false);
          void loadAdminStatus();
        };

        const renderGearButton = () => h(Tooltip, { title: 'Thiết lập hệ thống' },
          h(Button, {
            size: 'small',
            shape: 'circle',
            type: activeTab === 'settings' ? 'primary' : 'default',
            'aria-label': 'Thiết lập hệ thống',
            onClick: openSettingsTab,
            style: { display: 'inline-flex', alignItems: 'center', justifyContent: 'center' },
          },
            h('svg', {
              viewBox: '0 0 24 24',
              width: 15,
              height: 15,
              fill: 'none',
              stroke: 'currentColor',
              strokeWidth: 2,
              strokeLinecap: 'round',
              strokeLinejoin: 'round',
            },
              h('circle', { cx: 12, cy: 12, r: 3 }),
              h('path', { d: 'M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z' })
            )
          )
        );

        const renderSidebarBody = () => h('div', { className: 'flex flex-col h-full' },
          h(BrandLogo, { compact: true, subtitle: 'Men Mộc An' }),
          h(Menu, {
            mode: 'inline',
            className: 'sider-menu mt-5 flex-1',
            selectedKeys: activeTab === 'settings' ? [] : [activeTab],
            items: menuItems,
            onClick: (e) => {
              setActiveTab(e.key);
              setDrawerOpen(false);
            },
          }),
          h('div', { className: 'border-t border-mocan-border pt-3.5 flex flex-col gap-2.5' },
            h('div', { className: 'flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl bg-[#FFFDF8] border border-mocan-border' },
              h('div', { className: 'min-w-0' },
                h('div', { className: 'font-bold text-sm text-gray-800 truncate' }, user.username),
                h('div', { className: 'text-[11px] text-gray-500' }, 'Phiên hoạt động')
              ),
              h('div', { className: 'flex items-center gap-1.5 shrink-0' },
                h(Tag, { color: isAdmin ? 'gold' : 'green', style: { margin: 0, fontWeight: 700 } }, user.role.toUpperCase()),
                isAdmin ? renderGearButton() : null
              )
            ),
            h(Button, { block: true, onClick: () => handleLogout('Bạn đã đăng xuất thành công.') }, 'Đăng xuất')
          )
        );

        const isTableTab = activeTab === 'shopee' || activeTab === 'wordpress';

        return h(ConfigProvider, { theme: themeConfig },
          h(Layout, { className: 'h-[100dvh] overflow-hidden w-full' },
            isDesktop
              ? h(Sider, { width: 260, className: 'app-sider shrink-0' }, renderSidebarBody())
              : h(Drawer, {
                  placement: 'left',
                  open: drawerOpen,
                  onClose: () => setDrawerOpen(false),
                  width: 280,
                  closable: false,
                  styles: { body: { padding: '20px 14px 16px' } },
                }, renderSidebarBody()),

            h(Layout, { className: 'min-w-0 flex-1 w-full h-full flex flex-col overflow-hidden' },
              h(Header, { className: 'app-header shrink-0 flex items-center justify-between gap-3 w-full' },
                h('div', { className: 'flex items-center gap-3 min-w-0' },
                  !isDesktop
                    ? h(Button, { size: 'middle', onClick: () => setDrawerOpen(true) }, 'Menu')
                    : null,
                  h('span', { className: 'text-xs font-extrabold tracking-widest text-mocan-goldDark truncate' }, sectionTitleMap[activeTab] || 'MỘC AN'),
                  envMode !== 'production'
                    ? h(Tag, { color: 'blue', style: { margin: 0, fontWeight: 700 } }, 'LOCAL DEV')
                    : null
                ),
                h('div', { className: 'flex items-center gap-2 shrink-0' },
                  h('span', { className: 'hidden sm:inline text-xs font-semibold text-gray-500 tabular-nums' }, clockText),
                  !isDesktop
                    ? h(Tag, { color: isAdmin ? 'gold' : 'green', style: { margin: 0, fontWeight: 700 } }, user.role.toUpperCase())
                    : null,
                  !isDesktop && isAdmin ? renderGearButton() : null
                )
              ),

              h(Content, {
                className: isTableTab
                  ? 'w-full flex-1 min-h-0 overflow-hidden flex flex-col px-4 sm:px-6 lg:px-7 py-4 lg:py-5'
                  : 'w-full flex-1 min-h-0 overflow-y-auto px-4 sm:px-6 lg:px-7 py-5 lg:py-6',
              },
                // ===== TAB 1: THIẾT LẬP (ADMIN ONLY) =====
                isAdmin && activeTab === 'settings'
                  ? h('div', { className: 'w-full flex flex-col gap-5' },
                      h('div', { className: 'flex flex-col sm:flex-row sm:items-end justify-between gap-3' },
                        h('div', null,
                          h(Title, { level: 3, style: { margin: 0 } }, 'Thiết lập Hệ thống'),
                          h(Text, { type: 'secondary' }, 'Giám sát kết nối Zalo Bot, gửi báo cáo định kỳ và cấu hình nhóm nhận thông báo.')
                        ),
                        h(Button, { loading: statusLoading, onClick: () => void loadAdminStatus() }, 'Tải lại trạng thái')
                      ),

                      h(Card, {
                        className: 'mocan-card w-full',
                        title: 'Trạng thái Hệ thống',
                        extra: h(Tag, { color: 'gold', style: { margin: 0, fontWeight: 700 } }, 'Quản trị viên'),
                      },
                        h(Row, { gutter: [14, 14] },
                          h(Col, { xs: 24, md: 12, xl: 8 },
                            h(Card, { className: 'stat-card h-full', size: 'small' },
                              h('div', { className: 'text-xs text-gray-500 font-semibold uppercase tracking-wide mb-2' }, 'Kết nối Zalo'),
                              statusData
                                ? h(Tag, {
                                    color: statusData.zalo?.connected ? 'green' : 'red',
                                    style: { fontSize: 13, padding: '4px 10px', fontWeight: 700, whiteSpace: 'normal' },
                                  }, (statusData.zalo?.connected ? 'Đã kết nối' : 'Mất kết nối') + ' (' + zaloModeLabel + ')')
                                : h(Text, { type: 'secondary' }, '—')
                            )
                          ),
                          h(Col, { xs: 12, sm: 6, xl: 4 },
                            h(Card, { className: 'stat-card h-full', size: 'small' },
                              h(Statistic, { title: 'Bộ nhớ', value: (statusData?.storageMode || '—').toUpperCase(), valueStyle: { fontSize: 18, fontWeight: 800 } })
                            )
                          ),
                          h(Col, { xs: 12, sm: 6, xl: 4 },
                            h(Card, { className: 'stat-card h-full', size: 'small' },
                              h(Statistic, { title: 'Hàng đợi tin', value: statusData?.queue?.length ?? 0, valueStyle: { fontSize: 18, fontWeight: 800 } })
                            )
                          ),
                          h(Col, { xs: 12, sm: 6, xl: 4 },
                            h(Card, { className: 'stat-card h-full', size: 'small' },
                              h(Statistic, { title: 'Đơn kẹt > 24h', value: statusData?.monitor?.watchingProcessedCount ?? 0, valueStyle: { fontSize: 18, fontWeight: 800 } })
                            )
                          ),
                          h(Col, { xs: 12, sm: 6, xl: 4 },
                            h(Card, { className: 'stat-card h-full', size: 'small' },
                              h(Statistic, { title: 'Giao 1 tuần', value: statusData?.monitor?.pendingDeliveredCount ?? 0, valueStyle: { fontSize: 18, fontWeight: 800 } })
                            )
                          )
                        ),
                        h('div', { className: 'flex flex-wrap gap-2.5 mt-5' },
                          h(Button, { type: 'primary', loading: digestLoading, onClick: () => void handleRunDigest() }, 'Gửi báo cáo ngay'),
                          h(Button, { type: 'primary', className: 'btn-leaf', loading: testZaloLoading, onClick: () => void handleTestZalo() }, 'Gửi tin test vào nhóm Zalo')
                        ),
                        actionBanner ? h(Alert, { type: actionBanner.type, showIcon: true, message: actionBanner.text, className: 'mt-4' }) : null
                      ),

                      isBotMode
                        ? h(Card, {
                            className: 'mocan-card w-full',
                            title: 'Zalo Bot — Chọn Group nhận thông báo',
                            extra: h(Tag, { color: 'green', style: { margin: 0, fontWeight: 700 } }, 'Zalo Bot API chính thức'),
                          },
                            h(Text, { type: 'secondary', className: 'block mb-4' },
                              'Để lấy mã nhóm (zgr-...): Bước 1 bấm "Bật Webhook nhận tin nhóm" → Bước 2 vào nhóm Zalo nhắn "@TênBot /id" → Bước 3 bấm "Tìm Group ID từ tin nhắn gần nhất" rồi chọn nhóm.'
                            ),
                            h('div', { className: 'flex flex-wrap gap-2.5 mb-4' },
                              h(Button, { loading: webhookLoading, onClick: () => void handleSetBotWebhook() }, 'Bật Webhook nhận tin nhóm'),
                              h(Button, { type: 'primary', loading: botLoading, onClick: () => void loadBotChats(false) }, 'Tìm Group ID từ tin nhắn gần nhất')
                            ),
                            h('div', { className: 'flex flex-col sm:flex-row gap-2.5 max-w-2xl' },
                              h(Input, {
                                value: botChatInput,
                                onChange: (e) => setBotChatInput(e.target.value),
                                placeholder: 'Hoặc dán trực tiếp Group ID (VD: zgr-...)...',
                                className: 'flex-1',
                              }),
                              h(Button, {
                                type: 'primary',
                                className: 'btn-leaf shrink-0',
                                loading: saveChatLoading,
                                onClick: () => void handleSaveBotChatId(botChatInput),
                              }, 'Lưu Group ID')
                            ),
                            botBanner ? h(Alert, { type: botBanner.type, showIcon: true, message: botBanner.text, className: 'mt-4' }) : null,
                            botChats.length > 0
                              ? h(Table, {
                                  className: 'mt-4',
                                  size: 'middle',
                                  rowKey: 'chatId',
                                  columns: botChatColumns,
                                  dataSource: botChats,
                                  pagination: false,
                                  scroll: { x: 640, y: 260 },
                                })
                              : null
                          )
                        : h(Card, { className: 'mocan-card w-full', title: 'Quét mã QR gia hạn Zalo (Dự phòng)' },
                            h(Text, { type: 'secondary', className: 'block mb-4' },
                              'Chế độ dự phòng khi chưa cấu hình ZALO_BOT_TOKEN. Quét mã QR để đăng nhập lại phiên Zalo cá nhân.'
                            ),
                            h(Space, { wrap: true },
                              h(Button, { type: 'primary', onClick: () => void handleStartQr() }, 'Tạo mã QR đăng nhập Zalo'),
                              qrState && ['generating', 'waiting_scan', 'scanned'].includes(qrState.state)
                                ? h(Button, { danger: true, onClick: () => void handleCancelQr() }, 'Hủy phiên QR')
                                : null
                            ),
                            qrState && ['generating', 'waiting_scan', 'scanned'].includes(qrState.state)
                              ? h('div', { className: 'mt-4 p-5 text-center rounded-xl border border-dashed border-amber-400/60 bg-[#FFFDF8]' },
                                  qrState.qrImageBase64 ? h('img', { src: 'data:image/png;base64,' + qrState.qrImageBase64, alt: 'Zalo QR', className: 'w-56 h-56 mx-auto mb-3 bg-white p-2.5 rounded-xl border border-mocan-border' }) : null,
                                  h('div', null,
                                    qrState.state === 'generating'
                                      ? 'Đang tạo mã QR từ Zalo...'
                                      : qrState.state === 'waiting_scan'
                                        ? 'Mở ứng dụng Zalo trên điện thoại và quét mã QR này.'
                                        : 'Đã quét bởi "' + (qrState.scannedDisplayName || 'Zalo') + '". Bấm Đăng nhập trên điện thoại.'
                                  )
                                )
                              : null,
                            qrBanner ? h(Alert, { type: qrBanner.type, showIcon: true, message: qrBanner.text, className: 'mt-4' }) : null
                          )
                    )
                  : null,

                // ===== TAB 2: ĐƠN HÀNG SHOPEE =====
                activeTab === 'shopee'
                  ? h('div', { className: 'w-full flex-1 min-h-0 flex flex-col gap-3 overflow-hidden' },
                      h('div', { className: 'shrink-0' },
                        h(Title, { level: 3, style: { margin: 0 } }, 'Đơn hàng Shopee'),
                      ),
                      h(Card, {
                        className: 'mocan-card w-full flex-1 min-h-0 flex flex-col overflow-hidden',
                        styles: { body: { display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, overflow: 'hidden', padding: '16px 20px' } },
                      },
                        h('div', { className: 'shrink-0 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end mb-3' },
                          h('div', { className: 'flex flex-col gap-1.5' },
                            h('label', { className: 'text-[11px] font-bold uppercase tracking-wider text-gray-500' }, 'Khoảng thời gian'),
                            h(Select, {
                              className: 'w-full',
                              value: shopeePreset,
                              onChange: (val) => {
                                setShopeePreset(val);
                                if (val !== 'custom') {
                                  const r = computeDateRange(val);
                                  setShopeeFrom(r.from);
                                  setShopeeTo(r.to);
                                }
                              },
                              options: [
                                { value: 'today', label: 'Hôm nay' },
                                { value: '3d', label: '3 ngày qua' },
                                { value: '7d', label: '7 ngày qua' },
                                { value: '14d', label: '14 ngày qua' },
                                { value: '30d', label: '30 ngày qua' },
                                { value: 'custom', label: 'Tùy chọn ngày' },
                              ],
                            })
                          ),
                          h('div', { className: 'flex flex-col gap-1.5' },
                            h('label', { className: 'text-[11px] font-bold uppercase tracking-wider text-gray-500' }, 'Từ ngày'),
                            h('input', {
                              type: 'date',
                              className: 'date-native',
                              value: shopeeFrom,
                              onChange: (e) => { setShopeeFrom(e.target.value); setShopeePreset('custom'); },
                            })
                          ),
                          h('div', { className: 'flex flex-col gap-1.5' },
                            h('label', { className: 'text-[11px] font-bold uppercase tracking-wider text-gray-500' }, 'Đến ngày'),
                            h('input', {
                              type: 'date',
                              className: 'date-native',
                              value: shopeeTo,
                              onChange: (e) => { setShopeeTo(e.target.value); setShopeePreset('custom'); },
                            })
                          ),
                          h('div', { className: 'flex flex-col gap-1.5' },
                            h('label', { className: 'text-[11px] font-bold uppercase tracking-wider text-gray-500' }, 'Trạng thái'),
                            h(Select, {
                              className: 'w-full',
                              value: shopeeStatus,
                              onChange: setShopeeStatus,
                              options: [
                                { value: 'all', label: 'Tất cả trạng thái' },
                                { value: 'pending', label: 'Chờ xử lý / Chuẩn bị hàng' },
                                { value: 'shipping', label: 'Đang giao hàng' },
                                { value: 'delivered', label: 'Đã giao thành công' },
                                { value: 'cancelled', label: 'Đã hủy / Hoàn' },
                              ],
                            })
                          ),
                          h('div', { className: 'sm:col-span-2 lg:col-span-1' },
                            h(Button, {
                              type: 'primary',
                              block: true,
                              className: 'btn-shopee',
                              loading: shopeeLoading,
                              onClick: () => void handleLoadShopee(),
                              style: { height: 36 },
                            }, 'Lọc đơn Shopee')
                          )
                        ),
                        shopeeBanner ? h(Alert, { type: shopeeBanner.type, showIcon: true, message: shopeeBanner.text, className: 'shrink-0 mb-3' }) : null,
                        h('div', { ref: tableBoxRef, className: 'flex-1 min-h-0 overflow-hidden' },
                          shopeeLoaded
                            ? h(Table, {
                                size: 'middle',
                                rowKey: 'orderSn',
                                columns: shopeeColumns,
                                dataSource: shopeeOrders,
                                loading: shopeeLoading,
                                scroll: { x: 1120, y: tableScrollY },
                                pagination: { pageSize: 20, showSizeChanger: true, showTotal: (t) => 'Tổng ' + t + ' đơn', style: { marginBottom: 0 } },
                                locale: { emptyText: 'Không có đơn hàng Shopee nào khớp điều kiện lọc.' },
                              })
                            : null
                        )
                      )
                    )
                  : null,

                // ===== TAB 3: ĐƠN HÀNG WORDPRESS =====
                activeTab === 'wordpress'
                  ? h('div', { className: 'w-full flex-1 min-h-0 flex flex-col gap-3 overflow-hidden' },
                      h('div', { className: 'shrink-0' },
                        h(Title, { level: 3, style: { margin: 0 } }, 'Đơn hàng WordPress'),
                      ),
                      h(Card, {
                        className: 'mocan-card w-full flex-1 min-h-0 flex flex-col overflow-hidden',
                        styles: { body: { display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, overflow: 'hidden', padding: '16px 20px' } },
                      },
                        h('div', { className: 'shrink-0 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end mb-3' },
                          h('div', { className: 'flex flex-col gap-1.5' },
                            h('label', { className: 'text-[11px] font-bold uppercase tracking-wider text-gray-500' }, 'Khoảng thời gian'),
                            h(Select, {
                              className: 'w-full',
                              value: wooPreset,
                              onChange: (val) => {
                                setWooPreset(val);
                                if (val !== 'custom') {
                                  const r = computeDateRange(val);
                                  setWooFrom(r.from);
                                  setWooTo(r.to);
                                }
                              },
                              options: [
                                { value: 'all', label: 'Tất cả' },
                                { value: 'today', label: 'Hôm nay' },
                                { value: '3d', label: '3 ngày qua' },
                                { value: '7d', label: '7 ngày qua' },
                                { value: '30d', label: '30 ngày qua' },
                                { value: 'custom', label: 'Tùy chọn ngày' },
                              ],
                            })
                          ),
                          h('div', { className: 'flex flex-col gap-1.5' },
                            h('label', { className: 'text-[11px] font-bold uppercase tracking-wider text-gray-500' }, 'Từ ngày'),
                            h('input', {
                              type: 'date',
                              className: 'date-native',
                              value: wooFrom,
                              onChange: (e) => { setWooFrom(e.target.value); setWooPreset('custom'); },
                            })
                          ),
                          h('div', { className: 'flex flex-col gap-1.5' },
                            h('label', { className: 'text-[11px] font-bold uppercase tracking-wider text-gray-500' }, 'Đến ngày'),
                            h('input', {
                              type: 'date',
                              className: 'date-native',
                              value: wooTo,
                              onChange: (e) => { setWooTo(e.target.value); setWooPreset('custom'); },
                            })
                          ),
                          h('div', { className: 'flex flex-col gap-1.5' },
                            h('label', { className: 'text-[11px] font-bold uppercase tracking-wider text-gray-500' }, 'Trạng thái'),
                            h(Select, {
                              className: 'w-full',
                              value: wooStatusFilter,
                              onChange: setWooStatusFilter,
                              options: [
                                { value: 'any', label: 'Tất cả trạng thái' },
                                ...WOO_STATUS_OPTIONS,
                              ],
                            })
                          ),
                          h('div', { className: 'sm:col-span-2 lg:col-span-1' },
                            h(Button, {
                              type: 'primary',
                              block: true,
                              loading: wooLoading,
                              onClick: () => void handleLoadWoo(false),
                              style: { height: 36 },
                            }, 'Lọc đơn WordPress')
                          )
                        ),
                        wooBanner ? h(Alert, { type: wooBanner.type, showIcon: true, message: wooBanner.text, className: 'shrink-0 mb-3' }) : null,
                        h('div', { ref: tableBoxRef, className: 'flex-1 min-h-0 overflow-hidden' },
                          wooLoaded
                            ? h(Table, {
                                size: 'middle',
                                rowKey: 'id',
                                columns: wooColumns,
                                dataSource: wooOrders,
                                loading: wooLoading,
                                scroll: { x: 1020, y: tableScrollY },
                                pagination: { pageSize: 20, showSizeChanger: true, showTotal: (t) => 'Tổng ' + t + ' đơn', style: { marginBottom: 0 } },
                                locale: { emptyText: 'Không có đơn WordPress nào khớp điều kiện lọc.' },
                              })
                            : null
                        )
                      ),
                      h(Modal, {
                        title: wooModalOrder ? ('Cập nhật trạng thái đơn #' + wooModalOrder.number) : 'Cập nhật trạng thái',
                        open: Boolean(wooModalOrder),
                        centered: true,
                        okText: 'Lưu',
                        cancelText: 'Hủy',
                        confirmLoading: wooModalSaving,
                        onOk: () => void handleSaveWooStatus(),
                        onCancel: () => { if (!wooModalSaving) setWooModalOrder(null); },
                      },
                        wooModalOrder
                          ? h('div', { className: 'flex flex-col gap-3 pt-2' },
                              h('div', { className: 'rounded-lg bg-[#FFFDF8] border border-mocan-border p-3 text-sm text-gray-700 flex flex-col gap-1' },
                                h('div', null, 'Khách hàng: ', h('strong', null, wooModalOrder.customerName || 'Khách hàng')),
                                h('div', null, 'Tổng tiền: ', h('strong', { className: 'text-mocan-goldDark' }, formatVnd(wooModalOrder.total))),
                                h('div', null, 'Trạng thái hiện tại: ', h(Tag, { color: getWooStatusTag(wooModalOrder.status).color, style: { marginLeft: 4 } }, getWooStatusTag(wooModalOrder.status).label))
                              ),
                              h('div', { className: 'flex flex-col gap-1.5' },
                                h('label', { className: 'text-xs font-bold uppercase tracking-wider text-gray-500' }, 'Chọn trạng thái mới'),
                                h(Select, {
                                  className: 'w-full',
                                  size: 'large',
                                  value: wooModalNextStatus,
                                  onChange: setWooModalNextStatus,
                                  options: WOO_STATUS_OPTIONS,
                                })
                              )
                            )
                          : null
                      )
                    )
                  : null
              )
            )
          )
        );
      }

      ReactDOM.createRoot(document.getElementById('root')).render(h(App));
    })();
  </script>
</body>
</html>
`;

export const uiRoute: FastifyPluginAsync = async (app) => {
  const serveDashboard = async (
    _request: unknown,
    reply: {
      type: (t: string) => { code: (c: number) => { send: (body: string) => unknown } };
    },
  ) => {
    return reply.type('text/html; charset=utf-8').code(200).send(DASHBOARD_HTML);
  };

  app.get('/', serveDashboard);
  app.get('/zalo-qr', serveDashboard);
};
