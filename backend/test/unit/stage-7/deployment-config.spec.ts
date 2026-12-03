import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';
import { load } from 'js-yaml';

// Giai đoạn 7 — kiểm tra cấu hình triển khai: CI, Dockerfile, nginx, docker-compose, biến môi trường, secret, README.
// Đọc file trong repo, không cần database hay Docker. Mỗi test ứng với một điều kiện hoàn tất trong
// docs/roadmap/stage-7-testing-deployment.md. Các lỗi #13, #25-#31 đã sửa (03/12/2026); test `it.failing` (nếu có) là lỗi đã biết.
// Danh sách test và vấn đề: backend/test/README.md.

const ROOT = resolve(__dirname, '../../../..');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');
const exists = (path: string) => existsSync(join(ROOT, path));

type Step = { run?: string; uses?: string; with?: Record<string, unknown> };
type Job = {
  needs?: string[];
  services?: Record<string, { image: string; env?: Record<string, string>; options?: string }>;
  env?: Record<string, string | number>;
  defaults?: { run?: { 'working-directory'?: string } };
  steps: Step[];
};
const ci = load(read('.github/workflows/ci.yml')) as { jobs: Record<string, Job> };
const runs = (job: Job) => job.steps.map((s) => s.run).filter((r): r is string => typeof r === 'string');
const nodeVersionOf = (job: Job) => String(job.steps.find((s) => s.uses?.startsWith('actions/setup-node'))?.with?.['node-version']);

const scriptsOf = (dir: string) => (JSON.parse(read(`${dir}/package.json`)) as { scripts: Record<string, string> }).scripts;

/** Tách Dockerfile thành các stage, mỗi stage là danh sách lệnh (đã bỏ comment). */
function dockerStages(path: string) {
  const lines = read(path).split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  const stages: string[][] = [];
  for (const line of lines) {
    if (/^FROM\s/i.test(line)) stages.push([]);
    stages.at(-1)?.push(line);
  }
  return stages;
}
const nodeMajorOfImage = (from: string) => Number(/node:(\d+)/.exec(from)?.[1]);

/** Đọc mọi file mã nguồn (không gồm test) trong một thư mục. */
function sourceFiles(dir: string, extensions: string[]): string[] {
  const out: string[] = [];
  const walk = (current: string) => {
    for (const name of readdirSync(current)) {
      const full = join(current, name);
      if (statSync(full).isDirectory()) {
        if (name !== 'node_modules' && name !== 'dist') walk(full);
      } else if (extensions.includes(extname(name)) && !/\.(spec|test)\.[jt]sx?$/.test(name)) {
        out.push(full);
      }
    }
  };
  walk(join(ROOT, dir));
  return out;
}
const envKeysIn = (file: string) =>
  new Set(read(file).split(/\r?\n/).map((l) => /^\s*([A-Z0-9_]+)\s*=/.exec(l)?.[1]).filter((k): k is string => Boolean(k)));

