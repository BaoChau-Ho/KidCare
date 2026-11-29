// Giai đoạn 6 — thông báo (UC-13, UC-14) và báo cáo (UC-15) ở frontend:
//   1. quy tắc nghiệp vụ và phân quyền của mock server (dữ liệu mẫu trong mockDb.js);
//   2. service gọi đúng API backend thật (method, đường dẫn, body), không bao giờ gửi người nhận từ client.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mockRequest } from './mockServer.js'
import { loadDb, resetMockDb, saveDb } from './mockDb.js'
import { saveSession } from './auth.js'
import { addDays, todayStr } from './dates.js'

globalThis.__MOCK_DELAY__ = 0
const as = (email, role) => saveSession({ user: { email, role }, token: 't' })
const call = async (method, path, o = {}) => {
  try { return { ok: true, data: await mockRequest(method, path, { query: {}, ...o }) } }
  catch (e) { return { ok: false, status: e.status, code: e.code, msg: e.message } }
}
const manager = () => as('manager@demo.com', 'manager')
const teacher = () => as('teacher@demo.com', 'teacher') // cô Hà: chỉ lớp Mầm 1
const teacherChau = () => as('chau.teacher@demo.com', 'teacher') // cô Châu: Mầm 1 và Chồi 1
const parent = () => as('parent@demo.com', 'parent') // con: Minh An (Mầm 1), Bảo Châu (Chồi 1)
const parent2 = () => as('parent2@demo.com', 'parent') // con: Gia Huy (Mầm 1), Khánh Linh (Chồi 1)
const medical = () => as('medical@demo.com', 'medical')
const admin = () => as('admin@demo.com', 'admin')

let mam1, choi1, an, huy, linh
const userId = (email) => loadDb().users.find((u) => u.email === email).id

beforeEach(() => {
  resetMockDb(); sessionStorage.clear()
  const db = loadDb()
  mam1 = db.classes.find((c) => c.name === 'Lớp Mầm 1')
  choi1 = db.classes.find((c) => c.name === 'Lớp Chồi 1')
  an = db.children.find((c) => c.name === 'Nguyễn Minh An')
  huy = db.children.find((c) => c.name === 'Đỗ Gia Huy')
  linh = db.children.find((c) => c.name === 'Đỗ Khánh Linh')
})

/* ===================================================== UC-14 xem thông báo */
describe('GĐ6 · UC-14 hộp thư (mock)', () => {
  const unread = async () => (await call('GET', '/notifications/unread-count')).data.unreadCount

  it('FE-N6-01 chỉ thấy thông báo của mình, mới nhất trước, có isRead', async () => {
    parent()
    const { items, pageInfo } = (await call('GET', '/notifications')).data
    expect(pageInfo.totalItems).toBe(2)
    expect(items.map((n) => n.type)).toEqual(['ATTENDANCE', 'ACTIVITY'])
    expect(items.map((n) => n.isRead)).toEqual([false, true])
    const me = userId('parent@demo.com')
    expect(loadDb().notifications.filter((n) => n.recipientUserId === me)).toHaveLength(2)
  })

  it('FE-N6-02 lọc chưa đọc', async () => {
    parent()
    const { items } = (await call('GET', '/notifications', { query: { unread: 'true' } })).data
    expect(items.map((n) => n.type)).toEqual(['ATTENDANCE'])
  })

  it('FE-N6-03 phân trang: limit=1 → 2 trang, trang 2 là thông báo cũ hơn', async () => {
    parent()
    const p1 = (await call('GET', '/notifications', { query: { limit: 1 } })).data
    const p2 = (await call('GET', '/notifications', { query: { limit: 1, page: 2 } })).data
    expect(p1.pageInfo).toEqual({ page: 1, limit: 1, totalItems: 2, totalPages: 2 })
    expect([p1.items[0].type, p2.items[0].type]).toEqual(['ATTENDANCE', 'ACTIVITY'])
  })

  it('FE-N6-04 số chưa đọc khớp danh sách; đọc tất cả chỉ đổi của mình; lần hai trả 0', async () => {
    parent()
    expect(await unread()).toBe(1)
    expect((await call('POST', '/notifications/read-all', { body: {} })).data).toEqual({ updated: 1 })
    expect(await unread()).toBe(0)
    expect((await call('POST', '/notifications/read-all', { body: {} })).data).toEqual({ updated: 0 })
    parent2()
    expect(await unread()).toBe(1)
  })

  it('FE-N6-05 đánh dấu đọc lặp lại giữ nguyên thời điểm đọc; id lạ hoặc của người khác → 404', async () => {
    parent()
    const [first] = (await call('GET', '/notifications', { query: { unread: 'true' } })).data.items
    const a = (await call('PATCH', `/notifications/${first.id}/read`, { body: {} })).data
    const b = (await call('PATCH', `/notifications/${first.id}/read`, { body: {} })).data
    expect(a.isRead).toBe(true)
    expect(b.readAt).toBe(a.readAt)
    expect((await call('PATCH', `/notifications/${crypto.randomUUID()}/read`, { body: {} })).status).toBe(404)
    parent2()
    expect((await call('PATCH', `/notifications/${first.id}/read`, { body: {} })).status).toBe(404)
  })

  it('FE-N6-06 giáo viên chỉ thấy thông báo gửi cho mình', async () => {
    teacher()
    const { items } = (await call('GET', '/notifications')).data
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ type: 'LEAVE' })
  })
})

