import { useSearchMeasurement } from '../feedback/search-metrics'
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { refineLocalTarget, useBrowserTextPhotos } from '../search/ai-search-api'
import { PUBLIC_THUMBNAIL_BATCH } from '../search/public-thumbnails'
import { ArrowRight, Bot, MessageSquare, Sparkles } from 'lucide-react'
import { Link, useLocation, useSearchParams } from 'react-router-dom'
import Modal from '../../components/Modal'
import SearchComposer from '../search/SearchComposer'
import { matchingReferenceDetails, referenceFacets, type ReferenceProfile } from '../search/reference-attributes'
import { referenceColorIntent } from '../search/browser-reference-intent'
import { asksForDifferentPhotoColor } from '../search/browser-visual-prompts'
import { copy } from '../search/copy'
import { AiSearchPlanView } from '../search/AiSearchControls'
import { combineGalleryQuery, createGalleryAssistantState, GALLERY_PREVIEW_LIMIT, uniqueGalleryItems, type GalleryAssistantState } from '../search/gallery-search-model'
import { SearchMotion, SearchProgressDetails, SearchWaitStopped, type SearchProgressMetric } from '../motion/SearchMotion'
import { captureResultAnchor, isSearchScrollKey, moveWithAnchor, type ResultAnchor } from '../motion/loading-exit'
import { useSearchRankProtection } from '../motion/useSearchNavigation'
import { getReferencePhotos, snapshotSearchDraft, validateSearch, MAX_LOST_REFERENCE_PHOTOS, type SearchDraft } from '../search/model'
import { canUseLostReferenceSearch, LOST_REFERENCE_BATCH_SIZE, LOST_REFERENCE_UNAVAILABLE, LostReferenceUnreadable, lostReferencePartialMessage, verifyLostReferenceDevice, type LostReferenceRun } from '../search/lost-reference-run'
import { LOST_RESULT_CHANNELS, assessLostMixedPhoto, assessLostTextPhoto, combinedLostScore, hasConflictingLostTarget, hasCorroboratedPhotoShape, lostRegistryVisualEvidence, preferCorroboratedMixedMatches, prioritizeLostShapePhotos, referenceDescriptionScores, referenceRegistryMatches, compareLostIntent, filterCandidateRecords, hasLostPhotoEvidence, lostIntentTier, lostResultChannelState, readFoundRegionLookup, readLostResultFilters, sortByRankTier, type LostResultChannel } from '../search/lost-result-model'
import type { Candidate } from '../search/catalog-model'
import { compactFoundItems, foundCandidateId, searchLostFound, toCandidate, type FoundItem, type LostSearchHints, type SearchEvidence } from '../search/lostfound-api'
import { PUBLIC_AUTO_ROUNDS, publicDatePriority, publicPhotoCounts, publicPhotoNeeded, publicSearchPosition, runBrowserPhotoBatches } from '../search/public-search-work'
import { readLostResultsSnapshot, saveLostResultsSnapshot, type LostResultsSnapshot } from '../search/history'
import { useBrowserScope } from '../auth/browser-scope'
import { canRetryPhoto, improvedRegion, matchPublicItemImages, photoFailureLabel, PhotoRequestError, type PhotoFailure, prepareAiSearch, rankLostContextCandidates, type AiContextRankCandidate, type AiContextRankedCandidate, type AiLocationRelation, type AiVisualMatchResult } from '../search/ai-search-api'
import { criteriaFromPlan, criteriaToHints, criteriaLabels, hasLostTextEvidence, hasSearchCriteria, lostTextEvidenceTerms, matchPublicItem, resolveApiKeyword, type AiSearchCriteria } from '../search/ai-match-model'
import { EmptyState, FoundCard, PageHeading, Pagination, ResultChannelLabel, RetryButton } from './components'
import { useAddedSearchCandidates, type SearchCandidateUpdates } from './useAddedSearchCandidates'
import { useDescriptionRerank } from './useDescriptionRerank'
import { reorderDescriptionSlots } from '../search/description-rerank'
import { useResultCardReadIds } from './ReadResultCards'
import { SearchCandidateInbox } from './SearchCandidateInbox'
import { OFFICIAL_SEARCH_URL } from './data'
import AutomaticPublicKnowledge, { knowledgeVisual, mergeKnowledgeRows, type KnowledgePatch } from '../search/AutomaticPublicKnowledge'
import GalleryQuerySummary from './GalleryQuerySummary'
import GallerySearchAssistant from './GallerySearchAssistant'
import { useRecentVisit } from '../discovery/RecentViews'
import AiQueryOptimizer from './AiQueryOptimizer'
import LostResultFilters from './LostResultFilters'
import { useDiagnosticState } from '../feedback/diagnostics'
import PublicSearchScope from './PublicSearchScope'
import '../../styles/gallery-search.css'
import '../../styles/lost-results.css'

