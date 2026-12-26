import { beginSearch, useSearchMeasurement } from '../feedback/search-metrics'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type MouseEvent } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useBrowserScope, type BrowserScope } from '../auth/browser-scope'
import { readLostResultFilters } from '../search/lost-result-model'
import {
  compactFoundItems, foundCandidateId, LostFoundApiError, rankBasicBrowseCandidates, startBrowseJob, toCandidate,
  type BrowsePayload, type FoundItem, type LostBrowseFilters, type LostSearchHints,
  type PublicPeriodCursor, type PublicSearchCoverage,
} from '../search/lostfound-api'
import AutomaticPublicKnowledge, { knowledgeVisual, mergeKnowledgeRows, preparePublicKnowledge, type KnowledgePatch, type PreparedPublicKnowledge } from '../search/AutomaticPublicKnowledge'
import { prepareAiSearch } from '../search/ai-search-api'
import { copy } from '../search/copy'
import { criteriaFromPlan, criteriaLabels, criteriaToHints, EMPTY_SEARCH_CRITERIA, hasSearchCriteria, normalizeCriteria, type AiSearchCriteria } from '../search/ai-match-model'
import { PUBLIC_AUTO_ROUNDS, publicDatePriority, publicSearchPosition } from '../search/public-search-work'
import { SearchMotion, SearchWaitStopped, type SearchProgressMetric } from '../motion/SearchMotion'
import { useSearchRankProtection } from '../motion/useSearchNavigation'
import { captureResultAnchor, firstRenderedResult, scrollToFirstResult, type ResultAnchor } from '../motion/loading-exit'
import { useReducedMotion } from '../motion/useReducedMotion'
import { compareDirectCandidates, mergeDirectCandidates, resumeDirectBrowseJob, watchDirectBrowseJob } from '../search/direct-browse-job'
import { useDirectBasicSearch } from './useDirectBasicSearch'
import { EmptyState, FoundCard, PageHeading, Pagination, RetryButton } from './components'
import { useAddedSearchCandidates } from './useAddedSearchCandidates'
import { useResultCardReadIds } from './ReadResultCards'
import { SearchCandidateInbox } from './SearchCandidateInbox'
import { useRecentVisit } from '../discovery/RecentViews'
import { OFFICIAL_SEARCH_URL } from './data'
import DirectBasicResults from './DirectBasicResults'
import LostResultFilters from './LostResultFilters'
import { useDiagnosticState, useRecordEvent } from '../feedback/diagnostics'
import PublicSearchScope from './PublicSearchScope'
import '../../styles/gallery-search.css'
import '../../styles/lost-results.css'
import '../../styles/direct-search.css'

const API_ROWS = 40
const JOB_STORAGE_KEY = 'geugeo-eodi:direct-browse-job'
const SEARCH_POLICY = 6
const VIEW_STORAGE_KEY = 'geugeo-eodi:direct-result-view'
// 상세 페이지 갔다가 돌아오면 마지막으로 본 검색 결과를 그대로 되살린다.
const LAST_SEARCH_KEY = 'geugeo-eodi:direct-last-search'

/** 일반 검색은 공개 원문만, AI 검색은 조건 해석과 사진 분석까지 진행한다. */
type SearchMode = 'basic' | 'ai'
type CardPosition = { back: string; href: string; top: number; scroll: number }

interface StoredJob {
  jobId: string
  keyword: string
  reloadToken: number
  /** 더 찾아보기로 건너뛴 사진 수. 새로고침 후에도 이어볼 위치를 기억한다. */
  skipVisual: number
  /** 현재 페이지 밖에서 찾은 사진 점수까지 이어받는다. */
  priorVisualScores?: Record<string, number>
  mode?: SearchMode
  /** AI가 해석한 단서와 사용자가 고른 필터를 포함한 조회 키. */
  searchKey?: string
}

/** AI 해석 전에 시작한 원문 조회를 조건이 생긴 뒤에도 재사용하지 않도록 구분한다. */
export function browseSearchKey(hints: LostSearchHints, filters: LostBrowseFilters): string {
  return JSON.stringify({ hints, filters, policy: SEARCH_POLICY })
}

export function canResumeBrowseJob(
  stored: StoredJob | null,
  searchKey: string,
  keyword: string,
  mode: SearchMode,
  reloadToken: number,
  skipVisual: number,
): boolean {
  return Boolean(stored && stored.keyword === keyword
    && (stored.mode ?? 'ai') === mode
    && stored.reloadToken === reloadToken
    && stored.skipVisual === skipVisual
    && stored.searchKey === searchKey)
}

function readStoredJob(scope: BrowserScope | null): StoredJob | null {
  if (!scope) return null
  try {
    const raw = window.localStorage.getItem(JOB_STORAGE_KEY + ':' + scope)
    if (!raw) return null
    const value = JSON.parse(raw) as Partial<StoredJob>
    return typeof value.jobId === 'string' && typeof value.keyword === 'string' ? value as StoredJob : null
  } catch {
    return null
  }
}

function writeStoredJob(scope: BrowserScope | null, job: StoredJob) {
  if (!scope) return
  try { window.localStorage.setItem(JOB_STORAGE_KEY + ':' + scope, JSON.stringify(job)) } catch { /* 저장 불가면 무시 */ }
}

function clearStoredJob(scope: BrowserScope | null) {
  if (!scope) return
  try { window.localStorage.removeItem(JOB_STORAGE_KEY + ':' + scope) } catch { /* 무시 */ }
}

interface LiveState {
  raw: FoundItem[]
  total: number
  scanned: number
  scanLimitReached: boolean
  criteriaApplied: boolean
  visualScanned: number
  visualMore: boolean
  visualRetryable?: number
  visualIncomplete?: boolean
  visualComparedTotal?: number
  visualAvailable?: number
  visualUnattempted?: number
  hasMore?: boolean
  coverage?: PublicSearchCoverage
  periodCursor?: PublicPeriodCursor
  visualScores: Record<string, number>
  loading: boolean
  error: string | null
  partial: boolean
  jobId?: string
  visualOffset?: number
  extensionError?: string
  nextRoundPending?: boolean
  automaticRounds?: number
}
const initialLive = (loading: boolean): LiveState => ({
  raw: [], total: 0, scanned: 0, scanLimitReached: false,
  criteriaApplied: false, visualScanned: 0, visualMore: false, visualScores: {},
  loading, error: null, partial: false,
})

export function mergeDirectBrowseItems(previous: readonly FoundItem[], ranked: readonly FoundItem[]) {
  // 서버의 새 순위를 쓰고, 만료된 작업이나 조회 실패로 빠진 기존 결과를 뒤에 남긴다.
  const rankedIds = new Set(ranked.map(item => item.id))
  return mergeDirectCandidates(ranked, previous.filter(item => !rankedIds.has(item.id)))
}

/**
 * 사진 점수는 같은 검색을 이어볼 때만 되살린다.
 * 검색어를 바꾸면 이전 결과가 아직 화면 상태에 남아 있으므로, 여기서 걸러주지 않으면
 * 전혀 다른 물건에 이전 검색의 "사진 특징 90점"이 붙는다.
 */
