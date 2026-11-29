import { Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { createDataSourceMock, createRepositoryMock, RepositoryMock } from '../../helpers/mocks';
import { ChildParent } from '../../../src/children/child-parent.entity';
import { Child } from '../../../src/children/child.entity';
import { ClassTeacher } from '../../../src/classes/class-teacher.entity';
import {
  AttendanceRecordedEvent,
  DomainEventPublisher,
  LeaveRequestCreatedEvent,
  LeaveRequestDecidedEvent,
} from '../../../src/common/domain-events/domain-event.publisher';
import { DomainNotificationListener } from '../../../src/notifications/domain-notification.listener';
import { NotificationsService } from '../../../src/notifications/notifications.service';

// Giai đoạn 6, bước 4 — nối sự kiện điểm danh (UC-06) và đơn nghỉ (UC-08) sang thông báo trong ứng dụng.
// Dùng DomainEventPublisher thật để kiểm tra cả việc đăng ký / hủy đăng ký; repository và NotificationsService là đồ giả.
// Danh sách test và tiến độ: backend/test/README.md.

const CLASS_ID = 'c0000000-0000-4000-8000-000000000001';
const CHILD_ID = 'k0000000-0000-4000-8000-000000000001';
const LEAVE_ID = 'l0000000-0000-4000-8000-000000000001';
const ATTENDANCE_ID = 'a0000000-0000-4000-8000-000000000001';
const PARENT_A = 'p0000000-0000-4000-8000-000000000001';
const PARENT_B = 'p0000000-0000-4000-8000-000000000002';
const TEACHER_A = 't0000000-0000-4000-8000-000000000001';
const TEACHER_B = 't0000000-0000-4000-8000-000000000002';

const leaveCreated = (overrides: Partial<LeaveRequestCreatedEvent> = {}): LeaveRequestCreatedEvent => ({
  leaveRequestId: LEAVE_ID,
  childId: CHILD_ID,
  classId: CLASS_ID,
  parentUserId: PARENT_A,
  fromDate: '2026-12-01',
  toDate: '2026-12-03',
  ...overrides,
});

const leaveDecided = (overrides: Partial<LeaveRequestDecidedEvent> = {}): LeaveRequestDecidedEvent => ({
  ...leaveCreated(),
  decision: 'APPROVED',
  decidedByUserId: TEACHER_A,
  reason: null,
  ...overrides,
});

const attendance = (overrides: Partial<AttendanceRecordedEvent> = {}): AttendanceRecordedEvent => ({
  attendanceId: ATTENDANCE_ID,
  childId: CHILD_ID,
  classId: CLASS_ID,
  date: '2026-11-29',
  action: 'CHECK_IN',
  status: 'PRESENT',
  actorUserId: TEACHER_A,
  ...overrides,
});

describe('GĐ6 · DomainNotificationListener', () => {
  let events: DomainEventPublisher;
  let teachers: RepositoryMock;
  let children: RepositoryMock;
  let links: RepositoryMock;
  let notifications: { createForUsers: jest.Mock };
  let listener: DomainNotificationListener;

  /** Nội dung thông báo của lần gọi createForUsers thứ `index`. */
  const sent = (index = 0) => ({
    recipients: notifications.createForUsers.mock.calls[index][0] as string[],
    input: notifications.createForUsers.mock.calls[index][1] as Record<string, unknown>,
  });

  beforeEach(() => {
    events = new DomainEventPublisher();
    teachers = createRepositoryMock();
    children = createRepositoryMock();
    links = createRepositoryMock();
    children.findOneBy.mockResolvedValue({ id: CHILD_ID, name: 'Minh An' } as Child);
    notifications = { createForUsers: jest.fn().mockResolvedValue(undefined) };
    const dataSource = createDataSourceMock(
      new Map<unknown, RepositoryMock>([
        [ClassTeacher, teachers],
        [Child, children],
        [ChildParent, links],
      ]),
    );
    listener = new DomainNotificationListener(events, dataSource as unknown as DataSource, notifications as unknown as NotificationsService);
    listener.onModuleInit();
  });
  afterEach(() => listener.onModuleDestroy());

  describe('leave-request.created → giáo viên của lớp', () => {
    it('UT-DNOTI-01 gửi cho mọi giáo viên được phân công lớp của trẻ, loại LEAVE, trỏ tới đơn', async () => {
      teachers.find.mockResolvedValue([{ teacherUserId: TEACHER_A }, { teacherUserId: TEACHER_B }]);
      events.publish('leave-request.created', leaveCreated());
      await events.waitForIdle();
      expect(teachers.find).toHaveBeenCalledWith(expect.objectContaining({ where: { classId: CLASS_ID } }));
      const { recipients, input } = sent();
      expect(recipients).toEqual([TEACHER_A, TEACHER_B]);
      expect(input).toMatchObject({ type: 'LEAVE', relatedType: 'leave', relatedId: LEAVE_ID });
    });

    it('UT-DNOTI-02 tiêu đề có tên trẻ; nội dung có khoảng ngày nghỉ', async () => {
      teachers.find.mockResolvedValue([{ teacherUserId: TEACHER_A }]);
      events.publish('leave-request.created', leaveCreated());
      await events.waitForIdle();
      const { input } = sent();
      expect(input.title).toContain('Minh An');
      expect(input.content).toContain('2026-12-01');
      expect(input.content).toContain('2026-12-03');
    });

    it('UT-DNOTI-03 không tìm thấy trẻ → tiêu đề dùng "trẻ" thay tên, vẫn gửi', async () => {
      teachers.find.mockResolvedValue([{ teacherUserId: TEACHER_A }]);
      children.findOneBy.mockResolvedValue(null);
      events.publish('leave-request.created', leaveCreated());
      await events.waitForIdle();
      expect(sent().input.title).toContain('trẻ');
      expect(sent().input.title).not.toContain('undefined');
    });

    it('UT-DNOTI-04 lớp chưa có giáo viên → gọi với danh sách rỗng (service tự bỏ qua)', async () => {
      events.publish('leave-request.created', leaveCreated());
      await events.waitForIdle();
      expect(sent().recipients).toEqual([]);
    });

    it('UT-DNOTI-05 không gửi cho phụ huynh tạo đơn', async () => {
      teachers.find.mockResolvedValue([{ teacherUserId: TEACHER_A }]);
      events.publish('leave-request.created', leaveCreated());
      await events.waitForIdle();
      expect(sent().recipients).not.toContain(PARENT_A);
    });
  });

  describe('leave-request.decided → phụ huynh tạo đơn', () => {
    it('UT-DNOTI-06 duyệt: chỉ gửi phụ huynh tạo đơn; tiêu đề "đã được duyệt"; nội dung có khoảng ngày', async () => {
      events.publish('leave-request.decided', leaveDecided());
      await events.waitForIdle();
      const { recipients, input } = sent();
      expect(recipients).toEqual([PARENT_A]);
      expect(input).toMatchObject({ type: 'LEAVE', relatedType: 'leave', relatedId: LEAVE_ID });
      expect(input.title).toContain('Minh An');
      expect(input.title).toContain('đã được duyệt');
      expect(input.content).toContain('2026-12-01');
    });

    it('UT-DNOTI-07 từ chối: tiêu đề "bị từ chối"; nội dung có lý do', async () => {
      events.publish('leave-request.decided', leaveDecided({ decision: 'REJECTED', reason: 'Trùng lịch kiểm tra sức khỏe' }));
      await events.waitForIdle();
      const { input } = sent();
      expect(input.title).toContain('bị từ chối');
      expect(input.content).toContain('Trùng lịch kiểm tra sức khỏe');
    });

    it('UT-DNOTI-08 từ chối không có lý do → nội dung ghi rõ "Không có lý do", không có "null"', async () => {
      events.publish('leave-request.decided', leaveDecided({ decision: 'REJECTED', reason: null }));
      await events.waitForIdle();
      expect(sent().input.content).toContain('Không có lý do');
      expect(sent().input.content).not.toContain('null');
    });

    it('UT-DNOTI-09 không tra cứu giáo viên của lớp', async () => {
      events.publish('leave-request.decided', leaveDecided());
      await events.waitForIdle();
      expect(teachers.find).not.toHaveBeenCalled();
    });
  });

  describe('attendance.recorded → phụ huynh của trẻ', () => {
    it('UT-DNOTI-10 gửi mọi phụ huynh liên kết, mỗi người một lần; loại ATTENDANCE', async () => {
      links.find.mockResolvedValue([{ parentUserId: PARENT_A }, { parentUserId: PARENT_B }, { parentUserId: PARENT_A }]);
      events.publish('attendance.recorded', attendance());
      await events.waitForIdle();
      expect(links.find).toHaveBeenCalledWith(expect.objectContaining({ where: { childId: CHILD_ID } }));
      const { recipients, input } = sent();
      expect(recipients).toEqual([PARENT_A, PARENT_B]);
      expect(input).toMatchObject({ type: 'ATTENDANCE', relatedType: 'attendance', relatedId: CHILD_ID });
    });

    it.each([
      ['CHECK_IN', 'đã đến lớp'],
      ['CHECK_OUT', 'đã ra về'],
      ['MARK_ABSENT', 'được cập nhật điểm danh'],
      ['UPDATE', 'được cập nhật điểm danh'],
    ] as const)('UT-DNOTI-11 action %s → tiêu đề "%s"', async (action, verb) => {
      links.find.mockResolvedValue([{ parentUserId: PARENT_A }]);
      events.publish('attendance.recorded', attendance({ action }));
      await events.waitForIdle();
      expect(sent().input.title).toContain(verb);
    });

    it('UT-DNOTI-12 nội dung có ngày và trạng thái điểm danh', async () => {
      links.find.mockResolvedValue([{ parentUserId: PARENT_A }]);
      events.publish('attendance.recorded', attendance({ status: 'LATE' }));
      await events.waitForIdle();
      expect(sent().input.content).toContain('2026-11-29');
      expect(sent().input.content).toContain('LATE');
    });

    it('UT-DNOTI-13 trẻ chưa liên kết phụ huynh → gọi với danh sách rỗng', async () => {
      events.publish('attendance.recorded', attendance());
      await events.waitForIdle();
      expect(sent().recipients).toEqual([]);
    });

    it('UT-DNOTI-14 thông báo do hệ thống gửi: không truyền senderUserId của giáo viên', async () => {
      links.find.mockResolvedValue([{ parentUserId: PARENT_A }]);
      events.publish('attendance.recorded', attendance());
      await events.waitForIdle();
      expect(sent().input.senderUserId ?? null).toBeNull();
    });
  });

  describe('vòng đời và lỗi', () => {
    it('UT-DNOTI-15 sự kiện sức khỏe không do listener này xử lý', async () => {
      events.publish('health-record.changed', { childId: CHILD_ID, resourceType: 'allergy', resourceId: 'r1' });
      await events.waitForIdle();
      expect(notifications.createForUsers).not.toHaveBeenCalled();
    });

    it('UT-DNOTI-16 onModuleDestroy hủy cả ba đăng ký', async () => {
      listener.onModuleDestroy();
      events.publish('leave-request.created', leaveCreated());
      events.publish('leave-request.decided', leaveDecided());
      events.publish('attendance.recorded', attendance());
      await events.waitForIdle();
      expect(notifications.createForUsers).not.toHaveBeenCalled();
    });

    it('UT-DNOTI-17 lỗi khi ghi thông báo chỉ được ghi log (không kèm id trẻ), không lan ra nơi phát sự kiện', async () => {
      const log = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      links.find.mockResolvedValue([{ parentUserId: PARENT_A }]);
      notifications.createForUsers.mockRejectedValue(new Error('db down'));
      expect(() => events.publish('attendance.recorded', attendance())).not.toThrow();
      await events.waitForIdle();
      expect(log).toHaveBeenCalledWith(expect.stringContaining('attendance.recorded'));
      expect(log).not.toHaveBeenCalledWith(expect.stringContaining(CHILD_ID));
      log.mockRestore();
    });

    it('UT-DNOTI-18 lỗi khi tra cứu database cũng không lan ra', async () => {
      const log = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      teachers.find.mockRejectedValue(new Error('timeout'));
      events.publish('leave-request.created', leaveCreated());
      await expect(events.waitForIdle()).resolves.toBeUndefined();
      expect(notifications.createForUsers).not.toHaveBeenCalled();
      expect(log).toHaveBeenCalledTimes(1);
      log.mockRestore();
    });
  });
});
