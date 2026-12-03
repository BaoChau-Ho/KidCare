# KidCare

Hệ thống quản lý trường mầm non: tài khoản và phân quyền, lớp, hồ sơ trẻ, điểm danh, đơn nghỉ, hồ sơ sức khỏe, hoạt động, đón trẻ, thông báo và báo cáo (UC-01 đến UC-15).

Thành viên phát triển muốn chạy frontend với backend local hoặc import mock data vào PostgreSQL hãy xem thêm [README.DEVELOPMENT.md](README.DEVELOPMENT.md).

## Yêu cầu

- Git, Node.js 24 và npm (CI và image Docker cùng dùng Node 24).
- Docker với Docker Compose.

## Chạy lần đầu trên máy dev

```bash
git clone <repository-url>
cd KidCare
docker compose up -d db
```

Trong terminal backend:

```bash
cd backend
cp .env.example .env        # sửa JWT_SECRET; DB_PORT=5433 khớp docker-compose.yml
npm ci
npm run migration:run
npm run seed:demo           # tùy chọn: tài khoản, lớp, trẻ mẫu (mật khẩu Password@123)
npm run start:dev
```

Trong terminal frontend:

```bash
cd frontend
cp .env.example .env.local  # VITE_USE_MOCK=false: gọi backend thật
npm ci
npm run dev
```

Mở <http://localhost:5173>, Swagger tại <http://localhost:3000/docs>, liveness tại <http://localhost:3000/health> và trạng thái DB tại <http://localhost:3000/health/ready>. Sau `seed:demo`, đăng nhập bằng `admin@demo.com`, `manager@demo.com`, `teacher@demo.com`, `medical@demo.com` hoặc `parent@demo.com`, mật khẩu `Password@123`.

Trên Windows PowerShell, dùng `Copy-Item backend/.env.example backend/.env` thay cho `cp`. `backend/.env` và `frontend/.env.local` chỉ dành cho máy cá nhân, không commit.

## Cấu trúc

- `backend/`: NestJS API, TypeORM, migrations PostgreSQL, seed dữ liệu, unit và e2e test (`backend/test/README.md`).
- `frontend/`: React + Vite; `nginx.conf` dùng cho image production.
- `docker-compose.yml`: PostgreSQL 16 cho máy dev, volume bền vững `pgdata`.
- `docker-compose.prod.yml`: thêm migration, backend và frontend để chạy cả hệ thống bằng Docker.
- `.github/workflows/ci.yml`: lint, unit test, migration trên DB trắng, e2e, build, build Docker và chạy thử cả hệ thống trên mỗi pull request vào `main`.
- `docs/`: use case, ERD, class diagram, OpenAPI, roadmap.

## Luồng tổng quát frontend và backend

```mermaid
flowchart LR
  User[Người dùng trên trình duyệt] --> UI[React UI]
  UI -->|HTTP fetch /api/...| Proxy[Proxy theo môi trường]
  Proxy -->|Bỏ tiền tố /api, chuyển tiếp| API[NestJS API :3000]
  API --> Router[Controller của module]
  Router --> Service[Service xử lý nghiệp vụ]
  Service --> Repo[TypeORM Repository<Entity>]
  Repo --> DS[DataSource trong DatabaseModule]
  DS --> PG[(PostgreSQL)]
  PG --> DS --> Repo --> Service --> Router --> API --> Proxy --> UI
```

Proxy phụ thuộc cách chạy ứng dụng:

- **Development:** frontend gọi thẳng `VITE_API_URL` (mặc định `http://localhost:3000`). Vite ở `frontend/vite.config.ts` cũng có proxy `/api/...` bỏ tiền tố `/api` rồi chuyển tới `http://localhost:3000`.
- **Docker / production:** image frontend được build với `VITE_API_URL=/api`. Nginx (`frontend/nginx.conf`) chuyển `/api/...` tới backend, bỏ tiền tố `/api`. Địa chỉ backend lấy từ biến `BACKEND_HOST` (mặc định `host.docker.internal`; trong `docker-compose.prod.yml` là service `backend`).

Ở backend, `main.ts` khởi tạo NestJS, CORS, `ValidationPipe` và Swagger. `AppModule` kết nối các module nghiệp vụ. Controller nhận HTTP request, gọi service; service dùng repository đọc/ghi entity, ghi audit log trong cùng transaction và phát sự kiện để tạo thông báo. Repository dùng `DataSource` do `DatabaseModule` cung cấp.

## Database và migrations

Docker Compose chỉ khởi động DB: `docker compose up -d db`. Dữ liệu nằm trong volume `pgdata` và tồn tại khi container bị dừng hoặc tạo lại. Xóa volume bằng `docker compose down -v` sẽ xóa dữ liệu.

