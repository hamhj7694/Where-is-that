import { describe, expect, it } from 'vitest'
import { readRecentEntries, recentKey, recentTarget } from './recent-model'

describe('recently opened entries', () => {
  it('stores only a record reference and discards drafts and filters', () => {
    expect(recentTarget('result', '/gallery/results/image', '?record=abc&keyword=private&back=https://example.invalid')).toMatchObject({ path: '/gallery/results/image?record=abc' })
    expect(recentTarget('result', '/gallery/results', '?view=all')).toBeNull()
    expect(recentTarget('result', '/direct-search', '?q=secret')).toMatchObject({ path: '/direct-search' })
  })

  it('refuses unexpected detail paths and navigation targets', () => {
    expect(recentTarget('detail', '//example.invalid', '')).toBeNull()
    expect(recentTarget('detail', '/lost-found/item/demo/sample', '')).toBeNull()
    expect(recentTarget('detail', '/lost-found/item/police/ABC%3A1', '?back=%2Fhistory')).toMatchObject({ path: '/lost-found/item/police/ABC%3A1' })
  })

  it('expires, deduplicates, and keeps account scopes separate', () => {
    const now = Date.UTC(2026, 10, 30)
    const path = '/gallery/results?record=abc'
    const old = { kind: 'result', path, viewedAt: now - 93 * 86400000 }
    const first = { kind: 'result', path, viewedAt: now - 10000 }
    const latest = { kind: 'result', path, viewedAt: now - 1 }
    expect(readRecentEntries([old, first, latest], now)).toEqual([expect.objectContaining({ viewedAt: latest.viewedAt })])
    expect(new Set([recentKey('guest'), recentKey('account:1'), recentKey('account:2')]).size).toBe(3)
  })
})
