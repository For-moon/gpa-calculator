# Hướng dẫn cấu hình Cloudflare R2 cho bản GPA Riêng Tư

Tài liệu này hướng dẫn từng bước cách triển khai **Cloudflare Worker + R2 Bucket** để bạn và bạn bè có thể lưu, xem danh sách, tải về, ghi đè và xóa dữ liệu GPA (hồ sơ hoặc toàn bộ Workspace) trực tiếp trên giao diện **Cloudflare R2** của ứng dụng.

---

## Yêu cầu chuẩn bị

- Đã cài đặt **Node.js** (khuyến nghị bản LTS từ 18 trở lên).
- Có tài khoản **Cloudflare** miễn phí và đã bật **R2 Object Storage** trong Cloudflare Dashboard (gói Free của R2 đủ dùng thoải mái cho dữ liệu JSON cá nhân).

---

## Bước 1: Đăng nhập Wrangler và tạo R2 Bucket

Mở PowerShell hoặc Command Prompt trong thư mục `worker\` của dự án:

```powershell
cd worker
npm install
npx wrangler login
```

Trình duyệt sẽ mở trang xác thực Cloudflare — bấm **Allow** để đăng nhập Wrangler.

Tiếp theo, tạo đúng bucket có tên `gpa-calculator-data` (khớp với `worker/wrangler.toml`):

```powershell
npx wrangler r2 bucket create gpa-calculator-data
```

---

## Bước 2: Đặt mã bí mật `SYNC_TOKEN`

Vẫn ở trong thư mục `worker\`, đặt secret `SYNC_TOKEN` cho Worker:

```powershell
npx wrangler secret put SYNC_TOKEN
```

Khi Wrangler hỏi giá trị, hãy nhập một chuỗi bí mật mạnh do bạn tự đặt (ví dụ một mật khẩu dài chỉ bạn và bạn bè tin cậy biết). Ghi nhớ mã này để điền vào cấu hình frontend ở Bước 4.

> **Lưu ý bảo mật:** Không đưa `SYNC_TOKEN` thật lên repository công khai. Nếu chia sẻ bản build web cho bạn bè, chỉ gửi link trang web và mã hoặc cấp bản cấu hình riêng tư cho người tin cậy.

---

## Bước 3: Deploy Cloudflare Worker

Bạn có thể thực hiện một trong hai cách:

- **Cách 1 (nhanh nhất trên Windows):** Nháy đúp hoặc chạy tệp `deploy-worker.bat` ở thư mục gốc dự án.
- **Cách 2 (chạy lệnh thủ công):**
  ```powershell
  cd worker
  npm install
  npx wrangler deploy
  ```

Sau khi deploy thành công, Wrangler sẽ in ra địa chỉ URL của Worker, ví dụ:

```text
https://gpa-calculator-r2.<subdomain-cua-ban>.workers.dev
```

Hãy sao chép chính xác URL này.

---

## Bước 4: Gắn `workerUrl` và `syncToken` vào ứng dụng

Bạn có **2 cách** cấu hình (chọn 1 trong 2):

### Cách A: Khai báo trong tệp `.env.local` (khuyên dùng nếu lưu mã nguồn trên Git)

Tạo tệp `.env.local` ở thư mục gốc dự án (tệp `.env*` đã nằm sẵn trong `.gitignore` nên không bị commit nhầm):

```env
VITE_R2_WORKER_URL=https://gpa-calculator-r2.<subdomain-cua-ban>.workers.dev
VITE_R2_SYNC_TOKEN=chuoi_bi_mat_ban_da_dat_o_buoc_2
```

### Cách B: Điền trực tiếp vào `src/r2.config.ts` (tiện lợi khi đóng gói bản riêng tư cố định không push public)

Mở tệp `src/r2.config.ts` và thay hai giá trị mặc định:

```ts
export const R2_CONFIG: R2Config = {
  workerUrl: (import.meta.env.VITE_R2_WORKER_URL || 'https://gpa-calculator-r2.<subdomain-cua-ban>.workers.dev').trim(),
  syncToken: (import.meta.env.VITE_R2_SYNC_TOKEN || 'chuoi_bi_mat_ban_da_dat_o_buoc_2').trim(),
};
```

### Cách C: Deploy lên GitHub Pages qua GitHub Actions Secrets (giữ `src/r2.config.ts` sạch trên Git)

Dự án đã có sẵn `.github/workflows/deploy.yml` tự động nhận hai secret lúc build (`npm run build`):

1. Vào repo trên GitHub → **Settings → Secrets and variables → Actions → New repository secret** và thêm 2 secret:
   - `VITE_R2_WORKER_URL`: URL Worker ở Bước 3 (ví dụ `https://gpa-calculator-r2.<subdomain>.workers.dev`)
   - `VITE_R2_SYNC_TOKEN`: mã bí mật ở Bước 2
