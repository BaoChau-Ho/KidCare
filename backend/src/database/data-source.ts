import 'dotenv/config';
import 'reflect-metadata';
import { join } from 'node:path';
import { DataSource } from 'typeorm';

// Đường dẫn tính theo vị trí file này nên dùng được cả khi chạy mã nguồn (ts-node, src/database/)
// lẫn bản build (node, dist/database/) trong image Docker không có src/ và ts-node.
// Chỉ nạp đúng đuôi đang chạy: bản build có thêm *.d.ts, không được nạp như migration hay entity.
const ext = __filename.endsWith('.ts') ? 'ts' : 'js';

export default new DataSource({
  type: 'postgres',
  host: process.env.DB_HOST ?? 'localhost',
  port: Number(process.env.DB_PORT ?? 5432),
  username: process.env.DB_USERNAME ?? 'user',
  password: process.env.DB_PASSWORD ?? 'password',
  database: process.env.DB_DATABASE ?? 'mydb',
  uuidExtension: 'pgcrypto',
  entities: [join(__dirname, '..', '**', `*.entity.${ext}`)],
  migrations: [join(__dirname, 'migrations', `*.${ext}`)],
  synchronize: false,
  extra: { connectionTimeoutMillis: 3000 },
});
