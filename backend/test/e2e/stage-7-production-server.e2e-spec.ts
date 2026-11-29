import { ChildProcess, spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import * as argon2 from 'argon2';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { User } from '../../src/users/user.entity';
import { createMigratedDatabase, dropDatabase, PASSWORD, uniqueDbName } from './helpers/app';

// Giai đoạn 7 — chạy backend đúng như khi triển khai: tiến trình riêng, đi qua bootstrap() của src/main.ts
// (CORS, ValidationPipe, Swagger, app.listen), nối PostgreSQL thật. Hai khung e2e kia dựng app trong Jest
// nên không kiểm tra được phần cấu hình nằm trong main.ts, việc tắt bằng SIGTERM, hay lỗi lúc khởi động.
// Tiến trình chạy bằng ts-node (không cần `npm run build` trước). Test `it.failing` là lỗi đã biết.
// Danh sách test và vấn đề: backend/test/README.md.

const BACKEND = resolve(__dirname, '../..');
const START_TIMEOUT = 90_000;

type Exit = { code: number | null; signal: NodeJS.Signals | null };
type Server = { proc: ChildProcess; port: number; logs: () => string; exited: Promise<Exit> };

async function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      probe.close(() => (typeof address === 'object' && address ? resolvePort(address.port) : reject(new Error('no port'))));
    });
  });
}

