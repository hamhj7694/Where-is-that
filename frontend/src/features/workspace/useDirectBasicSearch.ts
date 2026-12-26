import { useEffect, useRef, useState, type RefObject } from 'react'
import type { BrowserScope } from '../auth/browser-scope'
import { compactFoundItems, startBrowseJob, type BrowseJobStatus, type FoundItem, type LostBrowseFilters } from '../search/lostfound-api'
import { lostFoundKeywordFallback, rankLostFoundKeywordMatches } from '../search/lostfound-keywords'
import { compareDirectCandidates, directDisplayOrder, mergeDirectCandidates, resumeDirectBrowseJob, watchDirectBrowseJob } from '../search/direct-browse-job'

interface BasicState {
  key: string
  items: FoundItem[]
  loading: boolean
  failed: boolean
  partial: boolean
  fallback: string
  jobId?: string
  completedJobId?: string
  version: number
  scanned?: number
}

const initialBasic = (key: string): BasicState => ({
  key, items: [], loading: true, failed: false, partial: false, fallback: '', version: 0,
})

function orderedCandidates(found: FoundItem[], keyword: string, fallback: string) {
  const ranked = [...found].sort(compareDirectCandidates)
  return fallback ? rankLostFoundKeywordMatches(ranked, lostFoundKeywordFallback(keyword).features) : ranked
}

function readBasic(scope: BrowserScope | null, key: string): BasicState {
  try {
    const data = scope && sessionStorage.getItem('geugeo-eodi:direct-basic:' + scope)
    const saved = data ? JSON.parse(data) as BasicState : null
    if (saved?.key === key && Array.isArray(saved.items)) return saved
  } catch { /* Browser storage is optional. */ }
  return initialBasic(key)
}

export function useDirectBasicSearch(
  scope: BrowserScope | null, key: string, keyword: string, filters: LostBrowseFilters, enabled: boolean,
  beforeChange: () => void, protectedView: RefObject<boolean>,
) {
  const [state, setState] = useState(() => readBasic(scope, key))
  const [retry, setRetry] = useState(0)
  const latest = useRef(state)

  useEffect(() => {
    if (!scope || !enabled) return
    const controller = new AbortController()
    const signal = controller.signal
    let current = latest.current.key === key ? latest.current : initialBasic(key)
    if (!current.loading && !current.failed) return

    const commit = (next: BasicState) => {
      if (signal.aborted) return
      beforeChange()
      latest.current = next
      setState(next)
      try {
        sessionStorage.setItem('geugeo-eodi:direct-basic:' + scope,
          JSON.stringify({ ...next, items: compactFoundItems(next.items) }))
      } catch { /* Browser storage is optional. */ }
    }
    const fallback = lostFoundKeywordFallback(keyword)
    const order = (found: FoundItem[]) => {
      const sorted = orderedCandidates(found, keyword, current.fallback)
      if (!protectedView.current && !current.loading) return sorted
      const byId = new Map(sorted.map(item => [item.id, item]))
      return directDisplayOrder(latest.current.items.map(item => item.id), sorted).map(id => byId.get(id)!)
    }
    const receive = (update: BrowseJobStatus) => {
      const scanned = Math.max(current.scanned ?? 0, update.scanned ?? 0) || undefined
      const changes = update.candidateChanges
      if (!changes?.length && scanned === current.scanned) return
      current = {
        ...current, version: update.resultVersion ?? current.version,
        scanned, items: changes?.length ? order(mergeDirectCandidates(current.items, changes)) : current.items,
      }
      commit(current)
    }
    const run = async () => {
      try {
        if (current.key !== latest.current.key || current.failed) {
          current = { ...current, loading: true, failed: false, jobId: undefined, version: 0, scanned: undefined }
          commit(current)
        }
        for (;;) {
          let status = current.jobId
            ? await resumeDirectBrowseJob(current.jobId, signal, receive, current.version)
            : undefined
          if (signal.aborted) return
          if (!status) {
            const job = await startBrowseJob(current.fallback || keyword,
              1, 40, undefined, filters, 200, 0, undefined, 'basic', undefined, undefined, signal)
            if (signal.aborted) return
            current = { ...current, jobId: job.jobId, version: 0 }
            commit(current)
            status = await watchDirectBrowseJob(job, signal, receive)
          }
          if (!status || signal.aborted) return
          if (status.status === 'error' || !status.result) {
            // A terminal error may contain the last successful page.
            if (status.candidateChanges?.length) current = {
              ...current, items: order(mergeDirectCandidates(current.items, status.candidateChanges)),
            }
            throw new Error('일반 검색을 완료하지 못했어요.')
          }
          const result = status.result
          const found = mergeDirectCandidates(current.items, result.allItems?.length ? result.allItems : result.items)
          if (!found.length && !current.fallback && fallback.keyword) {
            current = { ...current, fallback: fallback.keyword, jobId: undefined, version: 0, scanned: undefined, partial: result.errors.length > 0 }
            commit(current)
            continue
          }
          commit({ ...current, items: order(found), loading: false, jobId: undefined, completedJobId: status.jobId,
            scanned: result.scanned, partial: current.partial || result.errors.length > 0 })
          return
        }
      } catch {
        commit({ ...current, failed: true, loading: false, jobId: undefined })
      }
    }
    queueMicrotask(() => { if (!signal.aborted) void run() })
    return () => controller.abort()
  }, [beforeChange, enabled, filters, key, keyword, protectedView, retry, scope])

  const { items, loading, failed, partial, fallback } = state.key === key ? state : initialBasic(key)
  const latestItems = orderedCandidates(items, keyword, fallback)
  const scanned = state.key === key ? state.scanned : undefined
  const completedJobId = state.key === key ? state.completedJobId : undefined
  function applyLatest() {
    const previous = latest.current
    if (previous.key !== key || previous.items.length < 2) return
    const sorted = orderedCandidates(previous.items, keyword, previous.fallback)
    if (previous.items.every((item, index) => item.id === sorted[index].id)) return
    beforeChange()
    const next = { ...previous, items: sorted }
    latest.current = next
    setState(next)
    try {
      if (scope) sessionStorage.setItem('geugeo-eodi:direct-basic:' + scope,
        JSON.stringify({ ...next, items: compactFoundItems(next.items) }))
    } catch { /* Browser storage is optional. */ }
  }
  return { items, latestItems, loading, failed, partial, fallback, scanned, completedJobId, applyLatest, retry: () => setRetry(value => value + 1) }
}
