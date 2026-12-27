import { describe, expect, it } from 'vitest'
import { publicPhotoCounts, runBrowserPhotoBatches } from './public-search-work'

const rows = (count: number) => Array.from({ length: count }, (_, index) => ({ id: String(index) }))
const ids = (start: number, length: number) => new Set(rows(length).map((_, i) => String(start + i)))

describe('공개 사진 비교 진행 수량', () => {
  it.each([[107, 204, 0, 8], [283, 341, 8, 24]])(
    '이전 %i장 작업이 끝나기 전에 도착한 %i장까지 즉시 집계한다',
    (before, total, completed, active) => {
      const count = (size: number) => publicPhotoCounts(rows(size), ids(0, completed), new Map(), ids(completed, active))
      expect(count(before).total).toBe(before)
      expect(count(total)).toMatchObject({ total, completed, active, failed: 0, unfinished: total - completed })
    })
  it('중단 후 재개하면 이전 완료와 실패를 보존하고 재시도 중인 사진은 한 번만 센다', () => {
    const failures = new Map([['1', 'timeout'], ['2', 'missing']])
    const count = (scored: Set<string>, active?: Set<string>) => publicPhotoCounts(rows(5), scored, failures, active)
    expect(count(ids(0, 1))).toMatchObject({ completed: 1, active: 0, unfinished: 2, failed: 2 })
    expect(count(ids(0, 1), ids(3, 2))).toMatchObject({ completed: 1, active: 2, unfinished: 2, failed: 2 })
    expect(count(ids(0, 1), ids(1, 1))).toMatchObject({ completed: 1, active: 1, unfinished: 3, failed: 1 })
    expect(count(ids(0, 2))).toMatchObject({ completed: 2, active: 0, unfinished: 2, failed: 1 })
  })
  it('필터 밖의 작업과 이미 응답한 작업은 진행 중에서 제외한다', () => {
    expect(publicPhotoCounts(rows(3), ids(0, 2), new Map([['4', 'missing']]), ids(1, 7)))
      .toEqual({ total: 3, completed: 2, active: 1, failed: 0, unfinished: 1, unknown: [{ id: '2' }] })
  })
})

it('첫 7장이 늦어도 다음 8장을 시작하고 동시 작업 수와 요청량을 유지한다', async () => {
  const remaining = rows(41)
  let release!: () => void
  const slow = new Promise<void>(resolve => { release = resolve })
  let concurrent = 0
  const batches: string[][] = []
  const work = runBrowserPhotoBatches(size => remaining.splice(0, size), async batch => {
    batches.push(batch.map(row => row.id))
    expect(++concurrent).toBeLessThanOrEqual(2)
    if (batch.length === 7) await slow
    concurrent--
  }, 8, true)
  await Promise.resolve()
  expect(batches.slice(0, 3).map(batch => batch.length)).toEqual([1, 7, 8])
  release()
  await work
  expect(batches.map(batch => batch.length)).toEqual([1, 7, 8, 8, 8, 8, 1])
  expect(batches.flat()).toEqual(rows(41).map(row => row.id))
})

it('대기를 중단하면 어느 쪽에서도 다음 사진을 예약하지 않는다', async () => {
  const remaining = rows(40)
  let stopped = false
  await runBrowserPhotoBatches(size => stopped ? [] : remaining.splice(0, size), async () => {
    await Promise.resolve()
    stopped = true
  }, 8, false)
  expect(remaining).toHaveLength(24)
})
