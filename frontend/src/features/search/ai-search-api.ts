import { searchHeaders } from '../feedback/search-metrics'
import { publicRequestCredentials } from './public-request'
import { browserReferenceEnabled, supportsBrowserPhotoModel } from './browser-photo-model'
import { PUBLIC_BATCH_TIMEOUT, PUBLIC_LIST_TIMEOUT, searchSignal } from './public-search-work'
import type { AiSearchCriteria } from './ai-match-model'

export type AiPipelineMode = 'gallery' | 'lost' | 'direct'

interface AiSearchChannelPlan {
  query: string
  keywords: string[]
}

export interface AiSearchPlan {
  originalQuery: string
  /** 원문 + 추가 조건을 한 문장으로 다듬은 검색어. 검색 도우미가 검색창에 적는다. */
  refinedQuery?: string
  imageDescriptions: string[]
  channels: {
    combined: AiSearchChannelPlan
    image: AiSearchChannelPlan
    context: AiSearchChannelPlan
  }
  filters: {
    category: string
    region: string
    view: string
    fromDate: string
    toDate: string
  }
  /** 자연어·사진에서 분리한 AND/OR/NOT·API 탐색어. 이전 응답에는 없을 수 있다. */
  criteria?: AiSearchCriteria
  intent?: {
    itemQuery?: string
    refineTargetLocally?: boolean
    descriptionReranker?: boolean
    requiresPublicPhoto?: boolean
    publicClipAvailable?: boolean
    publicLookupRecommended?: boolean
    clues?: { id: string; role: string; visual?: string }[]
  }
  clarificationQuestions: string[]
}

export interface AiContextRankCandidate {
  id: string
  name: string
  subject: string
  notes: string
  category: string
  color: string
  foundDate: string
  foundTime: string
  foundPlace: string
  storagePlace: string
  orgName: string
  address: string
  status: string
  keepType: string
  placeName: string
  placeAddress: string
  placeRoadAddress: string
  placeCategory: string
}

/** Only an existing clue from this search may affect the candidate list. */
export async function refineLocalTarget(query: string, intent: AiSearchPlan['intent'], signal: AbortSignal) {
  const response = await fetch('/api/ai/search/refine-target-local', {
    method: 'POST', credentials: publicRequestCredentials, signal: searchSignal(signal, 35_000),
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query }),
  })
  if (!response.ok) return undefined
  const result = await response.json()
  return result?.status === 'selected'
    ? intent?.clues?.find(clue => clue.role === 'target' && clue.id === result.targetId)?.id : undefined
}

export type AiLocationRelation = 'direct_match' | 'possible_nearby' | 'regional_context' | 'uncertain' | 'not_applicable'

export interface AiContextRankedCandidate {
  id: string
  score: number
  reasons: string[]
  locationRelation: AiLocationRelation
  locationEvidence: string
  uncertainty: string
}

const locationRelations: AiLocationRelation[] = ['direct_match', 'possible_nearby', 'regional_context', 'uncertain', 'not_applicable']

function isRankedContextCandidate(value: unknown): value is AiContextRankedCandidate {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Partial<AiContextRankedCandidate>
  const score = candidate.score
  return typeof candidate.id === 'string'
    && typeof score === 'number' && Number.isInteger(score) && score >= 0 && score <= 100
    && Array.isArray(candidate.reasons) && candidate.reasons.every(reason => typeof reason === 'string')
    && typeof candidate.locationRelation === 'string' && locationRelations.some(relation => relation === candidate.locationRelation)
    && typeof candidate.locationEvidence === 'string'
    && typeof candidate.uncertainty === 'string'
}

function apiErrorMessage(body: unknown, fallback: string): string {
  if (!body || typeof body !== 'object') return fallback
  const error = 'detail' in body ? body.detail : body
  if (!error || typeof error !== 'object' || !('message' in error) || typeof error.message !== 'string') return fallback
  return error.message
}

export async function prepareAiSearch(
  mode: AiPipelineMode,
  query: string,
  images: readonly File[] = [],
  filters: Record<string, string> = {},
  signal?: AbortSignal,
): Promise<AiSearchPlan> {
  if (images.length) throw new Error('참고 사진은 검색 서버로 보내지 않아요.')
  if (mode === 'gallery') {
    const text = query.trim().slice(0, 300)
    const channel = { query: text.slice(0, 100), keywords: [] }
    return {
      originalQuery: text, refinedQuery: text.replace(/\s+/g, ' ').slice(0, 200), imageDescriptions: [],
      channels: { combined: channel, image: channel, context: channel },
      filters: { category: '', region: '', view: '', fromDate: '', toDate: '' },
      clarificationQuestions: [],
    }
  }
  signal?.throwIfAborted()
  let response: Response
  try {
    response = await fetch('/api/ai/search/prepare-local', {
      method: 'POST',
      credentials: publicRequestCredentials,
      signal: searchSignal(signal, PUBLIC_LIST_TIMEOUT),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: query.slice(0, 300), filters }),
    })
  } catch {
    throw new Error('서버에 연결하지 못했어요. 백엔드가 실행 중인지 확인해 주세요.')
  }
  const body: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    throw new Error(apiErrorMessage(body, '검색어를 정리하지 못했어요.'))
  }
  return body as AiSearchPlan
}

