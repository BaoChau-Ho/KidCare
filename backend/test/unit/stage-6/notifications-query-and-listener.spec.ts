import { Logger } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { DataSource } from 'typeorm';
import { createDataSourceMock, createRepositoryMock, invalidFields } from '../../helpers/mocks';
import { ChildParent } from '../../../src/children/child-parent.entity';
import { DomainEventPublisher } from '../../../src/common/domain-events/domain-event.publisher';
import { ListNotificationsQueryDto } from '../../../src/notifications/dto/list-notifications-query.dto';
import { HealthNotificationListener } from '../../../src/notifications/health-notification.listener';
import { NotificationsService } from '../../../src/notifications/notifications.service';

// Giai đoạn 6 — query của inbox (UC-14) và người lắng nghe sự kiện sức khỏe gửi thông báo cho phụ huynh (stage 6, bước 4).
// Danh sách test và tiến độ: backend/test/README.md.

const CHILD_ID = 'k0000000-0000-4000-8000-000000000001';
const PARENT_A = 'p0000000-0000-4000-8000-000000000001';
const PARENT_B = 'p0000000-0000-4000-8000-000000000002';

describe('GĐ6 · ListNotificationsQueryDto', () => {
  it('UT-NOTI-Q01 không truyền gì → unread=false, page=1, limit=20', async () => {
    const dto = plainToInstance(ListNotificationsQueryDto, {});
    expect(dto).toMatchObject({ unread: false, page: 1, limit: 20 });
    expect(await invalidFields(ListNotificationsQueryDto, {})).toEqual([]);
  });

  it.each([
    ['true', true],
    ['false', false],
    [true, true],
    ['1', false],
    ['abc', false],
  ])('UT-NOTI-Q02 unread=%p → %p', (input, expected) => {
    expect(plainToInstance(ListNotificationsQueryDto, { unread: input }).unread).toBe(expected);
  });

  it('UT-NOTI-Q03 page, limit dạng chuỗi query được đổi sang số', () => {
    expect(plainToInstance(ListNotificationsQueryDto, { page: '3', limit: '50' })).toMatchObject({ page: 3, limit: 50 });
  });

  it.each([
    ['page = 0', { page: '0' }, 'page'],
    ['page âm', { page: '-1' }, 'page'],
    ['page lẻ', { page: '1.5' }, 'page'],
    ['page không phải số', { page: 'abc' }, 'page'],
    ['limit = 0', { limit: '0' }, 'limit'],
    ['limit = 101', { limit: '101' }, 'limit'],
    ['limit không phải số', { limit: 'x' }, 'limit'],
  ])('UT-NOTI-Q04 %s → lỗi ở %s', async (_label, input, field) => {
    expect(await invalidFields(ListNotificationsQueryDto, input)).toEqual([field]);
  });

  it.each([
    ['limit = 1', { limit: '1' }],
    ['limit = 100', { limit: '100' }],
    ['page lớn', { page: '9999' }],
  ])('UT-NOTI-Q05 biên hợp lệ: %s', async (_label, input) => {
    expect(await invalidFields(ListNotificationsQueryDto, input)).toEqual([]);
  });
});

describe('GĐ6 · HealthNotificationListener', () => {
  let events: DomainEventPublisher;
  let links: ReturnType<typeof createRepositoryMock>;
  let notifications: { createHealthUpdate: jest.Mock };
  let listener: HealthNotificationListener;

  /** Phát sự kiện rồi chờ handler bất đồng bộ chạy xong. */
  const emit = async (childId = CHILD_ID) => {
    events.publish('health-record.changed', { childId, resourceType: 'allergy', resourceId: 'r1' });
    await new Promise((resolve) => setImmediate(resolve));
  };

  beforeEach(() => {
    events = new DomainEventPublisher();
    links = createRepositoryMock();
    notifications = { createHealthUpdate: jest.fn().mockResolvedValue(undefined) };
    const dataSource = createDataSourceMock(new Map([[ChildParent, links]]));
    listener = new HealthNotificationListener(events, dataSource as unknown as DataSource, notifications as unknown as NotificationsService);
  });
  afterEach(() => listener.onModuleDestroy());

  it('UT-NOTI-L01 chưa onModuleInit → sự kiện không tạo thông báo', async () => {
    await emit();
    expect(notifications.createHealthUpdate).not.toHaveBeenCalled();
  });

  it('UT-NOTI-L02 gửi cho mọi phụ huynh liên kết với trẻ, mỗi người một lần', async () => {
    links.find.mockResolvedValue([{ parentUserId: PARENT_A }, { parentUserId: PARENT_B }, { parentUserId: PARENT_A }]);
    listener.onModuleInit();
    await emit();
    expect(links.find).toHaveBeenCalledWith(expect.objectContaining({ where: { childId: CHILD_ID } }));
    expect(notifications.createHealthUpdate).toHaveBeenCalledWith([PARENT_A, PARENT_B], CHILD_ID);
  });

  it('UT-NOTI-L03 trẻ chưa liên kết phụ huynh → gọi với danh sách rỗng (service tự bỏ qua)', async () => {
    listener.onModuleInit();
    await emit();
    expect(notifications.createHealthUpdate).toHaveBeenCalledWith([], CHILD_ID);
  });

  it('UT-NOTI-L04 onModuleDestroy hủy đăng ký: sự kiện sau đó không tạo thông báo', async () => {
    listener.onModuleInit();
    listener.onModuleDestroy();
    await emit();
    expect(notifications.createHealthUpdate).not.toHaveBeenCalled();
  });

  it('UT-NOTI-L05 lỗi khi tạo thông báo không lan ra người phát sự kiện', async () => {
    const log = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    notifications.createHealthUpdate.mockRejectedValue(new Error('db down'));
    listener.onModuleInit();
    await expect(emit()).resolves.toBeUndefined();
    expect(log).toHaveBeenCalledWith(expect.stringContaining('health-record.changed'));
    expect(log).not.toHaveBeenCalledWith(expect.stringContaining(CHILD_ID));
    log.mockRestore();
  });
});
