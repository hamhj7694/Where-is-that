import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { beginSearch, searchHeaders } from './search-metrics'

let send: ReturnType<typeof vi.fn>
beforeEach(() => {
  vi.stubEnv('VITE_SEARCH_METRICS', '1')
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('document', { visibilityState: 'visible' })
  vi.stubGlobal('navigator', {})
  vi.stubGlobal('localStorage', { getItem: () => null })
  send = vi.fn().mockResolvedValue({ status: 204 })
  vi.stubGlobal('fetch', send)
})
afterEach(() => {
  window.dispatchEvent(new Event('pagehide'))
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('reports once per submission, ignores superseded work and sends no visit identifier', () => {
  const first = beginSearch('mixed')
  expect(searchHeaders()).toEqual({})
  first?.('ready')
  expect(searchHeaders()).toEqual({ 'X-Search-Mode': 'mixed' })
  const second = beginSearch('basic')
  first?.('error')
  second?.('stopped')
  second?.('stopped')
  expect(send).toHaveBeenCalledTimes(2)
  const [url, init] = send.mock.calls[0]
  expect(url).toBe('/api/traffic/search')
  expect(init.credentials).toBe('omit')
  expect(init.referrerPolicy).toBe('no-referrer')
  expect(JSON.parse(init.body)).toEqual({ mode: 'mixed', outcome: 'unknown' })
  expect(JSON.parse(send.mock.calls[1][1].body)).toEqual({ mode: 'basic', outcome: 'stopped' })
  expect(searchHeaders()).toEqual({})
})

it('does not send counters after exclusion or while disabled', () => {
  const complete = beginSearch('ai')
  vi.stubGlobal('localStorage', { getItem: () => '1' })
  expect(searchHeaders()).toEqual({})
  complete?.('error')
  expect(beginSearch('photo')).toBeUndefined()
  vi.stubGlobal('localStorage', { getItem: () => null })
  for (const signal of [{ globalPrivacyControl: true }, { doNotTrack: '1' }, { webdriver: true }]) {
    vi.stubGlobal('navigator', signal)
    expect(beginSearch('text')).toBeUndefined()
  }
  vi.stubGlobal('navigator', {})
  vi.stubEnv('VITE_SEARCH_METRICS', '')
  expect(beginSearch('text')).toBeUndefined()
  expect(send).not.toHaveBeenCalled()
})

it('keeps search independent of an unavailable metrics endpoint', async () => {
  send.mockRejectedValueOnce(new TypeError('offline'))
  beginSearch('photo')?.('error')
  await Promise.resolve()
  expect(JSON.parse(send.mock.calls[0][1].body)).toEqual({ mode: 'photo', outcome: 'error', total: expect.any(Number) })
  expect(searchHeaders()).toEqual({})
})
