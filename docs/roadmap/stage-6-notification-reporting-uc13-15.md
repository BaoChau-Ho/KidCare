# Stage 6 — Thông báo và báo cáo (UC-13–15)

## Mục tiêu

Hoàn thiện thông báo trong ứng dụng cho phụ huynh/giáo viên và API báo cáo tổng hợp cho quản lý. Người dùng chỉ đọc hoặc cập nhật thông báo thuộc tài khoản của mình; báo cáo không trả thông tin sức khỏe định danh của từng trẻ.

## Phần đã triển khai

- **UC-13 — Gửi thông báo:** giáo viên gửi thông báo cho phụ huynh của cả lớp hoặc nhóm trẻ được chọn. Backend kiểm tra giáo viên được phân công lớp, trẻ đang hoạt động thuộc lớp đó, loại phụ huynh trùng khi có nhiều trẻ; ghi notification và audit log trong cùng transaction.
- **UC-14 — Hộp thư:** danh sách phân trang, lọc chưa đọc, số lượng chưa đọc, đánh dấu một tin/đánh dấu tất cả. `POST /notifications/read-related` đánh dấu tin đã đọc khi người dùng mở nội dung liên quan từ nơi khác. Các thao tác luôn giới hạn theo user lấy từ JWT.
- **Thông báo theo sự kiện:** listener tạo thông báo cho phụ huynh khi có cập nhật sức khỏe, điểm danh, đơn xin nghỉ hoặc hoạt động mới có trẻ tham gia. Luồng đón trẻ hiện tạo thông báo trong `PickupRequestsService`.
- **UC-15 — Báo cáo:** `GET /reports/attendance`, `/reports/classes` và `/reports/health`; chỉ MANAGER truy cập. Ngày mặc định là 30 ngày gần nhất, khoảng lọc tối đa 366 ngày. Các bộ đếm được tổng hợp từ dữ liệu Stage 2–5; tỷ lệ điểm danh là (có mặt + đi muộn) / tổng bản ghi, `null` khi chưa có dữ liệu.
- OpenAPI đã mô tả request/response cho các endpoint trên. Giao diện inbox, gửi thông báo và báo cáo nằm ở frontend.

## Luồng xử lý chính

1. Request đi qua `JwtAuthGuard`; actor được lấy từ JWT, không nhận recipient/role đáng tin cậy từ body.
2. Controller nhận DTO và chuyển cho service.
3. Service kiểm tra role, phân công lớp, liên kết trẻ–phụ huynh và phạm vi ngày.
4. Service đọc/ghi PostgreSQL qua TypeORM hoặc câu SQL aggregate có tham số.
5. Event nghiệp vụ được phát sau khi transaction nguồn commit; listener tạo thông báo. Lỗi listener được log riêng, không đổi response của thao tác nguồn.

## Tệp chính

- `backend/src/notifications/`: controller, service, DTO và listener.
- `backend/src/common/domain-events/`: event bus trong tiến trình.
- `backend/src/reports/`: DTO, controller và service báo cáo.
- `backend/src/activities/activities.service.ts`: phát sự kiện hoạt động mới sau commit.
- `backend/src/app.module.ts`: đăng ký `ReportsModule`.
- `docs/02-design/openapi.yaml`: contract API.

## Giới hạn cần biết

- Event bus hiện chạy trong tiến trình. Nếu ứng dụng dừng sau khi transaction nghiệp vụ commit nhưng trước khi listener ghi thông báo, sự kiện có thể mất. Nếu cần bảo đảm giao nhận, triển khai transactional outbox ở một bước riêng.
- Kiểm chứng hiện tại gồm build và lint backend. Nên chạy unit/e2e với PostgreSQL trước khi merge để kiểm tra query aggregate và luồng recipient trên dữ liệu thật.

## Điều kiện nghiệm thu

- Tài khoản không đọc được notification của tài khoản khác; unread count và read-related chỉ ảnh hưởng recipient hiện tại.
- Chỉ giáo viên được phân công lớp gửi broadcast; phụ huynh nhận tối đa một tin cho mỗi lần gửi.
- Chỉ MANAGER xem báo cáo; ngày sai, khoảng ngày đảo hoặc quá dài bị từ chối.
- Các báo cáo trả đúng schema OpenAPI, dữ liệu rỗng có số đếm 0 và tỷ lệ `null`.
