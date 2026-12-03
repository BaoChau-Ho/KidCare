import { HttpException, HttpStatus, Injectable } from '@nestjs/common';

/** Số lần đăng nhập sai tối đa trong một cửa sổ thời gian (NFR-SEC-03: 5 lần / phút). */
export const MAX_FAILED_LOGINS = 5;
export const LOGIN_WINDOW_MS = 60_000;
/** Giới hạn số khóa giữ trong bộ nhớ, tránh bị làm đầy bộ nhớ bằng email ngẫu nhiên. */
const MAX_TRACKED_KEYS = 10_000;

interface Attempts {
  failures: number;
  /** Thời điểm cửa sổ hiện tại hết hạn (ms). */
  resetAt: number;
}

/**
 * Chặn dò mật khẩu: sau 5 lần sai liên tiếp của cùng email từ cùng IP thì từ chối (429) đến hết cửa sổ 1 phút.
 * Khóa theo cặp email + IP: kẻ tấn công từ một máy không dò tiếp được, nhưng cũng không khóa được tài khoản của
 * người khác đang đăng nhập từ máy khác.
 *
 * Bộ đếm nằm trong bộ nhớ tiến trình: đủ cho một instance backend. Chạy nhiều instance thì cần chuyển sang
 * kho dùng chung (Redis, PostgreSQL).
 */
@Injectable()
export class LoginThrottleService {
  private readonly attempts = new Map<string, Attempts>();

  key(email: string, ip: string | null | undefined): string {
    return `${email.trim().toLowerCase()}|${ip ?? 'unknown'}`;
  }

  /** Số giây còn bị chặn, hoặc null nếu được thử đăng nhập. */
  blockedFor(key: string): number | null {
    const entry = this.current(key);
    if (!entry || entry.failures < MAX_FAILED_LOGINS) return null;
    return Math.max(1, Math.ceil((entry.resetAt - Date.now()) / 1000));
  }

  recordFailure(key: string): void {
    const entry = this.current(key);
    if (entry) {
      entry.failures += 1;
      return;
    }
    if (this.attempts.size >= MAX_TRACKED_KEYS) this.sweep();
    this.attempts.set(key, { failures: 1, resetAt: Date.now() + LOGIN_WINDOW_MS });
  }

  reset(key: string): void {
    this.attempts.delete(key);
  }

  private current(key: string): Attempts | undefined {
    const entry = this.attempts.get(key);
    if (entry && entry.resetAt <= Date.now()) {
      this.attempts.delete(key);
      return undefined;
    }
    return entry;
  }

  private sweep(): void {
    const now = Date.now();
    for (const [key, entry] of this.attempts) if (entry.resetAt <= now) this.attempts.delete(key);
    // Vẫn đầy (đang bị dò ồ ạt): bỏ các khóa cũ nhất. Map giữ thứ tự thêm vào.
    for (const key of this.attempts.keys()) {
      if (this.attempts.size < MAX_TRACKED_KEYS) break;
      this.attempts.delete(key);
    }
  }
}

export function tooManyLoginAttempts(retryAfterSeconds: number): HttpException {
  return new HttpException(
    {
      statusCode: HttpStatus.TOO_MANY_REQUESTS,
      code: 'TOO_MANY_LOGIN_ATTEMPTS',
      message: `Đăng nhập sai quá ${MAX_FAILED_LOGINS} lần. Vui lòng thử lại sau ${retryAfterSeconds} giây.`,
    },
    HttpStatus.TOO_MANY_REQUESTS,
  );
}
