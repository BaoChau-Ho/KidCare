// Giai đoạn 7 — frontend khi chạy với backend thật sau nginx: cấu hình build, lớp gọi API (http.js), đăng nhập.
// Không dùng mock server: fetch được giả lập để kiểm tra đúng request gửi đi và cách xử lý phản hồi lỗi.
// Danh sách test và vấn đề: backend/test/README.md (mục Giai đoạn 7).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body })

let fetchMock
beforeEach(() => {
  sessionStorage.clear()
  fetchMock = vi.fn(async () => json(200, {}))
  vi.stubGlobal('fetch', fetchMock)
  vi.resetModules()
})
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.resetModules() })

const useBackend = (url = 'http://api.test') => { vi.stubEnv('VITE_USE_MOCK', 'false'); vi.stubEnv('VITE_API_URL', url) }
const lastCall = () => {
  const [url, init] = fetchMock.mock.calls.at(-1)
  return { url, init }
}
const signIn = async () => {
  const { saveSession } = await import('./auth.js')
  saveSession({ user: { email: 'x@demo.com', role: 'parent' }, token: 'jwt-token', accessToken: 'jwt-token' })
}

describe('GĐ7 · cấu hình build (config.js)', () => {
  it('FE-D7-01 không đặt biến nào → dùng mock và gọi http://localhost:3000 (mặc định cho máy dev)', async () => {
    // Đây là lý do image Docker frontend hiện chạy bằng dữ liệu giả: Dockerfile không đặt hai biến này (README vấn đề #29).
    vi.stubEnv('VITE_USE_MOCK', undefined); vi.stubEnv('VITE_API_URL', undefined)
    const config = await import('./config.js')
    expect(config.USE_MOCK).toBe(true)
    expect(config.API_URL).toBe('http://localhost:3000')
  })

  it('FE-D7-02 cấu hình cho nginx (VITE_USE_MOCK=false, VITE_API_URL=/api) → gọi đường dẫn tương đối /api/...', async () => {
    useBackend('/api')
    const { api } = await import('./http.js')
    await api('GET', '/notifications', { query: { page: 1, unread: '', classId: null } })
    expect(lastCall().url).toBe('/api/notifications?page=1')
  })
})

