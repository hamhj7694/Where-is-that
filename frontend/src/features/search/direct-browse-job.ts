import { getBrowseJob, LostFoundApiError, type BrowseJobStart, type BrowseJobStatus, type FoundItem } from './lostfound-api'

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

export async function watchDirectBrowseJob(job: string | BrowseJobStart, signal: AbortSignal,
  onStatus: (status: BrowseJobStatus) => void, initialVersion = 0): Promise<BrowseJobStatus | undefined> {
  if (signal.aborted) return
  if (typeof job !== 'string' && job.status === 'done' && job.result) {
    return { jobId: job.jobId, status: 'done', result: job.result, visualTotal: job.visualTotal }
  }
  const jobId = typeof job === 'string' ? job : job.jobId
  let version = initialVersion
  // One server round may fetch up to 60 photos in batches. A stuck job must settle
  // without throwing away the candidates already published by the server.
  const deadline = AbortSignal.timeout(600_000)
  const polling = AbortSignal.any([signal, deadline])
  while (!signal.aborted) {
    if (deadline.aborted) throw new Error('이번 공개 목록 확인을 마치지 못했어요. 아래에서 이어서 확인할 수 있어요.')
    const status = await getBrowseJob(jobId, AbortSignal.any([polling, AbortSignal.timeout(20_000)]), version)
    if (signal.aborted) return
    if (status.jobId !== jobId) throw new Error('현재 검색 작업의 응답을 확인하지 못했어요.')
    if (status.status === 'done' || status.status === 'error') return status
    version = status.resultVersion ?? version
    onStatus(status)
    await waitForNextPoll(polling)
  }
}

export async function resumeDirectBrowseJob(jobId: string, signal: AbortSignal,
  onStatus: (status: BrowseJobStatus) => void, initialVersion = 0) {
  try {
    return await watchDirectBrowseJob(jobId, signal, onStatus, initialVersion)
  } catch (cause) {
    // A saved job can expire or belong to an earlier deployment.
    if (!(cause instanceof LostFoundApiError && cause.code === 'browse_job_not_found')) throw cause
  }
}
