import { snapshotSearchDraft, validateSearch, type GallerySource, type SearchDraft, type SearchMode } from './model'
import { AI_GALLERY_RANK_LIMIT, GALLERY_CHANNELS, combineGalleryQuery, createGalleryAssistantState, galleryRankSignature, galleryResultItems, sortGalleryByRank, uniqueGalleryItems, type GalleryAssistantState, type GalleryRankMap, type GallerySearchChannel } from './gallery-search-model'
import { findIdenticalGalleryFiles } from './gallery-deduplication'
import { localPhotoId } from '../workspace/data'
import type { AiContextRankedCandidate, AiVisualMatchResult, PhotoFailure } from './ai-search-api'
import type { FoundItem, PublicPeriodCursor, PublicSearchCoverage } from './lostfound-api'

// Keep the submitted input/source separate from later edits.
export interface SearchRecord {
  id: string
  mode: SearchMode
  createdAt: number
  draft: SearchDraft
  gallery: GallerySource | null
  assistant?: GalleryAssistantState
  parentRecordId?: string
  assistantBaseQuery?: string
  galleryResult?: GalleryRankSnapshot
}

/**
 * 같은 조건으로 다시 검색해도 결과가 달라지지 않도록 검색 시점의 공개 응답과
 * AI 점수를 기록 id에 붙여 둔다. 사진 File은 담지 않고 공개 URL만 문자열로 저장한다.
 */
export interface LostResultsSnapshot {
  version: 1
  savedAt: number
  keyword: string
  hintsKey: string
  requestKey?: string
  candidateViewGeneration?: number
  selectedTargetId?: string
  params: string
  raw: FoundItem[]
  photoRaw?: FoundItem[]
  contextRaw?: FoundItem[]
  /** Public records selected by comparing their descriptions with the reference photo. */
  referenceRegistryRows?: FoundItem[]
  fetched: number
  periodRows?: number
  total: number
  apiPage: number
  hasMore?: boolean
  scanLimitReached?: boolean
  coverage?: PublicSearchCoverage
  periodCursor?: PublicPeriodCursor
  partial: boolean
  rank?: { scope: string; results: AiContextRankedCandidate[] }
  visual?: { scope: string; searchKey?: string; results: AiVisualMatchResult[]; source: 'vision-model' | 'multimodal' }
  textPhotoPaused?: boolean
  textPhotoFailures?: [string, { reason: PhotoFailure; attempts: number }][]
  textScores?: [string, number][]
  /** 새로고침에서 신규 여부를 판단할 기준 id 목록. */
  baselineIds: string[]
  newRaw: FoundItem[]
  lastRefreshAt?: number
}

const LOST_RESULTS_KEY = 'geugeo-eodi:lost-results:'

const LOST_RESULTS_STORES = ['localStorage', 'sessionStorage'] as const

export function saveLostResultsSnapshot(key: string, snapshot: LostResultsSnapshot): void {
  if (typeof window === 'undefined') return
  const storageKey = LOST_RESULTS_KEY + key
  const payload = JSON.stringify(snapshot)
  for (const store of LOST_RESULTS_STORES) {
    try {
      window[store].setItem(storageKey, payload)
      return
    } catch { /* Try the other store before discarding part of the public result. */ }
  }
  try {
    window.localStorage.setItem(storageKey, JSON.stringify({
      ...snapshot,
      raw: snapshot.raw.slice(0, 120),
      photoRaw: snapshot.photoRaw?.slice(0, 120),
      contextRaw: snapshot.contextRaw?.slice(0, 120),
      referenceRegistryRows: snapshot.referenceRegistryRows?.slice(0, 120),
      newRaw: snapshot.newRaw.slice(0, 40),
    }))
  } catch { /* Browsers without space in either store keep the query in history. */ }
}

export function readLostResultsSnapshot(key: string): LostResultsSnapshot | null {
  if (typeof window === 'undefined') return null
  let latest: LostResultsSnapshot | null = null
  for (const store of LOST_RESULTS_STORES) {
    try {
      const raw = window[store].getItem(LOST_RESULTS_KEY + key)
      if (!raw) continue
      const value = JSON.parse(raw) as LostResultsSnapshot | null
      if (value?.version === 1 && typeof value.keyword === 'string' && Array.isArray(value.raw)
        && (!latest || value.savedAt > latest.savedAt)) latest = value
    } catch { /* A malformed or unavailable copy does not invalidate the other store. */ }
  }
  return latest
}

