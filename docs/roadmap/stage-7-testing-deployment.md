# Stage 7 — Kiểm thử, ổn định và triển khai

## Tình trạng hiện tại

**Hoàn tất phần trong repo (03/12/2026).** Còn một việc phải làm trên GitHub: bật branch protection cho `main` (mục 8).

| # | Việc | Kết quả |
|---|---|---|
| 1 | Test | Unit backend theo giai đoạn 0-7, e2e trên PostgreSQL thật (phân quyền, IDOR, ghi đồng thời, transaction, hợp đồng OpenAPI, chạy `main.ts` như production, luồng hồi quy), test frontend. Số liệu: `backend/test/README.md`. |
| 2 | `.dockerignore` | `backend/.dockerignore` loại `.env`, `node_modules`, `dist`, `uploads`, `test`. |
| 3 | Migration từ DB sạch | CI chạy `migration:run` trên DB trắng trước e2e; e2e `E2E-MIG` chạy, revert hết rồi chạy lại. Image production chạy migration bằng `migration:run:prod` (không cần ts-node). Volume `pgdata` (DB) và `uploads` (ảnh) giữ dữ liệu khi tạo lại container. |
| 4 | Docker | `docker-compose.prod.yml`: DB → container `migrate` → backend (healthcheck `/health/ready`, chạy bằng user `node`, không mở cổng) → nginx. Frontend build với `VITE_USE_MOCK=false`, `VITE_API_URL=/api`. Backend tắt êm khi nhận SIGTERM. |
| 5 | CI | Job `docker` build hai image rồi dựng cả hệ thống, gọi thử trang chủ, `/api/health/ready` và `/api/auth/me` qua nginx. |
| 6 | Bảo mật | Giới hạn 5 lần đăng nhập sai / phút (429); bỏ `X-Powered-By`; CORS đọc từ `CORS_ORIGINS`; Swagger tắt khi `NODE_ENV=production`; `TRUST_PROXY` để audit log có IP thật; nginx nhận ảnh tới 3 MB, thêm header `nosniff`, `X-Frame-Options`; test quét secret trong repo (`UT-DEP-20`); log không chứa mật khẩu, token (`E2E-PROD-08`). |
| 7 | README | Node 24, `backend/.env.example`, `.env.example` cho Compose, seed demo / admin, migration và rollback, triển khai Docker, backup/restore database và ảnh, checklist bảo mật. |
| 8 | Branch protection | **Chưa xác nhận.** Cần quyền admin repo: Settings → Branches, yêu cầu PR và status checks `backend`, `frontend`, `docker`. |

Còn mở, cần nhóm quyết định (không chặn triển khai MVP), chi tiết trong `backend/test/README.md`:

- Access token sống 1 giờ, NFR-SEC-04 yêu cầu khoảng 15 phút; chưa có refresh token và API logout thu hồi token (#15).
- Bộ đếm đăng nhập sai nằm trong bộ nhớ: đúng khi chạy một instance backend.
- Ảnh hoạt động lưu trên đĩa (volume) thay vì object storage.
- Entity lệch migration ở bảng lớp, trẻ (#14): chưa gây lỗi khi chạy, nhưng `migration:generate` sẽ sinh migration xóa khóa ngoại nếu không xem lại.

## Việc cần làm

1. Viết unit/integration/e2e tests cho các luồng và quyền chính; bổ sung scripts backend khớp CI.
2. Thêm `backend/.dockerignore`, giữ `.env` ngoài build context.
3. Chạy migrations trên database sạch và kiểm tra restart/volume.
4. Chạy Docker build cho hai image, kiểm tra readiness/health và proxy frontend.
5. Sửa CI để chỉ gọi scripts hiện có hoặc thêm scripts/tests còn thiếu; dùng PostgreSQL service cho integration tests.
6. Rà secret, CORS, rate limit, role/ownership, upload và log PII/token.
7. Hoàn thiện README setup, seed dữ liệu demo, backup/restore, migration và rollback.
8. Kiểm tra branch protection và status checks trên GitHub.

## Điều kiện hoàn tất

Người mới dựng được theo README; tests/build/docker/CI xanh; migrations chạy từ DB sạch; health endpoints đúng; không commit secret; có quy trình backup/restore và triển khai.
