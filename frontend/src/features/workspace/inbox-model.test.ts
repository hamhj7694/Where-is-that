import { expect, it } from 'vitest'
import { filterInbox, stableArrivals } from './inbox-model'

it('keeps a reader on page 12 as 721 arrivals change rank and new ones appear first', () => {
  const initial = Array.from({ length: 721 }, (_, id) => String(id))
  const reordered = ['next', ...initial.slice().reverse(), 'next'].map(id => ({ id, score: 95 }))
  const ordered = stableArrivals(reordered, initial, item => item.id)
  expect(ordered.slice(264, 288).map(item => item.id)).toEqual(initial.slice(264, 288))
  expect(ordered.map(item => item.id)).toEqual([...initial, 'next'])
  expect(ordered[0].score).toBe(95)
})
it('uses fresh data for retained arrivals and drops withdrawn keys', () => {
  expect(stableArrivals(['C', 'B'], ['A', 'B'], item => item)).toEqual(['B', 'C'])
})
it('requires all terms within the same record and does not reorder', () => {
  const items = ['은하 A 지갑', '지갑', '은하 가방', 'a 은하 지갑']
  expect(filterInbox(items, ' 은하   지갑 a ', item => item)).toEqual([items[0], items[3]])
  expect(filterInbox(items, ' ', item => item)).toBe(items)
})
