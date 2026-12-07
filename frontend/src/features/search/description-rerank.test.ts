import { afterEach, expect, it, vi } from 'vitest'
import { reorderDescriptionSlots, scoreDescriptions } from './description-rerank'

afterEach(() => vi.unstubAllGlobals())

it('keeps evidence and date groups, unscored positions, and stable ties', () => {
  const baseline = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(id => ({ id }))
  const scores = new Map([['a', -4], ['c', 0], ['d', 5], ['e', 10], ['f', 0], ['g', 20]])
  const sorted = reorderDescriptionSlots(baseline, scores, row => ({ e: 'other-tier', g: 'other-date' })[row.id] ?? 'same')
  expect(sorted.map(row => row.id)).toEqual(['d', 'b', 'c', 'f', 'e', 'a', 'g'])
  expect(baseline.map(row => row.id).join('')).toBe('abcdefg')
})

it.each([{ x: 2 }, { a: 1, x: 2 }, { a: 1, b: '2' }, { a: 1, b: null }])(
  'rejects incomplete or mismatched scores', async scores => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ scores })))
    await expect(scoreDescriptions('질의', [{ id: 'a', text: '가' }, { id: 'b', text: '나' }],
      new AbortController().signal)).rejects.toThrow()
  })
