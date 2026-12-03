# Roadmap — KidCare

Các stage sắp xếp theo phụ thuộc dữ liệu và chức năng. Mỗi roadmap ghi phạm vi, thứ tự triển khai và điều kiện hoàn tất; chỉnh roadmap, OpenAPI và UC cùng lúc khi nhóm thay đổi quyết định.

| Stage | Phạm vi | Tài liệu |
|---|---|---|
| 1 | Authentication, đăng ký — UC-01, UC-02 | [stage-1-auth-uc01-02.md](stage-1-auth-uc01-02.md) |
| 2 | Tài khoản, lớp, hồ sơ trẻ — UC-03, UC-05, UC-04 | [stage-2-uc03-05.md](stage-2-uc03-05.md) |
| 3 | Điểm danh, dashboard phụ huynh, nghỉ học — UC-06–08 | [stage-3-attendance-uc06-08.md](stage-3-attendance-uc06-08.md) |
| 4 | Hồ sơ sức khỏe — UC-09 | [stage-4-health-uc09.md](stage-4-health-uc09.md) |
| 5 | Hoạt động và đón trẻ — UC-10–12 | [stage-5-activity-pickup-uc10-12.md](stage-5-activity-pickup-uc10-12.md) |
| 6 | Thông báo và báo cáo — UC-13–15 | [stage-6-notification-reporting-uc13-15.md](stage-6-notification-reporting-uc13-15.md) |
| 7 | Kiểm thử, ổn định, triển khai | [stage-7-testing-deployment.md](stage-7-testing-deployment.md) |


## Trạng thái repo hiện tại

Cập nhật 03/12/2026.

- **Stage 1-6 — Đã triển khai:** backend (module NestJS, migration) và frontend cho UC-01 đến UC-15, có unit test và e2e trên PostgreSQL thật. Các điểm còn mở của Stage 1 cần nhóm chốt: thời hạn access token (1 giờ so với 15 phút trong NFR-SEC-04), API logout thu hồi token, `RolesGuard` dùng chung, luồng đặt mật khẩu qua link.
- **Stage 7 — Hoàn tất phần trong repo:** Docker chạy cả hệ thống (`docker-compose.prod.yml`), CI build và chạy thử image, giới hạn đăng nhập sai, README triển khai, backup/restore, rollback. Còn bật branch protection cho `main` trên GitHub. Chi tiết: [stage-7-testing-deployment.md](stage-7-testing-deployment.md).

Danh sách lỗi và quyết định còn mở nằm trong [backend/test/README.md](../../backend/test/README.md#vấn-đề-phát-hiện-khi-viết-test).

Danh mục use case: [docs/01-requirements/use-cases/README.md](../01-requirements/use-cases/README.md).

> Thứ tự là đề xuất triển khai cho MVP. Các chức năng nhạy cảm (đặc biệt sức khỏe, người đón và quyền xem dữ liệu trẻ) cần được rà soát cùng nhóm trước khi đưa lên môi trường dùng chung.