export function clearLostResultsSnapshot(key: string): void {
  if (typeof window === 'undefined') return
  const storageKey = LOST_RESULTS_KEY + key
  for (const store of LOST_RESULTS_STORES) {
    try {
      const storage = window[store]
      for (const stored of Object.keys(storage)) {
        if (stored.startsWith(storageKey + ':found:')) storage.removeItem(stored)
      }
      storage.removeItem(storageKey)
    } catch { /* Storage may be unavailable in this browser. */ }
  }
}

export interface GalleryRankSnapshot {
  signature: string
  ranking: GalleryRankMap
  descriptions: string[]
  count: number
  displayed?: Record<GallerySearchChannel, string[]>
  coverage?: {
    failedIds: string[]
    exactIds: string[]
    state: 'complete' | 'partial' | 'stopped'
    modelRevision?: string
    hashChecked?: boolean
  }
}

const GALLERY_RANK_KEY = 'geugeo-eodi:gallery-rank:'

export function readLegacyGalleryRank(id: string): GalleryRankSnapshot | null {
  try {
    const value = JSON.parse(window.localStorage.getItem(GALLERY_RANK_KEY + id) ?? 'null') as GalleryRankSnapshot | null
    return typeof value?.signature === 'string' && value.ranking && typeof value.ranking === 'object' && Array.isArray(value.descriptions)
      ? value : null
  } catch { return null }
}

export function resolveGalleryRank(
  saved: GalleryRankSnapshot | undefined, id: string, query: string, referenceId: string, candidateIds: readonly string[],
): GalleryRankSnapshot | null {
  const signature = galleryRankSignature(query, referenceId, candidateIds)
  const snapshot = saved ?? readLegacyGalleryRank(id)
  if (!snapshot) return null
  const legacy = JSON.stringify([query, referenceId, candidateIds.slice(0, AI_GALLERY_RANK_LIMIT)])
  if (snapshot.signature !== signature && snapshot.signature !== legacy) return null
  const entries = candidateIds.flatMap(id => {
    const score = snapshot.ranking?.[id]
    return score && [score.score, score.imageSimilarity, score.contextRelevance].every(Number.isFinite) ? [[id, score] as const] : []
  })
  const savedExactIds = Array.isArray(snapshot.coverage?.exactIds) ? snapshot.coverage.exactIds : []
  const exactIds = candidateIds.filter(candidateId => savedExactIds.includes(candidateId))
  if (!entries.length && !exactIds.length) return null
  const savedFailedIds = Array.isArray(snapshot.coverage?.failedIds) ? snapshot.coverage.failedIds : []
  const rankedIds = new Set(entries.map(([id]) => id))
  const availableIds = new Set([...rankedIds, ...exactIds])
  const savedOrder = snapshot.displayed
  const displayed = savedOrder && Object.fromEntries(GALLERY_CHANNELS.map(channel => [
    channel, Array.isArray(savedOrder[channel]) ? [...new Set(savedOrder[channel].filter(id => availableIds.has(id)))] : [],
  ])) as GalleryRankSnapshot['displayed']
  const state = snapshot.coverage?.state === 'stopped' ? 'stopped'
    : entries.length < candidateIds.length || snapshot.coverage?.state === 'partial' ? 'partial' : 'complete'
  return {
    signature, ranking: Object.fromEntries(entries), count: entries.length,
    displayed,
    descriptions: Array.isArray(snapshot.descriptions) ? snapshot.descriptions.filter(text => typeof text === 'string') : [],
    ...((snapshot.coverage || state === 'partial') && {
      coverage: {
        state,
        failedIds: candidateIds.filter(candidateId => savedFailedIds.includes(candidateId) && !rankedIds.has(candidateId)),
        exactIds,
        modelRevision: typeof snapshot.coverage?.modelRevision === 'string' ? snapshot.coverage.modelRevision : undefined,
        hashChecked: snapshot.coverage?.hashChecked === true,
      },
    }),
  }
}

export function clearGalleryRankSnapshot(id: string) {
  try { window.localStorage.removeItem(GALLERY_RANK_KEY + id) } catch { /* Storage is optional. */ }
}