/* ===================================================== UC-13 gửi thông báo */
describe('GĐ6 · UC-13 gửi thông báo (mock)', () => {
  const send = (body) => call('POST', '/notifications/broadcast', { body: { title: 'Họp phụ huynh', content: 'Thứ Bảy 8h.', ...body } })
  const countFor = (email) => loadDb().notifications.filter((n) => n.recipientUserId === userId(email)).length

  it('FE-B6-01 cả lớp: mỗi phụ huynh một thông báo ANNOUNCEMENT; lưu người gửi; cắt khoảng trắng', async () => {
    teacher()
    const r = await send({ classId: mam1.id, title: '  Họp phụ huynh  ' })
    expect(r.data).toEqual({ recipientCount: 2, notificationCount: 2 })
    const sent = loadDb().notifications.filter((n) => n.type === 'ANNOUNCEMENT')
    expect(sent).toHaveLength(2)
    expect(sent.every((n) => n.title === 'Họp phụ huynh' && n.senderUserId === userId('teacher@demo.com'))).toBe(true)
    parent()
    expect((await call('GET', '/notifications')).data.items[0]).toMatchObject({ type: 'ANNOUNCEMENT', isRead: false })
  })

  it('FE-B6-02 nhóm trẻ: chỉ phụ huynh của trẻ được chọn nhận', async () => {
    teacher()
    const before = countFor('parent2@demo.com')
    expect((await send({ classId: mam1.id, childIds: [an.id] })).data.recipientCount).toBe(1)
    expect(countFor('parent2@demo.com')).toBe(before)
  })

  it('FE-B6-03 có trẻ lớp khác trong nhóm → 403, không gửi cho ai', async () => {
    teacher()
    const before = loadDb().notifications.length
    expect((await send({ classId: mam1.id, childIds: [an.id, linh.id] })).status).toBe(403)
    expect(loadDb().notifications.length).toBe(before)
  })

  it('FE-B6-04 phụ huynh có hai con cùng lớp chỉ nhận một thông báo', async () => {
    const db = loadDb()
    db.childParents.push({ childId: huy.id, parentUserId: userId('parent@demo.com'), relationship: 'GUARDIAN' })
    saveDb(db)
    teacher()
    const before = countFor('parent@demo.com')
    expect((await send({ classId: mam1.id })).data.recipientCount).toBe(2)
    expect(countFor('parent@demo.com')).toBe(before + 1)
  })

  it('FE-B6-05 lớp không có phụ huynh nào → 409 NO_RECIPIENTS', async () => {
    const db = loadDb()
    const kids = new Set(db.children.filter((c) => c.classId === mam1.id).map((c) => c.id))
    db.childParents = db.childParents.filter((l) => !kids.has(l.childId))
    saveDb(db)
    teacher()
    expect(await send({ classId: mam1.id })).toMatchObject({ status: 409, code: 'NO_RECIPIENTS' })
  })

  it('FE-B6-06 giáo viên dạy hai lớp gửi được cho lớp thứ hai', async () => {
    teacherChau()
    expect((await send({ classId: choi1.id })).data.recipientCount).toBe(2)
  })

  it.each([
    ['tiêu đề rỗng', { title: '' }],
    ['tiêu đề toàn dấu cách', { title: '   ' }],
    ['tiêu đề quá 200 ký tự', { title: 'a'.repeat(201) }],
    ['nội dung rỗng', { content: '' }],
    ['nội dung quá 5000 ký tự', { content: 'a'.repeat(5001) }],
  ])('FE-B6-07 %s → 400', async (_label, patch) => {
    teacher()
    expect((await send({ classId: mam1.id, ...patch })).status).toBe(400)
  })

  it('FE-B6-08 lớp không phụ trách → 403; lớp không tồn tại → 404', async () => {
    teacher()
    expect((await send({ classId: choi1.id })).status).toBe(403)
    expect((await send({ classId: crypto.randomUUID() })).status).toBe(404)
  })

  it.each([['quản lý', manager], ['phụ huynh', parent], ['y tế', medical], ['quản trị', admin]])('FE-B6-09 %s không gửi được → 403', async (_label, login) => {
    login()
    expect((await send({ classId: mam1.id })).status).toBe(403)
  })
})