/** 종합 관련성(score) + 이미지 유사도 + 맥락 관련성. */
export interface AiImageRankResult {
  id: string
  score: number
  imageSimilarity: number
  contextRelevance: number
  reasons: string[]
}

/** 공개 습득물의 사진·설명을 시각 특징과 대조한 결과. */
export interface AiVisualMatchResult {
  id: string
  imageSimilarity: number
  textSimilarity?: number
  referenceSupport?: 'frame' | 'pattern'
  /** photo=공개 사진 분석, description=사진 없이 설명 분석. */
  basis: 'photo' | 'description'
  reason: string
  searchEvidence?: import('./lostfound-api').SearchEvidence[]
}

export interface AiVisualMatchResponse {
  results: AiVisualMatchResult[]
  source: 'vision-model' | 'multimodal'
  usedFeatures: string[]
  failures?: Record<string, PhotoFailure>
  refineIds?: string[]
}

const retryablePhotoFailures = ['download', 'inference', 'network', 'timeout', 'rate_limit', 'upstream'] as const
const finalPhotoFailures = ['unavailable', 'invalid', 'decode', 'missing', 'forbidden', 'not_found', 'gone', 'mime', 'size', 'resource'] as const
export type PhotoFailure = typeof retryablePhotoFailures[number] | typeof finalPhotoFailures[number]

export function canRetryPhoto(reason: PhotoFailure) {
  return retryablePhotoFailures.some(value => value === reason)
}

const photoFailureLabels: Record<PhotoFailure, string> = {
  forbidden: '접근 제한', not_found: '원본 없음', gone: '게시 종료', missing: '주소 없음',
  invalid: '주소 오류', mime: '사진 형식 아님', size: '용량 초과', decode: '사진 읽기 실패',
  network: '연결 실패', timeout: '시간 초과', rate_limit: '요청 한도', upstream: '제공 서버 오류',
  resource: '분석 자원 부족', unavailable: '사진 제공 불가', download: '다운로드 실패', inference: '분석 실패',
}

export function photoFailureLabel(reason: PhotoFailure) { return photoFailureLabels[reason] ?? '원인 미확인' }

export class PhotoRequestError extends Error {
  readonly reason: PhotoFailure
  constructor(message: string, reason: PhotoFailure) { super(message); this.reason = reason }
}

export function photoHttpFailure(status: number): PhotoFailure {
  if (status === 429) return 'rate_limit'
  if (status === 408 || status === 504) return 'timeout'
  return status >= 500 ? 'upstream' : 'unavailable'
}

export function improvedRegion(original: AiVisualMatchResult, region: AiVisualMatchResult) {
  if (original.id !== region.id || region.basis !== 'photo' || region.imageSimilarity <= original.imageSimilarity) return false
  return (original.searchEvidence ?? []).every(previous => {
    const next = region.searchEvidence?.find(clue => clue.id === previous.id)
    return next && (next.similarity ?? 0) >= (previous.similarity ?? 0) && (next.contrast ?? 0) >= (previous.contrast ?? 0)
  })
}

const browserTextSessions = new WeakSet<AbortSignal>()

export function useBrowserTextPhotos(available: boolean | undefined, session: AbortSignal) {
  return browserTextSessions.has(session)
    || (available === false && browserReferenceEnabled && supportsBrowserPhotoModel())
}