describe('GĐ7 · Cấu hình triển khai', () => {
  describe('CI (.github/workflows/ci.yml)', () => {
    it.each([
      ['backend', 'backend'],
      ['frontend', 'frontend'],
    ])('UT-DEP-01 job %s chỉ gọi script có trong %s/package.json', (jobName, dir) => {
      const job = ci.jobs[jobName];
      expect(job.defaults?.run?.['working-directory']).toBe(dir);
      const scripts = scriptsOf(dir);
      const called = runs(job).flatMap((r) => [...r.matchAll(/npm (?:run (\S+)|(test))/g)].map((m) => m[1] ?? m[2]));
      expect(called.length).toBeGreaterThan(0);
      for (const name of called) expect(Object.keys(scripts)).toContain(name);
    });

    it('UT-DEP-02 backend: lint → unit → migration trên DB trắng → e2e → build', () => {
      const steps = runs(ci.jobs.backend);
      const at = (pattern: RegExp) => steps.findIndex((s) => pattern.test(s));
      const order = [/npm ci/, /npm run lint/, /npm test/, /npm run migration:run/, /npm run test:e2e/, /npm run build/].map(at);
      expect(order).not.toContain(-1);
      expect([...order].sort((a, b) => a - b)).toEqual(order);
    });

    it('UT-DEP-03 e2e chạy với PostgreSQL thật (service có healthcheck), biến DB_* khớp service', () => {
      const job = ci.jobs.backend;
      const pg = job.services?.postgres;
      expect(pg?.image).toMatch(/^postgres:\d+/);
      expect(pg?.options).toMatch(/--health-cmd/);
      expect(job.env).toMatchObject({
        DB_USERNAME: pg?.env?.POSTGRES_USER,
        DB_PASSWORD: pg?.env?.POSTGRES_PASSWORD,
        DB_DATABASE: pg?.env?.POSTGRES_DB,
      });
      expect(job.env?.JWT_SECRET).toBeTruthy(); // AuthModule ném lỗi khi thiếu (README vấn đề #2)
    });

    it('UT-DEP-04 job docker build cả hai image và chỉ chạy khi backend, frontend đã xanh', () => {
      const job = ci.jobs.docker;
      expect(job.needs).toEqual(expect.arrayContaining(['backend', 'frontend']));
      const builds = runs(job).join('\n');
      expect(builds).toMatch(/docker build .*\.\/backend/);
      expect(builds).toMatch(/docker build .*\.\/frontend/);
    });
  });

  describe('Docker backend (backend/Dockerfile)', () => {
    const stages = dockerStages('backend/Dockerfile');
    const final = stages.at(-1) ?? [];

    it('UT-DEP-05 build nhiều stage; image chạy chỉ cài dependency production và chỉ chép dist/', () => {
      expect(stages.length).toBeGreaterThanOrEqual(2);
      expect(final).toContain('RUN npm ci --omit=dev && npm cache clean --force');
      expect(final.filter((l) => /^COPY\s/i.test(l))).toEqual(['COPY package*.json ./', 'COPY --from=build /app/dist ./dist']);
      expect(final).toContain('CMD ["node", "dist/main"]');
      expect(final).toContain('EXPOSE 3000');
    });

    it('UT-DEP-06 image backend dùng cùng bản Node chính với CI', () => {
      expect(nodeMajorOfImage(final[0])).toBe(Number(nodeVersionOf(ci.jobs.backend)));
    });

    it('UT-DEP-07 có backend/.dockerignore loại .env, node_modules, dist khỏi build context', () => {
      const ignored = read('backend/.dockerignore').split(/\r?\n/).map((l) => l.trim());
      expect(ignored).toEqual(expect.arrayContaining(['.env', 'node_modules', 'dist']));
    });

    it('UT-DEP-08 image backend chạy bằng user không phải root', () => {
      const user = final.filter((l) => /^USER\s/i.test(l)).at(-1);
      expect(user).toBeDefined();
      expect(user).not.toMatch(/^USER\s+(root|0)\b/i);
    });

    it('UT-DEP-09 chạy được migration từ bản build (không cần ts-node, không trỏ vào src/)', () => {
      const scripts = scriptsOf('backend');
      expect(Object.values(scripts).some((s) => /typeorm\b(?!-ts-node).*dist\/.*data-source\.js.*migration:run/.test(s))).toBe(true);
      const dataSource = read('backend/src/database/data-source.ts');
      expect(dataSource).not.toMatch(/['"]src\//);
    });
  });

  describe('Docker frontend (frontend/Dockerfile, nginx.conf)', () => {
    const stages = dockerStages('frontend/Dockerfile');
    const build = stages[0] ?? [];
    const final = stages.at(-1) ?? [];
    const nginx = read('frontend/nginx.conf');

    it('UT-DEP-10 image chạy là nginx, chứa bản build và cấu hình nginx của repo (template, địa chỉ backend lấy từ BACKEND_HOST)', () => {
      expect(final[0]).toMatch(/^FROM nginx/i);
      expect(final).toContain('COPY nginx.conf /etc/nginx/templates/default.conf.template');
      expect(final.some((l) => /^ENV BACKEND_HOST=\S+/.test(l))).toBe(true);
      expect(nginx).toContain('proxy_pass http://${BACKEND_HOST}:3000/;');
      expect(final).toContain('COPY --from=build /app/dist /usr/share/nginx/html');
    });

    it('UT-DEP-11 nginx: /api/ chuyển tới backend và bỏ tiền tố /api (giống proxy của Vite); route lạ trả index.html', () => {
      expect(nginx).toMatch(/location \/api\/ \{[^}]*proxy_pass http:\/\/[^;]+:3000\/;/);
      expect(read('frontend/vite.config.ts')).toMatch(/rewrite: \(path\) => path\.replace\(\/\^\\\/api\/, ''\)/);
      expect(nginx).toMatch(/try_files \$uri \$uri\/ \/index\.html;/);
    });

    it('UT-DEP-12 image frontend build bằng cùng bản Node chính với CI', () => {
      expect(nodeMajorOfImage(build[0])).toBe(Number(nodeVersionOf(ci.jobs.frontend)));
    });

    it('UT-DEP-13 image frontend build với VITE_USE_MOCK=false (gọi backend thật)', () => {
      const committedEnv = exists('frontend/.env.production') ? read('frontend/.env.production') : '';
      expect(`${build.join('\n')}\n${committedEnv}`).toMatch(/VITE_USE_MOCK[= ]["']?false/);
    });

    it('UT-DEP-14 image frontend gọi API qua /api của nginx, không phải localhost:3000', () => {
      const committedEnv = exists('frontend/.env.production') ? read('frontend/.env.production') : '';
      expect(`${build.join('\n')}\n${committedEnv}`).toMatch(/VITE_API_URL[= ]["']?\/api\b/);
    });
  });

  describe('docker-compose.yml', () => {
    const compose = load(read('docker-compose.yml')) as {
      services: Record<string, { image?: string; volumes?: string[]; healthcheck?: { test: string[] }; ports?: string[] }>;
      volumes?: Record<string, unknown>;
    };

    it('UT-DEP-15 PostgreSQL có healthcheck và volume bền vững (dữ liệu còn sau khi tạo lại container)', () => {
      const db = compose.services.db;
      expect(db.image).toMatch(/^postgres:\d+/);
      expect(db.healthcheck?.test.join(' ')).toMatch(/pg_isready/);
      expect(db.volumes).toContain('pgdata:/var/lib/postgresql/data');
      expect(compose.volumes).toHaveProperty('pgdata');
    });

    it('UT-DEP-16 cổng PostgreSQL map ra máy dev đúng như README hướng dẫn (5433)', () => {
      expect(compose.services.db.ports).toContain('5433:5432');
      expect(read('backend/test/README.md')).toMatch(/DB_PORT=5433/);
    });
  });

  describe('docker-compose.prod.yml (chạy cả hệ thống bằng Docker)', () => {
    type Service = {
      build?: string;
      image?: string;
      command?: string[];
      ports?: string[];
      volumes?: string[];
      environment?: Record<string, string | number>;
      depends_on?: Record<string, { condition: string }>;
    };
    const prod = load(read('docker-compose.prod.yml')) as { services: Record<string, Service>; volumes?: Record<string, unknown> };
    const { migrate, backend, frontend } = prod.services;

    it('UT-DEP-27 migration chạy bằng bản build trên DB đã healthy; backend chỉ khởi động khi migration thành công', () => {
      expect(migrate.command?.join(' ')).toMatch(/npm run migration:run:prod/);
      expect(scriptsOf('backend')).toHaveProperty('migration:run:prod');
      expect(migrate.depends_on?.db.condition).toBe('service_healthy');
      expect(backend.depends_on?.migrate.condition).toBe('service_completed_successfully');
      expect(frontend.depends_on?.backend.condition).toBe('service_healthy');
    });

    it('UT-DEP-28 chỉ frontend mở cổng ra ngoài; JWT_SECRET bắt buộc, không có giá trị mặc định', () => {
      expect(backend.ports).toBeUndefined();
      expect(migrate.ports).toBeUndefined();
      expect(frontend.ports?.length).toBe(1);
      expect(String(backend.environment?.JWT_SECRET)).toMatch(/^\$\{JWT_SECRET:\?/);
      expect(backend.environment?.NODE_ENV).toBe('production');
    });

    it('UT-DEP-29 nginx chuyển /api tới service backend; backend tin đúng 1 proxy, URL ảnh đi qua /api, ảnh nằm trong volume', () => {
      expect(frontend.environment?.BACKEND_HOST).toBe('backend');
      expect(Number(backend.environment?.TRUST_PROXY)).toBe(1);
      expect(backend.environment?.PUBLIC_API_URL).toBe('/api');
      const uploadDir = String(backend.environment?.ACTIVITY_UPLOAD_DIR);
      const mounted = (backend.volumes ?? []).map((v) => v.split(':')).find(([name]) => name in (prod.volumes ?? {}));
      expect(mounted).toBeDefined();
      expect(uploadDir.startsWith(`${mounted?.[1]}/`)).toBe(true);
    });
  });

  describe('biến môi trường và secret', () => {
    const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' }).split('\0').filter(Boolean);

    it('UT-DEP-17 .gitignore bỏ qua .env; không file .env nào được commit (trừ .env.example)', () => {
      const ignore = read('.gitignore').split(/\r?\n/);
      expect(ignore).toEqual(expect.arrayContaining(['.env', '.env.*', '!.env.example']));
      const envFiles = tracked.filter((f) => /(^|\/)\.env(\.|$)/.test(f) && !f.endsWith('.env.example'));
      expect(envFiles).toEqual([]);
    });

    it('UT-DEP-18 backend/.env.example khai báo mọi biến process.env mà backend đọc', () => {
      const used = new Set(
        sourceFiles('backend/src', ['.ts']).flatMap((f) => [...readFileSync(f, 'utf8').matchAll(/process\.env\.([A-Z0-9_]+)/g)].map((m) => m[1])),
      );
      expect(used.size).toBeGreaterThan(0);
      const declared = envKeysIn('backend/.env.example');
      expect([...used].filter((k) => !declared.has(k))).toEqual([]);
    });

    it('UT-DEP-19 frontend/.env.example khai báo mọi biến VITE_ mà frontend đọc', () => {
      const used = new Set(
        sourceFiles('frontend/src', ['.js', '.jsx', '.ts', '.tsx']).flatMap((f) =>
          [...readFileSync(f, 'utf8').matchAll(/import\.meta\.env\.(VITE_[A-Z0-9_]+)/g)].map((m) => m[1]),
        ),
      );
      expect(used.size).toBeGreaterThan(0);
      const declared = envKeysIn('frontend/.env.example');
      expect([...used].filter((k) => !declared.has(k))).toEqual([]);
    });

    it('UT-DEP-20 không file nào được commit (hoặc sắp commit) chứa private key, token truy cập hay JWT_SECRET thật', () => {
      const self = relative(ROOT, __filename).split('\\').join('/');
      // Quét cả file chưa commit nhưng không bị .gitignore bỏ qua, để bắt lỗi ngay trên máy dev thay vì đợi CI.
      const candidates = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: ROOT, encoding: 'utf8' })
        .split('\0')
        .filter((f) => f && !f.startsWith('.claude/'));
      const textExtensions = new Set(['', '.ts', '.tsx', '.js', '.jsx', '.json', '.md', '.yml', '.yaml', '.env', '.example', '.conf', '.html', '.css', '.sh', '.txt', '.sql']);
      // Giá trị chỉ dùng cho test/CI, đã công khai có chủ đích.
      const knownTestSecrets = new Set(['ci-only-jwt-secret-not-for-production', 'kidcare-e2e-secret']);
      // Giá trị mẫu trong tài liệu ("thay-bang-..." = "thay bằng ...").
      const placeholder = /^(<.*>|\$\{.*\}|change[-_]?me.*|your[-_].*|thay[-_]?bang.*|x+|\.\.\.)$/i;
      const rules: [string, RegExp][] = [
        ['private key', new RegExp('-----BEGIN [A-Z ]*PRIVATE ' + 'KEY-----')],
        ['AWS access key', /\bAKIA[0-9A-Z]{16}\b/],
        ['GitHub token', /\bgh[pousr]_[A-Za-z0-9]{36,}\b/],
        ['JWT đã ký', /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{20,}/],
      ];
      const findings: string[] = [];
      // Giá trị JWT_SECRET cần soát: chuỗi trong dấu nháy (mọi file), hoặc dòng KEY=value / KEY: value trong file cấu hình, tài liệu.
      // Trong mã nguồn, `JWT_SECRET: secret` là tên biến, không phải giá trị, nên không tính.
      const quoted = /JWT_SECRET\s*[:=]\s*(['"`])([^'"`\n]+)\1/g;
      const configLine = /^[\t >-]*JWT_SECRET\s*[:=]\s*([^\s'"`#]+)/gm;
      const configExtensions = new Set(['', '.env', '.example', '.yml', '.yaml', '.md', '.sh', '.txt', '.conf']);
      for (const file of candidates) {
        if (file === self || file.endsWith('package-lock.json') || file.startsWith('graphify-out/')) continue;
        if (!textExtensions.has(extname(file)) || !exists(file)) continue;
        const text = read(file);
        for (const [name, pattern] of rules) if (pattern.test(text)) findings.push(`${file}: ${name}`);
        const values = [...text.matchAll(quoted)].map((m) => m[2]);
        if (configExtensions.has(extname(file))) values.push(...[...text.matchAll(configLine)].map((m) => m[1]));
        for (const value of values) {
          if (!knownTestSecrets.has(value) && !placeholder.test(value)) findings.push(`${file}: JWT_SECRET=${value.slice(0, 4)}…`);
        }
      }
      expect(findings).toEqual([]);
    });
  });

  describe('README (người mới dựng được hệ thống)', () => {
    const readme = read('README.md');
    const allScripts = { ...scriptsOf('backend'), ...scriptsOf('frontend') };

    it('UT-DEP-21 mọi lệnh `npm run ...` trong README đều có trong package.json', () => {
      const called = [...readme.matchAll(/npm run ([\w:-]+)/g)].map((m) => m[1]);
      expect(called.length).toBeGreaterThan(0);
      expect(called.filter((name) => !(name in allScripts))).toEqual([]);
    });

    it('UT-DEP-22 README chỉ đường tới health check và Swagger', () => {
      expect(readme).toMatch(/\/health\b/);
      expect(readme).toMatch(/\/health\/ready\b/);
      expect(readme).toMatch(/\/docs\b/);
    });

    it('UT-DEP-23 bản Node trong README khớp bản Node CI dùng', () => {
      const required = Number(/Node\.js (\d+)/.exec(readme)?.[1]);
      expect(required).toBe(Number(nodeVersionOf(ci.jobs.backend)));
    });

    it('UT-DEP-24 README có quy trình backup và restore database (pg_dump / pg_restore hoặc psql)', () => {
      expect(readme).toMatch(/pg_dump/);
      expect(readme).toMatch(/pg_restore|psql/);
    });

    it('UT-DEP-25 README hướng dẫn rollback migration (`npm run migration:revert`)', () => {
      expect(readme).toMatch(/npm run migration:revert/);
    });

    it('UT-DEP-26 README hướng dẫn nạp dữ liệu demo (`npm run seed:demo`)', () => {
      expect(readme).toMatch(/npm run seed:demo/);
    });
  });
});