describe('GĐ7 · lớp gọi API với backend thật (http.js)', () => {
  beforeEach(() => useBackend())

  it('FE-D7-03 401 khi đang đăng nhập (token hết hạn) → xóa phiên, về /login, ném ApiError 401', async () => {
    const assign = vi.fn()
    vi.stubGlobal('window', { location: { assign } })
    await signIn()
    fetchMock.mockResolvedValueOnce(json(401, { code: 'UNAUTHORIZED', message: 'Token hết hạn' }))
    const { api } = await import('./http.js')
    await expect(api('GET', '/notifications')).rejects.toMatchObject({ status: 401, code: 'UNAUTHORIZED' })
    expect(sessionStorage.getItem('session')).toBeNull()
    expect(assign).toHaveBeenCalledWith('/login')
  })

  it('FE-D7-04 401 khi chưa đăng nhập → không chuyển trang, vẫn báo lỗi', async () => {
    const assign = vi.fn()
    vi.stubGlobal('window', { location: { assign } })
    fetchMock.mockResolvedValueOnce(json(401, { code: 'UNAUTHORIZED', message: 'Thiếu token' }))
    const { api } = await import('./http.js')
    await expect(api('GET', '/notifications')).rejects.toMatchObject({ status: 401 })
    expect(assign).not.toHaveBeenCalled()
  })

  it('FE-D7-05 mất mạng / backend tắt → ApiError status 0, code NETWORK, nêu địa chỉ backend', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const { api } = await import('./http.js')
    const error = await api('GET', '/health').catch((e) => e)
    expect(error).toMatchObject({ status: 0, code: 'NETWORK' })
    expect(error.message).toContain('http://api.test')
  })

  it('FE-D7-06 nginx trả 502 trang HTML (backend chưa lên) → thông báo chung, không hiện HTML', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 502, json: async () => { throw new SyntaxError('Unexpected token <') } })
    const { api } = await import('./http.js')
    const error = await api('GET', '/children').catch((e) => e)
    expect(error).toMatchObject({ status: 502, code: 'ERROR' })
    expect(error.message).not.toMatch(/<html|nginx/i)
    expect(error.message.length).toBeGreaterThan(0)
  })

  it('FE-D7-07 204 No Content → trả null', async () => {
    fetchMock.mockResolvedValueOnce({ ok: true, status: 204, json: async () => { throw new Error('no body') } })
    const { api } = await import('./http.js')
    await expect(api('PATCH', '/notifications/x/read')).resolves.toBeNull()
  })

  it('FE-D7-08 lỗi kiểm tra dữ liệu của Nest (message là mảng) → nối bằng "; ", giữ field để hiện dưới ô nhập', async () => {
    fetchMock.mockResolvedValueOnce(json(400, { code: 'VALIDATION_ERROR', message: ['title không được trống', 'content quá dài'], field: 'title' }))
    const { api } = await import('./http.js')
    await expect(api('POST', '/notifications/broadcast', { body: {} })).rejects.toMatchObject({
      status: 400, code: 'VALIDATION_ERROR', message: 'title không được trống; content quá dài', field: 'title',
    })
  })

  it('FE-D7-09 không gửi cookie; JSON có Content-Type; FormData để trình duyệt tự đặt boundary', async () => {
    await signIn()
    const { api } = await import('./http.js')
    await api('POST', '/leave-requests', { body: { a: 1 } })
    let { init } = lastCall()
    expect(init.credentials).toBeUndefined()
    expect(init.headers).toEqual({ 'Content-Type': 'application/json', Authorization: 'Bearer jwt-token' })
    expect(init.body).toBe('{"a":1}')

    const form = new FormData()
    form.append('file', new Blob(['x'], { type: 'image/png' }), 'a.png')
    await api('POST', '/activities/x/images', { body: form })
    ;({ init } = lastCall())
    expect(init.headers).toEqual({ Authorization: 'Bearer jwt-token' })
    expect(init.body).toBe(form)
  })
})

describe('GĐ7 · đăng nhập với backend thật (auth.login)', () => {
  beforeEach(() => useBackend())

  it('FE-D7-10 đổi vai trò API sang khóa giao diện, email được trim, phiên không chứa mật khẩu', async () => {
    fetchMock.mockResolvedValueOnce(json(200, {
      user: { id: 'u1', email: 'yte@kidcare.test', fullName: 'Y tế', role: 'MEDICAL_STAFF', status: 'ACTIVE' }, token: 'jwt-123', expiresIn: 3600,
    }))
    const { login } = await import('./auth.js')
    const session = await login('  yte@kidcare.test ', 'Password@123')
    expect(lastCall().url).toBe('http://api.test/auth/login')
    expect(JSON.parse(lastCall().init.body)).toEqual({ email: 'yte@kidcare.test', password: 'Password@123' })
    expect(session).toEqual({ user: { id: 'u1', email: 'yte@kidcare.test', fullName: 'Y tế', role: 'medical' }, token: 'jwt-123', accessToken: 'jwt-123' })
    expect(JSON.stringify(session)).not.toContain('Password@123')
  })

  it.each([
    [401, 'INVALID_CREDENTIALS'],
    [403, 'ACCOUNT_PENDING'],
    [403, 'ACCOUNT_DISABLED'],
  ])('FE-D7-11 backend trả %i %s → lỗi giữ nguyên code và status để trang đăng nhập hiện đúng thông báo', async (status, code) => {
    fetchMock.mockResolvedValueOnce(json(status, { code, message: 'x' }))
    const { login } = await import('./auth.js')
    await expect(login('a@b.c', 'x')).rejects.toMatchObject({ code, status })
  })

  it('FE-D7-12 backend tắt khi đăng nhập → code NETWORK, không lưu phiên', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const { login } = await import('./auth.js')
    await expect(login('a@b.c', 'x')).rejects.toMatchObject({ code: 'NETWORK' })
    expect(sessionStorage.getItem('session')).toBeNull()
  })
})