/** Compare only photos from public found-item records. */
export async function matchPublicItemImages(input: {
  query: string
  publicClipAvailable?: boolean
  photoView?: 'original' | 'region'
  imageFeatures: readonly string[]
  candidates: readonly { id: string; imageUrl?: string; text?: string }[]
}, signal?: AbortSignal): Promise<AiVisualMatchResponse> {
  if (!input.candidates.length || input.candidates.length > 12) throw new Error('비교할 공개 후보는 1~12건이어야 해요.')
  const candidates = input.candidates.map(candidate => ({
    id: candidate.id,
    imageUrl: candidate.imageUrl ?? '',
    text: candidate.text ?? '',
  }))
  let response: Response
  const requestSignal = searchSignal(signal, PUBLIC_BATCH_TIMEOUT)
  const session = signal ?? requestSignal
  const compareInBrowser = async () => {
    const { comparePublicPhotosToText } = await import('./browser-public-text-rank')
    return comparePublicPhotosToText(input.query, input.imageFeatures, candidates, session, requestSignal)
  }
  requestSignal.throwIfAborted()
  if (input.photoView !== 'region' && useBrowserTextPhotos(input.publicClipAvailable, session)) return compareInBrowser()
  try {
    response = await fetch('/api/ai/vision/match-public-local', {
      method: 'POST',
      credentials: publicRequestCredentials,
      signal: requestSignal,
      headers: { 'Content-Type': 'application/json', ...searchHeaders() },
      body: JSON.stringify({
        query: input.query,
        imageFeatures: input.imageFeatures,
        candidates,
        reportPhotoFailures: true,
        ...(input.photoView ? { photoView: input.photoView } : {}),
      }),
    })
  } catch (error) {
    if (signal?.aborted) throw error
    throw new PhotoRequestError('공개 사진 비교 서버에 연결하지 못했어요.', requestSignal.aborted ? 'timeout' : 'network')
  }
  const body: unknown = await response.json().catch(() => null)
  if (response.status === 503 && body && typeof body === 'object' && 'code' in body
    && body.code === 'public_clip_unavailable' && input.photoView !== 'region'
    && browserReferenceEnabled && supportsBrowserPhotoModel()) {
    browserTextSessions.add(session)
    return compareInBrowser()
  }
  if (!response.ok) throw new PhotoRequestError(apiErrorMessage(body, 'AI가 공개 사진·설명을 비교하지 못했어요.'),
    photoHttpFailure(response.status))
  if (!body || typeof body !== 'object' || !('results' in body) || !Array.isArray(body.results)) {
    throw new Error('AI 사진·설명 비교 결과를 확인할 수 없어요.')
  }
  const results = body.results.flatMap((item): AiVisualMatchResult[] => {
    if (!item || typeof item !== 'object') return []
    const raw = item as Partial<AiVisualMatchResult>
    if (typeof raw.id !== 'string' || typeof raw.imageSimilarity !== 'number'
      || !Number.isFinite(raw.imageSimilarity) || raw.imageSimilarity < 0 || raw.imageSimilarity > 100) return []
    return [{
      id: raw.id,
      imageSimilarity: Math.round(raw.imageSimilarity),
      basis: raw.basis === 'photo' ? 'photo' : 'description',
      reason: typeof raw.reason === 'string' ? raw.reason.slice(0, 160) : '',
      ...(Array.isArray(raw.searchEvidence) ? { searchEvidence: raw.searchEvidence } : {}),
    }]
  })
  const source = 'source' in body && body.source === 'vision-model' ? 'vision-model' : 'multimodal'
  const usedFeatures = 'usedFeatures' in body && Array.isArray(body.usedFeatures)
    ? body.usedFeatures.filter((item): item is string => typeof item === 'string').slice(0, 8)
    : []
  const allowed = new Set<string>([...retryablePhotoFailures, ...finalPhotoFailures])
  const ids = new Set(candidates.map(candidate => candidate.id))
  const failures = 'failures' in body && body.failures && typeof body.failures === 'object'
    ? Object.fromEntries(Object.entries(body.failures).filter(([id, value]) => ids.has(id) && allowed.has(value)))
    : undefined
  const refineIds = 'refineIds' in body && Array.isArray(body.refineIds)
    ? [...new Set(body.refineIds.filter((id): id is string => typeof id === 'string' && ids.has(id)))].slice(0, 2) : []
  return { results, source, usedFeatures, failures, ...(refineIds.length ? { refineIds } : {}) }
}

export async function rankLostContextCandidates(input: {
  originalQuery: string
  searchQuery: string
  imageDescriptions: readonly string[]
  filters: Record<string, string>
  candidates: readonly AiContextRankCandidate[]
}, signal?: AbortSignal): Promise<AiContextRankedCandidate[]> {
  if (!input.candidates.length || input.candidates.length > 12) throw new Error('현재 페이지 후보를 다시 확인해 주세요.')
  let response: Response
  try {
    response = await fetch('/api/ai/search/rank-context-local', {
      method: 'POST',
      credentials: publicRequestCredentials,
      signal: searchSignal(signal, PUBLIC_LIST_TIMEOUT),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ originalQuery: input.originalQuery, searchQuery: input.searchQuery, candidates: input.candidates }),
    })
  } catch {
    throw new Error('서버에 연결하지 못했어요. 백엔드가 실행 중인지 확인해 주세요.')
  }
  const body: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    throw new Error(apiErrorMessage(body, 'AI가 설명·장소 후보를 비교하지 못했어요.'))
  }
  if (!body || typeof body !== 'object' || !('results' in body) || !Array.isArray(body.results)) {
    throw new Error('AI 설명·장소 분석 결과를 확인할 수 없어요.')
  }
  const results: unknown[] = body.results
  const expected = new Set(input.candidates.map(candidate => candidate.id))
  const ids = results.filter(isRankedContextCandidate).map(candidate => candidate.id)
  if (ids.length !== results.length || ids.length !== expected.size || new Set(ids).size !== ids.length || ids.some(id => !expected.has(id))) {
    throw new Error('AI 설명·장소 분석 결과가 일부 누락되거나 중복됐어요.')
  }
  return results.filter(isRankedContextCandidate)
}
