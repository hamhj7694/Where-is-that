import { expect, it, vi } from 'vitest'
import { createGallerySearchSession } from './gallery-search-session'
import { GalleryModelChanged, type rankConnectedGallery } from './gallery-local-rank'

const candidates = ['first', 'second', 'third'].map(id => ({ id, file: new File([id], id + '.jpg') }))
const score = (combined: number, image = combined, context = combined) => ({
  score: combined, imageSimilarity: image, contextRelevance: context,
})
const search = { key: 'guest:query', recordId: 'record-a', signature: 'query', query: '가방', reference: null, descriptions: [], candidates }

function controlledScan() {
  type Args = Parameters<typeof rankConnectedGallery>
  const calls: Array<{
    ids: string[]
    signal: AbortSignal
    events: Args[4]
    revision?: string
    finish: () => void
    fail: (reason: Error) => void
  }> = []
  const scan: typeof rankConnectedGallery = (_query, _reference, candidates, signal, events, revision) =>
    new Promise((finish, fail) => calls.push({ ids: candidates.map(({ id }) => id), signal, events, revision, finish, fail }))
  return { scan, calls }
}

it('publishes later ranks without moving the first visible batch', async () => {
  const { scan, calls } = controlledScan()
  const session = createGallerySearchSession(scan)
  const save = vi.fn()
  session.open({ ...search, save })
  await Promise.resolve()
  calls[0].events.onReady('revision-a')
  calls[0].events.onBatch({ ranking: { first: score(80, 61, 90) }, failedIds: [], error: '' })
  expect(session.getSnapshot()).toMatchObject({ analysis: 'running', displayed: { combined: ['first'] } })
  expect(save).not.toHaveBeenCalled()
  calls[0].events.onBatch({ ranking: { second: score(90, 99, 70), third: score(60, 66, 40) }, failedIds: [], error: '' })
  expect(session.getSnapshot()?.displayed).toEqual({
    combined: ['first'], image: ['first'], context: ['first'],
  })
  expect(session.getSnapshot()?.latest).toEqual({
    combined: ['second', 'first', 'third'], image: ['second', 'third', 'first'], context: ['first', 'second', 'third'],
  })
  calls[0].finish()
  await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1))
  expect(save.mock.calls[0][0]).toMatchObject({ count: 3, coverage: { state: 'complete', modelRevision: 'revision-a' } })
  expect(save.mock.calls[0][0].displayed).toEqual({ combined: ['first'], image: ['first'], context: ['first'] })
  const restored = createGallerySearchSession(scan)
  restored.open({ ...search, saved: save.mock.calls[0][0] })
  expect(restored.getSnapshot()?.displayed.combined).toEqual(['first'])
  expect(restored.getSnapshot()?.latest.combined).toEqual(['second', 'first', 'third'])
})

it('preserves the displayed order on detail and keeps the latest order in the inbox', async () => {
  const { scan, calls } = controlledScan()
  const session = createGallerySearchSession(scan)
  session.open(search)
  await Promise.resolve()
  calls[0].events.onBatch({ ranking: { first: score(20) }, failedIds: [], error: '' })
  session.protect()
  session.retainWhile(true, search.recordId)
  session.open(search)
  calls[0].events.onBatch({ ranking: { second: score(99) }, failedIds: ['third'], error: 'Fixture failure' })
  expect(calls).toHaveLength(1)
  expect(calls[0].signal.aborted).toBe(false)
  expect(session.getSnapshot()).toMatchObject({
    latest: { combined: ['second', 'first'] }, displayed: { combined: ['first'] }, updateAvailable: true,
  })
  calls[0].finish()
  await vi.waitFor(() => expect(session.getSnapshot()?.analysis).toBe('partial'))
  session.applyLatest('combined')
  expect(session.getSnapshot()).toMatchObject({
    displayed: { combined: ['second', 'first'], image: ['first'] }, updateAvailable: true, analysis: 'partial',
  })
  session.applyLatest('image')
  session.applyLatest('context')
  expect(session.getSnapshot()?.updateAvailable).toBe(false)
  expect(calls).toHaveLength(1)
})

it('keeps successful batches across a failed batch, cancellation and a targeted retry', async () => {
  const { scan, calls } = controlledScan()
  const session = createGallerySearchSession(scan)
  session.open(search)
  await Promise.resolve()
  calls[0].events.onReady('revision-a')
  calls[0].events.onBatch({ ranking: { first: score(22) }, failedIds: ['second'], error: 'Fixture failure' })
  session.stop()
  calls[0].events.onBatch({ ranking: { third: score(100) }, failedIds: [], error: '' })
  calls[0].finish()
  expect(session.getSnapshot()).toMatchObject({ analysis: 'stopped', displayed: { combined: ['first'] } })
  session.retry()
  await Promise.resolve()
  expect(calls[1]).toMatchObject({ ids: ['second', 'third'], revision: 'revision-a' })
  calls[1].events.onBatch({ ranking: { second: score(55), third: score(33) }, failedIds: [], error: '' })
  calls[1].finish()
  await vi.waitFor(() => expect(session.getSnapshot()?.analysis).toBe('complete'))
  expect(session.getSnapshot()?.failed.size).toBe(0)
  expect(session.getSnapshot()?.displayed.combined).toEqual(['first'])
  expect(session.getSnapshot()?.latest.combined).toEqual(['second', 'third', 'first'])
})

