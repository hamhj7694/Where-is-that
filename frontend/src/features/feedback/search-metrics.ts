import { useEffect, type RefObject } from 'react'
import { visitPreference } from './visits'

type Mode = 'text' | 'photo' | 'mixed' | 'basic' | 'ai'
type Outcome = 'ok' | 'empty' | 'partial' | 'error' | 'stopped' | 'unknown'
type Channel = 'combined' | 'context' | 'image'
type Clock = {
  mode: Mode
  start: number
  ready: boolean
  times: Partial<Record<Channel | 'first', number>>
  observed: boolean
  leave: () => void
}
let current: Clock | undefined

function permitted() {
  return import.meta.env.VITE_SEARCH_METRICS === '1' && typeof document !== 'undefined'
    && document.visibilityState === 'visible' && !navigator.webdriver && navigator.doNotTrack !== '1'
    && !('globalPrivacyControl' in navigator && navigator.globalPrivacyControl === true)
    && visitPreference() === false
}

function elapsed(clock: Clock) {
  return Math.min(3_600_000, Math.round(performance.now() - clock.start))
}

function finish(clock: Clock, outcome: Outcome) {
  if (clock !== current) return
  current = undefined
  window.removeEventListener('pagehide', clock.leave)
  if (!permitted()) return
  const total = outcome === 'stopped' || outcome === 'unknown' ? undefined : elapsed(clock)
  // No query, location, record ID, cookies, referrer or offline replay queue.
  void fetch('/api/traffic/search', {
    method: 'POST', credentials: 'omit', referrerPolicy: 'no-referrer', keepalive: true, redirect: 'error',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode: clock.mode, outcome, total, ...clock.times }),
  }).catch(() => undefined)
}

export function beginSearch(mode: Mode) {
  if (current) finish(current, 'unknown')
  if (!permitted()) return
  const clock: Clock = {
    mode, start: performance.now(), times: {}, observed: false,
    ready: mode === 'basic' || mode === 'ai', leave: () => finish(clock, 'unknown'),
  }
  current = clock
  window.addEventListener('pagehide', clock.leave, { once: true })
  return (state: 'ready' | 'error' | 'stopped') => {
    if (state === 'ready') clock.ready = true
    else finish(clock, state)
  }
}

export function searchHeaders(): Record<string, string> {
  return current?.ready && permitted() ? { 'X-Search-Mode': current.mode } : {}
}

function observe(clock: Clock, root: HTMLElement) {
  // Mark the first intersecting, actionable link. A skeleton or a card below
  // the viewport must not turn an empty or unobserved sample into a fast one.
  const top = Math.max(0, document.querySelector('header')?.getBoundingClientRect().bottom ?? 0)
  for (const card of root.querySelectorAll('a.found-card, a.context-card')) {
    if (card.closest('dialog, [hidden], [aria-hidden="true"]')) continue
    const box = card.getBoundingClientRect()
    if (!box.width || !box.height || getComputedStyle(card).visibility !== 'visible') continue
    clock.observed = true
    if (box.bottom <= top || box.top >= innerHeight || box.right <= 0 || box.left >= innerWidth) continue
    clock.times.first ??= elapsed(clock)
    const channel = card.closest<HTMLElement>('[data-result-channel]')?.dataset.resultChannel
    if (channel === 'combined' || channel === 'context' || channel === 'image') clock.times[channel] ??= elapsed(clock)
  }
}

export function useSearchMeasurement(surface: RefObject<HTMLElement | null>, kind: 'lost' | 'direct',
  pending: boolean, stopped: boolean, failed: boolean, partial: boolean) {
  useEffect(() => {
    const clock = current
    if (!clock?.ready || (kind === 'direct') !== (clock.mode === 'basic' || clock.mode === 'ai')) return
    const root = surface.current
    let frame = 0
    let timer = 0
    const check = () => {
      if (clock !== current) return
      if (!permitted()) { finish(clock, 'unknown'); return }
      if (root) observe(clock, root)
      if (stopped) finish(clock, 'stopped')
      else if (!pending) finish(clock, failed ? 'error' : partial ? 'partial' : clock.observed ? 'ok' : 'empty')
      else timer = window.setTimeout(() => { frame = requestAnimationFrame(check) }, 100)
    }
    frame = requestAnimationFrame(check)
    return () => {
      window.clearTimeout(timer)
      cancelAnimationFrame(frame)
      // Ignore StrictMode's simulated cleanup and ordinary rerenders.
      queueMicrotask(() => { if (root && !root.isConnected) finish(clock, 'unknown') })
    }
  })
}
