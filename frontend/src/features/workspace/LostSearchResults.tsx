import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ArrowRight, MessageSquare, Sparkles } from 'lucide-react'
import { Link, useLocation, useSearchParams } from 'react-router-dom'
import Modal from '../../components/Modal'
import SearchComposer from '../search/SearchComposer'
import { copy } from '../search/copy'
import { AiSearchPlanView } from '../search/AiSearchControls'
import { combineGalleryQuery, createGalleryAssistantState, GALLERY_PREVIEW_LIMIT, uniqueGalleryItems, type GalleryAssistantState } from '../search/gallery-search-model'
import { InlineSearchMotion, SearchMotion, SearchProgressDetails, SearchWaitStopped, type SearchProgressMetric } from '../motion/SearchMotion'
import { getReferencePhotos, snapshotSearchDraft, validateSearch, MAX_LOST_REFERENCE_PHOTOS, type SearchDraft } from '../search/model'
import { canUseLostReferenceSearch, LOST_REFERENCE_BATCH_SIZE, LOST_REFERENCE_UNAVAILABLE, type LostReferenceRun } from '../search/lost-reference-run'
import { LOST_RESULT_CHANNELS, combinedLostScore, compareLostIntent, filterCandidateRecords, hasLostPhotoEvidence, lostIntentTier, lostResultChannelState, readLostResultFilters, sortByRankTier, type LostResultChannel } from '../search/lost-result-model'
import type { Candidate } from '../search/catalog-model'
import { compactFoundItems, searchLostFound, toCandidate, type FoundItem, type LostSearchHints, type SearchEvidence } from '../search/lostfound-api'
import { PUBLIC_AUTO_ROUNDS, publicPhotoNeeded, publicSearchPosition } from '../search/public-search-work'
import { directDisplayOrder } from '../search/direct-browse-job'
import { readLostResultsSnapshot, saveLostResultsSnapshot, type LostResultsSnapshot } from '../search/history'
import { canRetryPhoto, matchPublicItemImages, type PhotoFailure, prepareAiSearch, rankLostContextCandidates, type AiContextRankCandidate, type AiContextRankedCandidate, type AiLocationRelation, type AiVisualMatchResult } from '../search/ai-search-api'
import { criteriaFromPlan, criteriaToHints, criteriaLabels, hasLostTextEvidence, hasSearchCriteria, lostTextEvidenceTerms, matchPublicItem, resolveApiKeyword, type AiSearchCriteria } from '../search/ai-match-model'
import { EmptyState, FoundCard, PageHeading, Pagination, ResultChannelLabel, RetryButton } from './components'
import { OFFICIAL_SEARCH_URL } from './data'
import GalleryQuerySummary from './GalleryQuerySummary'
import GallerySearchAssistant from './GallerySearchAssistant'
import { useRecentVisit } from '../discovery/RecentViews'
import AiQueryOptimizer from './AiQueryOptimizer'
import LostResultFilters from './LostResultFilters'
import PublicSearchScope from './PublicSearchScope'
import '../../styles/gallery-search.css'
import '../../styles/lost-results.css'

export interface LostSearchActions {
  autoRankContext?: boolean
  referenceRun?: LostReferenceRun | null
  onConsumeAutoRankConsent?: () => void
  assistant?: GalleryAssistantState
  onAssistantChange?: (patch: Partial<GalleryAssistantState>) => void
  onRefine?: (state: GalleryAssistantState) => void
  onCommitSearch: (draft: SearchDraft, autoRankConsent?: boolean) => void
}
interface Props extends LostSearchActions { draft: SearchDraft; channel?: LostResultChannel; fromHistory?: boolean }
const titles = { combined: '추천 후보', image: '사진이 닮은 후보', context: '설명이 잘 맞는 후보' }
const descriptions = { combined: '공개 사진과 등록 내용을 함께 봐요.', image: '입력한 특징을 공개 사진 속 물건과 비교해요.', context: '등록된 물품명과 설명을 비교해요.' }
const scrollPositions = new Map<string, number>()
const API_ROWS = 40
const VISUAL_BATCH_ROWS = 12
const VISUAL_PARALLEL_BATCHES = 2
const NO_RANK_SCORES = new Map<string, number>()

interface LiveState {
  raw: FoundItem[]
  photoRaw: FoundItem[]
  contextRaw: FoundItem[]
  fetched: number
  periodRows?: number
  total: number
  apiPage: number
  hasMore?: boolean
  scanLimitReached?: boolean
  coverage?: LostResultsSnapshot['coverage']
  periodCursor?: LostResultsSnapshot['periodCursor']
  loading: boolean
  loadingMore: boolean
  moreFailed?: boolean
  autoCompare?: boolean
  error: string | null
  partial: boolean
}
const initialLive = (loading: boolean): LiveState => ({ raw: [], photoRaw: [], contextRaw: [], fetched: 0, total: 0, apiPage: 0, loading, loadingMore: false, error: null, partial: false })
type ContextRankInput = Parameters<typeof rankLostContextCandidates>[0]
const locationRelationLabels: Record<AiLocationRelation, string> = {
  direct_match: '습득 장소 직접 일치',
  possible_nearby: '주변 지역 가능성',
  regional_context: '넓은 지역 맥락',
  uncertain: '장소 근거 불확실',
  not_applicable: '장소 조건 없음',
}

function toVisualMatchCandidate(item: FoundItem): { id: string; imageUrl: string; text: string } {
  const candidate = toCandidate(item)
  return {
    id: candidate.id,
    imageUrl: item.imageUrl ?? '',
    text: [item.name, item.subject, item.notes, item.color, item.category].filter(Boolean).join(' ').slice(0, 2000),
  }
}

function toAiContextRankCandidate(item: FoundItem): AiContextRankCandidate {
  return {
    id: toCandidate(item).id,
    name: item.name,
    subject: item.subject,
    notes: item.notes,
    category: item.category,
    color: item.color,
    foundDate: item.foundDate,
    foundTime: item.foundTime,
    foundPlace: item.foundPlace,
    storagePlace: item.storagePlace,
    orgName: item.orgName,
    address: item.address,
    status: item.status,
    keepType: '',
    placeName: item.place?.name ?? '',
    placeAddress: item.place?.address ?? '',
    placeRoadAddress: item.place?.roadAddress ?? '',
    placeCategory: item.place?.category ?? '',
  }
}

interface CriteriaResult {
  items: Candidate[]
  scores: Map<string, number>
  hits: Map<string, string[]>
}

/** AI가 해석한 특징은 순위에 반영하고, 필터로 선택하지 않은 후보는 남긴다. */
function applyCriteria(raw: readonly FoundItem[], criteria: AiSearchCriteria): CriteriaResult {
  const entries = uniqueGalleryItems(raw).map(item => {
    const match = matchPublicItem(item, criteria)
    return { candidate: toCandidate(item), match, score: match.excludedBy ? -1 : match.score }
  })
  entries.sort((left, right) => right.score - left.score)
  return {
    items: entries.map(entry => entry.candidate),
    scores: new Map(entries.map(entry => [entry.candidate.id, entry.score])),
    hits: new Map(entries.filter(entry => !entry.match.excludedBy).map(entry => [entry.candidate.id, entry.match.hits])),
  }
}

function newPhotosInResults(previous: readonly FoundItem[], incoming: readonly FoundItem[]) {
  const previousIds = new Set(previous.map(item => item.id))
  const distinct = uniqueGalleryItems([...previous, ...incoming])
  return distinct.filter(item => !previousIds.has(item.id))
}

function hasPublicClue(item: FoundItem, terms: readonly string[]) {
  return hasLostTextEvidence(item, terms) || !!item.searchEvidence?.some(clue => clue.state === 'supported'
    && (clue.role === 'target' || clue.role === 'distinguishing'))
}

function useWideResults() {
  const [wide, setWide] = useState(() => window.matchMedia('(min-width: 1100px)').matches)
  useEffect(() => { const media = window.matchMedia('(min-width: 1100px)'); const change = () => setWide(media.matches); media.addEventListener('change', change); return () => media.removeEventListener('change', change) }, [])
  return wide
}

