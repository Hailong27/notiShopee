# NotiShopee — Nhận Webhook Đơn Hàng Shopee & Bắn Thông Báo Nhóm Zalo

Hệ thống backend Node.js + TypeScript (Fastify) nhận Webhook thời gian thực từ **Shopee Open Platform v2** (`order_status_push`), lấy chi tiết đơn hàng, format tin nhắn tiếng Việt rõ ràng cho nhân viên kho và gửi vào nhóm Zalo qua tài khoản Zalo cá nhân (`zca-js`), tối ưu chạy miễn phí 24/7 trên **Render Free Web Service** + **Upstash Redis**.

## Tính năng chính

- **Luồng báo đơn 2 nhịp (1A) kèm File PDF vận đơn gốc:**
  1. Khi khách vừa đặt (`READY_TO_SHIP`): báo tin văn bản chi tiết đơn hàng mới vào nhóm Zalo.
  2. Khi bạn bấm *"Chuẩn bị hàng"* trên App Shopee (`PROCESSED`): tự động lấy mã vận đơn, tạo & tải **file PDF phiếu giao hàng gốc** từ Shopee (khóa chuẩn khổ in nhiệt A6 `THERMAL_AIR_WAYBILL`) và gửi đính kèm trực tiếp vào nhóm Zalo để tải/in ngay.
- **Báo cáo gộp định kỳ chống spam (09:00 & 17:00 giờ VN):** Gom toàn bộ danh sách **đơn vừa giao tới tay khách (`TO_CONFIRM_RECEIVE`)** kèm tổng doanh thu và danh sách **đơn bị kẹt ở `PROCESSED` quá 24 giờ** (đã xác thực chéo trực tiếp với Shopee API, có cooldown 6h và giới hạn tối đa 3 lần nhắc/đơn) vào **đúng 1 tin nhắn tổng hợp duy nhất**.
- **Xác thực Webhook tuyệt đối:** Giữ nguyên `rawBody` riêng cho `POST /webhooks/shopee` và xác thực chữ ký `HMAC-SHA256` bằng `crypto.timingSafeEqual`.
- **Phản hồi tức thì & chống gửi trùng:** Trả về `200 OK` ngay lập tức (`< 200ms`), xử lý nền qua `QueueService` (FIFO) kết hợp lock nguyên tử `shopee:lock:{order_sn}:{status}` (TTL 120s) và cờ đã gửi `shopee:notified:{order_sn}:{status}` (TTL 7 ngày).
- **Chống khóa nick Zalo clone:** Giãn cách ngẫu nhiên `4-6s` giữa các tin nhắn liên tiếp và retry tối đa 3 lần (exponential backoff) cho lỗi mạng tạm thời.
- **Tự động làm mới OAuth v2 Shopee:** Lưu và tự động refresh `access_token` / `refresh_token` vào Upstash Redis khi sắp hết hạn (< 10 phút) hoặc bị từ chối.
- **Khôi phục phiên Zalo không cần deploy lại:** API quản trị `/admin/*` bảo vệ bằng `x-admin-secret` cho phép nạp lại cookie Zalo trực tiếp lúc đang chạy và cảnh báo qua Discord/Slack/Telegram khi Zalo bị văng phiên.

## Yêu cầu môi trường

