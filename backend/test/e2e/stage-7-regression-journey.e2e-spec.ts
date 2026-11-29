import { addDays, todayInSchool } from '../../src/common/school-time';
import { DomainEventPublisher } from '../../src/common/domain-events/domain-event.publisher';
import { bearer, E2eApp, PASSWORD, TestUser, today } from './helpers/app';

// Giai đoạn 7 — kiểm thử hồi quy xuyên suốt các giai đoạn đã có code (1, 2, 3, 6), đi đúng đường người dùng thật:
// đăng ký → duyệt → đăng nhập bằng mật khẩu thật → quản lý dựng lớp → điểm danh → thông báo → đơn nghỉ → audit.
// Không tạo dữ liệu bằng SQL: mọi bước đi qua API với token JWT thật (khung A).
// Các bước nối tiếp nhau và dùng chung dữ liệu, nên một bước hỏng thì các bước sau cũng hỏng: đọc lỗi đầu tiên.
// Danh sách test: backend/test/README.md.

type Token = { token: string };

describe('GĐ7 · Hồi quy luồng chính từ đầu đến cuối (e2e)', () => {
  let e2e: E2eApp;
  let events: DomainEventPublisher;
  let admin: TestUser;
  let manager: TestUser;
  let otherParent: TestUser;

  // Dữ liệu tạo ra trong luồng, dùng cho các bước sau
  const parentEmail = 'phu.huynh.moi@kidcare.test';
  const teacherEmail = 'giao.vien.moi@kidcare.test';
  const parentNationalId = '079123456789';
  let parent: Token & { id: string };
  let teacher: Token & { id: string };
  let classId: string;
  let childId: string;
  let leaveId: string;

  beforeAll(async () => {
    e2e = await E2eApp.start('journey');
    events = e2e.app.get(DomainEventPublisher, { strict: false });
    admin = await e2e.createUser('ADMIN');
    manager = await e2e.createUser('MANAGER');
    otherParent = await e2e.createUser('PARENT');
  });
  afterAll(async () => {
    await events?.waitForIdle();
    await e2e.stop();
  });

  const api = () => e2e.api();
  const login = async (email: string, password: string) => (await api().post('/auth/login').send({ email, password }).expect(200)).body as Token;
  const inbox = async (who: Token) => {
    await events.waitForIdle(); // thông báo tự động được tạo sau khi request trả về
    return (await api().get('/notifications').set(bearer(who)).expect(200)).body.items as { id: string; type: string; title: string; content: string }[];
  };
  const unread = async (who: Token) => (await api().get('/notifications/unread-count').set(bearer(who)).expect(200)).body.unreadCount as number;

  it('E2E-JOURNEY-01 phụ huynh tự đăng ký → chưa đăng nhập được → admin duyệt → đăng nhập bằng mật khẩu đã đặt', async () => {
    const created = await api().post('/auth/register').send({
      fullName: 'Trần Thị Mai', email: parentEmail, phone: '0912 345 678', role: 'PARENT', nationalId: parentNationalId, password: PASSWORD,
    }).expect(201);
    await api().post('/auth/login').send({ email: parentEmail, password: PASSWORD }).expect(403);

    await api().patch(`/admin/registration-requests/${created.body.id}/approve`).set(bearer(admin)).expect(200);
    const session = await login(parentEmail, PASSWORD);
    const me = await api().get('/auth/me').set(bearer(session)).expect(200);
    expect(me.body).toMatchObject({ email: parentEmail, role: 'PARENT' });
    parent = { ...session, id: me.body.id };
  });

  it('E2E-JOURNEY-02 admin tạo tài khoản giáo viên → giáo viên đăng nhập bằng mật khẩu tạm', async () => {
    await api().post('/users').set(bearer(admin)).send({ fullName: 'Lê Văn Hùng', email: teacherEmail, temporaryPassword: 'Temp@12345', role: 'TEACHER' }).expect(201);
    const session = await login(teacherEmail, 'Temp@12345');
    const me = await api().get('/auth/me').set(bearer(session)).expect(200);
    teacher = { ...session, id: me.body.id };
  });

  it('E2E-JOURNEY-03 quản lý tạo lớp, phân công giáo viên, tạo hồ sơ trẻ, gắn phụ huynh → phụ huynh và giáo viên thấy trẻ', async () => {
    classId = (await api().post('/classes').set(bearer(manager)).send({ name: 'Lá 1', academicYear: '2026-2027' }).expect(201)).body.id;
    await api().post(`/classes/${classId}/teachers`).set(bearer(manager)).send({ teacherUserIds: [teacher.id] }).expect(200);
    childId = (await api().post('/children').set(bearer(manager)).send({ name: 'Bé Minh', dateOfBirth: '2021-06-15', gender: 'MALE', classId }).expect(201)).body.id;
    await api().post(`/children/${childId}/parents`).set(bearer(manager)).send({ parentUserId: parent.id, relationship: 'MOTHER' }).expect(201);

    const mine = await api().get('/children').set(bearer(parent)).expect(200);
    expect(mine.body.items).toEqual([expect.objectContaining({ id: childId, name: 'Bé Minh', className: 'Lá 1' })]);
    const roster = await api().get(`/classes/${classId}/attendance`).set(bearer(teacher)).expect(200);
    expect(JSON.stringify(roster.body)).toContain(childId);
  });

  it('E2E-JOURNEY-04 giáo viên check-in → phụ huynh nhận thông báo, đọc xong thì hết chưa đọc', async () => {
    await api().post('/attendance/check-in').set(bearer(teacher)).send({ childId }).expect(201);
    const items = await inbox(parent);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ type: 'ATTENDANCE' });
    expect(items[0].title).toContain('đã đến lớp');
    expect(await unread(parent)).toBe(1);

    await api().patch(`/notifications/${items[0].id}/read`).set(bearer(parent)).expect(200);
    expect(await unread(parent)).toBe(0);
  });

  it('E2E-JOURNEY-05 phụ huynh gửi đơn nghỉ → giáo viên nhận thông báo → duyệt → phụ huynh nhận thông báo đã duyệt', async () => {
    const from = addDays(todayInSchool(), 1);
    leaveId = (await api().post('/leave-requests').set(bearer(parent)).send({ childId, fromDate: from, toDate: addDays(from, 1), reason: 'Bé đi khám răng' }).expect(201)).body.id;

    const teacherInbox = await inbox(teacher);
    expect(teacherInbox).toEqual([expect.objectContaining({ type: 'LEAVE' })]);
    expect(teacherInbox[0].title).toContain('Bé Minh');

    await api().post(`/leave-requests/${leaveId}/approve`).set(bearer(teacher)).expect(200);
    const parentInbox = await inbox(parent);
    expect(parentInbox[0].title).toContain('đã được duyệt');
    expect(await unread(parent)).toBe(1);
  });

  it('E2E-JOURNEY-06 giáo viên check-out → phụ huynh xem trạng thái hôm nay có cả giờ đến và giờ về', async () => {
    await api().post('/attendance/check-out').set(bearer(teacher)).send({ childId }).expect(200);
    const todayStatus = await api().get(`/children/${childId}/attendance/today`).set(bearer(parent)).expect(200);
    expect(todayStatus.body.checkInTime).toEqual(expect.any(String));
    expect(todayStatus.body.checkOutTime).toEqual(expect.any(String));
    const titles = (await inbox(parent)).map((n) => n.title);
    expect(titles[0]).toContain('đã ra về');
  });

  it('E2E-JOURNEY-07 phụ huynh khác không thấy trẻ, điểm danh, đơn nghỉ hay thông báo của gia đình này', async () => {
    await api().get(`/children/${childId}`).set(bearer(otherParent)).expect(403);
    await api().get(`/children/${childId}/attendance/today`).set(bearer(otherParent)).expect(403);
    expect((await api().get('/children').set(bearer(otherParent)).expect(200)).body.items).toEqual([]);
    expect(await inbox(otherParent)).toEqual([]);
    const [first] = await inbox(parent);
    await api().patch(`/notifications/${first.id}/read`).set(bearer(otherParent)).expect(404);
  });

  it('E2E-JOURNEY-08 audit log có đủ các thao tác của luồng, không chứa mật khẩu, token, CCCD hay lý do nghỉ', async () => {
    const day = `from=${today()}&to=${today()}`;
    const forChild = await api().get(`/audit-logs?${day}&resourceId=${childId}`).set(bearer(admin)).expect(200);
    expect(forChild.body.items.length).toBeGreaterThanOrEqual(1);

    const all = await api().get(`/audit-logs?${day}&limit=100`).set(bearer(admin)).expect(200);
    const resources = new Set((all.body.items as { resourceId: string }[]).map((i) => i.resourceId));
    for (const id of [classId, childId, leaveId]) expect(resources).toContain(id);

    const text = JSON.stringify(all.body);
    for (const secret of [PASSWORD, 'Temp@12345', parent.token, teacher.token, parentNationalId, 'Bé đi khám răng']) {
      expect(text).not.toContain(secret);
    }
    expect(text).not.toMatch(/\$argon2/);
  });

  it('E2E-JOURNEY-09 admin khóa tài khoản phụ huynh → token đang dùng mất hiệu lực ngay, không đăng nhập lại được', async () => {
    await api().patch(`/users/${parent.id}/status`).set(bearer(admin)).send({ status: 'LOCKED' }).expect(200);
    await api().get('/notifications').set(bearer(parent)).expect(401);
    const relogin = await api().post('/auth/login').send({ email: parentEmail, password: PASSWORD });
    expect([401, 403]).toContain(relogin.status);
  });
});
