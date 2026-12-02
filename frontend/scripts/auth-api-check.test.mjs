import { afterEach, describe, expect, it, vi } from 'vitest'
import { checkAuthApi } from './auth-api-check.mjs'

const base = 'http://127.0.0.1:8000'
const identity = { service: 'geugeo-eodi-auth', version: 1 }
const requirements = {
  '/api/auth/me': { get: {} },
  '/api/auth/logout': { post: {} },
  '/api/me/valuables': { get: {} },
}

afterEach(() => vi.unstubAllGlobals())

describe('development auth API compatibility', () => {
  it('checks the current API without contacting account routes', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json(identity))
      .mockResolvedValueOnce(Response.json({ paths: requirements }))
    vi.stubGlobal('fetch', fetcher)
    await expect(checkAuthApi(base)).resolves.toBe('compatible')
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([base + '/api/health', base + '/openapi.json'])
  })

  it('rejects the old server that reports the same health version', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json(identity))
      .mockResolvedValueOnce(Response.json({ paths: { ...requirements, '/api/me/valuables': { post: {} } } })))
    await expect(checkAuthApi(base)).resolves.toBe('incompatible')
  })

  it('distinguishes an unrelated listener and a different version', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ service: 'other', version: 1 }))
      .mockResolvedValueOnce(Response.json({ ...identity, version: 2 }))
    vi.stubGlobal('fetch', fetcher)
    await expect(checkAuthApi(base)).resolves.toBe('unexpected')
    await expect(checkAuthApi(base)).resolves.toBe('incompatible')
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('only treats a refused local connection as an offline port', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } }))
      .mockRejectedValueOnce(new DOMException('timeout', 'TimeoutError')))
    await expect(checkAuthApi(base)).resolves.toBe('offline')
    await expect(checkAuthApi(base)).resolves.toBe('unavailable')
  })

  it('treats an unavailable or malformed schema as unverified', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json(identity)).mockResolvedValueOnce(new Response('', { status: 503 }))
      .mockResolvedValueOnce(Response.json(identity)).mockResolvedValueOnce(Response.json({ paths: [] })))
    await expect(checkAuthApi(base)).resolves.toBe('unavailable')
    await expect(checkAuthApi(base)).resolves.toBe('unavailable')
  })
})