export async function galleryHistoryPreview(record: SearchRecord, signal?: AbortSignal): Promise<File | null> {
  const files = record.gallery?.files
  if (record.mode !== 'gallery' || !files?.length) return null
  const reference = record.draft.photo
  const candidates = uniqueGalleryItems(files.map(file => ({ file, id: localPhotoId(file) })))
  const snapshot = resolveGalleryRank(record.galleryResult, record.id, record.draft.query, reference ? localPhotoId(reference) : '', candidates.map(item => item.id))
  const matches = reference ? await findIdenticalGalleryFiles(reference, files, signal).catch(() => []) : []
  signal?.throwIfAborted()
  const exactMatches = new Set(matches.map(localPhotoId))
  const ranking = snapshot?.ranking ?? null
  const results = galleryResultItems(candidates, ranking, exactMatches)
  return sortGalleryByRank(results, ranking, 'combined', exactMatches)[0]?.file ?? null
}

export function createSearchRecord(mode: SearchMode, draft: SearchDraft, gallery: GallerySource | null): SearchRecord {
  return {
    id: crypto.randomUUID(), mode, createdAt: Date.now(),
    draft: snapshotSearchDraft(mode, draft),
    gallery: mode === 'gallery' && gallery ? { name: gallery.name, files: [...gallery.files] } : null,
  }
}

export function recordPath(record: SearchRecord) {
  return (record.mode === 'gallery' ? '/gallery' : '/lost-found') + '/results?record=' + encodeURIComponent(record.id)
}

export function findSearchRecord(records: SearchRecord[], id: string | null, mode: SearchMode) {
  return records.find(record => record.id === id && record.mode === mode)
}

export function removeSearchRecord(records: SearchRecord[], id: string) {
  return records.filter(record => record.id !== id)
}

export function updateSearchAssistant(records: SearchRecord[], id: string, patch: Partial<GalleryAssistantState>): SearchRecord[] {
  return records.map(record => {
    if (record.id !== id) return record
    const resolved = resolveAssistant(records, record, record.mode)
    const state = { ...resolved.assistant, ...patch }
    return {
      ...record,
      assistantBaseQuery: resolved.baseQuery,
      assistant: copyAssistant(state),
    }
  })
}

export function refineGalleryRecord(parent: SearchRecord, assistant: GalleryAssistantState): SearchRecord | null {
  const conditions = assistant.conditions.filter(condition => condition.trim().length > 0)
  const optimized = assistant.optimizedQuery?.trim()
  if (parent.mode !== 'gallery' || !parent.gallery || (!conditions.length && !assistant.appliedConditions?.length && !optimized)) return null
  const baseQuery = parent.assistantBaseQuery ?? parent.draft.query
  const draft = snapshotSearchDraft('gallery', {
    query: optimized || combineGalleryQuery(baseQuery, conditions),
    photo: parent.draft.photo,
    aiPlan: assistant.aiPlan ?? undefined,
  })
  return {
    ...parent,
    draft,
    galleryResult: undefined,
    gallery: { name: parent.gallery.name, files: [...parent.gallery.files] },
    assistantBaseQuery: baseQuery,
    assistant: copyAssistant({ ...assistant, draft: '', conditions, appliedConditions: [...conditions], optimizedQuery: undefined }),
  }
}

export function refineLostRecord(parent: SearchRecord, assistant: GalleryAssistantState): SearchRecord | null {
  const conditions = assistant.conditions.filter(condition => condition.trim().length > 0)
  const optimized = assistant.optimizedQuery?.trim()
  if (parent.mode !== 'lost' || (!conditions.length && !assistant.appliedConditions?.length && !optimized)) return null
  const baseQuery = parent.assistantBaseQuery ?? parent.draft.query
  const draft = { ...parent.draft, query: optimized || combineGalleryQuery(baseQuery, conditions), aiPlan: assistant.aiPlan ?? undefined }
  if (validateSearch('lost', draft, null)) return null
  return {
    ...parent,
    draft: snapshotSearchDraft('lost', draft),
    gallery: null,
    assistantBaseQuery: baseQuery,
    assistant: copyAssistant({ ...assistant, draft: '', conditions, appliedConditions: [...conditions], optimizedQuery: undefined }),
  }
}

function copyAssistant(state: GalleryAssistantState): GalleryAssistantState {
  return {
    ...state,
    conditions: [...state.conditions],
    ...(state.appliedConditions !== undefined ? { appliedConditions: [...state.appliedConditions] } : {}),
    messages: state.messages.map(message => ({ ...message })),
  }
}

export function overwriteGallerySearch(records: SearchRecord[], id: string, draft: SearchDraft): SearchRecord[] {
  const query = draft.query.trim()
  if (!query && !draft.photo) return records
  return records.map(record => record.id === id && record.mode === 'gallery' ? {
    ...record,
    draft: snapshotSearchDraft('gallery', draft),
    galleryResult: undefined,
    assistant: createGalleryAssistantState(),
    assistantBaseQuery: query,
  } : record)
}