export function priorScoresForSearch(
  stored: StoredJob | null,
  live: LiveState,
  continuation: boolean,
): Record<string, number> {
  if (!continuation) return {}
  const scores: Record<string, number> = { ...(stored?.priorVisualScores ?? {}) }
  for (const [id, score] of Object.entries(live.visualScores ?? {})) {
    if (score > 0) scores[id] = score
  }
  for (const item of live.raw) {
    if (item.visualScore && item.visualScore > 0) scores[item.id] = item.visualScore
  }
  return scores
}

interface StoredSearch {
  keyword: string
  input: string
  page: number
  params: string
  mode?: SearchMode
  live: LiveState
  criteria: AiSearchCriteria
  policy?: number
  aiDates: { from: string; to: string }
  aiRegion?: string
  aiCategory?: string
  /** AI가 더 알아보라고 한 장소 질문과 이미 답한 질문. */
  aiQuestions?: string[]
  answeredQuestions?: string[]
  analyzedKeyword: string
  reloadToken?: number
  skipVisual: number
  continuing?: boolean
  stopped?: boolean
  basicAttempt?: number
  viewOrder?: string[]
  resultGeneration?: number
  visualProgress: { scanned: number; total: number }
}

function readStoredSearch(scope: BrowserScope | null): StoredSearch | null {
  if (!scope) return null
  try {
    const raw = window.sessionStorage.getItem(LAST_SEARCH_KEY + ':' + scope)
    if (!raw) return null
    const value = JSON.parse(raw) as StoredSearch
    if (typeof value.keyword !== 'string' || !value.live || !Array.isArray(value.live.raw)) return null
    if (value.policy === SEARCH_POLICY) return value
    return { ...value, policy: SEARCH_POLICY, live: initialLive(true), analyzedKeyword: '', skipVisual: 0,
      continuing: false, stopped: false, viewOrder: undefined, visualProgress: { scanned: 0, total: 0 } }
  } catch {
    return null
  }
}

function writeStoredSearch(scope: BrowserScope | null, value: StoredSearch) {
  if (!scope) return
  try { window.sessionStorage.setItem(LAST_SEARCH_KEY + ':' + scope, JSON.stringify(value)) } catch { /* 저장 불가면 무시 */ }
}

function clearStoredSearch(scope: BrowserScope | null) {
  if (!scope) return
  try { window.sessionStorage.removeItem(LAST_SEARCH_KEY + ':' + scope) } catch { /* 무시 */ }
}