export interface LostSearchActions {
  autoRankContext?: boolean
  referenceRun?: LostReferenceRun | null
  referencePhotos?: Pick<SearchDraft, 'photos' | 'photoViews'> | null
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
const scrollCards = new Map<string, { href: string; channel?: string; top: number }>()
const photoReviewViews = new Map<string, { open?: boolean; page?: number }>()
const API_ROWS = 40
const VISUAL_FIRST_BATCH_ROWS = 4
const VISUAL_BATCH_ROWS = 12
const VISUAL_PARALLEL_BATCHES = 2
const NO_RANK_SCORES = new Map<string, number>()

function LostResultPlaceholders({ progressNote }: { progressNote?: string }) {
  return <div className="gallery-result-grid lost-result-grid lost-result-grid--waiting" aria-hidden={!progressNote}>
    {Array.from({ length: GALLERY_PREVIEW_LIMIT }, (_, index) => <div className="lost-result-placeholder" key={index}>
      <div className="found-card__image lost-result-placeholder__image" aria-hidden="true">
        {index === 0 && <span className="lost-result-placeholder__robot"><Bot /></span>}
      </div>
      <div className="found-card__body lost-result-placeholder__body">
        {index === 0 && progressNote ? <p>{progressNote}</p> : <><span /><span /><span /></>}
      </div>
    </div>)}
  </div>
}

function LostSectionStatus({ message }: { message: string }) {
  const [displayedMessage, setDisplayedMessage] = useState('')
  useEffect(() => {
    // Brief requests should not flash, and consecutive batches share one announcement.
    const timer = window.setTimeout(() => setDisplayedMessage(message), message ? 180 : 350)
    return () => window.clearTimeout(timer)
  }, [message])
  return <p className="lost-result-heading__status" role="status">{displayedMessage}</p>
}

function PhotoReviewList({ label, viewKey, items, renderItem, initiallyOpen = false, pageSize = 12 }: {
  label: string
  viewKey: string
  items: readonly Candidate[]
  renderItem: (item: Candidate) => ReactNode
  initiallyOpen?: boolean
  pageSize?: number
}) {
  const id = useId()
  const saved = photoReviewViews.get(viewKey)
  const [open, setOpen] = useState(saved?.open ?? initiallyOpen)
  const [requestedPage, setPage] = useState(saved?.page ?? 1)
  const pages = Math.max(1, Math.ceil(items.length / pageSize))
  const page = Math.min(requestedPage, pages)
  function remember(patch: { open?: boolean; page?: number }) {
    photoReviewViews.set(viewKey, { ...photoReviewViews.get(viewKey), ...patch })
    if (photoReviewViews.size > 64) photoReviewViews.delete(photoReviewViews.keys().next().value!)
  }
  return <details className="lost-photo-review" hidden={!items.length} open={open}
    onToggle={event => { const next = event.currentTarget.open; setOpen(next); remember({ open: next }) }}>
    <summary>{label} <span>{items.length.toLocaleString('ko-KR')}건</span></summary>
    {open && items.length > 0 && <>
      <div className="gallery-result-grid lost-result-grid">{items.slice((page - 1) * pageSize, page * pageSize).map(renderItem)}</div>
      {pages > 1 && <Pagination page={page} pages={pages} onChange={next => { setPage(next); remember({ page: next }) }}
        inputId={id + '-photo-review'} />}
    </>}
  </details>
}

interface LiveState {
  raw: FoundItem[]
  photoRaw: FoundItem[]
  contextRaw: FoundItem[]
  referenceTextRaw?: FoundItem[]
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
  if (hasConflictingLostTarget(item.searchEvidence)) return false
  return hasLostTextEvidence(item, terms) || !!item.searchEvidence?.some(clue => clue.state === 'supported'
    && (clue.role === 'target' || clue.role === 'distinguishing'))
}

function useWideResults() {
  const [wide, setWide] = useState(() => window.matchMedia('(min-width: 1100px)').matches)
  useEffect(() => { const media = window.matchMedia('(min-width: 1100px)'); const change = () => setWide(media.matches); media.addEventListener('change', change); return () => media.removeEventListener('change', change) }, [])
  return wide
}

export default function LostSearchResults({ draft, channel, fromHistory, autoRankContext, referenceRun, referencePhotos, onConsumeAutoRankConsent, assistant: savedAssistant, onAssistantChange, onRefine, onCommitSearch }: Props) {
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
  const [referenceProblem, setReferenceProblem] = useState<LostReferenceRun | undefined>()
  const [referenceNotice, setReferenceNotice] = useState<{ run: LostReferenceRun; text: string }>()
  const unreadableReference = !!referenceRun && referenceProblem === referenceRun
  const useReference = referenceSearch && !unreadableReference
  const [finishedReference, setFinishedReference] = useState<LostReferenceRun>()
  const referenceAvailable = !!referenceRun?.active && referenceRun !== finishedReference
  const originalQuery = draft.query.trim().slice(0, 300)
  const textPhotoSearch = !referenceSearch && !!originalQuery
  const mixedReferenceSearch = useReference && !!originalQuery
  const analyzePublicPhotos = textPhotoSearch || useReference || publicPhotoNeeded(originalQuery, draft.aiPlan, criteria.imageFeatures)
  const photoCategory = draft.aiPlan?.filters.category || ''
  const { from: selectedFrom, to: selectedTo } = readLostResultFilters(params)
  const foundLookup = readFoundRegionLookup(params)
  const photoOptions = useMemo(() => ({
    originalQuery, photoSearch: true, photoCategory, periodSearch: true, fromDate: selectedFrom, toDate: selectedTo,
    ...(foundLookup ? { foundRegion: foundLookup } : {}),
  }), [originalQuery, photoCategory, selectedFrom, selectedTo, foundLookup])
  const recordId = new URLSearchParams(location.search).get('record')
  const referenceOnly = referenceSearch && !originalQuery
  const listingOptions = useMemo(() => referenceSearch ? { ...photoOptions, includeReferenceText: true } : photoOptions,
    [photoOptions, referenceSearch])
  const visualSearchKey = JSON.stringify([keyword, hintsKey, originalQuery, referenceSearch ? 'photo' : []])
  const requestKey = JSON.stringify([draft.query.trim(), keyword, hintsKey, photoOptions, ...(referenceSearch ? ['photo'] : [])])
  // 과거 결과는 사용자가 연 기록에서만 복원한다.
  const snapshotKey = recordId ? 'record:' + recordId + (foundLookup ? ':found:' + foundLookup : '') : null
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
    scope: string; active: ReadonlySet<string>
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
  const resultSurface = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const saved = scrollPositions.get(pageKey) ?? 0
    restoringScroll.current = true
    let second = 0
    const frame = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => {
        const position = scrollCards.get(pageKey)
        scrollCards.delete(pageKey)
        const card = position && Array.from(resultSurface.current?.querySelectorAll<HTMLAnchorElement>('a.found-card') ?? []).find(link =>
          link.href === position.href && link.closest<HTMLElement>('[data-result-channel]')?.dataset.resultChannel === position.channel)
        const top = card && position ? window.scrollY + card.getBoundingClientRect().top - position.top : saved
        window.scrollTo({ top, left: 0, behavior: 'instant' })
        if (document.activeElement === document.body || document.activeElement?.id === 'main-content') card?.focus({ preventScroll: true })
        restoringScroll.current = false
      })
    })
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
    autoCompare: referenceAvailable && !foundLookup,
    error: null,
    partial: restoredSnapshot.partial,
  } : initialLive(true))
  const [reloadToken, setReloadToken] = useState(0)
  const accountScope = useBrowserScope()
  const [restoredViewGeneration] = useState(() => restoredSnapshot?.candidateViewGeneration ?? 0)
  const candidateViewGeneration = restoredViewGeneration + reloadToken
  const candidateViewScope = JSON.stringify([accountScope, recordId, requestKey, foundLookup, candidateViewGeneration])
  const [stopped, setStopped] = useState(() => textPhotoSearch && restoredSnapshot?.textPhotoPaused === true)
  const knowledgeScope = JSON.stringify([recordId, requestKey, reloadToken])
  const [targetDecision, setTargetDecision] = useState<{ scope: string; id: string }>()
  const selectedTargetId = targetDecision?.scope === candidateViewScope ? targetDecision.id
    : reloadToken === 0 ? restoredSnapshot?.selectedTargetId : undefined
  const [inferredReference, setInferredReference] = useState<{ scope: string; profile: ReferenceProfile; done: boolean }>()
  const activeProfile = inferredReference?.scope === knowledgeScope ? inferredReference.profile : undefined
  const profile = useMemo(() => {
    if (!activeProfile?.details || !(referenceColorIntent(originalQuery).grayscale || asksForDifferentPhotoColor(originalQuery))) return activeProfile
    return { ...activeProfile, details: activeProfile.details.filter(label => !referenceFacets[0].some(color => color.label === label)) }
  }, [activeProfile, originalQuery])
  const inferredCategory = profile?.category ?? ''
  const awaitingReferenceCategory = !channel && referenceAvailable && !restoredSnapshot
    && !(activeProfile && inferredReference?.done)
  const [knowledgeState, setKnowledge] = useState<{ scope: string; patch: KnowledgePatch }>()
  const knowledge = knowledgeState?.scope === knowledgeScope ? knowledgeState.patch : undefined
  const protectOrder = useRef(false)
  const rankAnchor = useRef<ResultAnchor | undefined>(undefined)
  const captureRankPosition = useCallback(() => {
    if (!restoringScroll.current) rankAnchor.current ??= captureResultAnchor(resultSurface.current)
  }, [])
  const stableCandidates = useRef(new Map<LostResultChannel, Map<string, Candidate>>())
  const [newItems, setNewItems] = useState<FoundItem[]>(() => restoredSnapshot?.newRaw ?? [])
  const itemQuery = draft.aiPlan?.intent?.itemQuery || draft.query
  const supportedTarget = useCallback((row: FoundItem) => selectedTargetId !== undefined && !!row.searchEvidence?.some(
    clue => clue.id === selectedTargetId && clue.role === 'target' && clue.state === 'supported',
  ), [selectedTargetId])
  const additionalTargetRows = useMemo(() => selectedTargetId === undefined ? []
    : [...live.photoRaw, ...(live.referenceTextRaw ?? [])].filter(supportedTarget),
  [selectedTargetId, live.photoRaw, live.referenceTextRaw, supportedTarget])
  const evidenceTerms = useMemo(() => lostTextEvidenceTerms(itemQuery), [itemQuery])
  const visibleNewItems = useMemo(
    () => newPhotosInResults(live.raw, newItems.filter(item => hasPublicClue(item, evidenceTerms))),
    [live.raw, newItems, evidenceTerms],
  )
  const publicText = useMemo(() => uniqueGalleryItems(mergeKnowledgeRows([...live.raw, ...live.contextRaw, ...live.photoRaw.filter(
    item => knowledge?.annotations[item.id]?.contextScore !== undefined), ...additionalTargetRows, ...visibleNewItems], knowledge))
    .filter(item => !hasConflictingLostTarget(item.searchEvidence)
      && (knowledge?.annotations[item.id]?.contextScore !== undefined || hasPublicClue(item, evidenceTerms))),
  [live.raw, live.contextRaw, live.photoRaw, evidenceTerms, knowledge, visibleNewItems, additionalTargetRows])
  const textEvidenceIds = useMemo(() => new Set(publicText.map(item => toCandidate(item).id)), [publicText])
  const [baselineIds, setBaselineIds] = useState<string[]>(() => restoredSnapshot?.baselineIds ?? [])
  const [lastRefreshAt, setLastRefreshAt] = useState<number | undefined>(() => restoredSnapshot?.lastRefreshAt)
  const [refreshing, setRefreshing] = useState(false)
  const [refreshNotice, setRefreshNotice] = useState<{ message: string; error?: boolean } | null>(null)
  const pageParam = params.get('page')
  const searchRequest = useRef<{ controller: AbortController; scope: string; ready: boolean; loadingMore: boolean;
    refreshing: boolean; roundStart: number; collectedPhotosOnly?: boolean } | null>(null)
  const restoredSnapshotRef = useRef(restoredSnapshot)
  const photoFailures = useRef(new Map<string, { reason: PhotoFailure; attempts: number }>(
    textPhotoSearch ? restoredSnapshot?.textPhotoFailures : undefined,
  ))
  const comparedContext = useRef(new Map<string, AiContextRankedCandidate>())
  const attemptedContext = useRef(new Set<string>())

  useLayoutEffect(() => {
    const controller = new AbortController()
    const current = { controller, scope: knowledgeScope, ready: false, loadingMore: false, refreshing: false, roundStart: 1 }
    searchRequest.current = current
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
      if (!textPhotoSearch) setStopped(false)
      return dispose
    }
    setStopped(false)
    restoredSnapshotRef.current = null
    protectOrder.current = false
    stableCandidates.current.clear()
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
    setReferenceProblem(undefined)
    setReferenceNotice(undefined)
    setNewItems([])
    setBaselineIds([])
    setLastRefreshAt(undefined)
    if ((referenceSearch && !referenceRun?.active) || (!keyword && !originalQuery && !referenceSearch)) {
      setLive(initialLive(false))
      return dispose
    }
    setLive(initialLive(true))
    if (!channel && referenceRun?.active) {
      let initial: ReferenceProfile = { category: '' }
      const publish = (found: ReferenceProfile, done: boolean) => {
        if (!controller.signal.aborted && searchRequest.current === current) {
          setInferredReference({ scope: knowledgeScope, profile: found, done })
        }
      }
      void Promise.resolve().then(() => referenceRun.inferProfile(controller.signal, found => {
        initial = found
        publish(found, false)
      })).then(found => publish(found, true), () => publish(initial, true))
    }
    void Promise.resolve().then(() => {
      controller.signal.throwIfAborted()
      return searchLostFound(keyword, 1, API_ROWS, hints, listingOptions, controller.signal)
    })
      .then(payload => {
        if (searchRequest.current !== current) return
        current.ready = true
        setLive({
          raw: payload.items,
          photoRaw: payload.photoItems ?? [],
          contextRaw: payload.contextItems ?? [],
          referenceTextRaw: payload.referenceTextItems,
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
    const intent = draft.aiPlan?.intent
    if (intent?.refineTargetLocally && originalQuery) {
      void Promise.resolve().then(async () => {
        controller.signal.throwIfAborted()
        const id = await refineLocalTarget(originalQuery, intent, controller.signal)
        if (id !== undefined && !controller.signal.aborted && searchRequest.current === current) {
          setTargetDecision({ scope: candidateViewScope, id })
        }
      }).catch(() => { /* The original search continues independently. */ })
    }
    return dispose
    // Draft and hints objects may be replaced by equivalent values when the URL,
    // assistant or account snapshot changes. Only the submitted search defines the session.
  }, [recordId, requestKey, reloadToken, referenceRun, knowledgeScope, candidateViewScope])

  // 화면 표시용 중복 제거와 AI 맞춤 조건 적용을 누적된 전체 응답에 한 번에 적용한다(페이지 경계에도 안전).
  const criteriaResult = useMemo(() => applyCriteria(publicText, criteria), [publicText, criteria])
  const pendingReferenceLookup = Boolean(inferredCategory && live.periodCursor
    && live.periodCursor.referenceCategory !== inferredCategory)
  const hasMore = (!referenceSearch || referenceAvailable)
    && (pendingReferenceLookup || (live.hasMore ?? (live.fetched < live.total)))

  const referencePool = useMemo(() => referenceSearch
    ? [...live.raw, ...live.contextRaw, ...live.photoRaw, ...(live.referenceTextRaw ?? [])] : [],
    [referenceSearch, live.raw, live.contextRaw, live.photoRaw, live.referenceTextRaw])
  const referenceScores = useMemo(() => referenceSearch
    ? referenceDescriptionScores(referencePool,
      visualMatch && (!visualMatch.searchKey || visualMatch.searchKey === visualSearchKey) ? visualMatch.results : [], inferredCategory, referenceOnly, profile)
    : new Map<string, number>(), [referenceSearch, referenceOnly, referencePool,
    visualMatch, visualSearchKey, inferredCategory, profile])
  const referenceTextMatches = useMemo(() => referenceOnly
    ? uniqueGalleryItems(referencePool)
      .filter(row => referenceScores.has(toCandidate(row).id))
    : [], [referenceOnly, referencePool, referenceScores])
  const referenceRegistryRows = useMemo(() => useReference
    ? referenceRegistryMatches(referencePool, referenceScores, lostRegistryVisualEvidence(originalQuery, draft.aiPlan?.intent),
      reloadToken === 0 ? restoredSnapshot?.referenceRegistryRows : undefined)
    : [], [useReference, referencePool, referenceScores, originalQuery, draft.aiPlan?.intent, reloadToken, restoredSnapshot])

  // 검색이 확정되면 그 시점의 결과를 기록에 붙여 둔다. 이후 같은 기록을 열어도 재조회하지 않는다.
  useEffect(() => {
    if (!snapshotKey || live.loading || live.loadingMore || live.error || !live.apiPage) return
    if (!searchRequest.current?.ready && !(textPhotoSearch && stopped)) return
    const baseline = baselineIds.length
      ? baselineIds
      : publicText.map(item => toCandidate(item).id)
    const snapshot: LostResultsSnapshot = {
      version: 1,
      savedAt: Date.now(),
      keyword,
      hintsKey,
      requestKey,
      candidateViewGeneration,
      selectedTargetId,
      params: params.toString(),
      raw: compactFoundItems(live.raw),
      photoRaw: compactFoundItems(live.photoRaw),
      // Keep matched public records, not the unfiltered text pool or photo-derived query data.
      contextRaw: compactFoundItems(uniqueGalleryItems([...live.contextRaw, ...referenceTextMatches, ...additionalTargetRows])),
      ...(referenceRegistryRows.length ? { referenceRegistryRows: compactFoundItems(referenceRegistryRows) } : {}),
      fetched: live.fetched,
      periodRows: live.periodRows,
      total: live.total,
      apiPage: live.apiPage,
      hasMore: live.hasMore,
      scanLimitReached: live.scanLimitReached,
      coverage: live.coverage,
      // The inferred category and its cursor belong to the active photo search only.
      periodCursor: live.periodCursor?.referenceCategory ? undefined : live.periodCursor,
      partial: live.partial,
      ...(contextRank ? { rank: { scope: contextRank.scope, results: contextRank.results } } : {}),
      ...(visualMatch ? { visual: visualMatch } : {}),
      ...(textPhotoSearch ? { textPhotoPaused: stopped, textPhotoFailures: [...photoFailures.current] } : {}),
      textScores: [...criteriaResult.scores],
      baselineIds: baseline,
      newRaw: compactFoundItems(newItems),
      lastRefreshAt,
    }
    saveLostResultsSnapshot(snapshotKey, snapshot)
  }, [snapshotKey, keyword, hintsKey, requestKey, params, live, baselineIds, contextRank, visualMatch, criteriaResult.scores,
    newItems, lastRefreshAt, publicText, textPhotoSearch, stopped, candidateViewGeneration, referenceTextMatches, referenceRegistryRows,
    selectedTargetId, additionalTargetRows])

  const fetchNextPage = useCallback((autoCompare: boolean) => {
    const current = searchRequest.current
    if (!current?.ready || current.loadingMore || live.loading || live.error || !hasMore) return
    const nextPage = live.apiPage + 1
    current.loadingMore = true
    captureRankPosition()
    setLive(previous => ({ ...previous, autoCompare, loadingMore: true, moreFailed: false }))
    const showMoreFailure = () => {
      if (searchRequest.current !== current) return
      current.loadingMore = false
      captureRankPosition()
      setLive(previous => ({ ...previous, loadingMore: false, moreFailed: true }))
    }
    searchLostFound(keyword, Math.min(nextPage, 100), API_ROWS, hints, {
      ...listingOptions, periodCursor: live.periodCursor, ...(inferredCategory ? { referenceCategory: inferredCategory } : {}),
    }, current.controller.signal)
      .then(payload => {
        if (searchRequest.current !== current) return
        if (!payload.items.length && !payload.photoItems?.length && !payload.contextItems?.length && payload.errors.length > 0) return showMoreFailure()
        current.loadingMore = false
        const stalled = payload.hasMore && live.periodCursor && publicSearchPosition(live.periodCursor) === publicSearchPosition(payload.periodCursor ?? undefined)
        captureRankPosition()
        setLive(previous => ({
          ...previous,
          raw: uniqueGalleryItems([...previous.raw, ...payload.items]),
          photoRaw: uniqueGalleryItems([...(payload.photoItems ?? []), ...previous.photoRaw]),
          contextRaw: uniqueGalleryItems([...previous.contextRaw, ...(payload.contextItems ?? [])]),
          referenceTextRaw: uniqueGalleryItems([...(previous.referenceTextRaw ?? []), ...(payload.referenceTextItems ?? [])]),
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
  }, [keyword, live.loading, live.error, live.apiPage, live.periodCursor, hasMore, hints, listingOptions, captureRankPosition, inferredCategory])
  const loadNextPage = useCallback(() => {
    if (searchRequest.current) {
      searchRequest.current.roundStart = live.apiPage + 1
      searchRequest.current.collectedPhotosOnly = false
    }
    fetchNextPage(!!live.periodCursor)
  }, [fetchNextPage, live.apiPage, live.periodCursor])
  const automaticComparison = !searchRequest.current?.collectedPhotosOnly && (autoRankContext || live.autoCompare)
  // Reopened text results can compare their saved photos without fetching more public listings.
  const automaticPhotoComparison = textPhotoSearch ? channel !== 'context' : automaticComparison && analyzePublicPhotos

  // 설명은 이름·원문으로 찾은 후보를 보고, 사진은 별도로 받은 목록까지 비교한다.
  const referenceContext = referenceOnly ? uniqueGalleryItems([...live.contextRaw, ...referenceTextMatches]).map(item => toCandidate(item)) : []
  const contextSourceBase = filterCandidateRecords(uniqueGalleryItems([...criteriaResult.items, ...referenceContext]), params, true)
  const contextPage = Math.max(1, Math.floor(Number(pageParam) || 1))
  const contextPageItems = contextSourceBase.slice((contextPage - 1) * 12, contextPage * 12)
  const contextPageLoaded = !!live.apiPage && (!channel || contextSourceBase.length >= contextPage * 12 || !hasMore)
  const rawByCandidateId = useMemo(() => new Map(uniqueGalleryItems(mergeKnowledgeRows(
    [...live.raw, ...live.contextRaw, ...live.photoRaw, ...visibleNewItems, ...referenceTextMatches, ...additionalTargetRows], knowledge,
  )).map(item => [toCandidate(item).id, item])),
  [live.raw, live.contextRaw, live.photoRaw, visibleNewItems, referenceTextMatches, knowledge, additionalTargetRows])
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
  const photoScopeCandidates = filterCandidateRecords(photoPool.map(item => toCandidate(item)), params, true)
  const photoCandidates = photoScopeCandidates.filter(item => item.photoStatus === 'verified_photo' && !!item.image)
  const readRegistryEvidence = lostRegistryVisualEvidence(originalQuery, draft.aiPlan?.intent)
  const writtenRegistryRows = originalQuery ? publicText.filter(row => !row.imageUrl
    && !readRegistryEvidence(row).some(clue => clue.state === 'contradicted')) : []
  const registryCandidates = filterCandidateRecords(
    uniqueGalleryItems([...referenceRegistryRows, ...writtenRegistryRows]).map(row => toCandidate(row)), params, true)
  const registryReasons = useMemo(() => new Map(referenceRegistryRows.map(row => [
    foundCandidateId(row), matchingReferenceDetails(row, profile?.details).join(' · '),
  ])), [referenceRegistryRows, profile])
  const noPhotoCount = new Set([...photoScopeCandidates.filter(item => !item.image), ...registryCandidates].map(item => item.id)).size
  const orderedPhotoWork = textPhotoSearch && /모양|형태/.test(originalQuery)
    ? prioritizeLostShapePhotos(photoCandidates, rawByCandidateId) : photoCandidates
  const visualCandidates = orderedPhotoWork.map(item => toVisualMatchCandidate(rawByCandidateId.get(item.id)!))
  const visualRankScope = JSON.stringify([requestKey, reloadToken])
  const visualCandidateKey = JSON.stringify(visualCandidates.map(candidate => candidate.id))
  const latestPhotoQueue = useRef({ scope: visualRankScope, key: visualCandidateKey, candidates: visualCandidates })
  useLayoutEffect(() => {
    latestPhotoQueue.current = { scope: visualRankScope, key: visualCandidateKey, candidates: visualCandidates }
  })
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
  const activeVisualMatch = visualMatch && (!visualMatch.searchKey || visualMatch.searchKey === visualSearchKey)
    ? visualMatch : undefined
  const activeVisual = activeVisualMatch?.results ?? null
  const scoredPhotoIds = new Set(activeVisual?.map(result => result.id))
  const inFlight = visualBusy && photoWork?.scope === visualRankScope ? photoWork.active : undefined
  const photoCounts = publicPhotoCounts(visualCandidates, scoredPhotoIds, photoFailures.current, inFlight)
  const { unknown: unknownPhotos, completed: comparedPhotoCount, failed: failedPhotoCount } = photoCounts
  const uncheckedPhotos = unknownPhotos.length
  const newPhotoCount = unknownPhotos.filter(candidate => !photoFailures.current.has(candidate.id)).length
  const retryablePhotos = unknownPhotos.filter(candidate => {
    const failed = photoFailures.current.get(candidate.id)
    return failed && failed.attempts < 2 && canRetryPhoto(failed.reason)
  }).length
  const comparableAgain = retryablePhotos > 0 && (!referenceSearch || referenceAvailable)
  const failureCounts = new Map<PhotoFailure, number>()
  const failedPhotos = new Map<string, PhotoFailure>()
  for (const candidate of unknownPhotos) {
    if (inFlight?.has(candidate.id)) continue
    const failure = photoFailures.current.get(candidate.id)
    if (failure) {
      failureCounts.set(failure.reason, (failureCounts.get(failure.reason) ?? 0) + 1)
      failedPhotos.set(candidate.id, failure.reason)
    }
  }
  const hasPhotoFailures = failedPhotoCount > (failureCounts.get('missing') ?? 0)
  const rankScores = new Map((activeRank ?? (lastRankRef.current?.key === scoreKey ? lastRankRef.current.results : []))
    .filter(result => result.score > 0).map(result => [result.id, result.score]))
  for (const [candidateId, row] of rawByCandidateId) {
    if (typeof row.searchContextScore === 'number') rankScores.set(candidateId, row.searchContextScore)
    const extra = knowledge?.annotations[row.id]?.contextScore
    if (extra !== undefined) rankScores.set(candidateId, Math.max(extra, rankScores.get(candidateId) ?? 0))
  }
  if (referenceOnly) {
    for (const [id, score] of referenceScores) rankScores.set(id, Math.max(score, rankScores.get(id) ?? 0))
  }
  const needsContextComparison = Boolean(originalQuery) && contextPageCandidates.some(
    candidate => typeof rawByCandidateId.get(candidate.id)?.searchContextScore !== 'number',
  )
  const registeredEvidence = useMemo(() => {
    const readRegistry = lostRegistryVisualEvidence(originalQuery, draft.aiPlan?.intent)
    return new Map([...rawByCandidateId].map(([id, row]) =>
      [id, textPhotoSearch || mixedReferenceSearch ? readRegistry(row) : row.searchEvidence ?? []]))
  }, [draft.aiPlan?.intent, mixedReferenceSearch, originalQuery, rawByCandidateId, textPhotoSearch])
  const reviewPhotoIds = new Set<string>()
  const excludedPhotoIds = new Set<string>()
  const corroboratedShapeIds = new Set<string>()
  const visualScores = new Map((activeVisual ?? []).filter(result => {
    if (result.basis !== 'photo') return false
    const evidence = registeredEvidence.get(result.id) ?? []
    if (textPhotoSearch) {
      const row = rawByCandidateId.get(result.id)
      const textMatch = textEvidenceIds.has(result.id) || (row !== undefined && hasPublicClue(row, evidenceTerms))
      const assessment = assessLostTextPhoto(result, evidence, textMatch)
      if (assessment === 'review' && hasCorroboratedPhotoShape(result, evidence)) corroboratedShapeIds.add(result.id)
      if (assessment === 'excluded') excludedPhotoIds.add(result.id)
      if (assessment === 'review') reviewPhotoIds.add(result.id)
      return assessment !== 'excluded'
    }
    if (mixedReferenceSearch) {
      const assessment = assessLostMixedPhoto(result, evidence)
      if (assessment === 'excluded') { excludedPhotoIds.add(result.id); return false }
      if (assessment === 'match') return true
    }
    if (hasLostPhotoEvidence(result.imageSimilarity, textEvidenceIds.has(result.id))) return true
    if (lostIntentTier(evidence.map(clue => ({ ...clue, state: 'unknown' })), result.searchEvidence ?? []) >= 2) return true
    if (referenceSearch && result.referenceSupport && !evidence.some(clue => clue.state === 'contradicted')) {
      reviewPhotoIds.add(result.id)
      return true
    }
    return false
  })
    .map(result => [result.id, result.imageSimilarity]))
  // 부분 문자열 텍스트 점수는 AI 점수와 같은 눈금으로 경쟁하지 않게 상한을 둔다.
  const textScores = new Map([...criteriaResult.scores].map(([itemId, score]) => [itemId, Math.min(score, 39)]))
  const comparedPhotoScores = new Map((activeVisual ?? [])
    .filter(result => result.basis === 'photo' && Number.isFinite(result.imageSimilarity))
    .map(result => [result.id, result.imageSimilarity]))
  // Registered attributes may disagree with a reference photo. They still inform
  // the combined channel, but cannot erase strong image-to-image evidence.
  const imageChannelScores = useReference ? new Map([...comparedPhotoScores].filter(([id, score]) =>
    visualScores.has(id) || hasLostPhotoEvidence(score, false))) : visualScores
  const imageSourceBase = photoCandidates.filter(item => imageChannelScores.has(item.id))
  const photoEvidence = new Map((activeVisual ?? []).map(result => [result.id, result.searchEvidence ?? []]))
  const visualTextScores = new Map((activeVisual ?? []).filter(row => row.textSimilarity !== undefined).map(row => [row.id, row.textSimilarity!]))
  const contextTiers = new Map<string, number>()
  const imageTiers = new Map<string, number>()
  const combinedTiers = new Map<string, number>()
  for (const [candidateId, row] of rawByCandidateId) {
    const evidence = registeredEvidence.get(candidateId) ?? []
    const externalTier = knowledge?.annotations[row.id]?.contextTier ?? -1
    if (externalTier < 0 && !evidence.some(clue => ['distinguishing', 'attribute', 'uncertain', 'color', 'state', 'scene'].includes(clue.role))) continue
    const compared = photoEvidence.get(candidateId) ?? []
    const neutral = evidence.map((clue): SearchEvidence => ({ ...clue, state: 'unknown' }))
    contextTiers.set(candidateId, Math.max(externalTier, lostIntentTier(evidence, [])))
    if ((textPhotoSearch || mixedReferenceSearch) && visualScores.has(candidateId)) {
      imageTiers.set(candidateId, Math.max(lostIntentTier(evidence, []), lostIntentTier(neutral, compared)))
    } else if (compared.length) {
      imageTiers.set(candidateId, lostIntentTier(neutral, compared))
    }
    const corroboratedTier = corroboratedShapeIds.has(candidateId) ? 2 : 0
    if (corroboratedTier) imageTiers.set(candidateId, Math.max(imageTiers.get(candidateId) ?? 0, corroboratedTier))
    combinedTiers.set(candidateId, Math.max(externalTier, lostIntentTier(evidence, compared), corroboratedTier || -1))
  }
  const imageSource = compareLostIntent(sortByRankTier(imageSourceBase, visualScores, NO_RANK_SCORES, textScores), imageTiers)
  const visualClue = (item: Candidate) => knowledgeVisual(knowledge?.annotations, rawByCandidateId.get(item.id)?.id ?? '')
  if (knowledge) imageSource.sort((a, b) => (imageTiers.get(b.id) ?? 0) - (imageTiers.get(a.id) ?? 0)
    || (visualScores.get(b.id) ?? 0) - (visualScores.get(a.id) ?? 0) || visualClue(b) - visualClue(a))
  const needsPhotoReview = (id: string, which: LostResultChannel) => which !== 'context'
    && reviewPhotoIds.has(id) && (which === 'image' || (!textEvidenceIds.has(id) && !(referenceOnly && referenceScores.has(id))))
  imageSource.sort((a, b) => Number(needsPhotoReview(a.id, 'image')) - Number(needsPhotoReview(b.id, 'image')))
  // Keep explicit text evidence ahead of photo-based ties in a mixed search.
  const contextTieScores = referenceOnly ? visualScores : useReference && originalQuery ? referenceScores : undefined
  const referenceTieBreak = contextTieScores ? (left: Candidate, right: Candidate) =>
    (contextTieScores.get(right.id) ?? 0) - (contextTieScores.get(left.id) ?? 0) : undefined
  const baselineContext = compareLostIntent(
    sortByRankTier(contextSourceBase, rankScores, NO_RANK_SCORES, textScores, referenceTieBreak), contextTiers)
  const combinedContext = mixedReferenceSearch
    ? contextSourceBase.filter(item => !hasConflictingLostTarget(registeredEvidence.get(item.id))) : contextSourceBase
  const combinedCandidates = uniqueGalleryItems([...combinedContext, ...imageSourceBase.filter(item => visualScores.has(item.id))])
  const combinedScores = new Map<string, number>()
  for (const item of combinedCandidates) {
    const visual = visualScores.get(item.id)
    const registeredText = rankScores.get(item.id)
    const localText = mixedReferenceSearch && excludedPhotoIds.has(item.id) ? undefined : visualTextScores.get(item.id)
    const context = localText === undefined ? registeredText : Math.max(registeredText ?? 0, localText)
    // 사진이나 설명 한쪽만 있어도 높은 근거는 그대로 반영한다.
    if (visual !== undefined || context !== undefined) {
      combinedScores.set(item.id, useReference && !referenceOnly && visual !== undefined && context !== undefined
        ? 0.55 * visual + 0.45 * context : combinedLostScore(visual, context))
    }
  }
  const combinedSource = compareLostIntent(
    sortByRankTier(combinedCandidates, combinedScores, NO_RANK_SCORES, textScores),
    combinedTiers,
  )
  if (knowledge) combinedSource.sort((a, b) => (combinedTiers.get(b.id) ?? 0) - (combinedTiers.get(a.id) ?? 0)
    || (combinedScores.get(b.id) ?? 0) - (combinedScores.get(a.id) ?? 0) || visualClue(b) - visualClue(a))
  combinedSource.sort((a, b) => Number(needsPhotoReview(a.id, 'combined')) - Number(needsPhotoReview(b.id, 'combined')))
  const unmatchedPhotoCandidates = compareLostIntent(sortByRankTier(
    photoCandidates.filter(item => !imageChannelScores.has(item.id)), rankScores, NO_RANK_SCORES, textScores,
  ), contextTiers)
  const unverifiedPhotoCandidates = unmatchedPhotoCandidates.filter(item => !scoredPhotoIds.has(item.id))
  // Keep registration order as the tie-breaker when the image scores are equal.
  const weakPhotoCandidates = sortByRankTier(unmatchedPhotoCandidates.filter(item => scoredPhotoIds.has(item.id)),
    comparedPhotoScores, NO_RANK_SCORES)
  const channelSources = { combined: combinedSource, context: baselineContext, image: imageSource }
  const targetScores = new Map<string, number>()
  if (selectedTargetId !== undefined) {
    for (const [id, row] of rawByCandidateId) {
      if (row.searchEvidence?.some(clue => clue.role === 'target' && clue.id === selectedTargetId)) {
        targetScores.set(id, Number(supportedTarget(row)))
      }
    }
    for (const which of ['context', 'combined'] as const) {
      const tiers = which === 'context' ? contextTiers : combinedTiers
      channelSources[which] = reorderDescriptionSlots(channelSources[which], targetScores,
        item => JSON.stringify([tiers.get(item.id) ?? 0, needsPhotoReview(item.id, which), publicDatePriority(item.foundAt, live.coverage)]))
    }
  }
  if (mixedReferenceSearch && visualScores.size) {
    channelSources.combined = preferCorroboratedMixedMatches(channelSources.combined, rankScores, visualScores,
      combinedTiers, item => JSON.stringify([publicDatePriority(item.foundAt, live.coverage),
        targetScores.get(item.id), needsPhotoReview(item.id, 'combined')]))
  }
  if (live.coverage?.priorityFrom) {
    const channelTiers = { combined: combinedTiers, context: contextTiers, image: imageTiers }
    for (const which of LOST_RESULT_CHANNELS) {
      const tiers = channelTiers[which]
      channelSources[which].sort((a, b) => {
        if (live.coverage?.phase === 'loss-to-present') {
          const evidenceOrder = (tiers.get(b.id) ?? 0) - (tiers.get(a.id) ?? 0)
          const reviewOrder = Number(needsPhotoReview(a.id, which)) - Number(needsPhotoReview(b.id, which))
          if (reviewOrder || evidenceOrder) return reviewOrder || evidenceOrder
        }
        return publicDatePriority(a.foundAt, live.coverage) - publicDatePriority(b.foundAt, live.coverage)
      })
    }
  }
  if (useReference) imageSource.sort((a, b) => imageChannelScores.get(b.id)! - imageChannelScores.get(a.id)!)
  // The old screen could show useful registered photos while image scoring was
  // pending. Keep that evidence explicit and put measured matches first.
  const waitingPhotoIds = new Set(unverifiedPhotoCandidates.filter(item => !failedPhotos.has(item.id)).map(item => item.id))
  const pendingByRegistry = textPhotoSearch ? baselineContext.filter(item =>
    waitingPhotoIds.has(item.id) && textEvidenceIds.has(item.id)
    && !registeredEvidence.get(item.id)?.some(clue => clue.state === 'contradicted')) : []
  const provisionalIds = new Set(pendingByRegistry.map(item => item.id))
  channelSources.image = [...imageSource, ...pendingByRegistry]

  const rerankEnabled = draft.aiPlan?.intent?.descriptionReranker === true && !!originalQuery && (!channel || channel === 'context')
  const shortlist = rerankEnabled && !live.loading && searchRequest.current?.scope === knowledgeScope
    && searchRequest.current.ready ? channelSources.context.slice(0, 12).flatMap(item => {
      const row = rawByCandidateId.get(item.id)
      if (!row) return []
      const text = [...new Set([row.name, row.category, row.color, row.notes, row.subject].filter(Boolean))].join(' ').slice(0, 2000)
      return text.trim() ? [{ id: item.id, text }] : []
    }) : []
  const descriptionScores = useDescriptionRerank(JSON.stringify([candidateViewScope, contextFilters]), originalQuery,
    rerankEnabled, stopped, shortlist)
  const contextSource = reorderDescriptionSlots(channelSources.context, descriptionScores,
    item => JSON.stringify([contextTiers.get(item.id) ?? 0, publicDatePriority(item.foundAt, live.coverage), targetScores.get(item.id)]))
  channelSources.context = contextSource

  const viewKey = candidateViewScope + ':view-v5:' + (channel ?? 'preview')
  const [reading, setReading] = useState<{ view: string; sections: LostResultChannel[] }>({ view: '', sections: [] })
  useEffect(() => {
    const surface = resultSurface.current
    if (!surface) return
    const events = new AbortController()
    const passive = { passive: true, signal: events.signal }
    function pin(sections: LostResultChannel[]) {
      if (!sections.length) return
      setReading(previous => {
        const seen = previous.view === viewKey ? previous.sections : []
        if (sections.every(which => seen.includes(which))) return previous
        return { view: viewKey, sections: [...new Set([...seen, ...sections])] }
      })
    }
    function readVisible() {
      const sections = LOST_RESULT_CHANNELS.filter(which => {
        const grid = surface?.querySelector('[data-result-channel="' + which + '"] > .lost-result-grid')
        const bounds = grid?.getBoundingClientRect()
        return !!bounds && bounds.height > 0 && bounds.top < window.innerHeight && bounds.bottom > 0
      })
      pin(sections)
    }
    const readCard = (event: Event) => {
      if (!(event.target instanceof Element)) return
      const section = event.target.closest('[data-result-channel] .lost-result-grid a')?.closest<HTMLElement>('[data-result-channel]')
      const which = LOST_RESULT_CHANNELS.find(name => name === section?.dataset.resultChannel)
      if (which) pin([which])
    }
    let navigating = false
    const navigate = () => { navigating = true; readVisible() }
    window.addEventListener('wheel', navigate, passive)
    window.addEventListener('touchmove', navigate, passive)
    window.addEventListener('keydown', event => { if (isSearchScrollKey(event)) navigate() }, passive)
    window.addEventListener('scroll', () => { if (navigating) readVisible() }, passive)
    surface.addEventListener('focusin', readCard, passive)
    surface.addEventListener('pointerdown', readCard, passive)
    surface.addEventListener('pointermove', readCard, passive)
    return () => events.abort()
  }, [viewKey])
  const isReading = (which: LostResultChannel) => reading.view === viewKey && reading.sections.includes(which)
  const candidateUpdatesReady = searchRequest.current?.scope === knowledgeScope
    && searchRequest.current.ready && (!live.loading || Object.values(channelSources).some(source => source.length > 0))
  const candidateUpdates: Record<LostResultChannel, SearchCandidateUpdates> = {
    combined: useAddedSearchCandidates(viewKey + ':combined', channelSources.combined.map(item => item.id),
      candidateUpdatesReady && combinedSource.length > 0, undefined, isReading('combined')),
    context: useAddedSearchCandidates(viewKey + ':context', contextSource.map(item => item.id),
      candidateUpdatesReady && contextSource.length > 0, undefined, isReading('context')),
    image: useAddedSearchCandidates(viewKey + ':image', channelSources.image.map(item => item.id),
      candidateUpdatesReady && channelSources.image.length > 0, undefined, isReading('image'),
      channel === 'image' ? 12 : GALLERY_PREVIEW_LIMIT),
  }
  const readCardIds = useResultCardReadIds()
  const registryUpdates = useAddedSearchCandidates(viewKey + ':registry', registryCandidates.map(item => item.id),
    candidateUpdatesReady && !awaitingReferenceCategory && registryCandidates.length > 0, undefined, isReading('image'))
  const registryById = new Map(registryCandidates.map(item => [item.id, item]))
  const visibleRegistry = registryUpdates.baselineReady
    ? [...new Set([...registryUpdates.baselineIds, ...registryUpdates.addedIds])].flatMap(id => registryById.get(id) ?? [])
    : registryCandidates
  const orderedSources = Object.fromEntries(LOST_RESULT_CHANNELS.map(which => {
    const source = channelSources[which]
    const byId = new Map(source.map(item => [item.id, item]))
    const cache = stableCandidates.current.get(which) ?? new Map<string, Candidate>()
    for (const item of source) cache.set(item.id, item)
    stableCandidates.current.set(which, cache)
    const updates = candidateUpdates[which]
    // If every photo the reader had seen was provisional and is subsequently
    // ruled out, display the measured set instead of pinning an empty grid.
    const keepBaseline = updates.baselineReady && (which !== 'image' || updates.baselineIds.some(id => byId.has(id)))
    const ids = keepBaseline ? updates.baselineIds : source.map(item => item.id)
    return [which, ids.flatMap(itemId => {
      if (which === 'image' && !byId.has(itemId)) return []
      if (which !== 'image' && !byId.has(itemId)
        && hasConflictingLostTarget(registeredEvidence.get(itemId))) return []
      const item = byId.get(itemId) ?? cache.get(itemId)
      return item ? [item] : []
    })]
  })) as Record<LostResultChannel, Candidate[]>
  const protect = useSearchRankProtection(resultSurface, protectOrder, knowledgeScope, () => undefined)
  useLayoutEffect(() => {
    moveWithAnchor(rankAnchor.current)
    rankAnchor.current = undefined
  })
  const matchedCandidates = combinedSource.filter(item => criteriaResult.hits.get(item.id)?.length).length
  const channelLength = channel ? orderedSources[channel].length : 0
  const channelPages = Math.max(1, Math.ceil(channelLength / 12))
  useEffect(() => {
    const current = searchRequest.current
    if (!channel || !current?.ready || live.loading || live.loadingMore || live.moreFailed || live.error || contextPage <= channelPages) return
    setParams(previous => {
      const next = new URLSearchParams(previous)
      next.set('page', String(channelPages))
      return next
    }, { replace: true })
  }, [channel, channelPages, contextPage, live.loading, live.loadingMore, live.moreFailed, live.error, setParams])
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
    if (!automaticPhotoComparison || stopped || visualBusy || !newPhotoCount) return
    const current = searchRequest.current
    if (!current?.ready || live.loading || live.error || (useReference && !referenceAvailable)) return
    let cancelled = false
    // A replayed mount effect can replace the search controller before the first request.
    queueMicrotask(() => {
      if (!cancelled && searchRequest.current === current) void startVisualRanking(visualRankScope, 'auto')
    })
    return () => { cancelled = true }
  }, [automaticPhotoComparison, stopped, visualBusy, newPhotoCount, visualRankScope,
    visualCandidateKey, live.error, live.loading, useReference, referenceAvailable])
  const counts = { image: channelSources.image.length + registryCandidates.length, context: contextSource.length }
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
  const awaitingPhotos = automaticPhotoComparison && !live.loading && !live.error && !stopped && newPhotoCount > 0
    && (!useReference || referenceAvailable) && !visualRunning
  const canExtendLookup = !channel && !stopped && !searchRequest.current?.collectedPhotosOnly && live.autoCompare && (!unreadableReference || !!originalQuery)
    && hasMore && live.apiPage > 0 && !!live.periodCursor
    && !live.loading && !live.loadingMore && !live.partial && !live.moreFailed && !live.error
  const automaticRoundCount = live.apiPage - (searchRequest.current?.roundStart ?? 1) + 1
  const automaticLimitReached = canExtendLookup && automaticRoundCount >= PUBLIC_AUTO_ROUNDS
  const extendLookup = canExtendLookup && !automaticLimitReached
    && (!awaitingReferenceCategory || automaticRoundCount < PUBLIC_AUTO_ROUNDS - 1)
  useEffect(() => {
    if (!extendLookup) return
    const timer = window.setTimeout(() => fetchNextPage(true), 250)
    return () => window.clearTimeout(timer)
  }, [extendLookup, fetchNextPage])
  const searchMotionPending = !stopped && (live.loading || extendLookup || (live.loadingMore && live.autoCompare) || awaitingContext || awaitingPhotos || awaitingReferenceCategory
    || (rankRunning && rankIsAutomatic.current) || (visualRunning && visualIsAutomatic.current))
  const reviewPool = weakPhotoCandidates.filter(item => {
    const evidence = registeredEvidence.get(item.id) ?? []
    if (evidence.some(clue => clue.state === 'contradicted')) return false
    if (referenceSearch && excludedPhotoIds.has(item.id)) return false
    return (referenceSearch && (comparedPhotoScores.get(item.id) ?? 0) > 0)
      || (textPhotoSearch && hasLostPhotoEvidence(comparedPhotoScores.get(item.id) ?? 0, true))
      || evidence.some(clue => clue.role === 'target' && clue.state === 'supported')
  })
  const previewReady = candidateUpdatesReady && reviewPool.length > 0
  const reviewPreviewState = useAddedSearchCandidates(viewKey + ':photo-review',
    reviewPool.slice(0, GALLERY_PREVIEW_LIMIT).map(item => item.id), previewReady, undefined, isReading('image'))
  const reviewPreviewById = new Map(reviewPool.map(item => [item.id, item]))
  const reviewPreviews = !reviewPreviewState.baselineReady ? reviewPool.slice(0, GALLERY_PREVIEW_LIMIT)
    : [...reviewPreviewState.baselineIds, ...reviewPreviewState.addedIds]
    .flatMap(id => reviewPreviewById.get(id) ?? []).slice(0, GALLERY_PREVIEW_LIMIT)
  useEffect(() => {
    if (!referenceAvailable || !referenceRun || searchMotionPending || live.loading || visualBusy) return
    if (!(live.apiPage || live.error || stopped)) return
    const release = () => { referenceRun.release(); setFinishedReference(referenceRun) }
    if (!comparableAgain && !automaticLimitReached) { release(); return }
    // A paused lookup and a failed-photo retry can use the same brief,
    // in-memory continuation window. Leaving the search still releases it.
    const timer = window.setTimeout(release, 300_000)
    return () => window.clearTimeout(timer)
  }, [referenceAvailable, referenceRun, searchMotionPending, live.loading, live.apiPage, live.error, stopped, visualBusy, comparableAgain, automaticLimitReached])
  const contextProgress: SearchProgressMetric | undefined = rankRunning || awaitingContext || activeRank
    ? { label: '공개 설명 비교', unit: '건', total: contextPageCandidates.length,
      completed: activeRank?.length ?? 0, active: rankRunning ? contextPageCandidates.length - (activeRank?.length ?? 0) : undefined }
    : undefined
  const photoProgress: SearchProgressMetric | undefined = visualRunning || awaitingPhotos
    ? { label: '공개 사진 비교', unit: '장', total: photoCounts.total, completed: comparedPhotoCount,
      active: photoCounts.active, failed: failedPhotoCount }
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
  const editableDraft = referencePhotos
    ? { ...draft, photos: referencePhotos.photos, photoViews: referencePhotos.photoViews }
    : draft
  const hasReferencePhotos = getReferencePhotos(editableDraft).length > 0
  function startEditing(photoEdit = false, query = draft.query) {
    setEditor({ draft: { ...snapshotSearchDraft('lost', editableDraft), query }, photoEdit })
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
    if (referenceSearch && !hasReferencePhotos) { startEditing(true, query); return }
    const nextDraft = { ...editableDraft, query, aiPlan: undefined }
    if (validateSearch('lost', nextDraft, null) === 'empty') return copy.emptyInput
    if (hasReferencePhotos) {
      try { await verifyLostReferenceDevice(signal) }
      catch (error) { return error instanceof Error ? error.message : LOST_REFERENCE_UNAVAILABLE }
    }
    const aiPlan = query ? await prepareAiSearch('lost', query, [], {}, signal).catch(() => undefined) : undefined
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
    scrollCards.delete(nextKey)
    if (next.toString() !== params.toString()) setParams(next, { replace: true })
    setEditor(null); setEditorError(''); setLocalAssistant(createGalleryAssistantState()); setEditNotice('검색 내용을 수정했어요.')
    requestAnimationFrame(() => editButton.current?.focus())
  }
  function rememberScroll(card?: HTMLAnchorElement) {
    scrollPositions.set(pageKey, window.scrollY)
    if (card && !card.closest('dialog')) {
      scrollCards.set(pageKey, { href: card.href, channel: card.closest<HTMLElement>('[data-result-channel]')?.dataset.resultChannel,
        top: card.getBoundingClientRect().top })
      if (scrollCards.size > 120) scrollCards.delete(scrollCards.keys().next().value!)
    }
    restoringScroll.current = true
  }
  function linkTo(which?: LostResultChannel) { const next = new URLSearchParams(params); next.delete('page'); return '/lost-found/results' + (which ? '/' + which : '') + (next.size ? '?' + next.toString() : '') }
  function stopWaiting() {
    captureRankPosition()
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
  function resumeWaiting(collectedPhotosOnly = false) {
    if (referenceSearch && !referenceRun?.active) { startEditing(true); return }
    if (!live.apiPage) { retry(); return }
    searchRequest.current = { controller: new AbortController(), scope: knowledgeScope, ready: true, loadingMore: false, refreshing: false, roundStart: live.apiPage, collectedPhotosOnly }
    setStopped(false)
    setLive(previous => ({ ...previous, autoCompare: !collectedPhotosOnly, moreFailed: collectedPhotosOnly && previous.moreFailed }))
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
      const payload = await searchLostFound(keyword, 1, API_ROWS, hints, listingOptions, current.controller.signal)
      if (searchRequest.current !== current) return
      const known = new Set([...baselineIds, ...publicText.map(item => toCandidate(item).id)])
      const unseen = uniqueGalleryItems([...payload.items, ...(payload.contextItems ?? [])])
        .filter(item => !known.has(toCandidate(item).id) && hasPublicClue(item, evidenceTerms))
      const additions = newPhotosInResults([...live.raw, ...newItems], unseen)
      setLive(previous => ({
        ...previous,
        photoRaw: uniqueGalleryItems([...previous.photoRaw, ...(payload.photoItems ?? [])]),
        contextRaw: uniqueGalleryItems([...previous.contextRaw, ...(payload.contextItems ?? [])]),
        referenceTextRaw: uniqueGalleryItems([...(previous.referenceTextRaw ?? []), ...(payload.referenceTextItems ?? [])]),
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
      captureRankPosition()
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
    if (useReference && !referenceRun?.active) { if (!automatic) startEditing(true); return }
    const previous = activeVisualMatch
    const results = new Map<string, AiVisualMatchResult>(previous?.results.map(result => [result.id, result]))
    const pendingCandidates = (candidates: typeof visualCandidates) => candidates.filter(candidate => {
      if (results.has(candidate.id)) return false
      const failed = photoFailures.current.get(candidate.id)
      return action === 'retry' ? !!failed && failed.attempts < 2 && canRetryPhoto(failed.reason) : !failed
    })
    let candidatesToCheck = pendingCandidates(visualCandidates)
    let queueKey = visualCandidateKey
    if (!candidatesToCheck.length) return
    visualRequestedScopeRef.current = scope
    visualIsAutomatic.current = automatic
    const requestId = ++visualRequestSequence.current
    visualInFlight.current = requestId
    setVisualBusy(true)
    setVisualError('')
    let firstPreview = automatic && !previous?.results.length
    let source = previous?.source ?? 'multimodal'
    let invalidReferences = false
    const active = new Set<string>()
    let start = 0
    const take = (size: number) => {
      if (invalidReferences || requestId !== visualRequestSequence.current || searchRequest.current !== current) return []
      const latest = latestPhotoQueue.current
      if (automatic && latest.scope === scope && latest.key !== queueKey) {
        queueKey = latest.key
        candidatesToCheck = pendingCandidates(latest.candidates).filter(item => !active.has(item.id))
        start = 0
      }
      const batch = candidatesToCheck.slice(start, start + size)
      start += batch.length
      for (const candidate of batch) active.add(candidate.id)
      if (batch.length) setPhotoWork({ scope, active: new Set(active) })
      return batch
    }
    const compare = async (candidates: typeof visualCandidates) => {
      let failures: Record<string, PhotoFailure> = {}
      let regionIds: string[] = []
      const query = draft.aiPlan?.intent?.itemQuery || draft.aiPlan?.originalQuery || draft.query || draft.aiPlan?.channels.image.query || ''
      try {
        const reply = useReference && referenceRun ? await referenceRun.compare(query, candidates, current.controller.signal)
          : await matchPublicItemImages({
          query,
          imageFeatures: criteria.imageFeatures,
          candidates,
          photoView: 'original',
          publicClipAvailable: draft.aiPlan?.intent?.publicClipAvailable,
        }, current.controller.signal)
        if (requestId !== visualRequestSequence.current || searchRequest.current !== current) return
        const counts = referenceRun?.referenceCounts
        if (referenceRun && counts?.failed && counts.usable) {
          setReferenceNotice({ run: referenceRun, text: lostReferencePartialMessage(counts.failed, counts.usable) })
        }
        failures = reply.failures ?? {}
        if (!useReference) regionIds = reply.refineIds ?? []
        const requested = new Set(candidates.map(candidate => candidate.id))
        for (const result of reply.results) {
          if (result.basis !== 'photo' || !requested.delete(result.id)) continue
          photoFailures.current.delete(result.id)
          results.set(result.id, result)
        }
        source = reply.source
        captureRankPosition()
        setVisualMatch({ scope, searchKey: visualSearchKey, results: [...results.values()], source })
      } catch (error) {
        if (error instanceof PhotoRequestError) failures = Object.fromEntries(candidates.map(row => [row.id, error.reason]))
        if (referenceSearch && requestId === visualRequestSequence.current && !current.controller.signal.aborted) {
          if (error instanceof LostReferenceUnreadable && referenceRun) {
            invalidReferences = true
            setReferenceProblem(referenceRun)
            setPhotoWork(undefined)
            return
          }
          setVisualError(error instanceof Error ? error.message : '일부 공개 사진을 비교하지 못했어요.')
        }
      }
      finally {
        if (!invalidReferences && requestId === visualRequestSequence.current && searchRequest.current === current) {
          for (const candidate of candidates) {
            active.delete(candidate.id)
            if (results.has(candidate.id)) continue
            const old = photoFailures.current.get(candidate.id)
            const reason = failures[candidate.id] ?? 'inference'
            photoFailures.current.set(candidate.id, { reason, attempts: (old?.attempts ?? 0) + 1 })
          }
          setPhotoWork({ scope, active: new Set(active) })
        }
      }
      // The original scores are already on screen. A failed region comparison leaves them usable.
      if (!regionIds.length || requestId !== visualRequestSequence.current || searchRequest.current !== current) return
      const regions = candidates.filter(candidate => regionIds.includes(candidate.id) && results.has(candidate.id))
      if (!regions.length) return
      try {
        const refined = await matchPublicItemImages({ query, imageFeatures: criteria.imageFeatures,
          candidates: regions, photoView: 'region' }, current.controller.signal)
        if (requestId !== visualRequestSequence.current || searchRequest.current !== current) return
        for (const region of refined.results) {
          const original = results.get(region.id)
          if (original && regionIds.includes(region.id) && improvedRegion(original, region)) results.set(region.id, region)
        }
      } catch { /* Optional object comparison. Originals remain in this run. */ }
    }
    try {
      while (!invalidReferences && requestId === visualRequestSequence.current && searchRequest.current === current) {
        if (!useReference && useBrowserTextPhotos(draft.aiPlan?.intent?.publicClipAvailable, current.controller.signal)) {
          await runBrowserPhotoBatches(take, compare, PUBLIC_THUMBNAIL_BATCH, firstPreview)
          break
        }
        const batchSize = useReference ? LOST_REFERENCE_BATCH_SIZE : firstPreview ? VISUAL_FIRST_BATCH_ROWS : VISUAL_BATCH_ROWS
        const batches = Array.from({ length: useReference ? 1 : VISUAL_PARALLEL_BATCHES }, () => take(batchSize))
          .filter(batch => batch.length)
        if (!batches.length) break
        firstPreview = false
        await Promise.allSettled(batches.map(compare))
      }
      if (invalidReferences) return
      if (requestId !== visualRequestSequence.current || searchRequest.current !== current) return
      captureRankPosition()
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
    startEditing(!hasReferencePhotos, state.optimizedQuery?.trim() || combineGalleryQuery(draft.query, state.conditions))
  }
  function retryContextRanking() {
    if (!contextPageCandidates.length) return
    startContextRanking(contextRankScope, createContextRankInput(contextPageCandidates))
  }

  useDiagnosticState(stopped ? 'stopped' : live.error || visualError || rankError ? 'error'
    : visualRunning ? 'photo-comparison' : live.partial || failedPhotoCount ? 'partial'
    : live.loading || live.loadingMore ? 'loading' : live.apiPage ? 'results' : null,
    visualCandidates.length - uncheckedPhotos, failedPhotoCount)
  useSearchMeasurement(resultSurface, 'lost', !!(searchMotionPending || visualRunning || rankRunning || live.loadingMore),
    stopped, !!live.error, !!(live.partial || live.moreFailed || rankError || visualError || failedPhotoCount))
  useRecentVisit('result', !!recordId && !live.loading && !live.error && !!live.apiPage)
  if (!draft.query.trim() && !referenceSearch) return <main id="main-content" className="content-workspace"><PageHeading title="비슷한 물건 후보" /><EmptyState title="잃어버린 물건을 알려 주세요"><Link to="/lost-found" className="button button--primary">분실물 찾기</Link></EmptyState></main>

  function foundCandidateLink(item: Candidate) {
    return '/lost-found/item/' + (item.source ?? 'police') + '/'
      + encodeURIComponent((item.atcId ?? item.id) + ':' + (item.fdSn ?? '1')) + '?back=' + encodeURIComponent(pageKey)
  }

  function renderFoundCandidate(item: Candidate, which: LostResultChannel) {
    const modelScores = which === 'combined' ? combinedScores : which === 'image' ? imageChannelScores : rankScores
    const tier = (which === 'combined' ? combinedTiers : which === 'context' ? contextTiers : imageTiers).get(item.id)
    const provisional = which === 'image' && provisionalIds.has(item.id)
    const needsReview = provisional || needsPhotoReview(item.id, which)
    const clues = registeredEvidence.get(item.id)
    const differentColor = mixedReferenceSearch && clues?.some(clue => clue.role === 'color' && clue.state === 'contradicted')
    const detailUnconfirmed = clues?.some(clue => clue.role === 'uncertain' && clue.state !== 'supported')
    const evidenceLabel = provisional ? '등록 단서 있음 · 사진 비교 전'
      : which === 'image' && useReference && excludedPhotoIds.has(item.id) ? '사진 유사 · 등록 설명과 차이'
      : differentColor ? '등록 색상이 달라요'
      : needsReview ? '사진 유사 · 추가 확인 필요'
      : detailUnconfirmed ? '입력한 세부 단서 미확인'
      : tier === 3 ? (which === 'image' && textPhotoSearch ? '입력 단서 일치' : '등록 내용 일치')
      : tier === -1 && (textPhotoSearch || mixedReferenceSearch) ? '입력 조건과 일부 다름'
      : tier === 2 ? '핵심 단서 유사' : tier !== undefined ? '일부 단서 일치' : undefined
    const score = modelScores.get(item.id)
    const ranking = import.meta.env.DEV ? {
      score: score ?? textScores.get(item.id) ?? 0,
      basis: score === undefined ? '텍스트 대체' : which === 'combined' ? 'AI 추천' : which === 'image' ? 'AI 사진' : 'AI 설명',
    } : undefined
    const added = candidateUpdates[which].isAdded(item.id)
    return <FoundCard key={item.id} item={item} ranking={ranking} evidenceLabel={evidenceLabel} needsReview={needsReview} added={added}
      to={foundCandidateLink(item)} />
  }

  function renderCandidateInbox(which: LostResultChannel) {
    const updates = candidateUpdates[which]
    const latestItems = channelSources[which]
    const addedItems = latestItems.filter(item => updates.isPending(item.id))
    const unreadCount = addedItems.filter(item => !readCardIds.has('found:' + item.id)).length
    const displayed = orderedSources[which]
    return <SearchCandidateInbox key={which + ':' + knowledgeScope} title={titles[which]} addedItems={addedItems} latestItems={latestItems}
      rankChanged={latestItems.length !== displayed.length || latestItems.some((item, index) => item.id !== displayed[index]?.id)}
      onApply={() => updates.applyLatest(latestItems.map(item => item.id))} itemKey={item => item.id}
      searchText={item => [item.title, item.description, item.category, item.color, item.foundPlace, item.custodyName,
        item.region, item.foundRegion, item.foundAt].join(' ')}
      unreadCount={unreadCount} gridClassName="gallery-result-grid lost-result-grid" renderItem={item => renderFoundCandidate(item, which)} />
  }

  function renderSection(which: LostResultChannel, full = false) {
    const status = statusFor(which)
    const items = orderedSources[which]
    const pages = Math.max(1, Math.ceil(items.length / 12))
    // 마지막 페이지에서 '다음'을 누르면 페이지 번호를 먼저 올리고 API 추가 호출을 기다린다.
    const page = Math.max(1, Math.floor(Number(params.get('page')) || 1))
    const shown = full ? items.slice((page - 1) * 12, page * 12) : items.slice(0, GALLERY_PREVIEW_LIMIT)
    const sectionRank = which === 'context' && full ? activeRank : null
    const waitingForMore = full && !shown.length && live.loadingMore
    const failedBeyondLastPage = full && page > pages && live.moreFailed
    const busy = channelBusy[which]
    const holdEmpty = !shown.length && !live.error && (extendLookup || awaitingReferenceCategory)
    const firstPhotoPage = which === 'image' && (!full || page === 1)
    const reviewPreview = firstPhotoPage && !shown.length ? reviewPreviews : []
    const alongside = which === 'image' && !full && shown.length > 0
      ? reviewPreviews.filter(item => (comparedPhotoScores.get(item.id) ?? 0) > 0 && !shown.some(card => card.id === item.id))
        .slice(0, Math.max(0, GALLERY_PREVIEW_LIMIT - shown.length))
      : []
    const previewCapacity = full ? 12 : GALLERY_PREVIEW_LIMIT
    const registryPreview = firstPhotoPage && !awaitingReferenceCategory
      ? visibleRegistry.slice(0, Math.max(0, previewCapacity - shown.length - reviewPreview.length - alongside.length)) : []
    const registryPreviewIds = new Set(registryPreview.map(item => item.id))
    const populated = shown.length + reviewPreview.length + alongside.length + registryPreview.length > 0
    const previewIds = new Set([...reviewPreview, ...alongside].map(item => item.id))
    const reviewCard = (item: Candidate) => <FoundCard key={item.id} item={item} to={foundCandidateLink(item)} needsReview
      evidenceLabel={referenceSearch && (comparedPhotoScores.get(item.id) ?? 0) > 0
        ? '참고 사진 유사도순 · 일치 미확인'
        : registeredEvidence.get(item.id)?.some(clue => (clue.role === 'distinguishing' || clue.role === 'uncertain') && clue.state !== 'supported')
          ? '비교한 사진 · 세부 특징 미확인'
        : registeredEvidence.get(item.id)?.some(clue => clue.role === 'target' && clue.state === 'supported')
          ? '등록 단서 일치 · 사진 추가 확인 필요' : '사진 유사도순 · 일치 미확인'} />
    const registryCard = (item: Candidate) => <FoundCard key={item.id} item={item} to={foundCandidateLink(item)}
      added={registryUpdates.isAdded(item.id)} needsReview evidenceLabel={registryReasons.get(item.id)
        ? '사진과 등록 정보의 공통 단서 · ' + registryReasons.get(item.id)
        : textEvidenceIds.has(item.id) ? '입력한 글과 등록 정보 일치' : '등록 정보로 추정 · 세부 특징 미확인'} />
    const waitingForResults = !populated && (status === 'loading' || waitingForMore || busy || holdEmpty)
    const photoProgressNote = which === 'image' && !waitingForMore && comparedPhotoCount > 0
      ? '지금까지 비교한 사진에서 조건에 맞는 후보를 찾지 못했어요.'
      : undefined
    const continuing = extendLookup && (which !== 'image' || analyzePublicPhotos)
    let sectionMessage = ''
    if (which === 'image' && (awaitingPhotos || visualRunning)) {
      sectionMessage = '공개 사진 비교 중'
    } else if (which === 'context' && (awaitingContext || rankRunning)) {
      sectionMessage = '등록 설명 비교 중'
    } else if (waitingForResults || (shown.length && (busy || continuing))) {
      sectionMessage = waitingForMore || extendLookup || live.loadingMore ? '추가 목록 조회 중'
        : awaitingReferenceCategory ? '참고 사진 확인 중' : '후보 확인 중'
    }
    const available = (status === 'success' || status === 'partial') && (!busy || populated)
    const showMore = (available || status === 'empty') && (items.length > GALLERY_PREVIEW_LIMIT || hasMore
      || (which === 'image' && (visibleRegistry.length > registryPreview.length
        || weakPhotoCandidates.some(item => !previewIds.has(item.id)) || unverifiedPhotoCandidates.length > 0))
      || channelSources[which].some((item, index) => item.id !== items[index]?.id))
    const photoComparisonIncomplete = which === 'image' && !busy && (hasPhotoFailures || !!visualError)
    const photoComparisonPending = which === 'image' && !busy && !stopped && !live.error
      && !visualError && newPhotoCount > 0
    const photosPaused = which === 'image' && stopped && newPhotoCount > 0
    let emptyTitle = hasMore ? '조회한 범위에 맞는 후보가 없어요' : '조건에 맞는 후보가 없어요'
    let emptyDescription = hasMore && (full || which === 'combined') ? '더 확인할 공개 목록이 있어요.' : undefined
    if (photoComparisonIncomplete) {
      emptyTitle = '아직 확인하지 못한 사진이 있어요'
      emptyDescription = textPhotoSearch && visualCandidates.length > uncheckedPhotos
        ? `비교를 마친 공개 사진 ${visualCandidates.length - uncheckedPhotos}장에서는 조건에 맞는 후보를 찾지 못했어요.`
        : comparableAgain ? '다시 확인할 수 있는 사진만 비교해요.' : '등록 설명에서 찾은 후보는 볼 수 있어요.'
    } else if (photoComparisonPending) {
      emptyTitle = analyzePublicPhotos ? '아직 비교하지 않은 공개 사진이 있어요' : '이번에는 등록 내용을 비교했어요'
      emptyDescription = `원하면 공개 사진 ${newPhotoCount}장을 비교할 수 있어요.`
    } else if (which === 'image' && !stopped && visualCandidates.length > 0 && uncheckedPhotos === 0) {
      emptyDescription = `공개 사진 ${visualCandidates.length}장을 비교했어요.${hasMore ? ' 더 확인할 공개 목록이 있어요.' : ''}`
    }
    if (which === 'context' && referenceSearch && !originalQuery && !inferredCategory && !referenceContext.length) {
      emptyTitle = '설명과 비교할 단서를 확인하지 못했어요'
      emptyDescription = '기억나는 특징을 글로 추가해 보세요.'
    }
    if (live.partial) emptyTitle = '일부 공개 목록을 아직 확인하지 못했어요'
    if (photosPaused) {
      emptyTitle = '사진 비교를 중단했어요'
      emptyDescription = `수집한 공개 사진 중 ${newPhotoCount.toLocaleString('ko-KR')}장은 아직 비교하지 않았어요.`
    }
    const canExtendContext = which === 'context' && !full && hasMore && !live.moreFailed && !live.partial && !stopped
    if (canExtendContext) emptyTitle = '아직 맞는 설명을 찾지 못했어요'
    return <section className={'gallery-result-section lost-result-section' + (!full && which !== 'combined' ? ' gallery-result-section--secondary' : '')} key={which} aria-labelledby={id + '-' + which} data-result-channel={which}>
      {full ? <>
        <h2 className="visually-hidden" id={id + '-' + which}>{titles[which]}</h2>
        <LostSectionStatus key={recordId} message={sectionMessage} />
      </> : <div className="gallery-result-section__heading lost-result-heading">
        <ResultChannelLabel channel={which} id={id + '-' + which} title={titles[which]}
          description={which === 'image'
            ? (referenceSearch ? '참고 사진을 공개 사진과 비교하고, 사진이 없는 물건은 등록 정보에서 단서를 찾아요.'
              : '입력한 특징을 공개 사진과 비교하고, 사진이 없는 물건은 등록 정보에서 찾아요.')
            : descriptions[which]} />
        <div className="lost-result-heading__actions">
          <div className="lost-result-heading__primary-actions">
            {renderCandidateInbox(which)}
            {showMore ? <Link className="gallery-result-section__more" to={linkTo(which)} aria-label={titles[which] + ' 더보기'}>더 보기<ArrowRight aria-hidden="true" /></Link>
              : <span className="gallery-result-section__more-slot" aria-hidden="true" />}
          </div>
          <LostSectionStatus key={recordId} message={sectionMessage} />
        </div>
      </div>}
      {which === 'image' && (photoScopeCandidates.length > 0 || registryCandidates.length > 0) && <p className="lost-photo-coverage">
        사진 {visualCandidates.length.toLocaleString('ko-KR')}장
        {' · 비교 완료 ' + comparedPhotoCount.toLocaleString('ko-KR') + '장'}
        {' · 미완료 ' + photoCounts.unfinished.toLocaleString('ko-KR') + '장'}
        {' · 확인 실패 ' + failedPhotoCount.toLocaleString('ko-KR') + '장'}
        {noPhotoCount > 0 && (' · 사진 없음 ' + noPhotoCount.toLocaleString('ko-KR') + '건')}
      </p>}
      {which === 'context' && referenceSearch && !originalQuery && (inferredCategory || referenceContext.length > 0)
        && <p className="field__help">사진으로 확인한 단서를 공개 등록 내용과 비교해요.</p>}
      {full && page <= pages && live.moreFailed && <p className="lost-results__partial" role="alert">추가 후보를 불러오지 못했어요. <button type="button" onClick={loadNextPage}>다시 시도</button></p>}
      {full && which === 'context' && available && needsContextComparison && <div className="lost-context-ranker">
        <button type="button" className="button button--secondary" disabled={rankBusy} onClick={rankCurrentContext}><Sparkles aria-hidden="true" />{activeRank ? '다시 비교' : '비슷한 물건 찾기'}</button>
        <span>이 페이지 후보 {contextPageCandidates.length}개 · 원할 때만 비교</span>
      </div>}
      {photosPaused && textPhotoSearch && <div className="lost-context-ranker">
        <button type="button" className="button button--secondary" onClick={() => resumeWaiting(true)}>수집한 사진 이어서 비교</button>
      </div>}
      {full && which === 'image' && !stopped && !awaitingPhotos && !visualRunning && !live.loading && !live.error && newPhotoCount > 0 && <div className="lost-context-ranker">
        <button type="button" className="button button--secondary" disabled={visualBusy || live.loadingMore || stopped} onClick={() => startVisualRanking(visualRankScope)}><Sparkles aria-hidden="true" />{activeVisual ? '남은 사진 비교' : '사진 특징으로 비교'}</button>
        <span>공개 사진 {visualCandidates.length - uncheckedPhotos}/{visualCandidates.length}장 비교</span>
      </div>}
      {!full && photoComparisonPending && shown.length > 0 && <div className="lost-context-ranker">
        <button type="button" className="button button--secondary" onClick={() => startVisualRanking(visualRankScope)}>남은 사진 비교</button>
        <span>비교하지 않은 공개 사진 {newPhotoCount}장</span>
      </div>}
      {waitingForResults ? <LostResultPlaceholders progressNote={photoProgressNote} />
        : failedBeyondLastPage ? <EmptyState title="다음 페이지를 불러오지 못했어요" error>
          <button type="button" className="button button--primary" onClick={loadNextPage}>다시 시도</button>
          <button type="button" className="button button--secondary" onClick={() => changePage(pages)}>이전 결과 보기</button>
        </EmptyState>
        : status === 'error' ? <EmptyState title="이 기준의 후보를 불러오지 못했어요" description="다른 검색 기준도 살펴볼 수 있어요." error><RetryButton onClick={() => retry()} /></EmptyState>
          : status === 'confirmation' ? <EmptyState title="검색 내용을 확인해 주세요" description="입력 확인이 필요한 상태의 화면 예시예요."><button type="button" className="button button--secondary" onClick={() => startEditing()}>검색 수정</button><RetryButton onClick={() => retry()} /></EmptyState>
            : !populated || (status === 'empty' && !reviewPreview.length && !registryPreview.length) ? <EmptyState search={full || which === 'combined'}
              title={emptyTitle} description={emptyDescription}>
              {!full && photoComparisonPending && <button type="button" className="button button--secondary" onClick={() => startVisualRanking(visualRankScope)}>남은 사진 비교</button>}
              {canExtendContext && <button type="button" className="button button--secondary" onClick={loadNextPage}>다음 공개 목록 확인</button>}
              {full && hasMore && !live.moreFailed && <button type="button" className="button button--primary" onClick={loadNextPage}>다음 공개 후보 확인</button>}
              {which === 'combined' && restoredSnapshot && <button type="button" className="button button--secondary" onClick={retry}>현재 조건으로 다시 조회</button>}
              {(full || which === 'combined') && <><button type="button" className="button button--secondary" onClick={() => startEditing()}>검색 수정</button><a className="button button--secondary" href={OFFICIAL_SEARCH_URL} target="_blank" rel="noreferrer">공식 목록 찾기</a></>}</EmptyState>
              : <>{full && pages > 1 && <Pagination page={page} pages={pages} onChange={changePage} inputId={'lost-' + which + '-page-top'} position="top" />}
                {reviewPreview.length > 0 && <p className="lost-photo-coverage">{referenceSearch ? '참고 사진과 비교한 기록이에요. 같은 물건인지 살펴보세요.' : '공개 사진을 비교했어요. 입력한 특징과 일치하는지 살펴보세요.'}</p>}
                <div className="gallery-result-grid lost-result-grid">{shown.map(item => renderFoundCandidate(item, which))}
                  {reviewPreview.map(reviewCard)}{alongside.map(reviewCard)}{registryPreview.map(registryCard)}</div>
                {sectionRank && <details className="lost-context-rank-details"><summary>비교 근거와 장소 정보 보기</summary><ol>{sectionRank.map(result => {
                  const item = shown.find(candidate => candidate.id === result.id)
                  return <li key={result.id}><strong>{item?.title ?? '공개 후보'}</strong><ul>{result.reasons.map((reason, index) => <li key={index}>{reason}</li>)}</ul><p><strong>{locationRelationLabels[result.locationRelation]}</strong>{result.locationEvidence ? ` · ${result.locationEvidence}` : ''}</p><p>{result.uncertainty}</p></li>
                })}</ol><p className="lost-context-rank-details__note">이 근거는 같은 물건임을 확인하지 않아요. 장소 정보는 공개 문구에 따른 가능성일 뿐이에요.</p></details>}
                {full && pages > 1 && <Pagination page={page} pages={pages} onChange={changePage} inputId={'lost-' + which + '-page-bottom'} />}</>}
      {which === 'image' && visibleRegistry.length > 0 && <PhotoReviewList key={viewKey + ':registry'} initiallyOpen
        viewKey={viewKey + ':registry'} label="공개 사진 없이 등록 정보로 찾은 후보" items={visibleRegistry.filter(item => !registryPreviewIds.has(item.id))}
        pageSize={full ? 12 : GALLERY_PREVIEW_LIMIT}
        renderItem={registryCard} />}
      {which === 'image' && unmatchedPhotoCandidates.length > 0 && <div className="lost-photo-review-group" key={requestKey}>
        <PhotoReviewList label="사진 비교 전인 다른 기록" viewKey={pageKey + ':pending:' + reloadToken}
          items={unverifiedPhotoCandidates.filter(item => waitingPhotoIds.has(item.id) && !shown.some(card => card.id === item.id))}
          renderItem={item => <FoundCard key={item.id} item={item} to={foundCandidateLink(item)} needsReview
            evidenceLabel="사진 비교 전 · 등록 설명 기준" />} />
        <PhotoReviewList label="사진을 비교하지 못한 기록" viewKey={pageKey + ':failed:' + reloadToken}
          items={unverifiedPhotoCandidates.filter(item => failedPhotos.has(item.id))}
          renderItem={item => <FoundCard key={item.id} item={item} to={foundCandidateLink(item)} needsReview
            evidenceLabel={photoFailureLabel(failedPhotos.get(item.id)!) + ' · 등록 설명 기준'} />} />
        <PhotoReviewList label="비교한 다른 사진 · 유사도순" viewKey={pageKey + ':compared:' + reloadToken} items={weakPhotoCandidates.filter(item => !previewIds.has(item.id))}
          renderItem={item => <FoundCard key={item.id} item={item} to={foundCandidateLink(item)} needsReview
            evidenceLabel="사진은 비교했지만 조건 근거가 부족해요" />} />
      </div>}
    </section>
  }
  const assistantToggle = <button type="button" className="button button--secondary lost-results__assistant" ref={toggle} aria-controls={id} aria-expanded={open} disabled={!!editor} onClick={() => showAssistant(!open)}><MessageSquare aria-hidden="true" />{open ? '도우미 접기' : '검색 도우미'}</button>
  const applyRefinement = referenceSearch ? reapplyWithReference : onRefine
  const assistantPanel = <GallerySearchAssistant id={id} mode="lost" wide={wide} hideHeading={!wide} state={assistant} baseQuery={draft.query} inputRef={input} onChange={changeAssistant} onClose={() => showAssistant(false)} onApply={applyRefinement} />
  const renderQuerySummary = (action?: ReactNode, feedback?: ReactNode) =>
    <GalleryQuerySummary mode="lost" key={draft.query + ':' + referenceSearch} draft={editableDraft}
      editButtonRef={editButton} onEdit={startEditing} onSearch={searchSummary} secondaryAction={action} feedback={feedback} />
  const hasInitialCandidates = live.raw.length + live.contextRaw.length + live.photoRaw.length + referenceTextMatches.length + registryCandidates.length > 0
  const motionKey = JSON.stringify([recordId, keyword, hintsKey, reloadToken, selectedFrom, selectedTo])
  const hasAppliedCriteria = hasSearchCriteria(criteria) && !live.loading && !live.error
  const hasResultDetails = hasAppliedCriteria || !!lastRefreshAt || !!(activeRank && !rankBusy) || !!(activeVisual && !visualBusy)

  return <div className={'gallery-search-shell lost-search-shell' + (wide && open ? ' gallery-search-shell--open' : '')}><main id="main-content" className={'content-workspace gallery-results lost-results' + (channel ? ' lost-results--channel' : '')} onClickCapture={event => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button !== 0 || !(event.target instanceof Element)) return
    if (event.target.closest('a')) rememberScroll(event.target.closest<HTMLAnchorElement>('a.found-card') ?? undefined)
  }}>
    <PageHeading title={channel ? titles[channel] : '비슷한 물건 후보'} description={copy.publicScope}
      back={channel ? { to: linkTo(), label: '비슷한 물건 후보로' } : fromHistory ? { to: '/history', label: '찾은 기록으로' } : undefined}
      action={channel ? <div className="lost-results__heading-actions">{renderCandidateInbox(channel)}{assistantToggle}</div> : assistantToggle} />
    <div className={'lost-results__search' + (editor ? ' lost-results__search--editing' : '')}>
      {editor ? <div className="gallery-query-editor"><SearchComposer mode="lost" draft={editor.draft} error={editorError} textareaRef={editorInput} initialAttachmentOpen={editor.photoEdit} submitLabel="다시 검색" onDraft={patch => { setEditor(previous => previous ? { ...previous, draft: { ...previous.draft, ...patch } } : previous); setEditorError('') }} onSubmit={commitEditing} onError={setEditorError} secondaryAction={<button type="button" className="button button--secondary gallery-query-editor__cancel" onClick={cancelEditing}>취소</button>} />{editorError && <p id="search-error" className="form-error" role="alert">{editorError}</p>}</div>
        : applyRefinement ? <AiQueryOptimizer key={recordId ?? 'unrecorded'} mode="lost" baseQuery={draft.query} state={assistant} onChange={changeAssistant} onApply={applyRefinement} renderInline={renderQuerySummary} />
          : renderQuerySummary()}
      <div className="lost-results__filters">
        <LostResultFilters lookupFoundRegion toolbarActions={(!referenceSearch || referenceAvailable) && <button type="button" className="text-button lost-results__refresh" onClick={() => void refreshResults()}
          disabled={refreshing || !live.apiPage || live.loading}>{refreshing ? '확인 중…' : '새 후보 확인'}</button>} />
      </div>
    </div>
    {!channel && !stopped && originalQuery && recordId && !editor && !restoredSnapshot &&
      draft.aiPlan?.intent?.publicLookupRecommended === true && <AutomaticPublicKnowledge key={knowledgeScope}
      query={originalQuery} ready={!!live.apiPage || !live.loading} filters={Object.fromEntries(Object.entries(contextFilters).filter(([key]) =>
        ['category', 'color', 'region', 'from', 'to'].includes(key)))}
      candidates={[...rawByCandidateId.values()]} compared={new Set([...rawByCandidateId].filter(([id]) =>
        scoredPhotoIds.has(id)).map(([, item]) => item.id))}
      onApply={patch => {
        captureRankPosition()
        setKnowledge({ scope: knowledgeScope, patch })
        setLive(previous => ({ ...previous, contextRaw: uniqueGalleryItems([...previous.contextRaw, ...patch.items]) }))
      }} />}
    <p className="visually-hidden" role="status">{editNotice}</p>
    <SearchMotion key={motionKey} pending={searchMotionPending || (!stopped && (visualRunning || rankRunning || live.loadingMore))}
      partial={hasInitialCandidates || combinedSource.length > 0} progress={searchProgress}
      autoScrollKey={!channel && (!restoredSnapshot || reloadToken > 0) && (searchRequest.current?.roundStart ?? 1) === 1 ? motionKey : undefined}
      continuing={(searchRequest.current?.roundStart ?? 1) > 1 || !!restoredSnapshotRef.current && hasInitialCandidates
        || hasInitialCandidates && (visualRunning && !visualIsAutomatic.current || rankRunning && !rankIsAutomatic.current)}
      kind="lost" results={resultSurface} anchor={rankAnchor} onStop={stopWaiting} />
    <div className="gallery-results__sections lost-results__channels" ref={resultSurface}
      onFocus={event => { if (event.target.closest('a.found-card, button, input')) protect() }}
      onPointerDown={event => { if ((event.target as Element).closest('a.found-card')) protect() }}>
      {stopped && <SearchWaitStopped onRetry={() => resumeWaiting()} retained={combinedSource.length > 0} />}
      {live.error && !hasInitialCandidates ? <EmptyState title="검색 결과를 불러오지 못했어요" description={live.error} error><RetryButton onClick={retry} label="다시 시도" /></EmptyState>
        : (hasInitialCandidates || !stopped)
        && (channel ? renderSection(channel, true) : LOST_RESULT_CHANNELS.map(which => renderSection(which)))}
    </div>
    <section className="lost-results__footer" aria-labelledby={id + '-search-info'}>
      <h2 id={id + '-search-info'}>검색 정보</h2>
      {refreshNotice && <p className={refreshNotice.error ? 'lost-context-rank-status lost-context-rank-status--error' : 'lost-context-rank-status'} role={refreshNotice.error ? 'alert' : 'status'}>{refreshNotice.message}</p>}
      {live.partial && !live.loading && <p className="lost-results__partial" role="status">일부 공개 목록을 불러오지 못했어요. <button type="button" disabled={live.loadingMore} onClick={live.periodCursor && hasMore ? loadNextPage : retry}>다시 시도</button></p>}
      {foundLookup && <p className="field__help" role="status">{foundLookup} 습득지역 공개 목록{live.loading ? '을 조회하고 있어요.' : live.error ? '을 불러오지 못했어요.' : live.partial ? '을 일부 확인했어요.' : '을 확인했어요.'}</p>}
      {live.coverage && <div className="lost-results__coverage">
        <PublicSearchScope coverage={live.coverage} />
        <span className="field__help">{live.periodRows !== undefined && `${live.periodRows.toLocaleString('ko-KR')}건 조회`}{(analyzePublicPhotos || visualMatch || visualRunning) && visualCandidates.length > 0 && <> · 사진 {visualCandidates.length - uncheckedPhotos}/{visualCandidates.length}장 비교</>}{hasPhotoFailures && ` · 확인 제한 ${failedPhotoCount}장`}</span>
        {hasMore && !stopped && !(live.autoCompare && searchMotionPending) && <button type="button" className="button button--secondary" disabled={live.loadingMore} onClick={loadNextPage}>{live.loadingMore ? '공개 목록 확인 중…' : '공개 목록 더 확인'}</button>}
        {automaticLimitReached && <span className="field__help" role="status">자동 조회 {PUBLIC_AUTO_ROUNDS}회를 마쳤어요. 아직 확인하지 않은 공개 목록이 있어요.</span>}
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
      {referenceNotice?.run === referenceRun && referenceNotice && <p className="lost-context-rank-status" role="status">{referenceNotice.text}</p>}
      {!stopped && unreadableReference && <p className="lost-context-rank-status" role="status">{originalQuery
        ? '참고 사진을 읽지 못해 글로 찾은 결과를 보여드려요.'
        : '참고 사진을 읽지 못했어요. 다른 사진을 선택하거나 찾는 물건을 글로 알려 주세요.'} <button type="button" onClick={() => startEditing(true)}>사진 다시 선택</button></p>}
      {!stopped && !visualBusy && (visualError || hasPhotoFailures) && <p className="lost-context-rank-status lost-context-rank-status--error" role="status">{visualError || '일부 공개 사진을 비교하지 못했어요. 등록 내용으로 찾은 후보는 볼 수 있어요.'}{comparableAgain && <button type="button" onClick={() => startVisualRanking(visualRankScope, 'retry')}>사진만 다시 비교</button>}</p>}
      {params.get('state') === 'stale' && <p className="inline-error">공식 기록이 변경된 상태 예시예요.</p>}
      {failureCounts.size > 0 && <details className="lost-ai-criteria lost-ai-criteria--disclosure">
        <summary>비교하지 못한 사진 {failedPhotoCount}장 · 이유 보기</summary>
        <ul>{Array.from(failureCounts, ([reason, count]) => <li key={reason}>{photoFailureLabel(reason)} {count}장</li>)}</ul>
        {(!channel || channel === 'image') && failureCounts.has('size') && <p>용량이 큰 공개 사진은 자동 비교에서 제외했어요. ‘사진을 비교하지 못한 기록’에서 등록 내용을 확인할 수 있어요.</p>}
      </details>}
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
    </section>
  </main>{wide ? open && <div className="gallery-assistant-dock">{assistantPanel}</div> : <Modal open={open} title="검색 도우미" focusKey={id} className="gallery-assistant-modal" initialFocus={input} onClose={() => showAssistant(false)}>{assistantPanel}</Modal>}
  </div>
}