function startServer(env: Record<string, string>, port: number): Server {
  const proc = spawn(process.execPath, ['-r', 'ts-node/register/transpile-only', 'src/main.ts'], {
    cwd: BACKEND,
    env: { ...process.env, PORT: String(port), ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  proc.stdout?.on('data', (chunk: Buffer) => (output += chunk.toString()));
  proc.stderr?.on('data', (chunk: Buffer) => (output += chunk.toString()));
  const exited = new Promise<Exit>((done) => proc.once('exit', (code, signal) => done({ code, signal })));
  return { proc, port, logs: () => output, exited };
}

const running = (server: Server) => server.proc.exitCode === null && server.proc.signalCode === null;

async function waitUntilUp(server: Server): Promise<void> {
  const deadline = Date.now() + START_TIMEOUT;
  while (Date.now() < deadline) {
    if (!running(server)) throw new Error(`Backend thoát khi đang khởi động:\n${server.logs()}`);
    try {
      const res = await fetch(`http://127.0.0.1:${server.port}/health`);
      if (res.ok) return;
    } catch {
      // chưa nghe cổng
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Backend không lên sau ${START_TIMEOUT} ms:\n${server.logs()}`);
}

/** Chờ tiến trình thoát; quá hạn thì trả null. */
const exitWithin = (server: Server, ms: number) =>
  Promise.race([server.exited, new Promise<null>((r) => setTimeout(() => r(null), ms).unref())]);

describe('GĐ7 · Backend chạy như production (e2e)', () => {
  const dbName = uniqueDbName('production');
  const secret = 'kidcare-e2e-secret';
  let ds: DataSource;
  let server: Server;
  let parent: User;
  const http = () => request(`http://127.0.0.1:${server.port}`);
  const login = async () => (await http().post('/auth/login').send({ email: parent.email, password: PASSWORD }).expect(200)).body as { token: string };

  beforeAll(async () => {
    ds = await createMigratedDatabase(dbName);
    const users = ds.getRepository(User);
    parent = await users.save(
      users.create({ email: 'prod.parent@kidcare.test', fullName: 'Phụ huynh', role: 'PARENT', status: 'ACTIVE', passwordHash: await argon2.hash(PASSWORD), phone: null, nationalId: null }),
    );
    server = startServer({ DB_DATABASE: dbName, JWT_SECRET: secret }, await freePort());
    await waitUntilUp(server);
  }, START_TIMEOUT + 30_000);

  afterAll(async () => {
    if (server && running(server)) {
      server.proc.kill('SIGKILL');
      await server.exited;
    }
    if (ds?.isInitialized) await ds.destroy();
    await dropDatabase(dbName);
  });

  it('E2E-PROD-01 /health và /health/ready trả 200 khi chạy bằng bootstrap thật', async () => {
    expect((await http().get('/health').expect(200)).body.status).toBe('ok');
    await http().get('/health/ready').expect(200, { status: 'ok', database: 'ok' });
  });

  it('E2E-PROD-02 ValidationPipe toàn cục của main.ts đang bật: trường thừa, thiếu trường, email kiểu SQL injection → 400', async () => {
    await http().post('/auth/login').send({ email: parent.email, password: PASSWORD, role: 'ADMIN' }).expect(400);
    await http().post('/auth/login').send({}).expect(400);
    await http().post('/auth/login').send({ email: "' OR 1=1 --", password: 'x' }).expect(400);
  });

  it('E2E-PROD-03 đăng nhập thật → token dùng được; thiếu token → 401; không trả hash mật khẩu', async () => {
    const { token } = await login();
    const me = await http().get('/auth/me').set('Authorization', `Bearer ${token}`).expect(200);
    expect(me.body).toMatchObject({ email: parent.email, role: 'PARENT' });
    expect(JSON.stringify(me.body)).not.toMatch(/passwordHash|argon2/);
    await http().get('/auth/me').expect(401);
  });

  it('E2E-PROD-04 CORS: cho phép giao diện http://localhost:5173, không cho origin lạ, không dùng *', async () => {
    const preflight = (origin: string) =>
      http().options('/auth/login').set('Origin', origin).set('Access-Control-Request-Method', 'POST').set('Access-Control-Request-Headers', 'content-type,authorization');
    const allowed = await preflight('http://localhost:5173');
    expect(allowed.status).toBeLessThan(300);
    expect(allowed.headers['access-control-allow-origin']).toBe('http://localhost:5173');
    expect(allowed.headers['access-control-allow-credentials']).toBeUndefined(); // dùng Bearer, không dùng cookie

    const evil = await preflight('https://evil.example');
    expect(evil.headers['access-control-allow-origin']).not.toBe('https://evil.example');
    expect(evil.headers['access-control-allow-origin']).not.toBe('*');
  });

  // Lỗi đã biết (README vấn đề #32): Express mặc định gửi `X-Powered-By: Express`, lộ công nghệ server cho kẻ dò quét.
  it.failing('E2E-PROD-05 phản hồi không có header X-Powered-By', async () => {
    const res = await http().get('/health').expect(200);
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  it('E2E-PROD-06 JSON hỏng → 400, không phải 500, không lộ stack trace', async () => {
    const res = await http().post('/auth/login').set('Content-Type', 'application/json').send('{"email": "a@b.c", "password": ').expect(400);
    expect(JSON.stringify(res.body)).not.toMatch(/at .*\.(ts|js):\d+|node_modules/);
  });

  it('E2E-PROD-07 body quá lớn → 413 và server vẫn sống', async () => {
    await http().post('/auth/login').send({ email: parent.email, password: 'x'.repeat(200 * 1024) }).expect(413);
    await http().get('/health').expect(200);
  });

  it('E2E-PROD-08 log của server không chứa mật khẩu hay token sau khi đăng nhập (đúng và sai)', async () => {
    const { token } = await login();
    await http().post('/auth/login').send({ email: parent.email, password: 'Sai@Mat-Khau-123' }).expect(401);
    await new Promise((r) => setTimeout(r, 200)); // cho log kịp ghi
    const logs = server.logs();
    expect(logs).not.toContain(PASSWORD);
    expect(logs).not.toContain('Sai@Mat-Khau-123');
    expect(logs).not.toContain(token);
    expect(logs).not.toContain(secret);
  });

  it('E2E-PROD-09 PostgreSQL cắt mọi kết nối (như khi restart DB) → server tự nối lại, không chết', async () => {
    await ds.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid()`);
    const deadline = Date.now() + 10_000;
    let status = 0;
    while (Date.now() < deadline) {
      status = (await http().get('/health/ready')).status;
      if (status === 200) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    expect(status).toBe(200);
    expect(running(server)).toBe(true);
    await login(); // truy vấn nghiệp vụ cũng chạy lại được
  });

  describe('tắt server (docker stop gửi SIGTERM)', () => {
    let exit: Exit | null = null;

    it('E2E-PROD-10 SIGTERM → tiến trình dừng trong 10 giây', async () => {
      server.proc.kill('SIGTERM');
      exit = await exitWithin(server, 10_000);
      expect(exit).not.toBeNull();
    }, 20_000);

    // Lỗi đã biết (README vấn đề #20, #33): main.ts không gọi enableShutdownHooks() và DatabaseModule không đóng DataSource,
    // nên SIGTERM giết tiến trình ngay (request đang chạy bị cắt ngang) thay vì đóng kết nối rồi thoát mã 0.
    it.failing('E2E-PROD-11 SIGTERM → tắt êm: thoát mã 0, không bị tín hiệu giết', () => {
      expect(exit).toEqual({ code: 0, signal: null });
    });
  });
});

describe('GĐ7 · Backend khởi động sai cấu hình (e2e)', () => {
  it('E2E-PROD-12 thiếu JWT_SECRET → dừng ngay với mã lỗi, log nói rõ thiếu JWT_SECRET', async () => {
    // Đặt rỗng thay vì xóa: dotenv không ghi đè biến đã có, nên backend/.env trên máy dev không che mất lỗi.
    const server = startServer({ JWT_SECRET: '' }, await freePort());
    const exit = await exitWithin(server, 60_000);
    if (!exit) server.proc.kill('SIGKILL');
    expect(exit).not.toBeNull();
    expect(exit?.code).not.toBe(0);
    expect(server.logs()).toContain('JWT_SECRET');
  }, 70_000);

  it('E2E-PROD-13 không nối được PostgreSQL → dừng với mã lỗi, log không lộ mật khẩu database', async () => {
    const dbPassword = 'MAT-KHAU-DB-KHONG-DUOC-LO';
    const server = startServer({ JWT_SECRET: 'kidcare-e2e-secret', DB_HOST: '127.0.0.1', DB_PORT: String(await freePort()), DB_PASSWORD: dbPassword }, await freePort());
    const exit = await exitWithin(server, 60_000);
    if (!exit) server.proc.kill('SIGKILL');
    expect(exit).not.toBeNull();
    expect(exit?.code).not.toBe(0);
    expect(server.logs()).toMatch(/ECONNREFUSED|connect/i);
    expect(server.logs()).not.toContain(dbPassword);
  }, 70_000);
});