export function overwriteLostSearch(records: SearchRecord[], id: string, draft: SearchDraft): SearchRecord[] {
  const problem = validateSearch('lost', draft, null)
  if (problem && !(problem === 'empty' && draft.referenceSearch)) return records
  return records.map(record => record.id === id && record.mode === 'lost' ? {
    ...record,
    draft: snapshotSearchDraft('lost', draft),
    assistant: createGalleryAssistantState(),
    assistantBaseQuery: draft.query.trim(),
  } : record)
}

// An old refined record has its applied conditions in the query, but only
// pending conditions in assistant.conditions. Recover that distinction without
// changing the stored record or guessing at missing ancestry.
export function resolveGalleryAssistant(records: readonly SearchRecord[], record: SearchRecord): { baseQuery: string; assistant: GalleryAssistantState } {
  return resolveAssistant(records, record, 'gallery')
}

export function resolveLostAssistant(records: readonly SearchRecord[], record: SearchRecord): { baseQuery: string; assistant: GalleryAssistantState } {
  return resolveAssistant(records, record, 'lost')
}

function resolveAssistant(records: readonly SearchRecord[], record: SearchRecord, mode: SearchMode): { baseQuery: string; assistant: GalleryAssistantState } {
  const saved = record.assistant
  const conditionsList = (value: unknown) => Array.isArray(value) ? value.filter((condition): condition is string => typeof condition === 'string') : []
  const state: GalleryAssistantState = {
    ...saved,
    draft: typeof saved?.draft === 'string' ? saved.draft : '',
    conditions: conditionsList(saved?.conditions),
    messages: Array.isArray(saved?.messages) ? saved.messages.filter(message => message && typeof message.text === 'string') : [],
    appliedConditions: Array.isArray(saved?.appliedConditions) ? conditionsList(saved.appliedConditions) : undefined,
    optimizedQuery: typeof saved?.optimizedQuery === 'string' ? saved.optimizedQuery : undefined,
  }
  if (state.appliedConditions !== undefined) {
    return { baseQuery: record.assistantBaseQuery ?? record.draft.query, assistant: copyAssistant(state) }
  }

  let baseQuery = record.draft.query
  let current = record
  const visited = new Set<string>()
  let resolved = false
  while (!visited.has(current.id)) {
    visited.add(current.id)
    if (current.assistantBaseQuery !== undefined) { baseQuery = current.assistantBaseQuery; resolved = true; break }
    if (!current.parentRecordId) { baseQuery = current.draft.query; resolved = true; break }
    const parent = records.find(candidate => candidate.id === current.parentRecordId && candidate.mode === mode)
    if (!parent) break
    current = parent
  }

  const query = combineGalleryQuery(record.draft.query, [])
  const normalizedBase = combineGalleryQuery(baseQuery, [])
  const hasPrefix = resolved && (query === normalizedBase || !normalizedBase || query.startsWith(normalizedBase + '\n'))
  if (!hasPrefix) return { baseQuery: record.draft.query, assistant: copyAssistant({ ...state, appliedConditions: [] }) }

  const suffix = query === normalizedBase ? '' : normalizedBase ? query.slice(normalizedBase.length + 1) : query
  const appliedConditions = suffix ? recoverConditionGroups(suffix, state.messages) : []
  const conditions = [...appliedConditions]
  for (const condition of state.conditions) {
    if (!conditions.some(value => value.trim() === condition.trim())) conditions.push(condition)
  }
  return { baseQuery, assistant: copyAssistant({ ...state, conditions, appliedConditions }) }
}

function recoverConditionGroups(suffix: string, messages: GalleryAssistantState['messages']): string[] {
  const candidates = messages.filter(message => message.role === 'user' && message.text.trim())
    .map(message => ({ value: message.text.trim(), match: combineGalleryQuery('', [message.text]) }))
    .sort((first, second) => second.match.length - first.match.length)
  const memo = new Map<string, string[] | null>()
  function split(remaining: string): string[] | null {
    if (!remaining) return []
    if (memo.has(remaining)) return memo.get(remaining)!
    for (const candidate of candidates) {
      if (remaining !== candidate.match && !remaining.startsWith(candidate.match + '\n')) continue
      const rest = split(remaining === candidate.match ? '' : remaining.slice(candidate.match.length + 1))
      if (rest) { const result = [candidate.value, ...rest]; memo.set(remaining, result); return result }
    }
    memo.set(remaining, null)
    return null
  }
  return split(suffix) ?? [suffix]
}
