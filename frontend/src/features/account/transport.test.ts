import { afterEach, describe, expect, it, vi } from 'vitest'
import { fetchMe, logout } from '../auth/api'
import { accountLoadMessage, fetchValuables } from './api'

function serve(status: number, body: unknown) {
  const request = vi.fn().mockResolvedValue(Response.json(body, { status }))
  vi.stubGlobal('fetch', request)
  return request
}

afterEach(() => vi.unstubAllGlobals())

describe('account and session transport', () => {
  it('reads the authenticated account projection and accepts a genuinely empty collection', async () => {
    const request = serve(200, [])
    await expect(fetchValuables(31)).resolves.toEqual([])
    expect(request).toHaveBeenCalledWith('/api/me/valuables', expect.objectContaining({
      cache: 'no-store',
      credentials: 'include',
      headers: expect.objectContaining({ 'X-Geugeo-Account-Id': '31' }),
    }))
  })

  it.each([
    [404, { detail: 'Not Found' }, '현재 연결된 서버에서 보관함 조회를 지원하지 않아요.'],
    [403, { message: 'private policy' }, '이 계정의 보관함을 열 권한을 확인하지 못했어요.'],
    [500, { message: 'internal error' }, '계정 서버에서 오류가 발생했어요. 잠시 후 다시 시도해 주세요.'],
    [503, null, '계정 서버에 연결하지 못했어요. 잠시 후 다시 시도해 주세요.'],
    [409, { code: 'valuables_storage_conflict' }, '기존 보관함 형식을 읽지 못했어요. 저장된 항목을 수정하지 않았어요.'],
    [200, { valuables: [], records: [] }, '보관함 응답을 확인하지 못했어요. 다시 불러와 주세요.'],
  ])('maps account status %s to safe guidance', async (status, body, message) => {
    const request = serve(status, body)
    await expect(fetchValuables(31).catch(accountLoadMessage)).resolves.toBe(message)
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('handles network failure separately from a truly missing authentication cookie', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')))
    await expect(fetchValuables(31).catch(accountLoadMessage)).resolves.toBe('연결 상태를 확인하고 다시 시도해 주세요.')
    await expect(fetchMe()).rejects.toMatchObject({ status: 0 })
    serve(401, { code: 'unauthenticated' })
    await expect(fetchMe()).resolves.toBeNull()
  })

  it('never treats an unrecognized session response as logged in', async () => {
    serve(200, {})
    await expect(fetchMe()).rejects.toMatchObject({ code: 'invalid_response' })
  })

  it('requires the logout success response', async () => {
    serve(200, {})
    await expect(logout()).rejects.toMatchObject({ code: 'logout_unconfirmed' })
    serve(500, { message: 'disk path' })
    await expect(logout()).rejects.toMatchObject({ status: 500, message: '계정 서버에서 오류가 발생했어요.' })
    serve(200, { ok: true })
    await expect(logout()).resolves.toBeUndefined()
  })
})
