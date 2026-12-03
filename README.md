# 🤖 OPPO Sale Telegram Agent (Cloud 24/7 — Miễn phí)

Hệ thống AI Agent tự động truy cập **OPPO Role Portal** (`https://dashboard-535cb.web.app/` — vai trò **SALE**), tổng hợp báo cáo định kỳ và tương tác **2 chiều qua Telegram 24/7** mà không cần bật máy tính.

## ✨ Kiến trúc Cloud 24/7 (Chi phí 0đ)

1. **GitHub Actions (Cron 08:00 & 21:00 giờ VN)** — `.github/workflows/daily-agent.yml`
   - Dùng **Playwright Chromium** đăng nhập tài khoản SALE, đọc chính xác số liệu từ tab **Kết Quả** và tab **Báo số**.
   - **21:00 tối hàng ngày:** Tổng hợp **Doanh thu & Số lượng bán (S.O)** của tất cả 10 hãng (`OPPO ĐT`, `IOT`, `Samsung`, `Apple`, `Xiaomi`, `vivo`, `Realme`, `Honor`, `Tecno`, `Infinix`, `Khác`, `TỔNG HÃNG`) + nhận xét nhanh từ Gemini AI.
   - **08:00 sáng hàng ngày:** Kiểm tra **ai chưa báo số tổng** (danh sách PG chưa báo + Shop 0 PG chưa báo) và **đánh giá OPPO so với các hãng khác** (Share OPPO, bảng so sánh hãng, danh sách Shop bị chữ đỏ OPPO thấp hơn đối thủ).
   - Tự động lưu bản sao vào **Supabase** và thư mục `báo cáo ngày ` trong repo.
2. **Netlify Functions (Webhook Telegram 24/7)** — `netlify/functions/telegram-webhook.mjs`
   - Nhận và trả lời tin nhắn Telegram ngay lập tức 24/7.
   - Hỗ trợ lệnh nhanh: `/sang`, `/toi`, `/tuan`, `/capnhat` (quét số trực tiếp ngay lập tức), `/note <việc>`, `/notes`.
   - Hỗ trợ **chat tiếng Việt tự nhiên** với Gemini AI dựa trên dữ liệu thật đã lưu trong Supabase.
3. **Supabase (Database miễn phí)** — `supabase/schema.sql`
   - Lưu lịch sử báo cáo ngày/tuần, ghi chú công việc và ngữ cảnh trò chuyện.

---

## 🚀 Hướng dẫn triển khai trong 10 phút

### Bước 1: Tạo Bot Telegram & lấy Chat ID
1. Mở Telegram, tìm **@BotFather** → gõ `/newbot` → đặt tên bot → lưu lại **`TELEGRAM_BOT_TOKEN`**.
2. Tìm **@userinfobot** → bấm Start → lưu lại số **Id** làm **`TELEGRAM_ALLOWED_CHAT_ID`** (để chỉ duy nhất bạn dùng được bot).

### Bước 2: Lấy Gemini API Key (miễn phí)
1. Vào [Google AI Studio](https://aistudio.google.com/apikey) → bấm **Create API Key** → lưu lại **`GEMINI_API_KEY`**.

### Bước 3: Tạo Database Supabase (miễn phí)
1. Tạo project miễn phí tại [supabase.com](https://supabase.com).
2. Vào **SQL Editor**, dán toàn bộ nội dung file `supabase/schema.sql` rồi bấm **Run**.
3. Vào **Settings → API**, lấy **`SUPABASE_URL`** và **`SUPABASE_SERVICE_ROLE_KEY`** (`service_role`).

### Bước 4: Đẩy code lên GitHub (Private Repo) & cài Secrets
1. Tạo 1 **Private Repository** trên GitHub (ví dụ `oppo-sale-telegram-agent`) và push thư mục này lên nhánh `main`.
2. Vào **Settings → Secrets and variables → Actions → New repository secret**, thêm các biến sau:
   - `DASHBOARD_USERNAME`: Mã nhân viên SALE (vd: `26067015`)
   - `DASHBOARD_PASSWORD`: Mật khẩu đăng nhập portal SALE
   - `TELEGRAM_BOT_TOKEN`
   - `TELEGRAM_ALLOWED_CHAT_ID`
   - `GEMINI_API_KEY`
   - `SUPABASE_URL`
   - `SUPABASE_SERVICE_ROLE_KEY`
3. Vào tab **Actions → OPPO Sale Daily Telegram Agent → Run workflow** để chạy thử ngay bản `evening` hoặc `morning` và kiểm tra tin nhắn đổ về Telegram!

### Bước 5: Deploy Webhook 2 chiều lên Netlify (miễn phí)
1. Đăng nhập [app.netlify.com](https://app.netlify.com) → **Add new site → Import an existing project** → chọn repo GitHub vừa tạo → bấm **Deploy**.
2. Vào **Site configuration → Environment variables**, thêm:
   - `TELEGRAM_BOT_TOKEN`
   - `TELEGRAM_ALLOWED_CHAT_ID`
   - `TELEGRAM_WEBHOOK_SECRET` (tự đặt 1 chuỗi bí mật bất kỳ, vd: `oppo-dt-2026-secret`)
   - `GEMINI_API_KEY`
   - `SUPABASE_URL`
   - `SUPABASE_SERVICE_ROLE_KEY`
   - `GITHUB_TOKEN` (Personal Access Token có quyền `workflow` để lệnh `/capnhat` kích hoạt GitHub Actions)
   - `GITHUB_REPO` (vd: `ten-github-cua-ban/oppo-sale-telegram-agent`)
3. Sau khi deploy xong, gắn Webhook cho Telegram (chạy 1 lần duy nhất):
   ```bash
   TELEGRAM_BOT_TOKEN="..." \
   TELEGRAM_WEBHOOK_SECRET="oppo-dt-2026-secret" \
   NETLIFY_SITE_URL="https://ten-site-cua-ban.netlify.app" \
   npm run webhook:set
   ```
4. Mở Bot trên Telegram gõ `/start` là xong — hệ thống chạy tự động 24/7!

---

## ⚙️ Ghi chú về mốc ngày của báo cáo 08:00 sáng
- Mặc định `MORNING_DATE_OFFSET=-1` (tức 08:00 sáng kiểm tra **ngày hôm qua** — xem ai chưa chốt số tổng hôm qua và đánh giá OPPO vs các hãng ngày hôm qua).
- Nếu bạn muốn 08:00 sáng kiểm tra **ngày hôm nay**, chỉ cần thêm Repository Variable `MORNING_DATE_OFFSET=0` trong GitHub Actions.
