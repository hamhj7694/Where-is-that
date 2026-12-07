import { findIdenticalGalleryFiles } from './gallery-deduplication'
import { GalleryModelChanged, rankConnectedGallery, type GalleryRankCandidate } from './gallery-local-rank'
import { GALLERY_CHANNELS, galleryResultItems, sortGalleryByRank, type GalleryRankMap, type GallerySearchChannel } from './gallery-search-model'
import type { GalleryRankSnapshot } from './history'

type Analysis = 'running' | 'complete' | 'partial' | 'error' | 'stopped'
type ChannelOrder = Record<GallerySearchChannel, string[]>

interface SearchOptions {
  key: string
  recordId: string | null
  signature: string
  query: string
  scope?: string
  reference: File | null
  skipExactPriority?: boolean
  candidates: readonly GalleryRankCandidate[]
  descriptions: string[]
  saved?: GalleryRankSnapshot | null
  save?: (result: GalleryRankSnapshot) => void
}

interface Run {
  key: string
  analysis: Analysis
  hashPending: boolean
  hashChecked: boolean
  ranking: GalleryRankMap
  exact: ReadonlySet<string>
  failed: ReadonlySet<string>
  descriptions: string[]
  error: string
  modelRevision?: string
  restartRequired: boolean
  attempt: number
  latest: ChannelOrder
  displayed: ChannelOrder
  updateAvailable: boolean
}

const emptyOrder = (): ChannelOrder => ({ combined: [], image: [], context: [] })

function sameOrder(first: readonly string[], second: readonly string[]) {
  return first.length === second.length && first.every((id, index) => id === second[index])
}