it('discards late callbacks from an earlier query and an exited account scope', async () => {
  const { scan, calls } = controlledScan()
  const session = createGallerySearchSession(scan)
  const save = vi.fn()
  session.open({ ...search, save })
  await Promise.resolve()
  session.open({ ...search, key: 'next-query', query: '우산', save })
  await Promise.resolve()
  calls[0].events.onBatch({ ranking: { first: score(100) }, failedIds: [], error: '' })
  calls[0].finish()
  expect(calls[0].signal.aborted).toBe(true)
  expect(session.getSnapshot()?.ranking).toEqual({})
  session.clearScope()
  calls[1].events.onBatch({ ranking: { second: score(100) }, failedIds: [], error: '' })
  calls[1].finish()
  expect(calls[1].signal.aborted).toBe(true)
  expect(session.getSnapshot()).toBeNull()
  expect(save).not.toHaveBeenCalled()
})

it('keeps prior results on model mismatch and requires an explicit new full scan', async () => {
  const { scan, calls } = controlledScan()
  const session = createGallerySearchSession(scan)
  session.open(search)
  await Promise.resolve()
  calls[0].events.onReady('revision-a')
  calls[0].events.onBatch({ ranking: { first: score(80) }, failedIds: [], error: '' })
  calls[0].fail(new GalleryModelChanged())
  await vi.waitFor(() => expect(session.getSnapshot()?.restartRequired).toBe(true))
  expect(session.getSnapshot()?.ranking.first.score).toBe(80)
  session.retry()
  await Promise.resolve()
  expect(calls[1]).toMatchObject({ ids: ['first', 'second', 'third'], revision: undefined })
  expect(session.getSnapshot()?.ranking).toEqual({})
  expect(session.getSnapshot()?.displayed.combined).toEqual([])
  calls[1].events.onBatch({ ranking: { second: score(93) }, failedIds: [], error: '' })
  expect(session.getSnapshot()?.displayed.combined).toEqual(['second'])
})

it('publishes same-file matches immediately and restores snapshots without starting semantic analysis', async () => {
  const { scan, calls } = controlledScan()
  const scanExact: Parameters<typeof createGallerySearchSession>[1] = async (_ref, _files, _signal, onMatch) => {
    onMatch?.(candidates[2].file)
    return [candidates[2].file]
  }
  const session = createGallerySearchSession(scan, scanExact)
  session.open({ ...search, reference: candidates[2].file })
  await Promise.resolve()
  expect(session.getSnapshot()).toMatchObject({ displayed: { combined: ['third'] }, analysis: 'running' })
  calls[0].events.onBatch({ ranking: { third: score(100) }, failedIds: [], error: '' })
  expect(session.getSnapshot()?.displayed.combined).toEqual(['third'])
  calls[0].events.onBatch({
    ranking: { first: score(70, 90, 50), second: score(85, 75, 60) }, failedIds: [], error: '',
  })
  const order = {
    combined: ['third', 'second', 'first'],
    image: ['third', 'first', 'second'],
    context: ['third', 'second', 'first'],
  }
  expect(session.getSnapshot()?.displayed).toEqual(order)
  expect(session.getSnapshot()?.latest).toEqual(order)
  session.clearScope()
  session.open({
    ...search, reference: candidates[2].file,
    saved: { signature: 'query', ranking: { first: score(100) }, count: 1, descriptions: [],
      displayed: { combined: ['third'], image: ['third'], context: ['third'] },
      coverage: { exactIds: ['third'], failedIds: ['second'], state: 'partial', hashChecked: true } },
  })
  await Promise.resolve()
  expect(calls).toHaveLength(1)
  expect(session.getSnapshot()).toMatchObject({ displayed: { combined: ['third', 'first'] }, analysis: 'partial' })
})

it('puts a late same-file match first without reordering already displayed similar photos', async () => {
  const { scan, calls } = controlledScan()
  let markMatch: (() => void) | undefined
  const scanExact: Parameters<typeof createGallerySearchSession>[1] = (_ref, _files, _signal, onMatch) =>
    new Promise(resolve => {
      markMatch = () => { onMatch?.(candidates[2].file); resolve([candidates[2].file]) }
    })
  const session = createGallerySearchSession(scan, scanExact)
  session.open({ ...search, reference: candidates[2].file })
  await Promise.resolve()
  calls[0].events.onBatch({ ranking: { first: score(80), second: score(60) }, failedIds: [], error: '' })
  expect(session.getSnapshot()?.displayed.image).toEqual(['first', 'second'])
  session.protect()
  calls[0].events.onBatch({ ranking: { second: score(95) }, failedIds: [], error: '' })
  markMatch?.()
  expect(session.getSnapshot()?.displayed.image).toEqual(['third', 'first', 'second'])
  expect(session.getSnapshot()?.latest.image).toEqual(['third', 'second', 'first'])
})
