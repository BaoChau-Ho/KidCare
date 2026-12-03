import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';
import { Logger, ValidationPipe } from '@nestjs/common';

const SHUTDOWN_TIMEOUT_MS = 10_000;

/** Danh sách origin được gọi API, phân tách bằng dấu phẩy. Mặc định là Vite dev server. */
function corsOrigins(): string[] {
  return (process.env.CORS_ORIGINS ?? 'http://localhost:5173')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
}

/** Swagger bật mặc định khi phát triển, tắt khi NODE_ENV=production; SWAGGER_ENABLED ghi đè cả hai. */
function swaggerEnabled(): boolean {
  const flag = process.env.SWAGGER_ENABLED?.trim().toLowerCase();
  if (flag) return flag === 'true';
  return process.env.NODE_ENV !== 'production';
}

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  const logger = new Logger('Bootstrap');

  // Không để lộ "X-Powered-By: Express" cho kẻ dò quét.
  app.disable('x-powered-by');
  // Sau nginx, req.ip là IP của nginx. TRUST_PROXY=1 để lấy IP thật của người dùng (audit log, giới hạn đăng nhập).
  // Chỉ bật khi backend không nhận request trực tiếp từ Internet, nếu không người gọi có thể giả X-Forwarded-For.
  if (process.env.TRUST_PROXY) {
    const hops = Number(process.env.TRUST_PROXY);
    app.set('trust proxy', Number.isInteger(hops) ? hops : process.env.TRUST_PROXY);
  }

  app.enableCors({ origin: corsOrigins() });
  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
    }),
  );

  if (swaggerEnabled()) {
    const config = new DocumentBuilder().setTitle('KidCare API').setDescription('Tài liệu API của dự án KidCare').setVersion('1.0').build();
    const document = SwaggerModule.createDocument(app, config);
    SwaggerModule.setup('docs', app, document);
  }

  // Tắt êm khi `docker stop` (SIGTERM) hoặc Ctrl+C: ngừng nhận request mới, chờ request đang chạy,
  // đóng kết nối PostgreSQL (DatabaseModule.onApplicationShutdown) rồi thoát mã 0.
  // Không dùng app.enableShutdownHooks() vì Nest gửi lại tín hiệu sau khi đóng, tiến trình bị giết thay vì thoát 0.
  let shuttingDown = false;
  const shutdown = (signal: NodeJS.Signals) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.log(`Nhận ${signal}, đang tắt server...`);
    setTimeout(() => {
      logger.error(`Không tắt xong sau ${SHUTDOWN_TIMEOUT_MS} ms, buộc thoát.`);
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS).unref();
    app
      .close()
      .then(() => process.exit(0))
      .catch((error: unknown) => {
        logger.error(`Lỗi khi tắt server: ${error instanceof Error ? error.message : String(error)}`);
        process.exit(1);
      });
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);

  await app.listen(process.env.PORT ?? 3000);
}
void bootstrap();