export function createGallerySearchSession(
  scan = rankConnectedGallery,
  scanExact = findIdenticalGalleryFiles,
) {
  let run: Run | null = null
  let options: SearchOptions | null = null
  let analysisController: AbortController | null = null
  let hashController: AbortController | null = null
  let protecting = false
  const listeners = new Set<() => void>()
  const scrollPositions = new Map<string, number>()
  const scrollAnchors = new Map<string, { href: string; top: number }>()

  function publish(next: Run | null) {
    run = next
    listeners.forEach(listener => listener())
  }

  function update(changes: Partial<Run>) {
    if (!run || !options) return
    const before = run
    const next = { ...run, ...changes }
    if (changes.ranking || changes.exact) {
      const matches = galleryResultItems(options.candidates, next.ranking, next.exact)
      const latest = emptyOrder()
      const displayed = emptyOrder()
      for (const channel of GALLERY_CHANNELS) {
        latest[channel] = sortGalleryByRank(matches, next.ranking, channel, next.exact).map(({ id }) => id)
        // A same-file match can appear before comparison scores. Freeze the first
        // ranked batch, with verified same-file matches at the front.
        const previousSimilar = next.displayed[channel].filter(id => !next.exact.has(id))
        displayed[channel] = previousSimilar.length
          ? [...latest[channel].filter(id => next.exact.has(id)), ...previousSimilar]
          : latest[channel]
      }
      next.latest = latest
      next.displayed = displayed
      // The inbox can show the current rank at any time; this flag is only a notice.
      next.updateAvailable = !!run.displayed.combined.length && (
        run.updateAvailable || GALLERY_CHANNELS.some(channel => !sameOrder(before.latest[channel], latest[channel]))
      )
    }
    publish(next)
  }

  function save() {
    if (!run || !options || run.analysis === 'running' || run.hashPending) return
    const count = Object.keys(run.ranking).length
    if (!count && !run.exact.size) return
    options.save?.({
      signature: options.signature, ranking: run.ranking, count, descriptions: run.descriptions, displayed: run.displayed,
      coverage: {
        failedIds: [...run.failed], exactIds: [...run.exact], modelRevision: run.modelRevision, hashChecked: run.hashChecked,
        state: run.analysis === 'stopped' ? 'stopped' : run.analysis === 'complete' ? 'complete' : 'partial',
      },
    })
  }

  function startHash() {
    const reference = options?.reference
    if (!options || !reference || !run) return
    if (options.skipExactPriority) {
      update({ hashChecked: true })
      return
    }
    const controller = new AbortController()
    const candidates = options.candidates
    hashController?.abort()
    hashController = controller
    const fileIds = new Map(candidates.map(({ file, id }) => [file, id]))
    update({ hashPending: true })
    const current = () => !controller.signal.aborted && hashController === controller && run
    void Promise.resolve().then(() => scanExact(reference, [...fileIds.keys()], controller.signal, file => {
      const active = current()
      const id = fileIds.get(file)
      if (active && id && !active.exact.has(id)) update({ exact: new Set([...active.exact, id]) })
    })).then(() => { if (current()) update({ hashChecked: true }) }).catch(() => {
      // Hash failures leave semantic search available.
    }).finally(() => {
      if (!current()) return
      update({ hashPending: false })
      save()
    })
  }

  function startAnalysis() {
    if (!options || !run) return
    const { query, reference, candidates, scope } = options
    const ranking = run.ranking
    const expected = Object.keys(ranking).length ? run.modelRevision : undefined
    const pending = candidates.filter(({ id }) => !Object.hasOwn(ranking, id))
    if (!pending.length) return
    analysisController?.abort()
    const controller = new AbortController()
    analysisController = controller
    update({ analysis: 'running', error: '', attempt: run.attempt + 1 })
    const current = () => !controller.signal.aborted && analysisController === controller && run
    void Promise.resolve().then(() => scan(query, reference, pending, controller.signal, {
      onReady: modelRevision => { if (current()) update({ modelRevision }) },
      onBatch: batch => {
        const active = current()
        if (!active) return
        const failed = new Set([...active.failed, ...batch.failedIds])
        for (const id of Object.keys(batch.ranking)) failed.delete(id)
        update({ ranking: { ...active.ranking, ...batch.ranking }, failed, error: batch.error || active.error })
      },
    }, expected, scope)).then(() => {
      const active = current()
      if (!active) return
      const count = Object.keys(active.ranking).length
      const analysis = count === candidates.length ? 'complete' : count ? 'partial' : 'error'
      const error = analysis === 'error' && !active.error
        ? '연결한 사진을 읽지 못했어요. 파일을 옮겼다면 사진이나 폴더를 다시 연결해 주세요.'
        : active.error
      update({ analysis, error })
      save()
    }).catch(cause => {
      const active = current()
      if (!active) return
      update({
        analysis: Object.keys(active.ranking).length ? 'partial' : 'error',
        error: cause instanceof Error ? cause.message : '이 기기의 사진 분석에 연결하지 못했어요.',
        restartRequired: cause instanceof GalleryModelChanged,
      })
      save()
    })
  }

  function stop() {
    const active = run
    if (!active) return
    const wasRunning = active.analysis === 'running'
    analysisController?.abort()
    hashController?.abort()
    if (!wasRunning && !active.hashPending) return
    update({ analysis: wasRunning ? 'stopped' : active.analysis, hashPending: false })
    save()
  }

  function clear() {
    analysisController?.abort()
    hashController?.abort()
    options = null
    protecting = false
    if (run) publish(null)
  }

  return {
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    getSnapshot: () => run,
    isProtected: () => protecting,
    scrollPositions,
    scrollAnchors,
    open(next: SearchOptions) {
      if (options?.key === next.key) return
      if (options?.recordId !== next.recordId) stop()
      clear()
      options = next
      const saved = next.saved
      const coverage = saved?.coverage
      publish({
        key: next.key, ranking: saved?.ranking ?? {}, descriptions: saved?.descriptions ?? next.descriptions,
        analysis: coverage?.state ?? (saved ? 'complete' : 'running'), hashPending: false, hashChecked: coverage?.hashChecked ?? false,
        exact: new Set(coverage?.exactIds), failed: new Set(coverage?.failedIds),
        error: '', restartRequired: coverage?.state === 'partial' && !!saved?.count && !coverage.modelRevision,
        modelRevision: coverage?.modelRevision, attempt: 0,
        latest: emptyOrder(), displayed: saved?.displayed ?? emptyOrder(), updateAvailable: false,
      })
      if (saved) update({ ranking: saved.ranking })
      if (!saved || (!coverage?.hashChecked && coverage?.state !== 'stopped')) startHash()
      if (!saved) startAnalysis()
    },
    protect() { if (run?.displayed.combined.length) protecting = true },
    applyLatest(channel: GallerySearchChannel) {
      if (!run || sameOrder(run.displayed[channel], run.latest[channel])) return
      const latest = run.latest
      const displayed = { ...run.displayed, [channel]: latest[channel] }
      const updateAvailable = GALLERY_CHANNELS.some(which => !sameOrder(displayed[which], latest[which]))
      update({ displayed, updateAvailable })
      save()
    },
    retry() {
      if (!run || !options || run.analysis === 'running') return
      if (run.restartRequired || (Object.keys(run.ranking).length > 0 && !run.modelRevision)) {
        // An explicit restart can replace the prior ordering. Scores from different runtimes never merge.
        protecting = false
        update({ ranking: {}, displayed: emptyOrder(), failed: new Set(), ...(options.skipExactPriority ? { exact: new Set<string>() } : {}), modelRevision: undefined, restartRequired: false, updateAvailable: false })
      }
      if (!run.hashChecked && !run.hashPending) startHash()
      startAnalysis()
    },
    stop,
    retainWhile(browsing: boolean, recordId: string | null) {
      if (options && (!browsing || recordId !== options.recordId)) {
        stop()
        clear()
      }
    },
    clearScope() {
      clear()
      scrollPositions.clear()
      scrollAnchors.clear()
    },
  }
}

export type GallerySearchSession = ReturnType<typeof createGallerySearchSession>