2. Vào **Settings → Pages → Source**, chọn **GitHub Actions**.
3. Đẩy code lên nhánh `main` (hoặc bấm **Run workflow** trong tab **Actions**).

> **Lưu ý:** Nếu dùng repo **Public** trên GitHub Free, đường link GitHub Pages vẫn hiển thị công khai trên trang repo. Để giữ kín hoàn toàn cho 2 người, hãy dùng repo **Private** (với GitHub Pro / Student Pack) hoặc host trên **Cloudflare Pages**.

Sau khi lưu cấu hình:

- **Chạy ngay trên máy cá nhân:** Chạy `start-gpa.bat` (hoặc `npm run dev`).
- **Build bản tĩnh để đưa lên host (Cloudflare Pages, Vercel, Netlify...):**
  ```powershell
  npm run build
  ```
  Thư mục `dist/` sau khi build chứa đầy đủ ứng dụng sẵn sàng triển khai cho bạn và bạn bè sử dụng.

---

## Sử dụng trên giao diện

1. Nhấn nút **Cloudflare R2** trên thanh tiêu đề (khi cấu hình hợp lệ, huy hiệu sẽ chuyển từ **Chưa cấu hình** sang **Sẵn sàng**).
2. **Lưu lên R2:**
   - **Lưu hồ sơ lên R2:** Mặc định lưu vào `profiles/<ten-ho-so>.json`.
   - **Lưu toàn bộ lên R2:** Mặc định lưu toàn bộ Workspace vào `workspace-backup.json`.
   - Nếu tên tệp đã tồn tại trên bucket, ứng dụng sẽ hỏi xác nhận trước khi ghi đè.
3. **Dữ liệu trên Bucket R2:**
   - **Làm mới:** Tải lại danh sách tệp JSON từ R2.
   - **Tải về:** Tải tệp JSON từ R2, kiểm tra hợp lệ và chọn **Thêm thành hồ sơ mới**, **Ghi đè hồ sơ trùng / hiện tại**, hoặc **Khôi phục toàn bộ Workspace**.
   - **Ghi đè:** Ghi đè trực tiếp tệp đang chọn trên R2 bằng hồ sơ hiện tại hoặc toàn bộ Workspace.
   - **Xóa:** Xác nhận 2 bước để xóa tệp khỏi bucket R2.

---

## Tuỳ chọn nâng cao: Giới hạn domain gọi Worker (CORS)

Mặc định trong `worker/wrangler.toml`, `ALLOWED_ORIGIN = "*"` để chạy được cả trên `localhost` lẫn trang web đã deploy. Nếu muốn khóa chặt chỉ cho phép tên miền riêng của bạn truy cập Worker, hãy sửa dòng:

```toml
[vars]
ALLOWED_ORIGIN = "https://gpa-cua-ban.pages.dev"
```

Sau đó chạy lại `deploy-worker.bat` để cập nhật cấu hình Worker.