Các lệnh chạy trong thư mục `backend`:

| Việc | Lệnh |
|---|---|
| Xem migration đã chạy / còn chờ | `npm run migration:show` |
| Chạy các migration còn chờ | `npm run migration:run` |
| Sinh migration sau khi sửa entity | `npm run migration:generate` |
| Rollback migration gần nhất | `npm run migration:revert` |

- Luôn đọc lại SQL của migration được sinh trước khi chạy. Không bật `synchronize`.
- `migration:revert` chỉ lùi **một** migration mỗi lần; chạy lại nhiều lần để lùi tiếp. Migration xóa bảng hay cột sẽ mất dữ liệu khi lùi, nên **backup trước** (mục Backup và restore).
- Một số migration cũ không khôi phục được dữ liệu khi lùi, ví dụ `ChangeUserIdToUuid` tạo ID mới. Với database có dữ liệu thật, rollback an toàn nhất là restore bản backup chụp ngay trước khi chạy migration.
- Trong image Docker không có `src/` và ts-node: dùng `npm run migration:run:prod` và `npm run migration:revert:prod` (chạy bản build `dist/`).

## Dữ liệu demo và tài khoản admin

```bash
cd backend
npm run seed:demo     # 7 tài khoản, 2 lớp, 4 trẻ; chạy lại nhiều lần được; từ chối chạy khi NODE_ENV=production
npm run seed:admin    # chỉ tạo admin từ ADMIN_EMAIL, ADMIN_PASSWORD trong backend/.env
```

Muốn import dữ liệu mock của frontend vào PostgreSQL, xem [README.DEVELOPMENT.md](README.DEVELOPMENT.md) (`npm run db:import-mock`).

## Triển khai bằng Docker

`docker-compose.prod.yml` chạy PostgreSQL, một container chạy migration rồi thoát, backend (không mở cổng ra ngoài) và frontend nginx ở cổng `8080`.

```bash
cp .env.example .env    # ở gốc repo: đặt JWT_SECRET, POSTGRES_PASSWORD, ADMIN_EMAIL, ADMIN_PASSWORD
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build --wait
docker compose -f docker-compose.yml -f docker-compose.prod.yml exec backend npm run seed:admin:prod
```

Mở <http://localhost:8080> và đăng nhập bằng tài khoản admin vừa tạo. Kiểm tra qua nginx: <http://localhost:8080/api/health/ready>.

- Đổi `POSTGRES_PASSWORD` sau khi volume `pgdata` đã được tạo thì PostgreSQL vẫn giữ mật khẩu cũ. Đặt mật khẩu trước lần chạy đầu, hoặc đổi trong PostgreSQL bằng `ALTER USER`.
- Ảnh hoạt động lưu trong volume `uploads`; database lưu đường dẫn. Cần backup cả hai.
- Cập nhật phiên bản: `git pull` rồi chạy lại lệnh `up -d --build --wait`; container `migrate` tự chạy migration mới trước khi backend khởi động.
- Xem log: `docker compose -f docker-compose.yml -f docker-compose.prod.yml logs -f backend`. Dừng: thay `up ...` bằng `down` (giữ dữ liệu).
- Backend tắt êm khi nhận SIGTERM (`docker stop`): chờ request đang chạy, đóng kết nối PostgreSQL rồi thoát.
- Chạy riêng từng image vẫn được: `docker run --rm -p 3000:3000 --env-file backend/.env kidcare-backend` và `docker run --rm -p 8080:80 kidcare-frontend`. Frontend khi đó chuyển `/api` tới `host.docker.internal:3000`; trên Linux thêm `--add-host=host.docker.internal:host-gateway`.

### Biến môi trường của backend

Danh sách đầy đủ và giải thích nằm trong `backend/.env.example`. Các biến quan trọng khi triển khai:

| Biến | Ý nghĩa |
|---|---|
| `JWT_SECRET` | Bắt buộc, chuỗi ngẫu nhiên dài. Thiếu thì backend dừng ngay khi khởi động. |
| `NODE_ENV=production` | Tắt Swagger (trừ khi `SWAGGER_ENABLED=true`) và chặn `seed:demo`. Image Docker đặt sẵn. |
| `CORS_ORIGINS` | Origin của giao diện, phân tách bằng dấu phẩy. Mặc định `http://localhost:5173`. |
| `TRUST_PROXY` | Số proxy đứng trước backend (nginx = `1`), để audit log và giới hạn đăng nhập thấy IP thật. Chỉ đặt khi backend không nhận request trực tiếp. |
| `PUBLIC_API_URL` | Tiền tố URL ảnh hoạt động trả cho trình duyệt. Sau nginx là `/api`. |
| `ACTIVITY_UPLOAD_DIR` | Thư mục lưu ảnh hoạt động. |

