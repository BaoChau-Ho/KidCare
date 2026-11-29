import { NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  createDataSourceMock,
  createQueryBuilderMock,
  createRepositoryMock,
  expectHttpError,
  getError,
  RepositoryMock,
} from '../../helpers/mocks';
import { Notification } from '../../../src/notifications/notification.entity';
import { NotificationsService } from '../../../src/notifications/notifications.service';
import { ListNotificationsQueryDto } from '../../../src/notifications/dto/list-notifications-query.dto';

// Giai đoạn 6 — UC-14 xem thông báo: inbox, số chưa đọc, đánh dấu đã đọc.
// Người nhận luôn là user trong JWT (actor), không bao giờ lấy từ request.
// Danh sách test và tiến độ: backend/test/README.md.

const NOW = new Date('2026-11-29T10:00:00+07:00');
const EARLIER = new Date('2026-11-28T08:00:00+07:00');

const PARENT = { id: 'p0000000-0000-4000-8000-000000000001', role: 'PARENT' as const };
const OTHER = { id: 'p0000000-0000-4000-8000-000000000002', role: 'PARENT' as const };
const CHILD_ID = 'k0000000-0000-4000-8000-000000000001';
const NOTI_ID = 'n0000000-0000-4000-8000-000000000001';

const makeNotification = (overrides: Partial<Notification> = {}): Notification =>
  ({
    id: NOTI_ID,
    recipientUserId: PARENT.id,
    senderUserId: null,
    type: 'HEALTH',
    title: 'Hồ sơ sức khỏe đã được cập nhật',
    content: 'Nội dung',
    relatedType: 'child',
    relatedId: CHILD_ID,
    createdAt: EARLIER,
    readAt: null,
    ...overrides,
  }) as Notification;

const query = (overrides: Partial<ListNotificationsQueryDto> = {}) =>
  Object.assign(new ListNotificationsQueryDto(), overrides);

/** QueryBuilder giả có thêm getCount và chuỗi update().set().where().execute(). */
function createNotificationQueryBuilder(items: unknown[] = [], total = items.length, affected = 0) {
  const qb = createQueryBuilderMock(items, total) as ReturnType<typeof createQueryBuilderMock> & {
    getCount: jest.Mock;
    update: jest.Mock;
    set: jest.Mock;
    execute: jest.Mock;
  };
  qb.getCount = jest.fn().mockResolvedValue(total);
  qb.update = jest.fn(() => qb);
  qb.set = jest.fn(() => qb);
  qb.execute = jest.fn().mockResolvedValue({ affected });
  return qb;
}

