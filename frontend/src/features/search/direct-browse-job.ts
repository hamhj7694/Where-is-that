import { getBrowseJob, type BrowseJobStatus, type FoundItem } from './lostfound-api'

export function mergeDirectCandidates(previous: readonly FoundItem[], changes: readonly FoundItem[]): FoundItem[] {
  const candidates = new Map(previous.map(item => [item.id, item]))
  for (const item of changes) candidates.set(item.id, item)
  return [...candidates.values()]
}

export function compareDirectCandidates(a: FoundItem, b: FoundItem) {
  const score = (item: FoundItem) => item.rankingScore ?? item.visualScore ?? 0
  const descending = (left: string, right: string) => left === right ? 0 : left > right ? -1 : 1
  return (a.matchTier ?? 5) - (b.matchTier ?? 5) || score(b) - score(a)
    || descending(a.foundDate ?? '', b.foundDate ?? '') || descending(a.id, b.id)
}

export function directDisplayOrder(order: readonly string[], ranked: readonly { id: string }[]) {
  const available = new Set(ranked.map(item => item.id))
  const previous = order.filter(id => available.delete(id))
  return [...previous, ...available]
}

function waitForNextPoll(signal: AbortSignal) {
  return new Promise<void>(resolve => {
    const finish = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', finish)
      resolve()
    }
    const timer = window.setTimeout(finish, 900)
    signal.addEventListener('abort', finish, { once: true })
    if (signal.aborted) finish()
  })
}

export async function watchDirectBrowseJob(jobId: string, signal: AbortSignal,
  onStatus: (status: BrowseJobStatus) => void, initialVersion = 0) {
  let version = initialVersion
  while (!signal.aborted) {
    const status = await getBrowseJob(jobId, AbortSignal.any([signal, AbortSignal.timeout(20_000)]), version)
    if (signal.aborted) return
    if (status.jobId !== jobId) throw new Error('현재 검색 작업의 응답을 확인하지 못했어요.')
    if (status.status === 'done' || status.status === 'error') return status
    version = status.resultVersion ?? version
    onStatus(status)
    await waitForNextPoll(signal)
  }
}