## Backup và restore

Các lệnh dùng service `db` của Compose, chạy từ gốc repo, giống nhau trên bash và PowerShell. Thay `user`, `mydb` nếu `.env` đặt khác. Lệnh `pg_dump` ghi file bên trong container rồi chép ra, tránh việc PowerShell làm hỏng file nhị phân khi chuyển hướng bằng `>`. Trên Git Bash (Windows), chạy `export MSYS_NO_PATHCONV=1` trước, nếu không Git Bash đổi `/tmp/...` thành đường dẫn Windows và lệnh báo lỗi.

Backup database:

```bash
docker compose exec db pg_dump -U user -d mydb -Fc -f /tmp/kidcare.dump
docker compose cp db:/tmp/kidcare.dump ./kidcare-backup.dump
```

Restore (ghi đè dữ liệu hiện có). Dừng backend trước để không ai ghi vào database trong lúc restore:

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml stop backend   # nếu đang chạy bằng Docker
docker compose cp ./kidcare-backup.dump db:/tmp/kidcare.dump
docker compose exec db pg_restore -U user -d mydb --clean --if-exists --no-owner /tmp/kidcare.dump
docker compose -f docker-compose.yml -f docker-compose.prod.yml start backend
```

Khi restore vào database trắng, tạo database trước: `docker compose exec db createdb -U user mydb`. Có thể xem nội dung bản backup mà không restore bằng `docker compose exec db psql -U user -d mydb` sau khi restore vào một database thử.

Backup và restore ảnh hoạt động (volume `kidcare_uploads`):

```bash
docker run --rm -v kidcare_uploads:/data -v "$(pwd)":/backup alpine tar czf /backup/kidcare-uploads.tgz -C /data .
docker run --rm -v kidcare_uploads:/data -v "$(pwd)":/backup alpine tar xzf /backup/kidcare-uploads.tgz -C /data
```

Trên PowerShell thay `"$(pwd)"` bằng `"${PWD}"`. Lưu bản backup ngoài máy chủ và thử restore định kỳ.

## Kiểm tra

```bash
cd backend && npm run lint && npm test && npm run test:e2e && npm run build
cd frontend && npm run lint && npm test && npm run build
```

E2E cần PostgreSQL và **xóa dữ liệu** của database đang trỏ tới; chạy trên database riêng `kidcare_test` theo hướng dẫn trong [backend/test/README.md](backend/test/README.md).

## Bảo mật khi triển khai

- Không commit `.env`; mỗi môi trường có `JWT_SECRET` và mật khẩu database riêng. Test `UT-DEP-20` quét repo tìm secret.
- Đăng nhập sai 5 lần trong 1 phút (cùng email, cùng IP) bị chặn với mã 429. Bộ đếm nằm trong bộ nhớ của tiến trình nên chỉ đúng khi chạy một instance backend.
- Backend không mở cổng ra ngoài trong `docker-compose.prod.yml`; chỉ nginx nhận request. Muốn chạy HTTPS, đặt một reverse proxy có chứng chỉ (Caddy, nginx, Traefik) trước cổng `8080`.
- Access token sống 1 giờ và chưa có API logout thu hồi token (xem vấn đề #15 trong `backend/test/README.md`).

## Nhánh và commit

- Tạo nhánh từ `main` theo dạng `feature/ten-ngan` hoặc `fix/ten-ngan`.
- Mở pull request vào `main`; chờ CI xanh và review trước khi merge.
- Viết commit ngắn, nêu hành động, ví dụ `feat: add database readiness check` hoặc `fix: handle unavailable API`.

## Bảo vệ nhánh `main`

Trong GitHub: **Settings → Branches → Add branch protection rule**, chọn `main`, bật yêu cầu pull request và yêu cầu status checks `backend`, `frontend`, `docker`. Đây là thiết lập trên GitHub, cần quyền quản trị repository và không thể áp dụng từ các file trong repo.

## Tài liệu

- Roadmap stage 1–7: [docs/roadmap/README.md](docs/roadmap/README.md).
- Use case UC-01 đến UC-15: [docs/01-requirements/use-cases/README.md](docs/01-requirements/use-cases/README.md).
- ERD: [docs/02-design/erd.md](docs/02-design/erd.md); class diagram: [docs/02-design/class-diagram.md](docs/02-design/class-diagram.md).
- Hợp đồng API: [docs/02-design/openapi.yaml](docs/02-design/openapi.yaml).
