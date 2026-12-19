import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { excludeBrowser, startVisitCounter, visitDay, visitPreference } from './visits'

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
  vi.stubGlobal('localStorage', { getItem: store.get.bind(store), setItem: store.set.bind(store), removeItem: store.delete.bind(store) })
  send = vi.fn().mockResolvedValue({ status: 204 })
  vi.stubGlobal('fetch', send)
})
afterEach(() => {
  stop?.()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('counts the first activity after Korean midnight without sending credentials or the search page URL', async () => {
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
  expect(send).toHaveBeenCalledTimes(1)
  events.dispatchEvent(new Event('pointerdown'))
  await vi.advanceTimersByTimeAsync(0)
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

it('stops and discards the newly generated ID if collection is disabled', async () => {
  send.mockResolvedValueOnce({ status: 404 })
  stop = startVisitCounter()
  await vi.advanceTimersByTimeAsync(60_000)
  events.dispatchEvent(new Event('pointerdown'))
  window.dispatchEvent(new Event('online'))
  await vi.advanceTimersByTimeAsync(0)
  expect(send).toHaveBeenCalledTimes(1)
  expect(store.size).toBe(0)
})

it('does not mark failures as visits and retries on reconnect', async () => {
  send.mockResolvedValueOnce({ status: 503 })
  stop = startVisitCounter()
  await vi.advanceTimersByTimeAsync(0)
  expect(store.size).toBe(1)
  const first = send.mock.calls[0][1].headers
  window.dispatchEvent(new Event('online'))
  await vi.advanceTimersByTimeAsync(0)
  expect(store.size).toBe(2)
  expect(send.mock.calls[1][1].headers).toEqual(first)
})

it('counts a return after inactivity, merging page loads, new tabs and active time', async () => {
  vi.setSystemTime(new Date('2026-12-28T01:00:00Z'))
  stop = startVisitCounter()
  await vi.advanceTimersByTimeAsync(0)
  const anotherTab = startVisitCounter()
  await vi.advanceTimersByTimeAsync(0)
  anotherTab()
  window.dispatchEvent(new Event('pageshow'))
  await vi.advanceTimersByTimeAsync(29 * 60_000)
  events.dispatchEvent(new Event('keydown'))
  await vi.advanceTimersByTimeAsync(29 * 60_000)
  events.dispatchEvent(new Event('scroll'))
  await vi.advanceTimersByTimeAsync(30 * 60_000)
  expect(send).toHaveBeenCalledTimes(1)
  events.dispatchEvent(new Event('pointerdown'))
  await vi.advanceTimersByTimeAsync(0)
  expect(send).toHaveBeenCalledTimes(2)
  expect(send.mock.calls[1][1].headers).toEqual(send.mock.calls[0][1].headers)
})

it('respects reviewer exclusion across tabs and can enable counting again', async () => {
  expect(visitPreference()).toBe(false)
  expect(excludeBrowser(true)).toBe(true)
  stop = startVisitCounter()
  await vi.advanceTimersByTimeAsync(0)
  events.dispatchEvent(new Event('visibilitychange'))
  await vi.advanceTimersByTimeAsync(0)
  expect(send).not.toHaveBeenCalled()
  expect(store.size).toBe(1)
  expect(excludeBrowser(false)).toBe(false)
  events.dispatchEvent(new Event('visibilitychange'))
  await vi.advanceTimersByTimeAsync(0)
  expect(send).toHaveBeenCalledTimes(1)
  excludeBrowser(true)
  await vi.advanceTimersByTimeAsync(31 * 60_000)
  window.dispatchEvent(new Event('pageshow'))
  await vi.advanceTimersByTimeAsync(0)
  expect(send).toHaveBeenCalledTimes(1)
})

it('does not count WebDriver sessions or write when storage is blocked', async () => {
  vi.stubGlobal('navigator', { webdriver: true })
  stop = startVisitCounter()
  await vi.advanceTimersByTimeAsync(0)
  expect(store.size).toBe(0)
  vi.stubGlobal('navigator', {})
  vi.stubGlobal('localStorage', { getItem: () => { throw Error('disabled') } })
  expect(visitPreference()).toBeNull()
  events.dispatchEvent(new Event('pointerdown'))
  await vi.advanceTimersByTimeAsync(0)
  expect(send).not.toHaveBeenCalled()
})

it('never submits from a stopped counter waiting for another tab to release its lock', async () => {
  let release: (() => Promise<void>) | undefined
  vi.stubGlobal('navigator', { locks: {
    request: (_: string, callback: () => Promise<void>) => { release = callback },
  } })
  stop = startVisitCounter()
  stop()
  await release?.()
  expect(send).not.toHaveBeenCalled()
})