/* ===================================================== UC-15 báo cáo */
describe('GĐ6 · UC-15 báo cáo (mock)', () => {
  const PATHS = ['/reports/attendance', '/reports/classes', '/reports/health']
  const to = todayStr()
  const from = addDays(to, -29)

  it('FE-R6-01 điểm danh: tổng theo lớp và theo ngày khớp tổng chung; tỷ lệ = (có mặt + muộn) / tổng', async () => {
    manager()
    const r = (await call('GET', '/reports/attendance', { query: { from, to } })).data
    const s = r.summary
    expect(s.total).toBe(s.present + s.late + s.absent)
    expect(r.byClass.reduce((n, c) => n + c.total, 0)).toBe(s.total)
    expect(r.byDay.reduce((n, d) => n + d.total, 0)).toBe(s.total)
    expect(s.attendanceRate).toBeCloseTo((s.present + s.late) / s.total, 3)
  })

  it('FE-R6-02 điểm danh lọc theo lớp chỉ trả lớp đó và chỉ đếm bản ghi của trẻ lớp đó', async () => {
    manager()
    const r = (await call('GET', '/reports/attendance', { query: { from, to, classId: mam1.id } })).data
    expect(r.byClass.map((c) => c.classId)).toEqual([mam1.id])
    const kids = new Set(loadDb().children.filter((c) => c.classId === mam1.id).map((c) => c.id))
    const expected = loadDb().attendance.filter((a) => kids.has(a.childId) && a.date >= from && a.date <= to).length
    expect(r.summary.total).toBe(expected)
  })

  it('FE-R6-03 theo lớp: bỏ lớp đã đóng; sĩ số chỉ tính trẻ đang học', async () => {
    manager()
    const { items } = (await call('GET', '/reports/classes', { query: { from, to } })).data
    expect(items.map((c) => c.className).sort()).toEqual(['Lớp Chồi 1', 'Lớp Mầm 1'])
    expect(items.find((c) => c.classId === mam1.id).childCount).toBe(2)
  })

  it('FE-R6-04 sức khỏe: số trẻ dị ứng / bệnh nền khớp dữ liệu nguồn, lọc theo lớp được', async () => {
    manager()
    const all = (await call('GET', '/reports/health', { query: { from, to } })).data
    expect(all).toMatchObject({ childCount: 4, childrenWithAllergy: 2, childrenWithCondition: 1 })
    const one = (await call('GET', '/reports/health', { query: { from, to, classId: mam1.id } })).data
    expect(one).toMatchObject({ childCount: 2, childrenWithAllergy: 1, childrenWithCondition: 1 })
  })

  it('FE-R6-05 sức khỏe chỉ có số tổng hợp: không có tên trẻ, tên dị ứng, bệnh nền, ghi chú', async () => {
    manager()
    const text = JSON.stringify((await call('GET', '/reports/health', { query: { from, to } })).data)
    for (const secret of ['Minh An', 'Gia Huy', 'Khánh Linh', 'Đậu phộng', 'Hải sản', 'Hen suyễn', an.id, huy.id]) expect(text).not.toContain(secret)
  })

  it.each(PATHS)('FE-R6-06 %s: ngày đảo ngược, sai định dạng, quá 366 ngày → 400', async (path) => {
    manager()
    expect((await call('GET', path, { query: { from: to, to: from } })).status).toBe(400)
    expect((await call('GET', path, { query: { from: '01/11/2026', to } })).status).toBe(400)
    expect((await call('GET', path, { query: { from: addDays(to, -400), to } })).status).toBe(400)
  })

  it.each(['/reports/attendance', '/reports/health'])('FE-R6-07 %s: lớp không tồn tại → 404', async (path) => {
    manager()
    expect((await call('GET', path, { query: { from, to, classId: crypto.randomUUID() } })).status).toBe(404)
  })

  it.each(PATHS.flatMap((path) => [['giáo viên', teacher], ['phụ huynh', parent], ['y tế', medical], ['quản trị', admin]].map(([label, login]) => [path, label, login])))(
    'FE-R6-08 %s: %s → 403',
    async (path, _label, login) => {
      login()
      expect((await call('GET', path, { query: { from, to } })).status).toBe(403)
    },
  )
})