export default function LostSearchResults({ draft, channel, fromHistory, autoRankContext, referenceRun, onConsumeAutoRankConsent, assistant: savedAssistant, onAssistantChange, onRefine, onCommitSearch }: Props) {
  const [params, setParams] = useSearchParams()
  const location = useLocation()
  const criteria = useMemo(() => criteriaFromPlan(draft.aiPlan, draft.query), [draft.aiPlan, draft.query])
  const aiFromDate = draft.aiPlan?.filters.fromDate ?? ''
  const aiToDate = draft.aiPlan?.filters.toDate ?? ''
  const hints = useMemo<LostSearchHints>(() => ({
    ...criteriaToHints(criteria),
    ...(aiFromDate || aiToDate ? { fromDate: aiFromDate, toDate: aiToDate } : {}),
  }), [criteria, aiFromDate, aiToDate])
  const hintsKey = useMemo(() => JSON.stringify(hints), [hints])
  const keyword = resolveApiKeyword(criteria, draft.aiPlan?.channels.combined.query || draft.aiPlan?.channels.image.query || draft.query)
  const referenceSearch = draft.referenceSearch === true
  const [finishedReference, setFinishedReference] = useState<LostReferenceRun>()
  const referenceAvailable = !!referenceRun?.active && referenceRun !== finishedReference
  const originalQuery = draft.query.trim().slice(0, 300)
  const analyzePublicPhotos = referenceSearch || publicPhotoNeeded(originalQuery, draft.aiPlan, criteria.imageFeatures)
  const photoCategory = draft.aiPlan?.filters.category || ''
  const { from: selectedFrom, to: selectedTo } = readLostResultFilters(params)
  const photoOptions = useMemo(() => ({
    originalQuery, photoSearch: true, photoCategory, periodSearch: true, fromDate: selectedFrom, toDate: selectedTo,
  }), [originalQuery, photoCategory, selectedFrom, selectedTo])
  const recordId = new URLSearchParams(location.search).get('record')
  const requestKey = JSON.stringify([draft.query.trim(), keyword, hintsKey, photoOptions, ...(referenceSearch ? ['photo'] : [])])
  // 과거 결과는 사용자가 연 기록에서만 복원한다.
  const snapshotKey = recordId ? 'record:' + recordId : null
  const previousSnapshot = useMemo(() => snapshotKey ? readLostResultsSnapshot(snapshotKey) : null, [snapshotKey])
  const previousDates = readLostResultFilters(new URLSearchParams(previousSnapshot?.params))
  const restoredSnapshot = previousSnapshot?.keyword === keyword && previousSnapshot.hintsKey === hintsKey &&
    previousDates.from === selectedFrom && previousDates.to === selectedTo &&
    (!previousSnapshot.requestKey || previousSnapshot.requestKey === requestKey) ? previousSnapshot : null
  const [localAssistant, setLocalAssistant] = useState(createGalleryAssistantState)
  const [editor, setEditor] = useState<{ draft: SearchDraft; photoEdit: boolean } | null>(null)
  const [editorError, setEditorError] = useState('')
  const [editNotice, setEditNotice] = useState('')
  const [rankBusy, setRankBusy] = useState(false)
  const [rankError, setRankError] = useState('')
  const [contextRank, setContextRank] = useState<{ scope: string; results: AiContextRankedCandidate[] } | null>(restoredSnapshot?.rank ?? null)
  const [visualMatch, setVisualMatch] = useState<LostResultsSnapshot['visual']>(restoredSnapshot?.visual)
  const [visualBusy, setVisualBusy] = useState(false)
  const [visualError, setVisualError] = useState('')
  const [photoWork, setPhotoWork] = useState<{
    scope: string; total: number; completed: number; active: number; failed: number
  }>()
  const wide = useWideResults()
  const id = useId()
  const toggle = useRef<HTMLButtonElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const editorInput = useRef<HTMLTextAreaElement>(null)
  const editButton = useRef<HTMLButtonElement>(null)
  const restoringScroll = useRef(true)
  const rankRequestSequence = useRef(0)
  const visualRequestSequence = useRef(0)
  const visualInFlight = useRef<number | undefined>(undefined)
  const contextInFlight = useRef<number | undefined>(undefined)
  const autoRankConsumed = useRef(false)
  const consumeAutoRankRef = useRef(onConsumeAutoRankConsent)
  const assistant = savedAssistant ?? localAssistant
  const open = !editor && (assistant.open ?? wide)
  const pageKey = location.pathname + location.search
  useLayoutEffect(() => {
    const saved = scrollPositions.get(pageKey) ?? 0
    restoringScroll.current = true
    let second = 0
    const frame = requestAnimationFrame(() => { second = requestAnimationFrame(() => { window.scrollTo({ top: saved, left: 0, behavior: 'instant' }); restoringScroll.current = false }) })
    const remember = () => { if (!restoringScroll.current) scrollPositions.set(pageKey, window.scrollY) }
    window.addEventListener('scroll', remember, { passive: true })
    return () => { cancelAnimationFrame(frame); cancelAnimationFrame(second); window.removeEventListener('scroll', remember) }
  }, [pageKey])

  // 샘플 후보 대신 경찰청 공개 API 결과를 사용한다. 기록이 있으면 검색 시점 결과를 그대로 복원한다.
  const [live, setLive] = useState<LiveState>(() => restoredSnapshot ? {
    raw: restoredSnapshot.raw,
    photoRaw: restoredSnapshot.photoRaw ?? [],
    contextRaw: restoredSnapshot.contextRaw ?? [],
    fetched: restoredSnapshot.fetched,
    periodRows: restoredSnapshot.periodRows,
    total: restoredSnapshot.total,
    apiPage: restoredSnapshot.apiPage,
    hasMore: restoredSnapshot.hasMore,
    scanLimitReached: restoredSnapshot.scanLimitReached,
    coverage: restoredSnapshot.coverage,
    periodCursor: restoredSnapshot.periodCursor,
    loading: false,
    loadingMore: false,
    autoCompare: referenceAvailable,
    error: null,
    partial: restoredSnapshot.partial,
  } : initialLive(true))
  const [reloadToken, setReloadToken] = useState(0)
  const [stopped, setStopped] = useState(false)
  const resultSurface = useRef<HTMLDivElement>(null)
  const protectOrder = useRef(false)
  const visibleOrder = useRef(new Map<LostResultChannel, string[]>())
  const [, redrawOrder] = useState(0)
  const [newItems, setNewItems] = useState<FoundItem[]>(() => restoredSnapshot?.newRaw ?? [])
  const evidenceTerms = useMemo(() => lostTextEvidenceTerms(draft.query), [draft.query])
  const publicText = useMemo(() => uniqueGalleryItems([...live.raw, ...live.contextRaw])
    .filter(item => hasPublicClue(item, evidenceTerms)), [live.raw, live.contextRaw, evidenceTerms])
  const textEvidenceIds = useMemo(() => new Set(publicText.map(item => toCandidate(item).id)), [publicText])
  const visibleNewItems = useMemo(
    () => newPhotosInResults(live.raw, newItems.filter(item => hasPublicClue(item, evidenceTerms))),
    [live.raw, newItems, evidenceTerms],
  )
  const [baselineIds, setBaselineIds] = useState<string[]>(() => restoredSnapshot?.baselineIds ?? [])
  const [lastRefreshAt, setLastRefreshAt] = useState<number | undefined>(() => restoredSnapshot?.lastRefreshAt)
  const [refreshing, setRefreshing] = useState(false)
  const [refreshNotice, setRefreshNotice] = useState<{ message: string; error?: boolean } | null>(null)
  const pageParam = params.get('page')
  const searchRequest = useRef<{ controller: AbortController; ready: boolean; loadingMore: boolean;
    refreshing: boolean; autoPage?: string; roundStart: number } | null>(null)
  const restoredSnapshotRef = useRef(restoredSnapshot)
  const photoFailures = useRef(new Map<string, { reason: PhotoFailure; attempts: number }>())
  const comparedContext = useRef(new Map<string, AiContextRankedCandidate>())
  const attemptedContext = useRef(new Set<string>())

  useLayoutEffect(() => {
    const controller = new AbortController()
    const current = { controller, ready: false, loadingMore: false, refreshing: false, roundStart: 1 }
    searchRequest.current = current
    setStopped(false)
    const dispose = () => {
      controller.abort()
      if (searchRequest.current !== current) searchRequest.current?.controller.abort()
      searchRequest.current = null
    }
    setRefreshing(false)
    setRefreshNotice(null)
    // 기록을 열었으면 저장된 응답을 그대로 쓴다. 다시 공개 API를 호출하지 않는다.
    const snapshot = restoredSnapshotRef.current
    const snapshotFilters = readLostResultFilters(new URLSearchParams(snapshot?.params))
    if (snapshot && snapshot.keyword === keyword && snapshot.hintsKey === hintsKey
      && snapshotFilters.from === selectedFrom && snapshotFilters.to === selectedTo) {
      current.ready = true
      return dispose
    }
    restoredSnapshotRef.current = null
    protectOrder.current = false
    visibleOrder.current.clear()
    photoFailures.current.clear()
    comparedContext.current.clear()
    attemptedContext.current.clear()
    visualInFlight.current = undefined
    contextInFlight.current = undefined
    autoRankConsumed.current = false
    rankRequestSequence.current += 1
    visualRequestSequence.current += 1
    setContextRank(null)
    setVisualMatch(undefined)
    setRankBusy(false)
    setVisualBusy(false)
    setRankError('')
    setVisualError('')
    setNewItems([])
    setBaselineIds([])
    setLastRefreshAt(undefined)
    if ((referenceSearch && !referenceRun?.active) || (!keyword && !originalQuery && !referenceSearch)) {
      setLive(initialLive(false))
      return dispose
    }
    setLive(initialLive(true))
    void Promise.resolve().then(() => {
      controller.signal.throwIfAborted()
      return searchLostFound(keyword, 1, API_ROWS, hints, photoOptions, controller.signal)
    })
      .then(payload => {
        if (searchRequest.current !== current) return
        current.ready = true
        setLive({
          raw: payload.items,
          photoRaw: payload.photoItems ?? [],
          contextRaw: payload.contextItems ?? [],
          fetched: payload.items.length,
          periodRows: payload.periodRows ?? undefined,
          total: payload.total,
          apiPage: 1,
          autoCompare: reloadToken > 0 || referenceSearch,
          hasMore: payload.hasMore ?? undefined,
          scanLimitReached: payload.scanLimitReached,
          coverage: payload.coverage ?? undefined,
          periodCursor: payload.periodCursor ?? undefined,
          loading: false,
          loadingMore: false,
          error: null,
          partial: payload.errors.length > 0,
        })
      })
      .catch((error: unknown) => {
        if (searchRequest.current !== current) return
        const message = error instanceof Error && error.message ? error.message : '검색 결과를 불러오지 못했어요.'
        setLive({ ...initialLive(false), error: message })
      })
    return dispose
    // Draft and hints objects may be replaced by equivalent values when the URL,
    // assistant or account snapshot changes. Only the submitted search defines the session.
  }, [recordId, requestKey, reloadToken, referenceRun])

  // 화면 표시용 중복 제거와 AI 맞춤 조건 적용을 누적된 전체 응답에 한 번에 적용한다(페이지 경계에도 안전).
  const criteriaResult = useMemo(() => applyCriteria(publicText, criteria), [publicText, criteria])
  const hasMore = (!referenceSearch || referenceAvailable) && (live.hasMore ?? (live.fetched < live.total))

  // 검색이 확정되면 그 시점의 결과를 기록에 붙여 둔다. 이후 같은 기록을 열어도 재조회하지 않는다.
  useEffect(() => {
    if (!snapshotKey || !searchRequest.current?.ready || live.loading || live.loadingMore || live.error || !live.apiPage) return
    const baseline = baselineIds.length
      ? baselineIds
      : publicText.map(item => toCandidate(item).id)
    const snapshot: LostResultsSnapshot = {
      version: 1,
      savedAt: Date.now(),
      keyword,
      hintsKey,
      requestKey,
      params: params.toString(),
      raw: compactFoundItems(live.raw),
      photoRaw: compactFoundItems(live.photoRaw),
      contextRaw: compactFoundItems(live.contextRaw),
      fetched: live.fetched,
      periodRows: live.periodRows,
      total: live.total,
      apiPage: live.apiPage,
      hasMore: live.hasMore,
      scanLimitReached: live.scanLimitReached,
      coverage: live.coverage,
      periodCursor: live.periodCursor,
      partial: live.partial,
      ...(contextRank ? { rank: { scope: contextRank.scope, results: contextRank.results } } : {}),
      ...(visualMatch ? { visual: visualMatch } : {}),
      textScores: [...criteriaResult.scores],
      baselineIds: baseline,
      newRaw: compactFoundItems(newItems),
      lastRefreshAt,
    }
    saveLostResultsSnapshot(snapshotKey, snapshot)
  }, [snapshotKey, keyword, hintsKey, requestKey, params, live, baselineIds, contextRank, visualMatch, criteriaResult.scores, newItems, lastRefreshAt, publicText])

  const fetchNextPage = useCallback((autoCompare: boolean) => {
    const current = searchRequest.current
    if (!current?.ready || current.loadingMore || live.loading || live.error || !hasMore) return
    const nextPage = live.apiPage + 1
    current.loadingMore = true
    setLive(previous => ({ ...previous, autoCompare, loadingMore: true, moreFailed: false }))
    const showMoreFailure = () => {
      if (searchRequest.current !== current) return
      current.loadingMore = false
      setLive(previous => ({ ...previous, loadingMore: false, moreFailed: true }))
    }
    searchLostFound(keyword, Math.min(nextPage, 100), API_ROWS, hints, { ...photoOptions, periodCursor: live.periodCursor }, current.controller.signal)
      .then(payload => {
        if (searchRequest.current !== current) return
        if (!payload.items.length && !payload.photoItems?.length && !payload.contextItems?.length && payload.errors.length > 0) return showMoreFailure()
        current.loadingMore = false
        const stalled = payload.hasMore && live.periodCursor && publicSearchPosition(live.periodCursor) === publicSearchPosition(payload.periodCursor ?? undefined)
        setLive(previous => ({
          ...previous,
          raw: uniqueGalleryItems([...previous.raw, ...payload.items]),
          photoRaw: uniqueGalleryItems([...(payload.photoItems ?? []), ...previous.photoRaw]),
          contextRaw: uniqueGalleryItems([...previous.contextRaw, ...(payload.contextItems ?? [])]),
          fetched: previous.fetched + payload.items.length,
          periodRows: previous.periodRows !== undefined && payload.periodRows != null
            ? previous.periodRows + payload.periodRows : undefined,
          total: previous.total + payload.total,
          apiPage: nextPage,
          autoCompare,
          hasMore: payload.hasMore ?? (payload.items.length ? undefined : false),
          scanLimitReached: payload.scanLimitReached,
          coverage: payload.coverage ?? undefined,
          periodCursor: payload.periodCursor ?? undefined,
          loadingMore: false,
          moreFailed: !!stalled,
          partial: payload.errors.length > 0,
        }))
      })
      .catch(showMoreFailure)
  }, [keyword, live.loading, live.error, live.apiPage, live.periodCursor, hasMore, hints, photoOptions])
  const loadNextPage = useCallback(() => {
    if (searchRequest.current) searchRequest.current.roundStart = live.apiPage + 1
    fetchNextPage(!!live.periodCursor)
  }, [fetchNextPage, live.apiPage, live.periodCursor])
  const automaticComparison = autoRankContext || live.autoCompare

  // 설명은 이름·원문으로 찾은 후보를 보고, 사진은 별도로 받은 목록까지 비교한다.
  const contextSourceBase = filterCandidateRecords(criteriaResult.items, params)
  const contextPage = Math.max(1, Math.floor(Number(pageParam) || 1))
  const contextPageItems = contextSourceBase.slice((contextPage - 1) * 12, contextPage * 12)
  const contextPageLoaded = !!live.apiPage && (!channel || contextSourceBase.length >= contextPage * 12 || !hasMore)
  const rawByCandidateId = new Map(uniqueGalleryItems([...live.raw, ...live.contextRaw, ...live.photoRaw]).map(item => [toCandidate(item).id, item]))
  const contextPageCandidates = contextPageItems.flatMap(item => {
    const raw = rawByCandidateId.get(item.id)
    return raw ? [toAiContextRankCandidate(raw)] : []
  })
  // 이름 단서가 있는 사진과 기간 목록 사진을 첫 비교 묶음부터 함께 살펴본다.
  const namedPhotos = publicText.filter(item => item.imageUrl)
  const prioritizedPhotos = Array.from(
    { length: Math.max(namedPhotos.length, live.photoRaw.length) },
    (_, index) => [namedPhotos[index], live.photoRaw[index]].filter((item): item is FoundItem => !!item),
  ).flat()
  const photoPool = uniqueGalleryItems([...prioritizedPhotos, ...rawByCandidateId.values()])
  const photoCandidates = filterCandidateRecords(photoPool.map(item => toCandidate(item))
    .filter(item => item.photoStatus === 'verified_photo' && !!item.image), params)
  const visualCandidates = photoCandidates.map(item => toVisualMatchCandidate(rawByCandidateId.get(item.id)!))
  const visualSearchKey = JSON.stringify([keyword, hintsKey, originalQuery, referenceSearch ? 'photo' : []])
  const visualRankScope = JSON.stringify([requestKey, reloadToken])
  const visualCandidateKey = JSON.stringify(visualCandidates.map(candidate => candidate.id))
  const contextFilters = readLostResultFilters(params)
  const contextRankScope = JSON.stringify([
    keyword, hintsKey, draft.aiPlan?.originalQuery ?? draft.query, draft.aiPlan?.channels.context.query ?? draft.query,
    draft.aiPlan?.imageDescriptions ?? [], contextFilters, contextPage, reloadToken,
    contextPageCandidates.map(candidate => candidate.id),
  ])
  const rankScopeRef = useRef(contextRankScope)
  const visualRequestedScopeRef = useRef('')
  const rankIsAutomatic = useRef(false)
  const visualIsAutomatic = useRef(false)
  // 새 scope 분석을 기다리는 동안에도 이미 찾은 AI 점수는 정렬에 이어 쓴다.
  const scoreKey = JSON.stringify([requestKey, reloadToken, contextFilters])
  const lastRankRef = useRef<{ key: string; results: AiContextRankedCandidate[] } | null>(null)
  const activeRank = contextRank?.scope === contextRankScope ? contextRank.results : null
  if (activeRank) lastRankRef.current = { key: scoreKey, results: activeRank }
  const activeVisual = visualMatch && (!visualMatch.searchKey || visualMatch.searchKey === visualSearchKey)
    ? visualMatch.results : null
  const scoredPhotoIds = new Set(activeVisual?.map(result => result.id))
  const unknownPhotos = visualCandidates.filter(candidate => !scoredPhotoIds.has(candidate.id))
  const uncheckedPhotos = unknownPhotos.length
  const newPhotoCount = unknownPhotos.filter(candidate => !photoFailures.current.has(candidate.id)).length
  const retryablePhotos = unknownPhotos.filter(candidate => {
    const failed = photoFailures.current.get(candidate.id)
    return failed && failed.attempts < 2 && canRetryPhoto(failed.reason)
  }).length
  const comparableAgain = retryablePhotos > 0 && (!referenceSearch || referenceAvailable)
  const hasPhotoFailures = unknownPhotos.some(candidate => {
    const failure = photoFailures.current.get(candidate.id)
    return failure && failure.reason !== 'missing'
  })
  const rankScores = new Map((activeRank ?? (lastRankRef.current?.key === scoreKey ? lastRankRef.current.results : []))
    .filter(result => result.score > 0).map(result => [result.id, result.score]))
  for (const [candidateId, row] of rawByCandidateId) {
    if (typeof row.searchContextScore === 'number') rankScores.set(candidateId, row.searchContextScore)
  }
  const needsContextComparison = contextPageCandidates.some(
    candidate => typeof rawByCandidateId.get(candidate.id)?.searchContextScore !== 'number',
  )
  const visualScores = new Map((activeVisual ?? []).filter(result => {
    if (result.basis !== 'photo') return false
    if (hasLostPhotoEvidence(result.imageSimilarity, textEvidenceIds.has(result.id))) return true
    const evidence = rawByCandidateId.get(result.id)?.searchEvidence ?? []
    return lostIntentTier(evidence.map(clue => ({ ...clue, state: 'unknown' })), result.searchEvidence ?? []) >= 2
  })
    .map(result => [result.id, result.imageSimilarity]))
  // 부분 문자열 텍스트 점수는 AI 점수와 같은 눈금으로 경쟁하지 않게 상한을 둔다.
  const textScores = new Map([...criteriaResult.scores].map(([itemId, score]) => [itemId, Math.min(score, 39)]))
  const imageSourceBase = photoCandidates.filter(item => visualScores.has(item.id))
  const photoEvidence = new Map((activeVisual ?? []).map(result => [result.id, result.searchEvidence ?? []]))
  const visualTextScores = new Map((activeVisual ?? []).filter(row => row.textSimilarity !== undefined).map(row => [row.id, row.textSimilarity!]))
  const contextTiers = new Map<string, number>()
  const imageTiers = new Map<string, number>()
  const combinedTiers = new Map<string, number>()
  for (const [candidateId, row] of rawByCandidateId) {
    const evidence = row.searchEvidence ?? []
    if (!evidence.some(clue => ['distinguishing', 'attribute', 'uncertain', 'color', 'state', 'scene'].includes(clue.role))) continue
    const compared = photoEvidence.get(candidateId) ?? []
    const neutral = evidence.map((clue): SearchEvidence => ({ ...clue, state: 'unknown' }))
    contextTiers.set(candidateId, lostIntentTier(evidence, []))
    if (compared.length) imageTiers.set(candidateId, lostIntentTier(neutral, compared))
    combinedTiers.set(candidateId, lostIntentTier(evidence, compared))
  }
  const imageSource = compareLostIntent(sortByRankTier(imageSourceBase, visualScores, NO_RANK_SCORES, textScores), imageTiers)
  const contextSource = compareLostIntent(sortByRankTier(contextSourceBase, rankScores, NO_RANK_SCORES, textScores), contextTiers)
  const combinedCandidates = uniqueGalleryItems([...contextSourceBase, ...imageSourceBase])
  const combinedScores = new Map<string, number>()
  for (const item of combinedCandidates) {
    const visual = visualScores.get(item.id)
    const registeredText = rankScores.get(item.id)
    const localText = visualTextScores.get(item.id)
    const context = localText === undefined ? registeredText : Math.max(registeredText ?? 0, localText)
    // 사진이나 설명 한쪽만 있어도 높은 근거는 그대로 반영한다.
    if (visual !== undefined || context !== undefined) {
      combinedScores.set(item.id, referenceSearch && visual !== undefined && context !== undefined
        ? 0.55 * visual + 0.45 * context : combinedLostScore(visual, context))
    }
  }
  const combinedSource = compareLostIntent(
    sortByRankTier(combinedCandidates, combinedScores, NO_RANK_SCORES, textScores),
    combinedTiers,
  )
  const channelSources = { combined: combinedSource, context: contextSource, image: imageSource }
  const orderedSources = Object.fromEntries(LOST_RESULT_CHANNELS.map(which => {
    const source = channelSources[which]
    const ids = protectOrder.current ? directDisplayOrder(visibleOrder.current.get(which) ?? [], source) : source.map(item => item.id)
    visibleOrder.current.set(which, ids)
    const byId = new Map(source.map(item => [item.id, item]))
    return [which, ids.flatMap(itemId => byId.get(itemId) ?? [])]
  })) as Record<LostResultChannel, Candidate[]>
  const rankChanged = LOST_RESULT_CHANNELS.some(which =>
    orderedSources[which].some((item, index) => channelSources[which][index]?.id !== item.id))
  useEffect(() => {
    const protect = () => {
      const bounds = resultSurface.current?.getBoundingClientRect()
      if (window.scrollY > 0 && bounds && bounds.top < window.innerHeight && bounds.bottom >= 0) protectOrder.current = true
    }
    window.addEventListener('scroll', protect, { passive: true })
    return () => window.removeEventListener('scroll', protect)
  }, [])
  const matchedCandidates = combinedSource.filter(item => criteriaResult.hits.get(item.id)?.length).length
  const channelLength = channel === 'combined' ? combinedSource.length : channel === 'image' ? imageSource.length : contextSource.length
  const channelPages = Math.max(1, Math.ceil(channelLength / 12))
  useEffect(() => {
    const current = searchRequest.current
    if (!channel || !current?.ready || live.loading || live.loadingMore || live.moreFailed || live.error || contextPage <= channelPages) return
    if (!hasMore) {
      setParams(previous => {
        const next = new URLSearchParams(previous)
        next.set('page', String(channelPages))
        return next
      }, { replace: true })
      return
    }
    const target = channel + ':' + contextPage
    if (current.autoPage === target) return
    // A sparse result may contain no matches. Continue on a click rather than
    // silently scanning every remaining upstream page in the background.
    current.autoPage = target
    loadNextPage()
  }, [channel, channelPages, contextPage, hasMore, live.loading, live.loadingMore, live.moreFailed, live.error, loadNextPage, setParams])
  useEffect(() => {
    consumeAutoRankRef.current = onConsumeAutoRankConsent
  }, [onConsumeAutoRankConsent])
  useEffect(() => {
    if (rankScopeRef.current === contextRankScope) return
    rankScopeRef.current = contextRankScope
    autoRankConsumed.current = false
  }, [contextRankScope])
  useEffect(() => {
    if (contextRank?.scope === contextRankScope) return
    if (!searchRequest.current?.ready || !automaticComparison || autoRankConsumed.current
      || live.loading || live.error || rankBusy || !contextPageLoaded) return
    autoRankConsumed.current = true
    if (autoRankContext) {
      setLive(previous => ({ ...previous, autoCompare: true }))
      consumeAutoRankRef.current?.()
    }
    if (!needsContextComparison) return
    startContextRanking(contextRankScope, createContextRankInput(contextPageCandidates), true)
  }, [autoRankContext, automaticComparison, contextRankScope, contextPageCandidates, needsContextComparison, contextPageLoaded, live.error, live.loading, rankBusy])
  useEffect(() => {
    if (!automaticComparison || !analyzePublicPhotos || stopped || visualBusy || !newPhotoCount) return
    if (!searchRequest.current?.ready || live.loading || live.error || (referenceSearch && !referenceAvailable)) return
    void startVisualRanking(visualRankScope, 'auto')
  }, [automaticComparison, analyzePublicPhotos, stopped, visualBusy, newPhotoCount, visualRankScope,
    visualCandidateKey, live.error, live.loading, referenceSearch, referenceAvailable])
  const counts = { image: imageSource.length, context: contextSource.length }
  const statusFor = (which: LostResultChannel) => {
    const explicit = params.get('state') || params.get('combinedState') || params.get(which + 'State')
    if (explicit) return lostResultChannelState(params, which, counts)
    if (live.loading) return 'loading'
    if (live.error) return 'error'
    if (live.partial) return 'partial'
    return lostResultChannelState(params, which, counts)
  }
  // 채널마다 자기 AI 작업이 끝나는 대로 결과를 보여준다. 다른 채널을 기다리지 않는다.
  const rankRunning = rankBusy
  const visualRunning = visualRequestedScopeRef.current === visualRankScope && visualBusy
  const canStartAutomatic = automaticComparison && !live.loading && !live.error && !stopped
  const awaitingContext = canStartAutomatic && contextPageLoaded && needsContextComparison && !activeRank
    && (!autoRankConsumed.current || rankScopeRef.current !== contextRankScope)
  const awaitingPhotos = canStartAutomatic && analyzePublicPhotos && newPhotoCount > 0
    && (!referenceSearch || referenceAvailable) && !visualRunning
  const extendLookup = !channel && !stopped && live.autoCompare
    && hasMore && live.apiPage > 0 && !!live.periodCursor
    && !live.loading && !live.loadingMore && !live.partial && !live.moreFailed && !live.error
    && live.apiPage - (searchRequest.current?.roundStart ?? 1) + 1 < PUBLIC_AUTO_ROUNDS
  useEffect(() => {
    if (!extendLookup) return
    const timer = window.setTimeout(() => fetchNextPage(true), 250)
    return () => window.clearTimeout(timer)
  }, [extendLookup, fetchNextPage])
  const searchMotionPending = !stopped && (live.loading || extendLookup || (live.loadingMore && live.autoCompare) || awaitingContext || awaitingPhotos
    || (rankRunning && rankIsAutomatic.current) || (visualRunning && visualIsAutomatic.current))
  useEffect(() => {
    if (!referenceAvailable || !referenceRun || searchMotionPending || live.loading || visualBusy) return
    if (!(live.apiPage || live.error || stopped)) return
    const release = () => { referenceRun.release(); setFinishedReference(referenceRun) }
    if (!comparableAgain) { release(); return }
    // Keep only this visible run eligible for a brief failed-photo retry.
    const timer = window.setTimeout(release, 300_000)
    return () => window.clearTimeout(timer)
  }, [referenceAvailable, referenceRun, searchMotionPending, live.loading, live.apiPage, live.error, stopped, visualBusy, comparableAgain])
  const contextProgress: SearchProgressMetric | undefined = rankRunning || awaitingContext || activeRank
    ? { label: '공개 설명 비교', unit: '건', total: contextPageCandidates.length,
      completed: activeRank?.length ?? 0, active: rankRunning ? contextPageCandidates.length - (activeRank?.length ?? 0) : undefined }
    : undefined
  const currentPhotoWork = photoWork?.scope === visualRankScope ? photoWork : undefined
  const photoProgress: SearchProgressMetric | undefined = currentPhotoWork
    ? { label: '이번 공개 사진 비교', unit: '장', ...currentPhotoWork }
    : awaitingPhotos ? { label: '이번 공개 사진 비교', unit: '장', total: uncheckedPhotos, completed: 0 }
      : undefined
  const publicProgress: SearchProgressMetric = {
    label: '공개 목록 조회', unit: '페이지',
    completed: live.coverage ? Object.values(live.coverage.sources).reduce((count, source) => count + source.pagesRead, 0) : undefined,
  }
  const searchProgress = [photoProgress, contextProgress, publicProgress]
    .filter((metric): metric is SearchProgressMetric => !!metric).slice(0, 2)
  const channelBusy: Record<LostResultChannel, boolean> = {
    combined: live.loading || live.loadingMore || (!stopped && (awaitingContext || awaitingPhotos || rankRunning || visualRunning)),
    context: live.loading || live.loadingMore || (!stopped && (awaitingContext || rankRunning)),
    image: analyzePublicPhotos && (live.loading || live.loadingMore || (!stopped && awaitingPhotos)) || visualRunning,
  }

  function changeAssistant(patch: Partial<GalleryAssistantState>) { if (onAssistantChange) onAssistantChange(patch); else setLocalAssistant(previous => ({ ...previous, ...patch })) }
  function showAssistant(next: boolean) { changeAssistant({ open: next }); requestAnimationFrame(() => next ? input.current?.focus() : toggle.current?.focus()) }
  function startEditing(photoEdit = false, query = draft.query) {
    setEditor({ draft: { ...snapshotSearchDraft('lost', draft), query }, photoEdit })
    setEditorError('')
    setEditNotice('')
    if (!photoEdit) requestAnimationFrame(() => editorInput.current?.focus())
  }
  function cancelEditing() { setEditor(null); setEditorError(''); requestAnimationFrame(() => editButton.current?.focus()) }
  function commitEditing(submittedDraft?: SearchDraft, autoRankConsent = false) {
    if (!editor) return
    setEditorError(commitSearch(submittedDraft ?? editor.draft, autoRankConsent) ?? '')
  }
  async function searchSummary(query: string, signal: AbortSignal) {
    if (referenceSearch) { startEditing(true, query); return }
    const nextDraft = { ...draft, query, aiPlan: undefined }
    if (validateSearch('lost', nextDraft, null) === 'empty') return copy.emptyInput
    const aiPlan = await prepareAiSearch('lost', query, [], {}, signal).catch(() => undefined)
    if (!signal.aborted) return commitSearch({ ...nextDraft, aiPlan }, true)
  }
  function commitSearch(nextDraft: SearchDraft, autoRankConsent = false) {
    const problem = validateSearch('lost', nextDraft, null)
    if (problem) return problem === 'too-many-photos' ? `참고 사진은 ${MAX_LOST_REFERENCE_PHOTOS}장까지 추가할 수 있어요.` : copy.emptyInput
    if (getReferencePhotos(nextDraft).length && !canUseLostReferenceSearch()) return LOST_REFERENCE_UNAVAILABLE
    restoredSnapshotRef.current = null
    setReloadToken(token => token + 1)
    onCommitSearch(nextDraft, autoRankConsent)
    const next = new URLSearchParams(params)
    for (const key of ['page', 'state', 'combinedState', 'imageState', 'contextState']) next.delete(key)
    const nextKey = location.pathname + (next.size ? '?' + next.toString() : '')
    scrollPositions.set(nextKey, 0)
    if (next.toString() !== params.toString()) setParams(next, { replace: true })
    setEditor(null); setEditorError(''); setLocalAssistant(createGalleryAssistantState()); setEditNotice('검색 내용을 수정했어요.')
    requestAnimationFrame(() => editButton.current?.focus())
  }
  function rememberScroll() { scrollPositions.set(pageKey, window.scrollY); restoringScroll.current = true }
  function linkTo(which?: LostResultChannel) { const next = new URLSearchParams(params); next.delete('page'); return '/lost-found/results' + (which ? '/' + which : '') + (next.size ? '?' + next.toString() : '') }
  function stopWaiting() {
    referenceRun?.release()
    searchRequest.current?.controller.abort()
    searchRequest.current = null
    rankRequestSequence.current += 1
    visualRequestSequence.current += 1
    visualInFlight.current = undefined
    contextInFlight.current = undefined
    setRankBusy(false)
    setVisualBusy(false)
    setStopped(true)
    setLive(previous => ({ ...previous, loading: false, loadingMore: false }))
  }
  function resumeWaiting() {
    if (referenceSearch && !referenceRun?.active) { startEditing(true); return }
    if (!live.apiPage) { retry(); return }
    searchRequest.current = { controller: new AbortController(), ready: true, loadingMore: false, refreshing: false, roundStart: live.apiPage }
    setStopped(false)
    setLive(previous => ({ ...previous, autoCompare: true, moreFailed: false }))
    if (analyzePublicPhotos && newPhotoCount) void startVisualRanking(visualRankScope, 'auto')
  }
  function retry() {
    if (referenceSearch && !referenceRun?.active) { startEditing(true); return }
    const next = new URLSearchParams(params)
    for (const key of ['state', 'combinedState', 'imageState', 'contextState']) next.delete(key)
    if (next.toString() !== params.toString()) setParams(next, { replace: true })
    restoredSnapshotRef.current = null
    setReloadToken(token => token + 1)
  }
  async function refreshResults() {
    const current = searchRequest.current
    if (!current?.ready || current.refreshing) return
    current.refreshing = true
    setRefreshing(true)
    setRefreshNotice(null)
    try {
      // 같은 조건으로 최신 공개 목록을 다시 읽어 이전에 보지 못한 항목만 가려낸다.
      const payload = await searchLostFound(keyword, 1, API_ROWS, hints, photoOptions, current.controller.signal)
      if (searchRequest.current !== current) return
      const known = new Set([...baselineIds, ...publicText.map(item => toCandidate(item).id)])
      const unseen = uniqueGalleryItems([...payload.items, ...(payload.contextItems ?? [])])
        .filter(item => !known.has(toCandidate(item).id) && hasPublicClue(item, evidenceTerms))
      const additions = newPhotosInResults([...live.raw, ...newItems], unseen)
      setLive(previous => ({
        ...previous,
        photoRaw: uniqueGalleryItems([...previous.photoRaw, ...(payload.photoItems ?? [])]),
        contextRaw: uniqueGalleryItems([...previous.contextRaw, ...(payload.contextItems ?? [])]),
      }))
      setNewItems(additions)
      setBaselineIds([...known, ...unseen.map(item => toCandidate(item).id)])
      setLastRefreshAt(Date.now())
      setRefreshNotice({
        message: additions.length > 0 ? `새 후보 ${additions.length}건을 찾았어요.`
          : payload.errors.length > 0 ? '확인한 공개 목록에 새 후보가 없어요. 일부 목록은 불러오지 못했어요.'
            : '새로 확인된 후보가 없어요.',
      })
    } catch {
      if (searchRequest.current === current) setRefreshNotice({ message: '새 후보를 확인하지 못했어요. 다시 시도해 주세요.', error: true })
    } finally {
      if (searchRequest.current === current) {
        current.refreshing = false
        setRefreshing(false)
      }
    }
  }
  function includeNewItems() {
    if (!visibleNewItems.length) return
    setLive(previous => ({ ...previous, raw: [...visibleNewItems, ...previous.raw], fetched: previous.fetched + visibleNewItems.length }))
    setNewItems([])
    setBaselineIds([...baselineIds, ...newItems.map(item => toCandidate(item).id)])
  }
  function changePage(page: number) { rememberScroll(); const next = new URLSearchParams(params); next.set('page', String(page)); setParams(next) }
  function createContextRankInput(candidates: AiContextRankCandidate[]): ContextRankInput {
    const filters = Object.fromEntries(Object.entries(contextFilters).filter(([, value]) => !!value))
    return {
      originalQuery: draft.aiPlan?.originalQuery || draft.query,
      searchQuery: draft.aiPlan?.channels.context.query || draft.aiPlan?.channels.combined.query || draft.query,
      imageDescriptions: draft.aiPlan?.imageDescriptions ?? [],
      filters,
      candidates,
    }
  }
  function startContextRanking(scope: string, request: ContextRankInput, automatic = false) {
    const current = searchRequest.current
    if (!current?.ready || contextInFlight.current !== undefined) return
    const candidates = request.candidates.filter(candidate => !comparedContext.current.has(candidate.id)
      && (!automatic || !attemptedContext.current.has(candidate.id)))
    if (!candidates.length) {
      const results = request.candidates.flatMap(candidate => {
        const result = comparedContext.current.get(candidate.id)
        return result ? [result] : []
      })
      if (results.length) setContextRank({ scope, results })
      return
    }
    rankIsAutomatic.current = automatic
    const requestId = ++rankRequestSequence.current
    contextInFlight.current = requestId
    setRankBusy(true)
    setRankError('')
    candidates.forEach(candidate => attemptedContext.current.add(candidate.id))
    void rankLostContextCandidates({ ...request, candidates }, current.controller.signal).then(results => {
      if (requestId !== rankRequestSequence.current || searchRequest.current !== current) return
      results.forEach(result => comparedContext.current.set(result.id, result))
      setContextRank({ scope, results: [...comparedContext.current.values()] })
    }).catch(cause => {
      if (requestId === rankRequestSequence.current) setRankError(cause instanceof Error ? cause.message : '설명·장소 후보를 비교하지 못했어요.')
    }).finally(() => {
      if (requestId === rankRequestSequence.current) { contextInFlight.current = undefined; setRankBusy(false) }
    })
  }
  async function startVisualRanking(scope: string, action: 'auto' | 'compare' | 'retry' = 'compare') {
    const automatic = action === 'auto'
    const current = searchRequest.current
    if (!current?.ready || visualInFlight.current !== undefined || !visualCandidates.length) return
    if (referenceSearch && !referenceRun?.active) { if (!automatic) startEditing(true); return }
    const previous = visualMatch?.searchKey === visualSearchKey ? visualMatch : undefined
    const results = new Map<string, AiVisualMatchResult>(previous?.results.map(result => [result.id, result]))
    const candidatesToCheck = visualCandidates.filter(candidate => {
      if (results.has(candidate.id)) return false
      const failed = photoFailures.current.get(candidate.id)
      return action === 'retry' ? !!failed && failed.attempts < 2 && canRetryPhoto(failed.reason) : !failed
    })
    if (!candidatesToCheck.length) return
    visualRequestedScopeRef.current = scope
    visualIsAutomatic.current = automatic
    const requestId = ++visualRequestSequence.current
    visualInFlight.current = requestId
    setVisualBusy(true)
    setVisualError('')
    const work = { scope, total: candidatesToCheck.length, completed: 0, active: 0, failed: 0 }
    let source = previous?.source ?? 'multimodal'
    try {
      const batchSize = referenceSearch ? LOST_REFERENCE_BATCH_SIZE : VISUAL_BATCH_ROWS
      const windowSize = referenceSearch ? batchSize : batchSize * VISUAL_PARALLEL_BATCHES
      for (let start = 0; start < candidatesToCheck.length; start += windowSize) {
        if (requestId !== visualRequestSequence.current) return
        const chunks = [candidatesToCheck.slice(start, start + batchSize)]
        const next = candidatesToCheck.slice(start + batchSize, start + windowSize)
        if (next.length) chunks.push(next)
        work.active = chunks.reduce((count, candidates) => count + candidates.length, 0)
        setPhotoWork({ ...work })
        await Promise.allSettled(chunks.map(async candidates => {
          let checked = 0
          let failures: Record<string, PhotoFailure> = {}
          try {
            const query = draft.aiPlan?.originalQuery || draft.query || draft.aiPlan?.channels.image.query || ''
            const reply = referenceSearch && referenceRun ? await referenceRun.compare(query, candidates, current.controller.signal)
              : await matchPublicItemImages({
              query,
              imageFeatures: criteria.imageFeatures,
              candidates,
            }, current.controller.signal)
            if (requestId !== visualRequestSequence.current) return
            failures = reply.failures ?? {}
            const requested = new Set(candidates.map(candidate => candidate.id))
            for (const result of reply.results) {
              if (result.basis !== 'photo' || !requested.delete(result.id)) continue
              photoFailures.current.delete(result.id)
              results.set(result.id, result)
              checked += 1
            }
            source = reply.source
            setVisualMatch({ scope, searchKey: visualSearchKey, results: [...results.values()], source })
          } catch (error) {
            if (referenceSearch && requestId === visualRequestSequence.current && !current.controller.signal.aborted) {
              setVisualError(error instanceof Error ? error.message : '일부 공개 사진을 비교하지 못했어요.')
            }
          }
          finally {
            if (requestId === visualRequestSequence.current) {
              for (const candidate of candidates) {
                if (results.has(candidate.id)) continue
                const old = photoFailures.current.get(candidate.id)
                const reason = failures[candidate.id] ?? 'inference'
                photoFailures.current.set(candidate.id, { reason, attempts: (old?.attempts ?? 0) + 1 })
              }
              work.active -= candidates.length
              work.completed += checked
              work.failed += candidates.length - checked
              setPhotoWork({ ...work })
            }
          }
        }))
      }
      if (requestId !== visualRequestSequence.current) return
      setVisualMatch({ scope, searchKey: visualSearchKey, results: [...results.values()], source })
    } finally {
      if (requestId === visualRequestSequence.current) { visualInFlight.current = undefined; setVisualBusy(false) }
    }
  }
  function rankCurrentContext() {
    if (!contextPageCandidates.length) return
    startContextRanking(contextRankScope, createContextRankInput(contextPageCandidates))
  }
  function reapplyWithReference(state: GalleryAssistantState) {
    startEditing(true, state.optimizedQuery?.trim() || combineGalleryQuery(draft.query, state.conditions))
  }
  function retryContextRanking() {
    if (!contextPageCandidates.length) return
    startContextRanking(contextRankScope, createContextRankInput(contextPageCandidates))
  }

  useRecentVisit('result', !!recordId && !live.loading && !live.error && !!live.apiPage)
  if (!draft.query.trim() && !referenceSearch) return <main id="main-content" className="content-workspace"><PageHeading title="비슷한 물건 후보" /><EmptyState title="잃어버린 물건을 알려 주세요"><Link to="/lost-found" className="button button--primary">분실물 찾기</Link></EmptyState></main>

  function renderSection(which: LostResultChannel, full = false) {
    const status = statusFor(which)
    const items = orderedSources[which]
    const modelScores = which === 'combined' ? combinedScores : which === 'image' ? visualScores : rankScores
    const modelBasis = which === 'combined' ? 'AI 추천' : which === 'image' ? 'AI 사진' : 'AI 설명'
    const pages = Math.max(1, Math.ceil(items.length / 12))
    // 마지막 페이지에서 '다음'을 누르면 페이지 번호를 먼저 올리고 API 추가 호출을 기다린다.
    const page = Math.max(1, Math.floor(Number(params.get('page')) || 1))
    const shown = full ? items.slice((page - 1) * 12, page * 12) : items.slice(0, GALLERY_PREVIEW_LIMIT)
    const sectionRank = which === 'context' && full ? activeRank : null
    const waitingForMore = full && !shown.length && live.loadingMore
    const failedBeyondLastPage = full && page > pages && live.moreFailed
    const busy = channelBusy[which]
    const holdEmpty = !shown.length && !live.error && extendLookup
    const available = (status === 'success' || status === 'partial') && (!busy || shown.length > 0)
    const photoComparisonIncomplete = which === 'image' && !busy && (hasPhotoFailures || !!visualError)
    const photoComparisonPending = which === 'image' && !busy && !stopped && !live.error
      && !visualError && newPhotoCount > 0
    let emptyTitle = hasMore ? '조회한 범위에 맞는 후보가 없어요' : '조건에 맞는 후보가 없어요'
    let emptyDescription = hasMore && (full || which === 'combined') ? '더 확인할 공개 목록이 있어요.' : undefined
    if (photoComparisonIncomplete) {
      emptyTitle = '아직 확인하지 못한 사진이 있어요'
      emptyDescription = comparableAgain ? '다시 확인할 수 있는 사진만 비교해요.' : '등록 설명에서 찾은 후보는 볼 수 있어요.'
    } else if (photoComparisonPending) {
      emptyTitle = analyzePublicPhotos ? '아직 비교하지 않은 공개 사진이 있어요' : '이번에는 등록 내용을 비교했어요'
      emptyDescription = `원하면 공개 사진 ${newPhotoCount}장을 비교할 수 있어요.`
    } else if (which === 'image' && !stopped && visualCandidates.length > 0 && uncheckedPhotos === 0) {
      emptyDescription = `공개 사진 ${visualCandidates.length}장을 비교했어요.${hasMore ? ' 더 확인할 공개 목록이 있어요.' : ''}`
    }
    if (live.partial) emptyTitle = '일부 공개 목록을 아직 확인하지 못했어요'
    const canExtendContext = which === 'context' && !full && hasMore && !live.moreFailed && !live.partial && !stopped
    if (canExtendContext) emptyTitle = '아직 맞는 설명을 찾지 못했어요'
    return <section className={'gallery-result-section lost-result-section' + (!full && which !== 'combined' ? ' gallery-result-section--secondary' : '')} key={which} aria-labelledby={id + '-' + which}>
      {full ? <h2 className="visually-hidden" id={id + '-' + which}>{titles[which]}</h2>
        : <div className="gallery-result-section__heading"><ResultChannelLabel channel={which} id={id + '-' + which} title={titles[which]} description={referenceSearch && which === 'image' ? '참고 사진을 공개 후보 사진과 비교해요.' : descriptions[which]} />{(available || status === 'empty') && (items.length > GALLERY_PREVIEW_LIMIT || hasMore) && <Link className="gallery-result-section__more" to={linkTo(which)} aria-label={titles[which] + ' 더보기'}>더 보기<ArrowRight aria-hidden="true" /></Link>}</div>}
      {which === 'context' && referenceSearch && !originalQuery && !available && <p className="field__help">글을 함께 입력하면 공개 설명도 비교해요.</p>}
      {full && page <= pages && live.moreFailed && <p className="lost-results__partial" role="alert">추가 후보를 불러오지 못했어요. <button type="button" onClick={loadNextPage}>다시 시도</button></p>}
      {full && which === 'context' && available && needsContextComparison && <div className="lost-context-ranker">
        <button type="button" className="button button--secondary" disabled={rankBusy} onClick={rankCurrentContext}><Sparkles aria-hidden="true" />{activeRank ? '다시 비교' : '비슷한 물건 찾기'}</button>
        <span>이 페이지 후보 {contextPageCandidates.length}개 · 원할 때만 비교</span>
      </div>}
      {full && which === 'image' && !live.loading && !live.error && newPhotoCount > 0 && <div className="lost-context-ranker">
        <button type="button" className="button button--secondary" disabled={visualBusy || live.loadingMore || stopped} onClick={() => startVisualRanking(visualRankScope)}><Sparkles aria-hidden="true" />{activeVisual ? '남은 사진 비교' : '사진 특징으로 비교'}</button>
        <span>공개 사진 {visualCandidates.length - uncheckedPhotos}/{visualCandidates.length}장 비교</span>
      </div>}
      {!full && photoComparisonPending && shown.length > 0 && <div className="lost-context-ranker">
        <button type="button" className="button button--secondary" onClick={() => startVisualRanking(visualRankScope)}>남은 사진 비교</button>
        <span>비교하지 않은 공개 사진 {uncheckedPhotos}장</span>
      </div>}
      {busy && shown.length > 0 && <InlineSearchMotion exploratory label="후보 순서를 정리하고 있어요" />}
      {(status === 'loading' || waitingForMore || busy || holdEmpty) && !shown.length
        ? <InlineSearchMotion label={waitingForMore || extendLookup || live.loadingMore ? '다음 공개 목록을 확인하고 있어요' : holdEmpty ? '공개 사진 비교가 진행 중이에요' : status === 'loading' ? '공개 후보를 살펴보고 있어요' : '후보 순서를 정리하고 있어요'} />
        : failedBeyondLastPage ? <EmptyState title="다음 페이지를 불러오지 못했어요" error>
          <button type="button" className="button button--primary" onClick={loadNextPage}>다시 시도</button>
          <button type="button" className="button button--secondary" onClick={() => changePage(pages)}>이전 결과 보기</button>
        </EmptyState>
        : status === 'error' ? <EmptyState title="이 기준의 후보를 불러오지 못했어요" description="다른 검색 기준도 살펴볼 수 있어요." error><RetryButton onClick={() => retry()} /></EmptyState>
          : status === 'confirmation' ? <EmptyState title="검색 내용을 확인해 주세요" description="입력 확인이 필요한 상태의 화면 예시예요."><button type="button" className="button button--secondary" onClick={() => startEditing()}>검색 수정</button><RetryButton onClick={() => retry()} /></EmptyState>
            : status === 'empty' || !shown.length ? <EmptyState search={full || which === 'combined'}
              title={emptyTitle} description={emptyDescription}>
              {!full && photoComparisonPending && <button type="button" className="button button--secondary" onClick={() => startVisualRanking(visualRankScope)}>남은 사진 비교</button>}
              {canExtendContext && <button type="button" className="button button--secondary" onClick={loadNextPage}>다음 공개 목록 확인</button>}
              {full && hasMore && !live.moreFailed && <button type="button" className="button button--primary" onClick={loadNextPage}>다음 공개 후보 확인</button>}
              {which === 'combined' && restoredSnapshot && <button type="button" className="button button--secondary" onClick={retry}>현재 조건으로 다시 조회</button>}
              {(full || which === 'combined') && <><button type="button" className="button button--secondary" onClick={() => startEditing()}>검색 수정</button><a className="button button--secondary" href={OFFICIAL_SEARCH_URL} target="_blank" rel="noreferrer">공식 목록 찾기</a></>}</EmptyState>
              : <>{full && (pages > 1 || hasMore) && <Pagination page={page} pages={pages} onChange={changePage} inputId={'lost-' + which + '-page-top'} position="top" allowBeyond={hasMore} />}
                <div className="gallery-result-grid lost-result-grid">{shown.map(item => {
                  const score = modelScores.get(item.id)
                  const tier = (which === 'combined' ? combinedTiers : which === 'context' ? contextTiers : imageTiers).get(item.id)
                  const evidenceLabel = tier === 3 ? '등록 내용 일치'
                    : tier === 2 ? '핵심 단서 유사'
                      : tier !== undefined ? '일부 단서 일치' : undefined
                  const ranking = import.meta.env.DEV ? {
                    score: score ?? textScores.get(item.id) ?? 0,
                    basis: score === undefined ? '텍스트 대체' : modelBasis,
                  } : undefined
                  return <FoundCard key={item.id} item={item} ranking={ranking} evidenceLabel={evidenceLabel} to={'/lost-found/item/' + (item.source ?? 'police') + '/' + encodeURIComponent((item.atcId ?? item.id) + ':' + (item.fdSn ?? '1')) + '?back=' + encodeURIComponent(pageKey)} />
                })}</div>
                {sectionRank && <details className="lost-context-rank-details"><summary>비교 근거와 장소 정보 보기</summary><ol>{sectionRank.map(result => {
                  const item = shown.find(candidate => candidate.id === result.id)
                  return <li key={result.id}><strong>{item?.title ?? '공개 후보'}</strong><ul>{result.reasons.map((reason, index) => <li key={index}>{reason}</li>)}</ul><p><strong>{locationRelationLabels[result.locationRelation]}</strong>{result.locationEvidence ? ` · ${result.locationEvidence}` : ''}</p><p>{result.uncertainty}</p></li>
                })}</ol><p className="lost-context-rank-details__note">이 근거는 같은 물건임을 확인하지 않아요. 장소 정보는 공개 문구에 따른 가능성일 뿐이에요.</p></details>}
                {full && (pages > 1 || hasMore) && <Pagination page={page} pages={pages} onChange={changePage} inputId={'lost-' + which + '-page-bottom'} allowBeyond={hasMore} />}</>}
    </section>
  }
  const assistantToggle = <button type="button" className="button button--secondary lost-results__assistant" ref={toggle} aria-controls={id} aria-expanded={open} disabled={!!editor} onClick={() => showAssistant(!open)}><MessageSquare aria-hidden="true" />{open ? '도우미 접기' : '검색 도우미'}</button>
  const applyRefinement = referenceSearch ? reapplyWithReference : onRefine
  const assistantPanel = <GallerySearchAssistant id={id} mode="lost" wide={wide} hideHeading={!wide} state={assistant} baseQuery={draft.query} inputRef={input} onChange={changeAssistant} onClose={() => showAssistant(false)} onApply={applyRefinement} />
  const renderQuerySummary = (action?: ReactNode, feedback?: ReactNode) =>
    <GalleryQuerySummary mode="lost" key={draft.query + ':' + referenceSearch} draft={draft}
      editButtonRef={editButton} onEdit={startEditing} onSearch={searchSummary} secondaryAction={action} feedback={feedback} />
  const hasInitialCandidates = live.raw.length + live.contextRaw.length + live.photoRaw.length > 0
  const motionKey = JSON.stringify([recordId, keyword, hintsKey, reloadToken, selectedFrom, selectedTo])
  const hasAppliedCriteria = hasSearchCriteria(criteria) && !live.loading && !live.error
  const hasResultDetails = hasAppliedCriteria || !!lastRefreshAt || !!(activeRank && !rankBusy) || !!(activeVisual && !visualBusy)

  return <div className={'gallery-search-shell lost-search-shell' + (wide && open ? ' gallery-search-shell--open' : '')}><main id="main-content" className="content-workspace gallery-results lost-results" onClickCapture={event => { if (!event.ctrlKey && !event.metaKey && !event.shiftKey && event.button === 0 && event.target instanceof Element && event.target.closest('a')) rememberScroll() }}>
    <PageHeading title={channel ? titles[channel] : '비슷한 물건 후보'} description={copy.publicScope}
      back={channel ? { to: linkTo(), label: '비슷한 물건 후보로' } : fromHistory ? { to: '/history', label: '찾은 기록으로' } : undefined} action={assistantToggle} />
    <div className={'lost-results__search' + (editor ? ' lost-results__search--editing' : '')}>
      {editor ? <div className="gallery-query-editor"><SearchComposer mode="lost" draft={editor.draft} error={editorError} textareaRef={editorInput} initialAttachmentOpen={editor.photoEdit} submitLabel="다시 검색" onDraft={patch => { setEditor(previous => previous ? { ...previous, draft: { ...previous.draft, ...patch } } : previous); setEditorError('') }} onSubmit={commitEditing} onError={setEditorError} secondaryAction={<button type="button" className="button button--secondary gallery-query-editor__cancel" onClick={cancelEditing}>취소</button>} />{editorError && <p id="search-error" className="form-error" role="alert">{editorError}</p>}</div>
        : applyRefinement ? <AiQueryOptimizer key={recordId ?? 'unrecorded'} mode="lost" baseQuery={draft.query} state={assistant} onChange={changeAssistant} onApply={applyRefinement} renderInline={renderQuerySummary} />
          : renderQuerySummary()}
      <div className="lost-results__filters">
        <LostResultFilters toolbarActions={(!referenceSearch || referenceAvailable) && <button type="button" className="text-button lost-results__refresh" onClick={() => void refreshResults()}
          disabled={refreshing || !live.apiPage || live.loading}>{refreshing ? '확인 중…' : '새 후보 확인'}</button>} />
      </div>
    </div>
    <p className="visually-hidden" role="status">{editNotice}</p>
    {referenceSearch && !referenceAvailable && !editor && !searchMotionPending && <p className="field__help">
      참고 사진은 검색 후 보관하지 않아요. {(!live.apiPage || live.hasMore) && <button type="button" className="text-button" onClick={() => startEditing(true)}>사진 다시 선택</button>}
    </p>}
    {refreshNotice && <p className={refreshNotice.error ? 'lost-context-rank-status lost-context-rank-status--error' : 'lost-context-rank-status'} role={refreshNotice.error ? 'alert' : 'status'}>{refreshNotice.message}</p>}
    {live.partial && !live.loading && <p className="lost-results__partial" role="status">일부 공개 목록을 불러오지 못했어요. <button type="button" disabled={live.loadingMore} onClick={live.periodCursor && hasMore ? loadNextPage : retry}>다시 시도</button></p>}
    {live.coverage && <div className="lost-results__coverage">
      <PublicSearchScope coverage={live.coverage} />
      <span className="field__help">{live.periodRows !== undefined && `${live.periodRows.toLocaleString('ko-KR')}건 조회`}{(analyzePublicPhotos || visualMatch || visualRunning) && visualCandidates.length > 0 && <> · 사진 {visualCandidates.length - uncheckedPhotos}/{visualCandidates.length}장 비교</>}{hasPhotoFailures && ` · 확인 제한 ${uncheckedPhotos - newPhotoCount}장`}</span>
      {hasMore && !channel && !stopped && !(live.autoCompare && searchMotionPending) && <button type="button" className="button button--secondary" disabled={live.loadingMore} onClick={loadNextPage}>{live.loadingMore ? '공개 목록 확인 중…' : '공개 목록 더 확인'}</button>}
      {live.moreFailed && !live.loadingMore && <span className="field__help" role="status">다음 목록을 확인하지 못해 자동 조회를 멈췄어요.</span>}
    </div>}
    {live.scanLimitReached && (!live.coverage || !hasMore) && <p className="field__help">더 오래된 기록은 <a href={OFFICIAL_SEARCH_URL} target="_blank" rel="noreferrer">공식 습득물 검색</a>에서 확인해 주세요.</p>}
    {!searchMotionPending && rankRunning && contextProgress && <div className="lost-context-rank-status" role="status">
      <SearchProgressDetails metrics={[contextProgress]} />
    </div>}
    {rankError && <p className="lost-context-rank-status lost-context-rank-status--error" role="alert">{rankError}{contextPageCandidates.length > 0 && <> <button type="button" onClick={retryContextRanking}>다시 시도</button></>}</p>}
    {!searchMotionPending && visualRunning && photoProgress && <div className="lost-context-rank-status" role="status">
      <SearchProgressDetails metrics={[photoProgress]} />
    </div>}
    {!stopped && !visualBusy && (visualError || hasPhotoFailures) && <p className="lost-context-rank-status lost-context-rank-status--error" role="status">{visualError || '일부 공개 사진을 비교하지 못했어요. 등록 내용으로 찾은 후보는 볼 수 있어요.'}{comparableAgain && <button type="button" onClick={() => startVisualRanking(visualRankScope, 'retry')}>사진만 다시 비교</button>}</p>}
    {params.get('state') === 'stale' && <p className="inline-error">공식 기록이 변경된 상태 예시예요.</p>}
    {visibleNewItems.length > 0 && <section className="gallery-result-section lost-result-section" aria-labelledby={id + '-new'}>
      <div className="gallery-result-section__heading"><div><h2 id={id + '-new'}>신규</h2><p>마지막 검색·새로고침 이후 새로 확인된 공개 후보예요.</p></div>
        <button type="button" className="gallery-result-section__more" onClick={includeNewItems}>종합 결과에 포함</button></div>
      <div className="gallery-result-grid lost-result-grid">{visibleNewItems.map(item => {
        const candidate = toCandidate(item)
        return <FoundCard key={candidate.id} item={candidate} to={'/lost-found/item/' + (candidate.source ?? 'police') + '/' + encodeURIComponent((candidate.atcId ?? candidate.id) + ':' + (candidate.fdSn ?? '1')) + '?back=' + encodeURIComponent(pageKey)} />
      })}</div>
    </section>}
    <SearchMotion key={motionKey} pending={searchMotionPending} partial={combinedSource.length > 0} progress={searchProgress}
      kind="lost" results={resultSurface} onStop={stopWaiting} />
    <div className="gallery-results__sections" ref={resultSurface}
      onFocus={event => { if (event.target.closest('a.found-card, button, input')) protectOrder.current = true }}
      onPointerDown={event => { if ((event.target as Element).closest('a.found-card')) protectOrder.current = true }}>
      {stopped && <SearchWaitStopped onRetry={resumeWaiting} retained={combinedSource.length > 0} />}
      {rankChanged && <button type="button" className="button button--secondary" onClick={() => { protectOrder.current = false; redrawOrder(order => order + 1) }}>
        {searchMotionPending ? '최신 순위 반영' : '최종 순위 보기'}
      </button>}
      {live.error && !hasInitialCandidates ? <EmptyState title="검색 결과를 불러오지 못했어요" description={live.error} error><RetryButton onClick={retry} label="다시 시도" /></EmptyState>
        : (hasInitialCandidates || (!live.loading && !stopped))
        && (channel ? renderSection(channel, true) : LOST_RESULT_CHANNELS.map(which => renderSection(which)))}
    </div>
    {(draft.aiPlan || hasResultDetails) && <div className="lost-results__details">
      {draft.aiPlan && <AiSearchPlanView plan={draft.aiPlan} originalQuery={draft.aiPlan.originalQuery || draft.query} />}
      {hasResultDetails && <details className="lost-ai-criteria lost-ai-criteria--disclosure">
        <summary>
          <strong>{hasAppliedCriteria ? '후보를 찾는 데 쓴 단서' : '후보 확인 정보'}</strong>
          {hasAppliedCriteria && <span>{matchedCandidates > 0 ? ` · 일치 ${matchedCandidates.toLocaleString('ko-KR')}건` : ' · 넓게 검색한 결과'}</span>}
        </summary>
        <div className="lost-ai-criteria__body">
          {hasAppliedCriteria && <>
            <div className="lost-ai-criteria__chips">{(['apiKeywords', 'include', 'any', 'exclude', 'imageFeatures'] as const).filter(key => criteria[key].length > 0).map(key => <span key={key} className={'lost-ai-criteria__chip lost-ai-criteria__chip--' + key}><strong>{criteriaLabels[key]}</strong>{criteria[key].join(' · ')}</span>)}</div>
          </>}
          {activeRank && !rankBusy && <p className="lost-ai-criteria__note">이 페이지 후보 {activeRank.length}개의 공개 기록과 검색어를 비교했어요.</p>}
          {lastRefreshAt && <p className="lost-ai-criteria__note">마지막 확인 <time dateTime={new Date(lastRefreshAt).toISOString()}>{new Date(lastRefreshAt).toLocaleString('ko-KR')}</time></p>}
        </div>
      </details>}
    </div>}
    <p className="field__help result-disclaimer">내 물건인지와 보관 여부는 보관기관에 확인해 주세요.</p>
  </main>{wide ? open && <div className="gallery-assistant-dock">{assistantPanel}</div> : <Modal open={open} title="검색 도우미" focusKey={id} className="gallery-assistant-modal" initialFocus={input} onClose={() => showAssistant(false)}>{assistantPanel}</Modal>}
  </div>
}