- Node.js `>= 20.0.0` (khuyến nghị Node 20 LTS hoặc 22 LTS)
- Tài khoản Zalo **clone** (khuyến nghị tuyệt đối không dùng nick Zalo chính) đã được mời vào nhóm nhận thông báo đơn hàng
- Tài khoản Shopee Open Platform đã liên kết shop
- Tài khoản miễn phí trên [Upstash](https://upstash.com), [Render](https://render.com), và [cron-job.org](https://cron-job.org)

---

## Hướng dẫn triển khai từng bước

### Bước 1: Cài đặt local & chạy `npm run zalo:setup` lấy Cookie + Group ID

1. Clone dự án về máy và cài dependencies:
   ```bash
   npm install
   ```
2. Tạo file `.env` từ mẫu:
   ```bash
   cp .env.example .env
   ```
   *(Trên Windows PowerShell: `Copy-Item .env.example .env`)*
3. Chạy công cụ quét mã QR cho nick Zalo clone:
   ```bash
   npm run zalo:setup
   ```
4. Mở file ảnh `qr.png` vừa được tạo ở thư mục gốc dự án, dùng app Zalo (nick clone) quét mã QR và bấm **Đăng nhập** trên điện thoại.
5. Sau khi đăng nhập thành công, terminal sẽ in ra:
   - Chuỗi `ZALO_CREDENTIALS_B64=...` → copy dán vào `.env`.
   - Bảng `Group ID | Tên nhóm` → tìm nhóm kho/bán hàng, copy `Group ID` dán vào `ZALO_GROUP_ID=...` trong `.env`.
6. Chạy thử local để kiểm tra kết nối Zalo:
   ```bash
   npm run dev
   ```
   Mở `http://localhost:3000/health` — nếu thấy `"zaloConnected": true` là đã kết nối thành công.

> **Lưu ý bảo mật:** Không bao giờ commit file `.env` hay chia sẻ `ZALO_CREDENTIALS_B64`. File tạm `qr.png` sẽ được CLI tự động xóa sau khi hoàn tất.

---

### Bước 2: Đăng ký Shopee Open Platform v2 & bật Push Mechanism

1. Đăng nhập [Shopee Open Platform Console](https://open.shopee.com/), tạo ứng dụng (App) loại **In-House** (hoặc Seller In-House) để kết nối shop của bạn.
2. Lấy các thông số ứng dụng:
   - `SHOPEE_PARTNER_ID` (Partner ID)
   - `SHOPEE_PARTNER_KEY` (Partner Key / Live Partner Key)
3. Thực hiện liên kết Shop (Authorization OAuth v2) để lấy:
   - `SHOPEE_SHOP_ID` (Shop ID)
   - Cặp token đầu tiên: `SHOPEE_ACCESS_TOKEN` và `SHOPEE_REFRESH_TOKEN` (sau khi nạp lần đầu, hệ thống sẽ tự lưu vào Upstash Redis dưới key `shopee:tokens` và tự động refresh trước khi hết hạn).
4. Vào mục **Push Mechanism** (Webhooks) trên Shopee Open Platform:
   - Nhập Callback URL chính xác:
     ```text
     https://<your-app>.onrender.com/webhooks/shopee
     ```
   - Bật sự kiện **`order_status_push`** (code `3`).
   - Lưu ý: Giá trị biến môi trường `SHOPEE_WEBHOOK_URL` trên Render **phải trùng khớp từng ký tự** (kể cả `https://`, không dư dấu `/` cuối) với Callback URL đã đăng ký trên Shopee để xác thực chữ ký HMAC-SHA256 thành công.

---

### Bước 3: Tạo database miễn phí trên Upstash Redis (Region Singapore)

1. Đăng nhập [Upstash Console](https://console.upstash.com/) → chọn **Create Database**.
2. Chọn:
   - **Type:** Regional
   - **Region:** `ap-southeast-1` (**Singapore** — cùng region với Render để độ trễ thấp nhất)
   - **Plan:** Free
3. Vào trang chi tiết database, mục **REST API**, copy 2 giá trị:
   - `UPSTASH_REDIS_REST_URL`
   - `UPSTASH_REDIS_REST_TOKEN`

*(Khi chạy dev ở local mà chưa điền 2 biến này, server tự động fallback sang In-Memory Map có hỗ trợ TTL.)*

---

### Bước 4: Push code lên GitHub & Deploy tự động lên Render qua Blueprint (`render.yaml`)

1. Push toàn bộ mã nguồn lên repository GitHub (khuyến nghị để **Private**).
2. Đăng nhập [Render Dashboard](https://dashboard.render.com/) → bấm **New +** → chọn **Blueprint**.
3. Kết nối repository GitHub vừa tạo — Render sẽ tự đọc file `render.yaml` ở thư mục gốc với cấu hình sẵn:
   - Type: `web`, Runtime: `node`, Plan: `free`, Region: `singapore`
   - Build command: `npm ci && npm run build`
   - Start command: `npm start`
   - Health check path: `/health`
4. Điền đầy đủ các biến môi trường bí mật (`sync: false`) trong giao diện Render:
   - `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`
   - `SHOPEE_PARTNER_ID`, `SHOPEE_PARTNER_KEY`, `SHOPEE_SHOP_ID`
   - `SHOPEE_ACCESS_TOKEN`, `SHOPEE_REFRESH_TOKEN`
   - `SHOPEE_WEBHOOK_URL` = `https://<ten-service-cua-ban>.onrender.com/webhooks/shopee`
   - `ZALO_CREDENTIALS_B64`, `ZALO_GROUP_ID`
   - `ADMIN_SECRET` (tự tạo chuỗi ngẫu nhiên dài tối thiểu 32 ký tự)
   - `FALLBACK_WEBHOOK_URL` (tùy chọn — URL Discord / Slack / Telegram webhook để báo động khi Zalo bị văng phiên)
5. Bấm **Apply** để Render build và khởi chạy. Sau khi trạng thái chuyển **Live**, kiểm tra:
   ```bash
   curl https://<your-app>.onrender.com/health
   ```
   Kết quả kỳ vọng: `"status": "ok"`, `"storageMode": "upstash"`, `"zaloConnected": true`.

---

### Bước 5: Cấu hình `cron-job.org` giữ Render Free thức 24/7

Render gói Free sẽ tự động ngủ (spin down) nếu không có HTTP request trong 15 phút, gây trễ khi Shopee bắn webhook. Để giữ server luôn thức:

1. Đăng ký tài khoản miễn phí tại [cron-job.org](https://cron-job.org/).
2. Chọn **Create Cronjob**:
   - **Title:** `Keep NotiShopee Alive`
   - **URL:** `https://<your-app>.onrender.com/health`
   - **Execution schedule:** Every **10 minutes** (`*/10 * * * *`)
   - **Request method:** `GET`
3. Lưu và bật (Enabled). Bạn có thể bật thêm cảnh báo email trên cron-job.org nếu endpoint trả về lỗi khác `200`.

---

## Kiểm thử local

```bash
# Chạy toàn bộ unit test (chữ ký HMAC, format đơn hàng, chống trùng, queue, admin API)
npm test

# Biên dịch TypeScript kiểm tra lỗi kiểu dữ liệu
npm run build

# Giả lập bắn webhook Shopee vào server đang chạy local (hỗ trợ mock đơn hàng + test chống trùng)
npm run test:webhook -- --mock --dry-run --duplicate

# Giả lập cả 2 nhịp đơn mới (READY_TO_SHIP) -> gửi PDF phiếu giao hàng A6 (PROCESSED)
npm run test:webhook -- --mock --both-stages

# Giả lập bản tin Báo cáo gộp (2 đơn giao thành công + 1 đơn kẹt PROCESSED > 24h trong 1 tin nhắn)
npm run test:webhook -- --mock --test-digest
```

---

## Xử lý sự cố (Troubleshooting)

### 1. Nick Zalo clone bị hết hạn cookie / văng phiên (`zaloConnected: false`)

Khi phiên Zalo hết hạn, server **không bị crash** mà sẽ ghi log lỗi và gửi cảnh báo đến `FALLBACK_WEBHOOK_URL` (nếu có cấu hình). Bạn có thể khôi phục kết nối **ngay lập tức mà không cần restart hay redeploy Render**:

1. Trên máy cá nhân, chạy lại CLI để quét QR lấy chuỗi `ZALO_CREDENTIALS_B64` mới:
   ```bash
   npm run zalo:setup
   ```
2. Gọi API `POST /admin/zalo/credentials` để nạp cookie mới trực tiếp vào server đang chạy (hệ thống sẽ tự đăng nhập lại và lưu vào Upstash Redis):

   **Linux / macOS / Git Bash (`curl`):**
   ```bash
   curl -X POST "https://<your-app>.onrender.com/admin/zalo/credentials" \
     -H "Content-Type: application/json" \
     -H "x-admin-secret: <ADMIN_SECRET>" \
     -d '{"credentialsB64":"<CHUOI_ZALO_CREDENTIALS_B64_MOI>"}'
   ```

   **Windows PowerShell:**
   ```powershell
   $body = @{ credentialsB64 = "<CHUOI_ZALO_CREDENTIALS_B64_MOI>" } | ConvertTo-Json
   Invoke-RestMethod -Method Post `
     -Uri "https://<your-app>.onrender.com/admin/zalo/credentials" `
     -Headers @{ "x-admin-secret" = "<ADMIN_SECRET>" } `
     -ContentType "application/json" `
     -Body $body
   ```

3. Kiểm tra lại bằng cách gửi 1 tin nhắn thử nghiệm vào nhóm Zalo:
   ```bash
   curl -X POST "https://<your-app>.onrender.com/admin/zalo/test" \
     -H "Content-Type: application/json" \
     -H "x-admin-secret: <ADMIN_SECRET>" \
     -d '{}'
   ```

### 2. Nạp / làm mới thủ công cặp token Shopee OAuth v2

Nếu `refresh_token` Shopee quá hạn (thường 30 ngày nếu không dùng), lấy cặp token mới trên Shopee Open Platform rồi cập nhật nóng mà không cần redeploy:

```bash
curl -X POST "https://<your-app>.onrender.com/admin/shopee/tokens" \
  -H "Content-Type: application/json" \
  -H "x-admin-secret: <ADMIN_SECRET>" \
  -d '{"accessToken":"<ACCESS_TOKEN>","refreshToken":"<REFRESH_TOKEN>","expireInSeconds":14400}'
```

### 3. Xem trạng thái tổng quan hệ thống (không lộ token/cookie)

```bash
curl "https://<your-app>.onrender.com/admin/status" \
  -H "x-admin-secret: <ADMIN_SECRET>"
```

### 4. Webhook Shopee bị trả về `401 Unauthorized`

- Kiểm tra lại `SHOPEE_WEBHOOK_URL` trên Render đã khớp **100%** với Callback URL khai báo trong mục Push Mechanism của Shopee Open Platform chưa (chú ý `https://` và không có dấu `/` thừa ở cuối).
- Kiểm tra `SHOPEE_PARTNER_KEY` đang dùng đúng là **Live Partner Key** (không nhầm sang Sandbox Key nếu shop là Production).
# notiShopee
