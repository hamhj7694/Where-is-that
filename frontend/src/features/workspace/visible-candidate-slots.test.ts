import { describe, expect, it } from 'vitest'
import { fillVisibleCandidateSlots } from './visible-candidate-slots'

describe('visible photo candidate slots', () => {
  it('shows the first immediately, fills vacancies in ranked arrival order, then holds position', () => {
    const first = fillVisibleCandidateSlots([], ['A'], 4)
    expect(first).toEqual(['A'])
    const second = fillVisibleCandidateSlots(first, ['B', 'A', 'C'], 4)
    expect(second).toEqual(['A', 'B', 'C'])
    const full = fillVisibleCandidateSlots(second, ['D', 'E', 'C', 'B', 'A'], 4)
    expect(full).toEqual(['A', 'B', 'C', 'D'])
    expect(fillVisibleCandidateSlots(full, ['E', 'D', 'C', 'B', 'A'], 4)).toEqual(full)
  })

  it('replaces an invalid provisional card in its own slot and excludes withdrawn records', () => {
    expect(fillVisibleCandidateSlots(['A', 'B', 'C'], ['C', 'D', 'A', 'E'], 4))
      .toEqual(['A', 'D', 'C', 'E'])
    expect(fillVisibleCandidateSlots(['A', 'B'], [], 4)).toEqual([])
    expect(fillVisibleCandidateSlots(['A'], ['D', 'D'], 4)).toEqual(['D'])
  })

  it('preserves the pinned following pages and fills the dedicated photo page up to its own limit', () => {
    const ranked = Array.from({ length: 16 }, (_, i) => String(i))
    expect(fillVisibleCandidateSlots(['15'], ranked, 12)).toEqual(['15', ...ranked.slice(0, 11)])
    expect(fillVisibleCandidateSlots(ranked, [...ranked].reverse(), 4)).toEqual(ranked)
  })
})