/* ===================================================== service gọi backend thật */
describe('GĐ6 · service thông báo và báo cáo với backend thật', () => {
  let fetchMock

  beforeEach(() => {
    vi.stubEnv('VITE_USE_MOCK', 'false'); vi.stubEnv('VITE_API_URL', 'http://api.test')
    fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({}) }))
    vi.stubGlobal('fetch', fetchMock)
    vi.resetModules()
  })
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.resetModules() })

  const lastCall = () => {
    const [url, init] = fetchMock.mock.calls.at(-1)
    return { url, method: init.method, body: init.body ? JSON.parse(init.body) : undefined, auth: init.headers.Authorization }
  }
  const login = async () => {
    const { saveSession: save } = await import('./auth.js')
    save({ user: { email: 'x@demo.com', role: 'parent' }, token: 'jwt-token', accessToken: 'jwt-token' })
  }

  it('FE-S6-01 inbox: đúng method, đường dẫn, query; gửi Bearer; không kèm người nhận', async () => {
    await login()
    const n = await import('./notifications.js')
    await n.listNotifications({ unread: true, page: 2, limit: 10 })
    expect(lastCall()).toMatchObject({ url: 'http://api.test/notifications?unread=true&page=2&limit=10', method: 'GET', auth: 'Bearer jwt-token' })
    await n.getUnreadCount()
    expect(lastCall()).toMatchObject({ url: 'http://api.test/notifications/unread-count', method: 'GET' })
    const id = crypto.randomUUID()
    await n.markRead(id)
    expect(lastCall()).toMatchObject({ url: `http://api.test/notifications/${id}/read`, method: 'PATCH', body: {} })
    await n.markAllRead()
    expect(lastCall()).toMatchObject({ url: 'http://api.test/notifications/read-all', method: 'POST', body: {} })
    for (const [, init] of fetchMock.mock.calls) expect(init.body ?? '').not.toMatch(/recipient/i)
  })

  it('FE-S6-02 broadcast gửi nguyên body (lớp, tiêu đề, nội dung), không tự thêm người nhận', async () => {
    await login()
    const { broadcast } = await import('./notifications.js')
    const body = { classId: crypto.randomUUID(), title: 'Họp', content: 'Thứ Bảy' }
    await broadcast(body)
    expect(lastCall()).toMatchObject({ url: 'http://api.test/notifications/broadcast', method: 'POST', body })
  })

  it('FE-S6-03 báo cáo: đúng đường dẫn; bỏ tham số rỗng khỏi query', async () => {
    await login()
    const r = await import('./reports.js')
    await r.attendanceReport({ classId: '', from: '2026-11-01', to: '2026-11-29' })
    expect(lastCall()).toMatchObject({ url: 'http://api.test/reports/attendance?from=2026-11-01&to=2026-11-29', method: 'GET' })
    await r.classReport({ from: '2026-11-01', to: '2026-11-29' })
    expect(lastCall().url).toBe('http://api.test/reports/classes?from=2026-11-01&to=2026-11-29')
    const classId = crypto.randomUUID()
    await r.healthReport({ classId, from: '2026-11-01', to: '2026-11-29' })
    expect(lastCall().url).toBe(`http://api.test/reports/health?classId=${classId}&from=2026-11-01&to=2026-11-29`)
  })

  it('FE-S6-04 lỗi backend (403 FORBIDDEN, 404 NOTIFICATION_NOT_FOUND) giữ nguyên code và message', async () => {
    await login()
    const n = await import('./notifications.js')
    fetchMock.mockResolvedValueOnce({ ok: false, status: 404, json: async () => ({ code: 'NOTIFICATION_NOT_FOUND', message: 'Không tìm thấy thông báo.' }) })
    await expect(n.markRead(crypto.randomUUID())).rejects.toMatchObject({ status: 404, code: 'NOTIFICATION_NOT_FOUND', message: 'Không tìm thấy thông báo.' })
    fetchMock.mockResolvedValueOnce({ ok: false, status: 403, json: async () => ({ code: 'FORBIDDEN', message: 'Bạn không phụ trách lớp này.' }) })
    await expect(n.broadcast({ classId: crypto.randomUUID(), title: 'a', content: 'b' })).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' })
  })
})