export default function DirectSearchPage() {
  const scope = useBrowserScope()
  const [restored] = useState(() => readStoredSearch(scope))
  const [params, setParams] = useSearchParams()
  const [input, setInput] = useState(restored?.input ?? '')
  const [keyword, setKeyword] = useState(restored?.keyword ?? '')
  const [mode, setMode] = useState<SearchMode>(restored?.mode ?? 'ai')
  const [selectedMode, setSelectedMode] = useState<SearchMode>(mode)
  const isAiSearch = mode === 'ai' && Boolean(keyword)
  const [live, setLive] = useState<LiveState>(() =>
    restored
      ? { ...restored.live, nextRoundPending: false, visualOffset: restored.live.visualOffset ?? restored.skipVisual }
      : initialLive(true),
  )
  const latestView = useRef(live)
  useLayoutEffect(() => { latestView.current = live })
  const [reloadToken, setReloadToken] = useState(restored?.reloadToken ?? 0)
  const [stopped, setStopped] = useState(restored?.stopped ?? false)
  const [basicAttempt, setBasicAttempt] = useState(restored?.basicAttempt ?? 0)
  const [localBasicRetry, setLocalBasicRetry] = useState(false)
  const controls = useRef<HTMLDivElement>(null)
  const results = useRef<HTMLDivElement>(null)
  const reducedMotion = useReducedMotion()
  const resultAnchor = useRef<ResultAnchor | undefined>(undefined)
  const frameAnchor = useRef<ResultAnchor | undefined>(undefined)
  const protectedView = useRef(Boolean(restored?.viewOrder))
  const pinnedOrder = useRef(Boolean(restored?.viewOrder || restored?.live.loading && restored.page > 1))
  const currentOrder = useRef(restored?.viewOrder ?? restored?.live.raw.map(item => item.id) ?? [])
  const [viewOrder, setViewOrder] = useState(currentOrder.current)
  const capture = useCallback(() => {
    const anchor = captureResultAnchor(results.current)
    frameAnchor.current ??= anchor
    resultAnchor.current = anchor
  }, [])
  useLayoutEffect(() => {
    const anchor = frameAnchor.current
    frameAnchor.current = undefined
    if (!anchor?.element.isConnected) return
    const shift = anchor.element.getBoundingClientRect().top - anchor.top
    if (Math.abs(shift) > .55) window.scrollBy({ top: shift, behavior: 'instant' })
  })
  // '더 찾아보기'를 누를 때마다 이미 본 사진 수를 더해 더 오래된 사진부터 다시 조회한다.
  const [skipVisual, setSkipVisual] = useState(restored?.skipVisual ?? 0)
  const [visualProgress, setVisualProgress] = useState(restored?.visualProgress ?? { scanned: 0, total: 0 })
  const [aiDates, setAiDates] = useState<{ from: string; to: string }>(restored?.aiDates ?? { from: '', to: '' })
  const [aiRegion, setAiRegion] = useState(restored?.aiRegion ?? '')
  const [aiCategory, setAiCategory] = useState(restored?.aiCategory ?? '')
  const [aiQuestions, setAiQuestions] = useState<string[]>(restored?.aiQuestions ?? [])
  const [answeredQuestions, setAnsweredQuestions] = useState<string[]>(restored?.answeredQuestions ?? [])
  const answeredRef = useRef<string[]>(restored?.answeredQuestions ?? [])
  const [questionDraft, setQuestionDraft] = useState('')
  const [criteria, setCriteria] = useState<AiSearchCriteria>(normalizeCriteria(restored?.criteria))
  const [aiBusy, setAiBusy] = useState(false)
  // 분석이 끝난 검색어만 조회한다. AI 응답 전 원문 검색이 먼저 실행돼 깜빡이는 것을 막는다.
  const [analyzedKeyword, setAnalyzedKeyword] = useState(restored?.analyzedKeyword ?? '')
  const [preparedKnowledge, setPreparedKnowledge] = useState<{ query: string; fact: PreparedPublicKnowledge } | null>(null)
  const publicFact = preparedKnowledge?.query === keyword ? preparedKnowledge.fact : undefined
  // 복원한 결과가 있으면 분석·조회를 건너뛴다. effect 안에서 플래그를 소비하면
  // StrictMode의 두 번째 실행에서 재검색되므로 사용자 액션에서만 지운다.
  const restoreAiRef = useRef<string | null>(
    restored && restored.keyword && restored.analyzedKeyword === restored.keyword ? restored.keyword : null,
  )
  // 페이지는 표시용이므로 상세에서 돌아와 다른 페이지여도 같은 결과로 본다.
  const restoredSearchSignature = (() => {
    if (!restored) return null
    const saved = new URLSearchParams(restored.params)
    saved.delete('page')
    return `${restored.keyword}|${saved.toString()}|${restored.mode ?? 'ai'}`
  })()
  const restoreSearchRef = useRef<string | null>(restored?.live.loading ? null : restoredSearchSignature)
  const resolvedResults = useRef<string | null>(restoreSearchRef.current)
  const resumeSnapshot = useRef(restored?.live.loading ? restoredSearchSignature : null)
  const continuationRef = useRef<string | null>(restored?.continuing ? restoredSearchSignature : null)
  const manualContinuation = useRef(false)
  const photoRetry = useRef(false)
  const pageParam = params.get('page')
  const pages = Math.max(1, Math.ceil(viewOrder.length / API_ROWS))
  const requestedPage = pageParam && /^[0-9]+$/.test(pageParam) ? Number(pageParam) : 1
  const page = Math.max(1, Math.min(requestedPage, pages))
  const back = '/direct-search' + (params.size ? '?' + params.toString() : '')

  // AI 분석은 검색어가 바뀔 때만 한다. 필터 변경은 서버 조회만 다시 트리거한다.
  useEffect(() => {
    if (!scope || stopped) return
    setPreparedKnowledge(null)
    if (!keyword) {
      setCriteria(EMPTY_SEARCH_CRITERIA)
      setAiDates({ from: '', to: '' })
      setAiRegion('')
      setAiCategory('')
      setAiQuestions([])
      setQuestionDraft('')
      setSkipVisual(0)
      setAiBusy(false)
      setAnalyzedKeyword('')
      return
    }
    if (restoreAiRef.current === keyword) {
      setAiBusy(false)
      return
    }
    // 일반 검색은 조건 해석·사진 분석 없이 입력한 말로 공개 목록만 조회한다.
    if (mode === 'basic') {
      setCriteria(EMPTY_SEARCH_CRITERIA)
      setAiDates({ from: '', to: '' })
      setAiRegion('')
      setAiCategory('')
      setAiQuestions([])
      setQuestionDraft('')
      setSkipVisual(0)
      setAnalyzedKeyword(keyword)
      setAiBusy(false)
      return
    }
    const controller = new AbortController()
    setAiBusy(true)
    setSkipVisual(0)
    void Promise.resolve().then(() => prepareAiSearch('direct', keyword, [], {}, controller.signal))
      .then(async plan => {
        if (controller.signal.aborted) return
        const fact = plan?.intent?.publicLookupRecommended
          ? await preparePublicKnowledge(keyword, controller.signal).catch(() => null) : null
        if (controller.signal.aborted) return
        const nextCriteria = criteriaFromPlan(plan, keyword)
        const visualHint = fact?.visualHint?.trim()
        setCriteria(visualHint ? { ...nextCriteria, imageFeatures: [...new Set([visualHint, ...nextCriteria.imageFeatures])].slice(0, 8) } : nextCriteria)
        setPreparedKnowledge(fact ? { query: keyword, fact } : null)
        // 추정 기간은 기본 기간을 대체할 수 있고, 분류·장소는 검색 단서다.
        setAiDates({ from: plan?.filters?.fromDate || '', to: plan?.filters?.toDate || '' })
        setAiRegion(plan?.filters?.region || '')
        setAiCategory(plan?.filters?.category || '')
        setAiQuestions((plan?.clarificationQuestions ?? []).filter(
          question => question.trim() && !answeredRef.current.includes(question.trim()),
        ).slice(0, 3))
        setQuestionDraft('')
        setAnalyzedKeyword(keyword)
      })
      .catch(() => {
        if (controller.signal.aborted) return
        // AI가 실패해도 원문으로 검색한다.
        setCriteria(EMPTY_SEARCH_CRITERIA)
        setAiDates({ from: '', to: '' })
        setAiRegion('')
        setAiCategory('')
        setAiQuestions([])
        setAnalyzedKeyword(keyword)
      })
      .finally(() => { if (!controller.signal.aborted) setAiBusy(false) })
    return () => controller.abort()
  }, [keyword, mode, scope, stopped])

  const hints = useMemo<LostSearchHints>(() => ({
    ...(mode === 'ai' ? { selectivePhotos: true } : {}),
    ...criteriaToHints(mode === 'basic' ? EMPTY_SEARCH_CRITERIA : criteria),
    ...(mode === 'ai' && (aiDates.from || aiDates.to) ? { fromDate: aiDates.from, toDate: aiDates.to } : {}),
    ...(mode === 'ai' && aiCategory ? { itemCategory: aiCategory } : {}),
  }), [mode, criteria, aiDates.from, aiDates.to, aiCategory])
  // 페이지는 화면 표시용이다. 필터 객체가 페이지 때문에 바뀌면 다시 조회하므로 key에서 뺀다.
  const filterKey = useMemo(() => {
    const next = new URLSearchParams(params)
    next.delete('page')
    return next.toString()
  }, [params])
  const filters = useMemo<LostBrowseFilters>(() => {
    const { category, color, region, from, to } = readLostResultFilters(new URLSearchParams(filterKey))
    return { category, color, region, from, to }
  }, [filterKey])
  const searchKey = useMemo(() => browseSearchKey(hints, filters), [hints, filters])
  const resultSignature = `${keyword}|${filterKey}|${mode}`
  const searchGeneration = useRef(restored?.resultGeneration ?? 0)
  const knowledgeScope = JSON.stringify([resultSignature, scope, searchGeneration.current])
  const knowledgeState = useRef<{ scope: string; patch: KnowledgePatch } | null>(null)
  const mainIdentity = useRef(resultSignature)
  useLayoutEffect(() => {
    if (mainIdentity.current === resultSignature) return
    mainIdentity.current = resultSignature
    restoreSearchRef.current = null
    resumeSnapshot.current = null
    continuationRef.current = null
    protectedView.current = false
    pinnedOrder.current = false
    currentOrder.current = []
    setViewOrder([])
    setLive(initialLive(true))
    setStopped(false)
    setLocalBasicRetry(false)
    setVisualProgress({ scanned: 0, total: 0 })
  }, [resultSignature])
  const basicKey = JSON.stringify([keyword, filterKey, basicAttempt])
  const basic = useDirectBasicSearch(scope, basicKey, keyword, filters, isAiSearch && !stopped && analyzedKeyword === keyword, capture, protectedView)
  const basicAiCandidates = useRef<{ scope: string; items: FoundItem[] } | null>(null)
  const candidateUpdates = useAddedSearchCandidates(
    knowledgeScope + ':primary', live.raw.map(foundCandidateId),
    !!keyword && mainIdentity.current === resultSignature && live.raw.length > 0,
  )
  const basicCandidateUpdates = useAddedSearchCandidates(
    knowledgeScope + ':basic:' + basicKey, basic.items.map(foundCandidateId),
    isAiSearch && (!basic.loading || basic.items.length > 0),
  )
  const currentSearch = useRef<AbortController | null>(null)
  const saveCurrent = useRef<((value: LiveState, stopped?: boolean) => void) | null>(null)

  function withBasicAiCandidates(next: LiveState) {
    const supplemental = basicAiCandidates.current
    if (supplemental?.scope !== knowledgeScope || !supplemental.items.length) return next
    const raw = mergeDirectCandidates(supplemental.items, next.raw).sort((a, b) =>
      publicDatePriority(a.foundDate, next.coverage) - publicDatePriority(b.foundDate, next.coverage)
      || compareDirectCandidates(a, b))
    return { ...next, raw, total: raw.length, error: null, extensionError: next.extensionError || next.error || undefined }
  }

  function updateView(next: LiveState) {
    next = withBasicAiCandidates(next)
    const knowledge = knowledgeState.current?.scope === knowledgeScope ? knowledgeState.current.patch : undefined
    if (knowledge) {
      const tier = (item: FoundItem) => Math.min(item.matchTier ?? 5,
        (knowledge.annotations[item.id]?.contextTier ?? 0) >= 2 ? 1 : 5)
      const score = (item: FoundItem) => knowledge.annotations[item.id]?.contextTier === -1
        ? 0 : knowledge.annotations[item.id]?.contextScore ?? 0
      const merged = [...mergeKnowledgeRows(next.raw, knowledge)].sort((a, b) => {
        return publicDatePriority(a.foundDate, next.coverage) - publicDatePriority(b.foundDate, next.coverage)
          || tier(a) - tier(b) || score(b) - score(a)
          || knowledgeVisual(knowledge.annotations, b.id) - knowledgeVisual(knowledge.annotations, a.id)
          || compareDirectCandidates(a, b)
      })
      next = { ...next, raw: merged, total: merged.length }
    }
    capture()
    // Freeze the first visible batch for this search. Later arrivals stay in the
    // candidate inbox, so the result grid and its page boundaries do not grow.
    const order = keyword && currentOrder.current.length ? currentOrder.current : next.raw.map(item => item.id)
    currentOrder.current = order
    setViewOrder(order)
    setLive(next)
  }

  // 검색은 서버에 맡기고, 돌아오면 저장한 작업 ID로 결과를 이어받는다.
  useEffect(() => {
    if (!scope || stopped || restoreSearchRef.current === resultSignature) return
    const previous = continuationRef.current === resultSignature ? live : null
    const retryingPhotos = !!previous && photoRetry.current
    const resume = resumeSnapshot.current === resultSignature
    if (!previous) continuationRef.current = null
    const offset = previous ? skipVisual : 0
    const pending = previous || resume
      ? { ...(previous ?? live), loading: true, error: null, extensionError: undefined }
      : initialLive(true)
    const remember = (value: LiveState, stopped = false) => {
      value = withBasicAiCandidates(value)
      writeStoredSearch(scope, {
        keyword, input, page, params: params.toString(), mode,
        live: { ...value, raw: compactFoundItems(value.raw) },
        policy: SEARCH_POLICY, criteria, aiDates, aiRegion, aiCategory, aiQuestions, answeredQuestions,
        analyzedKeyword, reloadToken, skipVisual: offset, continuing: Boolean(previous && value.loading),
        visualProgress, stopped, basicAttempt, resultGeneration: searchGeneration.current,
        viewOrder: currentOrder.current.length ? currentOrder.current : undefined,
      })
    }
    saveCurrent.current = remember
    remember(pending)
    if (keyword && analyzedKeyword !== keyword) return
    const controller = new AbortController()
    const signal = controller.signal
    currentSearch.current = controller
    let latest = pending
    let visualVersion = 0
    resolvedResults.current = null
    updateView(pending)
    if (!resume) setVisualProgress({ scanned: 0, total: 0 })

    const clearIfCurrent = (jobId: string) => {
      if (readStoredJob(scope)?.jobId === jobId) clearStoredJob(scope)
    }
    const previousRounds = previous?.automaticRounds ?? 0
    const nextRound = retryingPhotos ? previousRounds : (manualContinuation.current ? 0 : previousRounds) + 1
    manualContinuation.current = false
    const finish = (payload: BrowsePayload, jobId: string) => {
      if (signal.aborted) return
      clearIfCurrent(jobId)
      // 서버가 필터·AI 분석을 마친 전체 후보를 한 번에 준다. 페이지는 화면에서 자른다.
      const ranked = payload.allItems?.length ? payload.allItems : payload.items
      const allRaw = mergeDirectBrowseItems(latest.raw, ranked).sort((a, b) =>
        publicDatePriority(a.foundDate, payload.coverage ?? undefined) - publicDatePriority(b.foundDate, payload.coverage ?? undefined)
        || compareDirectCandidates(a, b))
      const photoTotal = payload.visualComparedTotal ?? ((previous?.visualComparedTotal ?? previous?.visualScanned ?? 0) + (payload.visualScanned ?? 0))
      const cursorAdvanced = publicSearchPosition(previous?.periodCursor) !== publicSearchPosition(payload.periodCursor)
      const photoProgressed = previous && (photoTotal > (previous.visualComparedTotal ?? previous.visualScanned)
        || (payload.visualUnattempted != null && previous.visualUnattempted !== undefined
          && payload.visualUnattempted < previous.visualUnattempted))
      const morePhotos = payload.visualUnattempted != null ? payload.visualUnattempted > 0
        : !!payload.visualMore && (payload.visualScanned ?? 0) > 0
      const stalled = !retryingPhotos && previous && (payload.hasMore || morePhotos) && !cursorAdvanced && !photoProgressed
      const continuePeriod = mode === 'ai' && !!keyword && !!payload.periodCursor
        && !retryingPhotos && !payload.errors.length && !stalled && nextRound < PUBLIC_AUTO_ROUNDS && !!(payload.hasMore || morePhotos)
      const value: LiveState = {
        raw: allRaw,
        total: allRaw.length,
        scanned: Math.max(previous?.scanned ?? 0, payload.scanned),
        scanLimitReached: payload.scanLimitReached,
        criteriaApplied: payload.criteriaApplied,
        visualScanned: payload.visualScanned ?? 0,
        visualComparedTotal: photoTotal,
        visualAvailable: payload.visualAvailable ?? undefined,
        visualUnattempted: payload.visualUnattempted ?? undefined,
        extensionError: stalled ? '공개 목록의 다음 위치를 확인하지 못했어요.' : undefined,
        nextRoundPending: continuePeriod,
        automaticRounds: nextRound,
        visualMore: payload.visualMore ?? false,
        visualRetryable: payload.visualRetryable,
        visualIncomplete: payload.visualIncomplete,
        hasMore: payload.hasMore ?? undefined,
        coverage: payload.coverage ?? undefined,
        periodCursor: payload.periodCursor ?? undefined,
        visualScores: { ...latest.visualScores, ...payload.visualScores },
        loading: false,
        error: null,
        partial: payload.errors.length > 0,
        jobId,
        visualOffset: offset,
      }
      resolvedResults.current = resultSignature
      photoRetry.current = false
      continuationRef.current = null
      updateView(value)
      remember(value)
      // Continue only a submitted AI period search. Opening a saved search does not start a scan.
      if (continuePeriod) {
        continuationTimer = window.setTimeout(() => {
          if (signal.aborted || continuationRef.current || currentSearch.current !== controller) return
          continuationRef.current = resultSignature
          setSkipVisual(Math.min(600, offset + (payload.visualScanned ?? 0)))
          setReloadToken(token => token + 1)
        }, 250)
      }
    }
    const fail = (message: string, jobId?: string) => {
      if (signal.aborted) return
      if (jobId) clearIfCurrent(jobId)
      photoRetry.current = false
      const retain = latest.raw.length > 0
      const value: LiveState = {
        ...latest, loading: false, nextRoundPending: false, jobId: previous?.jobId, error: retain || previous ? null : message,
        extensionError: retain || previous ? message : undefined,
      }
      continuationRef.current = null
      resolvedResults.current = resultSignature
      updateView(value)
      remember(value)
    }
    const receive = (status: NonNullable<Awaited<ReturnType<typeof watchDirectBrowseJob>>>) => {
      if (status.visualTotal) {
        setVisualProgress(old => old.scanned === status.visualScanned && old.total === status.visualTotal
          ? old : { scanned: status.visualScanned ?? 0, total: status.visualTotal ?? 0 })
      }
      const changes = status.candidateChanges ?? status.photoMatches ?? []
      const scanned = Math.max(latest.scanned, status.scanned ?? 0)
      if (status.resultVersion !== undefined && status.resultVersion === visualVersion && !changes.length && latest.scanned === scanned) return
      visualVersion = status.resultVersion ?? visualVersion
      if (!changes.length && latest.scanned === scanned) return
      const raw = mergeDirectCandidates(latest.raw, changes).sort((a, b) =>
        publicDatePriority(a.foundDate, latest.coverage) - publicDatePriority(b.foundDate, latest.coverage)
        || compareDirectCandidates(a, b))
      latest = { ...latest, raw, total: raw.length, scanned }
      updateView(latest)
      remember(latest)
    }
    const begin = async () => {
      let activeJobId: string | undefined
      try {
        const stored = readStoredJob(scope)
        // AI 해석 전 원문 조회 작업을 조건이 생긴 뒤에도 이어 쓰면 지갑 대신
        // 검은색 휴대폰·가방이 섞인다. 조회 조건이 같을 때만 작업을 재사용한다.
        const resumable = canResumeBrowseJob(stored, searchKey, keyword, mode, reloadToken, offset)
        // 더 찾아보기·작업 이어받기·새로고침처럼 같은 검색을 계속할 때만 점수를 되살린다.
        // 새 검색어에서는 이전 결과가 화면에 남아 있어도 점수를 절대 넘기지 않는다.
        const prior = priorScoresForSearch(resumable ? stored : null, live, resumable || Boolean(previous))
        const priorVisualScores = Object.fromEntries(Object.entries(prior).sort((a, b) => b[1] - a[1]).slice(0, 200))
        activeJobId = resumable ? stored?.jobId : undefined
        if (activeJobId) resumeSnapshot.current = null
        let status = activeJobId ? await resumeDirectBrowseJob(activeJobId, signal, receive) : undefined
        if (signal.aborted) return
        if (!status) {
          if (activeJobId) clearIfCurrent(activeJobId)
          visualVersion = 0
          // page는 캐시 키와 무관하다. 처음 한 번만 전체를 조회한다.
          const job = await startBrowseJob(keyword, 1, API_ROWS, hints, filters, 200, offset, priorVisualScores, mode, previous?.jobId,
            keyword || filters.from || filters.to ? { cursor: previous?.periodCursor, retryPhotos: retryingPhotos || undefined } : undefined, controller.signal)
          if (signal.aborted) return
          activeJobId = job.jobId
          resumeSnapshot.current = null
          writeStoredJob(scope, {
            jobId: job.jobId, keyword, reloadToken, skipVisual: offset, mode, searchKey,
            priorVisualScores,
          })
          status = await watchDirectBrowseJob(job, signal, receive)
        }
        if (!status || signal.aborted) return
        if (status.status === 'done' && status.result) {
          if (status.visualTotal) setVisualProgress({ scanned: status.result.visualScanned ?? 0, total: status.visualTotal })
          finish(status.result, status.jobId)
        } else {
          receive(status)
          fail(status.error ?? '검색 결과를 확인하지 못했어요.', status.jobId)
        }
      } catch (cause) {
        const missing = cause instanceof LostFoundApiError && cause.code === 'browse_job_not_found'
        if (!signal.aborted) fail(cause instanceof Error && cause.message ? cause.message : '검색을 시작하지 못했어요.', missing ? activeJobId : undefined)
      }
    }
    let continuationTimer: number | undefined
    queueMicrotask(() => { if (!signal.aborted) void begin() })
    return () => {
      window.clearTimeout(continuationTimer)
      controller.abort()
      if (currentSearch.current === controller) currentSearch.current = null
    }
  }, [keyword, reloadToken, skipVisual, hints, filters, searchKey, analyzedKeyword, mode, scope, stopped])

  useEffect(() => {
    const jobId = basic.completedJobId
    if (!isAiSearch || stopped || !jobId || analyzedKeyword !== keyword || filters.from || filters.to) return
    const controller = new AbortController()
    void rankBasicBrowseCandidates(jobId, keyword, hints, filters, controller.signal).then(items => {
      if (controller.signal.aborted || !items.length) return
      basicAiCandidates.current = { scope: knowledgeScope, items }
      const next = withBasicAiCandidates(latestView.current)
      updateView(next)
      saveSearchView(next, false)
    }).catch(() => {
      // The independent AI and general searches can still show their own results.
    })
    return () => controller.abort()
  }, [isAiSearch, stopped, basic.completedJobId, keyword, analyzedKeyword, hints, filters, knowledgeScope])

  useEffect(() => {
    if (live.loading || live.error || aiBusy || resolvedResults.current !== resultSignature || pageParam === null) return
    const canonicalPage = page > 1 ? String(page) : null
    if (pageParam === canonicalPage && params.getAll('page').length === 1) return
    const updated = new URLSearchParams(params)
    if (canonicalPage) updated.set('page', canonicalPage)
    else updated.delete('page')
    setParams(updated, { replace: true })
  }, [aiBusy, live.loading, live.error, page, pageParam, params, resultSignature, setParams])

  const items = useMemo(() => {
    const byId = new Map(live.raw.map(item => [item.id, item]))
    return viewOrder.slice((page - 1) * API_ROWS, page * API_ROWS).flatMap(id => {
      const item = byId.get(id)
      return item ? [toCandidate(item)] : []
    })
  }, [live.raw, page, viewOrder])
  const readCardIds = useResultCardReadIds()
  const liveCandidates = useMemo(() => live.raw.map(item => toCandidate(item)), [live.raw])
  const addedLiveCandidates = liveCandidates.filter(item => candidateUpdates.isPending(item.id))
  const rankChanged = !!keyword && live.raw.length > 0 && viewOrder.length > 0
    && (live.raw.length !== viewOrder.length || live.raw.some((item, index) => item.id !== viewOrder[index]))
  const unreadLiveCandidateCount = addedLiveCandidates.filter(item => !readCardIds.has('found:' + item.id)).length
  const colorOptions = useMemo(
    () => Array.from(new Set(items.map(item => item.color.trim()).filter(Boolean))).sort((a, b) => a.localeCompare(b, 'ko')),
    [items],
  )
  const appliedFilters = Object.values(filters).filter(Boolean).length
  const preparing = aiBusy || Boolean(keyword && analyzedKeyword !== keyword)
  const searching = !stopped && (preparing || live.loading || !!live.nextRoundPending || (isAiSearch && basic.loading && !basic.failed))
  useSearchMeasurement(results, 'direct', searching, stopped, !!live.error,
    !!(live.partial || live.extensionError || live.visualIncomplete || (isAiSearch && (basic.failed || basic.partial))))
  const comparedPhotos = live.loading ? (live.visualComparedTotal ?? 0) + visualProgress.scanned
    : live.visualComparedTotal ?? live.visualScanned
  const basicOnlyRetry = localBasicRetry && !preparing && !live.loading
  const hasCandidates = live.raw.length > 0 || (isAiSearch && basic.items.length > 0)
  const recordEvent = useRecordEvent()
  useDiagnosticState(stopped ? 'stopped' : live.error ? 'error' : searching ? 'loading'
    : live.partial || live.extensionError ? 'partial' : live.raw.length ? 'results' : null)
  useRecentVisit('result', !!keyword && !searching && !live.error)
  const extending = searching && (continuationRef.current === resultSignature || !!live.nextRoundPending)
  const primaryProgress: SearchProgressMetric = isAiSearch && visualProgress.total > 0
    ? { label: '이번 공개 사진 비교', unit: '장', total: visualProgress.total, completed: visualProgress.scanned,
      failed: !live.loading && live.visualIncomplete ? Math.max(0, visualProgress.total - visualProgress.scanned) : undefined }
    : { label: isAiSearch ? 'AI 검색 공개 기록' : '공개 기록 조회', unit: '건',
      completed: extending || live.loading ? live.scanned || undefined : live.scanned }
  const searchProgress: SearchProgressMetric[] = isAiSearch
    ? [primaryProgress, { label: '일반 검색 공개 기록', unit: '건', completed: basic.scanned }]
    : [primaryProgress]
  const isAiSelected = selectedMode === 'ai'
  const criteriaGroups = ['apiKeywords', 'include', 'any', 'prefer', 'exclude'] as const
  const showCriteria = mode === 'ai' && (hasSearchCriteria(criteria) || aiDates.from || aiDates.to || aiRegion)

  const protect = useSearchRankProtection(results, protectedView, resultSignature, () => undefined)

  useLayoutEffect(() => {
    if (!scope || !restored) return
    let saved: CardPosition | null = null
    const storageKey = VIEW_STORAGE_KEY + ':' + scope
    try {
      const raw = sessionStorage.getItem(storageKey)
      if (raw) saved = JSON.parse(raw) as CardPosition
    } catch { /* Browser storage is optional. */ }
    if (!saved || saved.back !== back) return
    const position = saved
    let nextFrame = 0
    const frame = requestAnimationFrame(() => {
      nextFrame = requestAnimationFrame(() => {
        try { sessionStorage.removeItem(storageKey) } catch { /* Browser storage is optional. */ }
        const links = [...results.current?.querySelectorAll<HTMLAnchorElement>('a.found-card') ?? []]
        const card = links.find(link => link.href === position.href && link.getClientRects().length > 0)
        const top = card ? window.scrollY + card.getBoundingClientRect().top - position.top : position.scroll
        window.scrollTo({ top, behavior: 'instant' })
        if (document.activeElement === document.body || document.activeElement?.id === 'main-content') {
          card?.focus({ preventScroll: true })
        }
      })
    })
    return () => { cancelAnimationFrame(frame); cancelAnimationFrame(nextFrame) }
  }, [scope, restored, back])

  function rememberCard(event: MouseEvent<HTMLDivElement>) {
    const card = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a.found-card') : null
    if (!scope || !card || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    protectedView.current = true
    saveSearchView(live, stopped)
    try {
      sessionStorage.setItem(VIEW_STORAGE_KEY + ':' + scope, JSON.stringify({
        back, href: card.closest('dialog') ? '' : card.href, top: card.getBoundingClientRect().top, scroll: window.scrollY,
      }))
    } catch { /* Browser storage is optional. */ }
  }

  function saveSearchView(value: LiveState, stopped: boolean) {
    if (saveCurrent.current) {
      saveCurrent.current(value, stopped)
      return
    }
    const saved = readStoredSearch(scope)
    if (saved) writeStoredSearch(scope, {
      ...saved, live: { ...value, raw: compactFoundItems(value.raw) }, stopped,
      resultGeneration: searchGeneration.current,
      viewOrder: currentOrder.current.length ? currentOrder.current : undefined,
    })
  }

  function stopWaiting() {
    capture()
    currentSearch.current?.abort()
    clearStoredJob(scope)
    continuationRef.current = null
    resumeSnapshot.current = null
    setStopped(true)
    setAiBusy(false)
    const retained = { ...live, loading: false, nextRoundPending: false }
    updateView(retained)
    saveSearchView(retained, true)
  }

  function viewFirstResult() {
    const surface = results.current
    if (!surface) return
    const card = firstRenderedResult(surface, { includeReview: false, includePassive: true })
    if (!card) return
    const clearance = (controls.current?.getBoundingClientRect().height ?? 0) + 16
    surface.style.setProperty('--search-scroll-top', clearance + 'px')
    card.focus({ preventScroll: true })
    scrollToFirstResult(surface, card, reducedMotion)
  }

  function goToPage(next: number) {
    if (searching) {
      pinnedOrder.current = true
      saveSearchView(live, stopped)
    }
    const updated = new URLSearchParams(params)
    if (next <= 1) updated.delete('page')
    else updated.set('page', String(next))
    setParams(updated)
    window.scrollTo({ top: 0, behavior: 'instant' })
  }

  function reload() {
    restoreSearchRef.current = null
    setStopped(false)
    if (stopped) {
      setBasicAttempt(attempt => attempt + 1)
      continuationRef.current = hasCandidates ? resultSignature : null
    }
    setReloadToken(token => token + 1)
  }

  function clearVisibleSearch() {
    searchGeneration.current += 1
    resolvedResults.current = null
    currentSearch.current?.abort()
    resumeSnapshot.current = null
    protectedView.current = false
    pinnedOrder.current = false
    currentOrder.current = []
    resultAnchor.current = undefined
    frameAnchor.current = undefined
    setViewOrder([])
    setStopped(false)
    setBasicAttempt(attempt => attempt + 1)
    setLocalBasicRetry(false)
    setLive(initialLive(true))
    setVisualProgress({ scanned: 0, total: 0 })
  }

  function submitSearch(event: FormEvent, nextMode: SearchMode) {
    event.preventDefault()
    const next = input.trim().replace(/\s+/g, ' ')
    const keywordChanged = next !== keyword
    const modeChanged = nextMode !== mode
    if (!keywordChanged && !modeChanged && searching) return
    beginSearch(nextMode)
    recordEvent(nextMode === 'basic' ? 'basic-search' : 'ai-search')
    const updated = new URLSearchParams(params)
    updated.delete('page')
    restoreAiRef.current = null
    restoreSearchRef.current = null
    continuationRef.current = null
    if (keywordChanged || modeChanged) {
      clearStoredJob(scope)
      setAnalyzedKeyword('')
      setCriteria(EMPTY_SEARCH_CRITERIA)
      setAiDates({ from: '', to: '' })
      setAiRegion('')
      setSkipVisual(0)
    }
    clearVisibleSearch()
    setParams(updated, { replace: true })
    if (keywordChanged) setKeyword(next)
    setMode(nextMode)
    if (!keywordChanged) setReloadToken(token => token + 1)
  }

  /** AI가 물은 장소를 답하면 답을 검색어에 붙여 다시 해석·조회한다. */
  function answerQuestion(event: FormEvent, question: string) {
    event.preventDefault()
    const answer = questionDraft.trim().replace(/\s+/g, ' ')
    if (!answer) return
    const next = `${keyword} · ${answer}`.slice(0, 100)
    const updated = new URLSearchParams(params)
    updated.delete('page')
    restoreAiRef.current = null
    restoreSearchRef.current = null
    continuationRef.current = null
    clearStoredJob(scope)
    clearVisibleSearch()
    answeredRef.current = [...answeredRef.current, question.trim()]
    setAnsweredQuestions(answeredRef.current)
    setAiQuestions(current => current.filter(item => item !== question))
    setQuestionDraft('')
    setParams(updated, { replace: true })
    setInput(next)
    setKeyword(next)
  }

  function lookDeeper() {
    if (searching || resolvedResults.current !== resultSignature || continuationRef.current === resultSignature) return
    continuationRef.current = resultSignature
    manualContinuation.current = true
    restoreSearchRef.current = null
    // 이전 작업 ID가 없는 방문 기록에서도 기존 오프셋과 결과를 이어 쓴다.
    photoRetry.current = false
    setSkipVisual(Math.min(600, (live.visualOffset ?? 0) + live.visualScanned))
    setReloadToken(token => token + 1)
  }

  function retryFailedPhotos() {
    if (searching || !live.jobId || !live.visualRetryable || continuationRef.current) return
    continuationRef.current = resultSignature
    restoreSearchRef.current = null
    photoRetry.current = true
    setReloadToken(token => token + 1)
  }

  function showAll() {
    clearStoredJob(scope)
    clearStoredSearch(scope)
    restoreAiRef.current = null
    restoreSearchRef.current = null
    continuationRef.current = null
    manualContinuation.current = false
    photoRetry.current = false
    answeredRef.current = []
    setAnsweredQuestions([])
    clearVisibleSearch()
    setInput('')
    setKeyword('')
    setParams(new URLSearchParams(), { replace: true })
    setReloadToken(token => token + 1)
  }

  function renderResultCard(item: ReturnType<typeof toCandidate>, added: boolean) {
    const detail = encodeURIComponent((item.atcId ?? item.id) + ':' + (item.fdSn ?? '1'))
    const ranking = import.meta.env.DEV && typeof item.rankingScore === 'number' ? {
      score: item.rankingScore, tier: item.matchTier,
      basis: typeof item.visualScore === 'number' ? `사진 ${item.visualScore}점 반영` : '텍스트 신호',
    } : undefined
    return <FoundCard key={item.id} item={item} hideSourceBadge ranking={ranking} added={added} to={`/lost-found/item/${item.source ?? 'police'}/${detail}?back=${encodeURIComponent(back)}`} />
  }

  return <main id="main-content" className="content-workspace direct-search">
    <PageHeading title="직접 찾기" />
    <div className="direct-search__controls" ref={controls}>
      <form className="direct-search__form" role="search" onSubmit={event => submitSearch(event, selectedMode)}>
        <fieldset className="direct-search__modes">
          <legend className="visually-hidden">검색 방식</legend>
          <label><input type="radio" name="direct-search-mode" value="ai" className="visually-hidden"
            checked={isAiSelected} onChange={() => setSelectedMode('ai')} /><span>AI로 검색하기</span></label>
          <label><input type="radio" name="direct-search-mode" value="basic" className="visually-hidden"
            checked={!isAiSelected} onChange={() => setSelectedMode('basic')} /><span>일반 검색</span></label>
        </fieldset>
        <label className="visually-hidden" htmlFor="direct-keyword">물건 검색</label>
        <input
          id="direct-keyword"
          type="search"
          enterKeyHint="search"
          aria-describedby="direct-search-mode-help"
          value={input}
          onChange={event => setInput(event.target.value)}
          onKeyDown={event => { if (event.key === 'Enter' && event.nativeEvent.isComposing) event.preventDefault() }}
          placeholder={isAiSelected ? '예: 금색 장식이 달린 검정 지갑' : '예: 가죽 지갑'}
          maxLength={100}
        />
        <div className="direct-search__form-actions">
          <button type="submit" className="button button--primary direct-search__submit">
            {isAiSelected ? 'AI로 검색하기' : '검색'}
            <kbd aria-hidden="true">Enter</kbd>
          </button>
          {keyword && <button type="button" className="button button--secondary" onClick={showAll}>전체 보기</button>}
        </div>
        <p id="direct-search-mode-help" className="visually-hidden">{isAiSelected
          ? 'Enter를 누르면 공개 사진과 설명에서 단서를 찾아요.'
          : 'Enter를 누르면 검색어가 포함된 공개 정보를 찾아요.'}</p>
      </form>
      <div className="direct-search__filters"><LostResultFilters compact colorOptions={colorOptions} showDirection={false} customDropdowns onReset={showAll} /></div>
    </div>
    {isAiSearch && publicFact && !stopped && restoreSearchRef.current !== resultSignature && <AutomaticPublicKnowledge key={knowledgeScope} prepared={publicFact}
      query={keyword} ready={!!live.raw.length || (!live.loading && !preparing)} filters={{ ...filters }} candidates={live.raw}
      onApply={patch => {
        knowledgeState.current = { scope: knowledgeScope, patch }
        updateView(live)
      }} />}
    <SearchMotion key={resultSignature + ':' + basicAttempt} kind="direct" pending={searching}
      autoScrollKey={isAiSearch && !stopped && !basicOnlyRetry && continuationRef.current !== resultSignature
        && (restoredSearchSignature !== resultSignature || basicAttempt !== restored?.basicAttempt && basicAttempt !== 0)
        ? JSON.stringify(['direct', scope, resultSignature, basicAttempt]) : undefined}
      continuing={continuationRef.current === resultSignature || basicOnlyRetry || !!resumeSnapshot.current && hasCandidates}
      partial={hasCandidates} progress={searchProgress} results={results} anchor={resultAnchor} onStop={stopWaiting}
      onViewFirst={items.length || (isAiSearch && basic.items.length) ? viewFirstResult : undefined} />
    <div ref={results} className="direct-search__results" onFocus={event => {
      if (event.target instanceof Element && event.target.closest('a.found-card')) protect()
    }} onPointerDown={event => {
      if (event.target instanceof Element && event.target.closest('a.found-card')) protect()
    }} onClickCapture={rememberCard}>
    {stopped && <SearchWaitStopped direct retained={hasCandidates} onRetry={reload} />}
    <section className="direct-feature-results" aria-label={isAiSearch ? 'AI 검색 결과' : '일반 검색 결과'}>
    {searching && !live.raw.length ? null : live.error ? <EmptyState title="목록을 불러오지 못했어요" description={live.error} error><RetryButton onClick={reload} /></EmptyState>
      : stopped && !live.raw.length ? null : <>
        <div className="direct-search__pagination-top">
          {pages > 1 && <Pagination page={page} pages={pages} onChange={goToPage} inputId="direct-page-jump-top" position="top" />}
          <div className="direct-search__summary">
            <p className="direct-search__count" role="status">{keyword ? mode === 'ai' ? 'AI 검색 결과 ' : '일반 검색 결과 ' : live.scanLimitReached ? '확인한 목록 ' : '전체 목록 '}{live.total.toLocaleString('ko-KR')}건
              {pages > 1 && ` · ${page}페이지`}</p>
            <details className="direct-search__details" key={resultSignature}>
              <summary>검색 정보</summary>
              <p className="direct-search__scope">{copy.publicScope} · {live.scanned.toLocaleString('ko-KR')}건 조회
                {isAiSearch && ` · 사진 누적 ${comparedPhotos.toLocaleString('ko-KR')}장 비교`}
                {isAiSearch && !live.loading && live.visualAvailable !== undefined && ` / 수집 ${live.visualAvailable.toLocaleString('ko-KR')}장`}
                {appliedFilters ? ` · 검색 조건 ${appliedFilters}개` : ''}</p>
              {live.coverage && <PublicSearchScope coverage={live.coverage} inline />}
              {publicFact && <p className="direct-search__scope"><a href={publicFact.source} target="_blank" rel="noreferrer">{publicFact.canonical} 공개 자료 출처</a></p>}
              {showCriteria && <div className="lost-ai-criteria__chips">
                {criteriaGroups.filter(key => criteria[key].length > 0).map(key => <span key={key} className={'lost-ai-criteria__chip lost-ai-criteria__chip--' + key}><strong>{criteriaLabels[key]}</strong>{criteria[key].join(' · ')}</span>)}
                {aiRegion && <span className="lost-ai-criteria__chip"><strong>추정 지역</strong>{aiRegion}</span>}
                {(aiDates.from || aiDates.to) && <span className="lost-ai-criteria__chip"><strong>추정 기간</strong>{[aiDates.from, aiDates.to].filter(Boolean).join(' ~ ')}</span>}
              </div>}
            </details>
            <SearchCandidateInbox key={knowledgeScope} title={mode === 'ai' ? 'AI 검색 새 후보' : '일반 검색 새 후보'}
              addedItems={addedLiveCandidates} latestItems={liveCandidates} unreadCount={unreadLiveCandidateCount}
              rankChanged={rankChanged} itemKey={item => item.id}
              onApply={() => {
                const order = live.raw.map(item => item.id)
                currentOrder.current = order
                setViewOrder(order)
                candidateUpdates.applyLatest(liveCandidates.map(item => item.id))
                saveSearchView(live, stopped)
              }}
              gridClassName="gallery-result-grid direct-search__grid"
              renderItem={item => renderResultCard(item, candidateUpdates.isAdded(item.id))} />
          </div>
        </div>
        {items.length ? <div className="gallery-result-grid direct-search__grid">
          {items.map(item => renderResultCard(item, candidateUpdates.isAdded(item.id)))}
        </div> : extending ? null : <EmptyState title={live.hasMore || live.visualMore ? '확인한 범위에 맞는 물건이 없어요' : '조건에 맞는 물건이 없어요'}
          description={live.hasMore || live.visualMore ? '더 찾아보기로 남은 후보를 확인할 수 있어요.' : '다른 키워드나 검색 조건을 사용해 보세요.'}>
          {(keyword || appliedFilters > 0) && <button type="button" className="button button--secondary" onClick={showAll}>전체 목록 보기</button>}
        </EmptyState>}
        {pages > 1 && <Pagination page={page} pages={pages} onChange={goToPage} inputId="direct-page-jump-bottom" />}
        {live.scanLimitReached && (!live.coverage || !live.hasMore) && <p className="field__help">더 오래된 기록은 <a href={OFFICIAL_SEARCH_URL} target="_blank" rel="noreferrer">공식 습득물 검색</a>에서 확인해 주세요.</p>}
      </>}
    </section>
    {isAiSearch && <DirectBasicResults key={basicKey} {...basic} stopped={stopped} unrestrictedDates={!filters.from && !filters.to}
      candidateUpdates={basicCandidateUpdates}
      retry={() => { setLocalBasicRetry(!searching); basic.retry() }}
      viewKey={VIEW_STORAGE_KEY + ':basic:' + scope + ':' + basicKey}
      renderCard={(item, added) => renderResultCard(item, added)} />}
    {!searching && !stopped && (live.hasMore || (isAiSearch && live.visualMore) || live.extensionError) &&
      <div className="direct-search__deeper" role="region" aria-label="추가 검색">
        {live.extensionError
          ? <span role="alert">검색을 끝까지 완료하지 못했어요. 확인한 결과는 계속 볼 수 있어요.</span>
          : <span>{isAiSearch && !live.partial && (live.automaticRounds ?? 0) >= PUBLIC_AUTO_ROUNDS
            ? `자동 조회 ${PUBLIC_AUTO_ROUNDS}회를 마쳤어요. 아직 확인하지 않은 공개 후보가 남아 있어요.`
            : '아직 확인하지 않은 공개 후보가 남아 있어요.'}</span>}
        <button type="button" className="button button--secondary" onClick={lookDeeper}>더 찾아보기</button>
      </div>}
    </div>
    {mode === 'ai' && aiQuestions.length > 0 && (!searching || extending) && <div className="direct-search__question" role="group" aria-label="검색 도우미 추가 질문">
      {aiQuestions.map(question => <form key={question} onSubmit={event => answerQuestion(event, question)}>
        <p>{question}</p>
        <div className="direct-search__question-row">
          <input value={questionDraft} onChange={event => setQuestionDraft(event.target.value)} placeholder="예: 신림역 인근" maxLength={60} aria-label="장소 답변" />
          <button type="submit" className="button button--secondary" disabled={!questionDraft.trim()}>이대로 다시 찾기</button>
        </div>
      </form>)}
    </div>}
    {live.partial && <p className="lost-results__partial" role="status">일부 공개 목록을 불러오지 못했어요.</p>}
    {live.visualIncomplete && <p className="lost-results__partial" role="status">일부 사진을 비교하지 못했어요. 등록 내용으로 찾은 결과는 볼 수 있어요.
      {!!live.visualRetryable && <button type="button" disabled={searching || stopped} onClick={retryFailedPhotos}>사진만 다시 비교</button>}
    </p>}
    <p className="field__help result-disclaimer">동일 물건인지와 보관 여부는 보관기관에 확인해 주세요.</p>
  </main>
}
