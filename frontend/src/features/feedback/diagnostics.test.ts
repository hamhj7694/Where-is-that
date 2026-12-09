import { afterEach, expect, it, vi } from 'vitest'
import { createDiagnostics, screenFor } from './diagnostics'

afterEach(() => vi.useRealTimers())

it('drops identifiers and query strings from every screen name', () => {
  expect(screenFor('/lost-found/item/police/PRIVATE?back=secret')).toBe('item')
  expect(screenFor('/gallery/results?record=PRIVATE')).toBe('gallery-results')
  expect(screenFor('/unknown/PRIVATE')).toBe('other')
  expect(screenFor('/auth/login?code=PRIVATE')).toBe('auth')
})

it('keeps only recent bounded events and coalesces photo progress', () => {
  vi.useFakeTimers()
  const store = createDiagnostics()
  for (let i = 0; i < 40; i++) store.add({ screen: 'gallery', action: i % 2 ? 'results' : 'loading' })
  store.add({ screen: 'lost-results', action: 'photo-comparison', compared: 1 })
  store.add({ screen: 'lost-results', action: 'photo-comparison', compared: 8 })
  expect(store.snapshot()).toHaveLength(30)
  expect(store.snapshot().at(-1)).toMatchObject({ compared: 8, secondsAgo: 0 })
  vi.advanceTimersByTime(901000)
  expect(store.snapshot()).toEqual([])
  expect(createDiagnostics().snapshot()).toEqual([])
})
