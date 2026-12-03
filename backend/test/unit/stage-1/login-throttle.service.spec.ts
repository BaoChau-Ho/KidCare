import { HttpStatus } from '@nestjs/common';
import {
  LOGIN_WINDOW_MS,
  LoginThrottleService,
  MAX_FAILED_LOGINS,
  tooManyLoginAttempts,
} from '../../../src/auth/login-throttle.service';

// Giai đoạn 1/7 — giới hạn đăng nhập sai (NFR-SEC-03, README vấn đề #5). E2E tương ứng: E2E-AUTH-07.

describe('GĐ1 · LoginThrottleService', () => {
  let throttle: LoginThrottleService;
  let now: number;

  beforeEach(() => {
    now = Date.UTC(2026, 11, 3, 3, 0, 0);
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    throttle = new LoginThrottleService();
  });

  afterEach(() => jest.restoreAllMocks());

  const failTimes = (key: string, times: number) => {
    for (let i = 0; i < times; i++) throttle.recordFailure(key);
  };

  it('UT-THROTTLE-01 khóa theo email (trim, chữ thường) + IP', () => {
    expect(throttle.key('  Parent@KidCare.Test ', '10.0.0.1')).toBe('parent@kidcare.test|10.0.0.1');
    expect(throttle.key('a@b.c', undefined)).toBe('a@b.c|unknown');
  });

  it('UT-THROTTLE-02 dưới 5 lần sai → vẫn được thử; lần sai thứ 5 → chặn', () => {
    const key = throttle.key('a@b.c', '1.1.1.1');
    failTimes(key, MAX_FAILED_LOGINS - 1);
    expect(throttle.blockedFor(key)).toBeNull();
    throttle.recordFailure(key);
    expect(throttle.blockedFor(key)).toBe(LOGIN_WINDOW_MS / 1000);
  });

  it('UT-THROTTLE-03 hết cửa sổ 1 phút → được thử lại, bộ đếm về 0', () => {
    const key = throttle.key('a@b.c', '1.1.1.1');
    failTimes(key, MAX_FAILED_LOGINS);
    now += LOGIN_WINDOW_MS - 1_000;
    expect(throttle.blockedFor(key)).toBe(1);
    now += 1_000;
    expect(throttle.blockedFor(key)).toBeNull();
    throttle.recordFailure(key);
    expect(throttle.blockedFor(key)).toBeNull();
  });

  it('UT-THROTTLE-04 đăng nhập đúng (reset) xóa bộ đếm', () => {
    const key = throttle.key('a@b.c', '1.1.1.1');
    failTimes(key, MAX_FAILED_LOGINS - 1);
    throttle.reset(key);
    failTimes(key, MAX_FAILED_LOGINS - 1);
    expect(throttle.blockedFor(key)).toBeNull();
  });

  it('UT-THROTTLE-05 email khác hoặc IP khác không bị chặn chung', () => {
    failTimes(throttle.key('a@b.c', '1.1.1.1'), MAX_FAILED_LOGINS);
    expect(throttle.blockedFor(throttle.key('a@b.c', '2.2.2.2'))).toBeNull();
    expect(throttle.blockedFor(throttle.key('x@b.c', '1.1.1.1'))).toBeNull();
  });

  it('UT-THROTTLE-06 lỗi 429 có mã TOO_MANY_LOGIN_ATTEMPTS và số giây chờ, không lộ email', () => {
    const error = tooManyLoginAttempts(42);
    expect(error.getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
    expect(error.getResponse()).toMatchObject({ statusCode: 429, code: 'TOO_MANY_LOGIN_ATTEMPTS' });
    expect(JSON.stringify(error.getResponse())).toContain('42 giây');
  });
});
