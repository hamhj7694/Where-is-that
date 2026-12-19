import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { startVisitCounter, visitDay } from './visits'

let events: EventTarget
let store: Map<string, string>
let send: ReturnType<typeof vi.fn>
let stop: ReturnType<typeof startVisitCounter> | undefined

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-31T14:59:59Z'))
  events = Object.assign(new EventTarget(), { visibilityState: 'visible' })
  vi.stubGlobal('window', Object.assign(new EventTarget(), { setTimeout, clearTimeout }))
  vi.stubGlobal('document', events)
  vi.stubGlobal('navigator', {})
  store = new Map()
  vi.stubGlobal('localStorage', { getItem: store.get.bind(store), setItem: store.set.bind(store) })
  send = vi.fn().mockResolvedValue({ status: 204 })
  vi.stubGlobal('fetch', send)
})
afterEach(() => {
  stop?.()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('counts at Korean midnight without sending credentials or the search page URL', async () => {
  expect(visitDay(Date.now())).toBe('2026-12-31')
  stop = startVisitCounter()
  await vi.advanceTimersByTimeAsync(500)
  events.dispatchEvent(new Event('visibilitychange'))
  expect(send).toHaveBeenCalledTimes(1)
  const [url, options] = send.mock.calls[0]
  expect(url).toBe('/api/traffic/visit')
  expect(options.credentials).toBe('omit')
  expect(options.referrerPolicy).toBe('no-referrer')
  expect(options.headers['X-Visit-Id']).toMatch(/^[0-9a-f]{32}$/)
  await vi.advanceTimersByTimeAsync(2500)
  expect(visitDay(Date.now())).toBe('2027-01-01')
  expect(send).toHaveBeenCalledTimes(2)
  expect(send.mock.calls[1][1].headers).toEqual(options.headers)
})

it('does not track hidden tabs or opt-outs', () => {
  Object.assign(events, { visibilityState: 'hidden' })
  stop = startVisitCounter()
  Object.assign(events, { visibilityState: 'visible' })
  vi.stubGlobal('navigator', { doNotTrack: '1' })
  events.dispatchEvent(new Event('visibilitychange'))
  vi.stubGlobal('navigator', { globalPrivacyControl: true })
  events.dispatchEvent(new Event('visibilitychange'))
  expect(send).not.toHaveBeenCalled()
  expect(store.size).toBe(0)
})

it('does not mark failures as visits and retries on reconnect', async () => {
  send.mockResolvedValueOnce({ status: 503 })
  stop = startVisitCounter()
  await vi.advanceTimersByTimeAsync(0)
  expect(store.size).toBe(0)
  window.dispatchEvent(new Event('online'))
  await vi.advanceTimersByTimeAsync(0)
  expect(store.size).toBe(2)
})
