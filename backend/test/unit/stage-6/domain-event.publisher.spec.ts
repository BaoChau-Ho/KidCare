import { Logger } from '@nestjs/common';
import { DomainEventPublisher, HealthRecordChangedEvent } from '../../../src/common/domain-events/domain-event.publisher';

// Giai đoạn 6 — bus sự kiện mà mọi thông báo tự động dựa vào (điểm danh, đơn nghỉ, sức khỏe).
// Yêu cầu: lỗi của listener không làm hỏng request đã thành công; waitForIdle chờ hết listener (test e2e dùng trước khi reset DB).
// Danh sách test và tiến độ: backend/test/README.md.

const payload: HealthRecordChangedEvent = { childId: 'k1', resourceType: 'allergy', resourceId: 'r1' };

/** Promise tự giải quyết bằng tay, để kiểm tra waitForIdle thật sự chờ. */
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => { resolve = r; });
  return { promise, resolve };
}

describe('GĐ6 · DomainEventPublisher', () => {
  let events: DomainEventPublisher;
  let log: jest.SpyInstance;

  beforeEach(() => {
    events = new DomainEventPublisher();
    log = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => log.mockRestore());

  it('UT-EVT-01 publish gọi mọi listener của đúng sự kiện, kèm payload', async () => {
    const first = jest.fn();
    const second = jest.fn();
    const other = jest.fn();
    events.subscribe('health-record.changed', first);
    events.subscribe('health-record.changed', second);
    events.subscribe('attendance.recorded', other);
    events.publish('health-record.changed', payload);
    await events.waitForIdle();
    expect(first).toHaveBeenCalledWith(payload);
    expect(second).toHaveBeenCalledWith(payload);
    expect(other).not.toHaveBeenCalled();
  });

  it('UT-EVT-02 không có listener → publish không lỗi', async () => {
    expect(() => events.publish('health-record.changed', payload)).not.toThrow();
    await expect(events.waitForIdle()).resolves.toBeUndefined();
  });

  it('UT-EVT-03 hàm trả về từ subscribe hủy đúng listener đó', async () => {
    const kept = jest.fn();
    const removed = jest.fn();
    events.subscribe('health-record.changed', kept);
    const unsubscribe = events.subscribe('health-record.changed', removed);
    unsubscribe();
    events.publish('health-record.changed', payload);
    await events.waitForIdle();
    expect(kept).toHaveBeenCalledTimes(1);
    expect(removed).not.toHaveBeenCalled();
  });

  it('UT-EVT-04 listener ném lỗi đồng bộ → publish không ném, listener khác vẫn chạy, có log', async () => {
    const after = jest.fn();
    events.subscribe('health-record.changed', () => { throw new Error('sync boom'); });
    events.subscribe('health-record.changed', after);
    expect(() => events.publish('health-record.changed', payload)).not.toThrow();
    await events.waitForIdle();
    expect(after).toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(expect.stringContaining('sync boom'));
  });

  it('UT-EVT-05 listener bất đồng bộ bị reject → chỉ ghi log, waitForIdle vẫn kết thúc', async () => {
    events.subscribe('health-record.changed', async () => { throw new Error('async boom'); });
    events.publish('health-record.changed', payload);
    await expect(events.waitForIdle()).resolves.toBeUndefined();
    expect(log).toHaveBeenCalledWith(expect.stringContaining('async boom'));
  });

  it('UT-EVT-06 log không chứa payload (có thể chứa định danh trẻ)', async () => {
    events.subscribe('health-record.changed', async () => { throw new Error('x'); });
    events.publish('health-record.changed', { ...payload, childId: 'CHILD-ID-NHAY-CAM' });
    await events.waitForIdle();
    expect(log).not.toHaveBeenCalledWith(expect.stringContaining('CHILD-ID-NHAY-CAM'));
  });

  it('UT-EVT-07 publish không chờ listener: trả về ngay cả khi listener chưa xong', () => {
    const gate = deferred();
    const done = jest.fn();
    events.subscribe('health-record.changed', async () => { await gate.promise; done(); });
    events.publish('health-record.changed', payload);
    expect(done).not.toHaveBeenCalled();
    gate.resolve();
    return events.waitForIdle();
  });

  it('UT-EVT-08 waitForIdle chờ tới khi listener chậm xong', async () => {
    const gate = deferred();
    const done = jest.fn();
    events.subscribe('health-record.changed', async () => { await gate.promise; done(); });
    events.publish('health-record.changed', payload);
    let idle = false;
    const waiting = events.waitForIdle().then(() => { idle = true; });
    await new Promise((resolve) => setImmediate(resolve));
    expect(idle).toBe(false);
    gate.resolve();
    await waiting;
    expect(done).toHaveBeenCalled();
  });

  it('UT-EVT-09 waitForIdle chờ cả sự kiện được phát thêm trong lúc đang chờ', async () => {
    const second = jest.fn();
    events.subscribe('attendance.recorded', second);
    events.subscribe('health-record.changed', async () => {
      await new Promise((resolve) => setImmediate(resolve));
      events.publish('attendance.recorded', { attendanceId: 'a', childId: 'k1', classId: 'c', date: '2026-11-29', action: 'CHECK_IN', status: 'PRESENT', actorUserId: 't' });
    });
    events.publish('health-record.changed', payload);
    await events.waitForIdle();
    expect(second).toHaveBeenCalled();
  });
});