describe('GĐ6 · NotificationsService', () => {
  let notifications: RepositoryMock & { insert: jest.Mock };
  let service: NotificationsService;

  beforeAll(() => {
    jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'] });
  });
  afterAll(() => jest.useRealTimers());

  beforeEach(() => {
    notifications = Object.assign(createRepositoryMock(), { insert: jest.fn().mockResolvedValue(undefined) });
    const dataSource = createDataSourceMock(new Map([[Notification, notifications]]));
    service = new NotificationsService(dataSource as unknown as DataSource);
  });

  describe('list', () => {
    it('UT-NOTI-01 chỉ lọc theo người nhận là actor, mới nhất trước, id làm khóa phụ', async () => {
      const qb = createNotificationQueryBuilder();
      notifications.createQueryBuilder.mockReturnValue(qb);
      await service.list(PARENT, query());
      expect(qb.where).toHaveBeenCalledWith(expect.stringContaining('recipientUserId'), { recipientUserId: PARENT.id });
      expect(qb.orderBy).toHaveBeenCalledWith('notification.createdAt', 'DESC');
      expect(qb.addOrderBy).toHaveBeenCalledWith('notification.id', 'DESC');
    });

    it('UT-NOTI-02 mặc định không lọc chưa đọc; unread=true thêm điều kiện readAt IS NULL', async () => {
      const all = createNotificationQueryBuilder();
      notifications.createQueryBuilder.mockReturnValueOnce(all);
      await service.list(PARENT, query());
      expect(all.andWhere).not.toHaveBeenCalled();

      const unread = createNotificationQueryBuilder();
      notifications.createQueryBuilder.mockReturnValueOnce(unread);
      await service.list(PARENT, query({ unread: true }));
      expect(unread.andWhere).toHaveBeenCalledWith(expect.stringMatching(/readAt IS NULL/));
    });

    it.each([
      [1, 20, 0],
      [3, 10, 20],
      [2, 100, 100],
    ])('UT-NOTI-03 page=%i limit=%i → skip %i', async (page, limit, skip) => {
      const qb = createNotificationQueryBuilder();
      notifications.createQueryBuilder.mockReturnValue(qb);
      await service.list(PARENT, query({ page, limit }));
      expect(qb.skip).toHaveBeenCalledWith(skip);
      expect(qb.take).toHaveBeenCalledWith(limit);
    });

    it.each([
      [0, 20, 0],
      [20, 20, 1],
      [21, 20, 2],
      [5, 2, 3],
    ])('UT-NOTI-04 tổng %i, limit %i → totalPages %i', async (total, limit, totalPages) => {
      notifications.createQueryBuilder.mockReturnValue(createNotificationQueryBuilder([], total));
      const res = await service.list(PARENT, query({ limit }));
      expect(res.pageInfo).toEqual({ page: 1, limit, totalItems: total, totalPages });
    });

    it('UT-NOTI-05 phản hồi đúng hợp đồng: channel IN_APP, isRead, createdAt ISO, không lộ recipient/sender', async () => {
      const read = makeNotification({ id: 'n2', readAt: NOW });
      notifications.createQueryBuilder.mockReturnValue(createNotificationQueryBuilder([makeNotification(), read]));
      const res = await service.list(PARENT, query());
      expect(res.items).toEqual([
        {
          id: NOTI_ID,
          title: 'Hồ sơ sức khỏe đã được cập nhật',
          content: 'Nội dung',
          type: 'HEALTH',
          channel: 'IN_APP',
          relatedType: 'child',
          relatedId: CHILD_ID,
          isRead: false,
          createdAt: EARLIER.toISOString(),
        },
        expect.objectContaining({ id: 'n2', isRead: true }),
      ]);
      for (const item of res.items) {
        expect(item).not.toHaveProperty('recipientUserId');
        expect(item).not.toHaveProperty('senderUserId');
        expect(item).not.toHaveProperty('readAt');
      }
    });
  });

  describe('unreadCount', () => {
    it('UT-NOTI-06 đếm thông báo chưa đọc của chính actor', async () => {
      const qb = createNotificationQueryBuilder([], 7);
      notifications.createQueryBuilder.mockReturnValue(qb);
      await expect(service.unreadCount(PARENT)).resolves.toEqual({ unreadCount: 7 });
      expect(qb.where).toHaveBeenCalledWith(expect.stringContaining('recipientUserId'), { recipientUserId: PARENT.id });
      expect(qb.andWhere).toHaveBeenCalledWith(expect.stringMatching(/readAt IS NULL/));
    });

    it('UT-NOTI-07 không có thông báo → 0', async () => {
      notifications.createQueryBuilder.mockReturnValue(createNotificationQueryBuilder([], 0));
      await expect(service.unreadCount(PARENT)).resolves.toEqual({ unreadCount: 0 });
    });
  });

  describe('markRead', () => {
    it('UT-NOTI-08 tìm theo cả id và người nhận là actor (chặn IDOR)', async () => {
      notifications.findOneBy.mockResolvedValue(makeNotification());
      await service.markRead(NOTI_ID, PARENT);
      expect(notifications.findOneBy).toHaveBeenCalledWith({ id: NOTI_ID, recipientUserId: PARENT.id });
    });

    it('UT-NOTI-09 thông báo của người khác hoặc không tồn tại → 404 NOTIFICATION_NOT_FOUND, không lưu gì', async () => {
      notifications.findOneBy.mockResolvedValue(null);
      const error = await getError(() => service.markRead(NOTI_ID, OTHER));
      expectHttpError(error, NotFoundException, 'NOTIFICATION_NOT_FOUND');
      expect(notifications.save).not.toHaveBeenCalled();
    });

    it('UT-NOTI-10 chưa đọc → ghi readAt là thời điểm hiện tại và trả isRead true', async () => {
      notifications.findOneBy.mockResolvedValue(makeNotification());
      const res = await service.markRead(NOTI_ID, PARENT);
      expect(notifications.save).toHaveBeenCalledWith(expect.objectContaining({ id: NOTI_ID, readAt: NOW }));
      expect(res).toMatchObject({ id: NOTI_ID, isRead: true });
    });

    it('UT-NOTI-11 đã đọc rồi → không ghi lại, giữ nguyên thời điểm đọc cũ (idempotent)', async () => {
      const item = makeNotification({ readAt: EARLIER });
      notifications.findOneBy.mockResolvedValue(item);
      const res = await service.markRead(NOTI_ID, PARENT);
      expect(notifications.save).not.toHaveBeenCalled();
      expect(item.readAt).toBe(EARLIER);
      expect(res).toMatchObject({ isRead: true });
    });
  });

  describe('markAllRead', () => {
    it('UT-NOTI-12 chỉ cập nhật thông báo chưa đọc của actor; trả số dòng thay đổi', async () => {
      const qb = createNotificationQueryBuilder([], 0, 4);
      notifications.createQueryBuilder.mockReturnValue(qb);
      await expect(service.markAllRead(PARENT)).resolves.toEqual({ updated: 4 });
      expect(qb.update).toHaveBeenCalledWith(Notification);
      const [condition, params] = qb.where.mock.calls[0];
      expect(condition).toMatch(/recipient_user_id/);
      expect(condition).toMatch(/read_at" IS NULL/);
      expect(params).toEqual({ recipientUserId: PARENT.id });
    });

    it('UT-NOTI-13 driver không trả affected → 0', async () => {
      const qb = createNotificationQueryBuilder();
      qb.execute.mockResolvedValue({});
      notifications.createQueryBuilder.mockReturnValue(qb);
      await expect(service.markAllRead(PARENT)).resolves.toEqual({ updated: 0 });
    });
  });

  describe('createHealthUpdate', () => {
    it('UT-NOTI-14 không có người nhận → không insert', async () => {
      await service.createHealthUpdate([], CHILD_ID);
      expect(notifications.insert).not.toHaveBeenCalled();
    });

    it('UT-NOTI-15 một thông báo HEALTH cho mỗi người nhận; người gửi là hệ thống; trỏ tới trẻ', async () => {
      await service.createHealthUpdate([PARENT.id, OTHER.id], CHILD_ID);
      expect(notifications.insert).toHaveBeenCalledTimes(1);
      const rows = notifications.insert.mock.calls[0][0] as Partial<Notification>[];
      expect(rows.map((row) => row.recipientUserId)).toEqual([PARENT.id, OTHER.id]);
      for (const row of rows) {
        expect(row).toMatchObject({ senderUserId: null, type: 'HEALTH', relatedType: 'child', relatedId: CHILD_ID });
        expect(row.title).toBeTruthy();
        expect(row.content).toBeTruthy();
      }
    });
  });

  describe('createForUsers', () => {
    const input = { type: 'LEAVE', title: 'Đơn xin nghỉ', content: 'Nghỉ 2 ngày', relatedType: 'leave', relatedId: 'l1' };

    it('UT-NOTI-16 không có người nhận → không insert', async () => {
      await service.createForUsers([], input);
      expect(notifications.insert).not.toHaveBeenCalled();
    });

    it('UT-NOTI-17 người nhận lặp lại chỉ được ghi một lần, giữ thứ tự xuất hiện đầu tiên', async () => {
      await service.createForUsers([PARENT.id, OTHER.id, PARENT.id], input);
      const rows = notifications.insert.mock.calls[0][0] as Partial<Notification>[];
      expect(rows.map((row) => row.recipientUserId)).toEqual([PARENT.id, OTHER.id]);
    });

    it('UT-NOTI-18 chép đủ type, title, content, relatedType, relatedId; mặc định người gửi là hệ thống (null)', async () => {
      await service.createForUsers([PARENT.id], input);
      const [row] = notifications.insert.mock.calls[0][0] as Partial<Notification>[];
      expect(row).toEqual({ recipientUserId: PARENT.id, senderUserId: null, ...input });
    });

    it('UT-NOTI-19 có senderUserId thì lưu người gửi', async () => {
      await service.createForUsers([PARENT.id], { ...input, senderUserId: OTHER.id });
      const [row] = notifications.insert.mock.calls[0][0] as Partial<Notification>[];
      expect(row.senderUserId).toBe(OTHER.id);
    });

    it('UT-NOTI-20 truyền EntityManager thì ghi trong transaction đó, không dùng manager mặc định', async () => {
      const txRepo = Object.assign(createRepositoryMock(), { insert: jest.fn().mockResolvedValue(undefined) });
      const manager = { getRepository: jest.fn(() => txRepo) };
      await service.createForUsers([PARENT.id], input, manager as never);
      expect(manager.getRepository).toHaveBeenCalledWith(Notification);
      expect(txRepo.insert).toHaveBeenCalledTimes(1);
      expect(notifications.insert).not.toHaveBeenCalled();
    });
  });
});
