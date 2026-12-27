import type { Candidate } from './catalog-model'
import { reorderDescriptionSlots } from './description-rerank'
import { foundCandidateId, REGIONS, type FoundItem, type SearchEvidence } from './lostfound-api'
import type { AiSearchPlan, AiVisualMatchResult } from './ai-search-api'
import { colorGroups } from './lostfound-keywords'
import visualTerms from './browser-visual-terms.json'
import { matchingReferenceDetails, type ReferenceProfile } from './reference-attributes'
import { REFERENCE_PHOTO_VIEWS, type ReferencePhotoView } from './model'

// 사진 특징 후보를 마지막에 배치해 설명·조건 후보를 먼저 보여준다.
export const LOST_RESULT_CHANNELS = ['combined', 'context', 'image'] as const
export type LostResultChannel = typeof LOST_RESULT_CHANNELS[number]
export type LostResultState = 'success' | 'partial' | 'empty' | 'error' | 'loading' | 'confirmation'
type SourceState = Exclude<LostResultState, 'partial'>
export interface LostResultCounts { image: number; context: number }

/** Keep the tab's reference photos only along the same result and detail flow. */
export function isLostReferenceResultPath(pathname: string, search: string, recordId: string): boolean {
  const params = new URLSearchParams(search)
  const location = pathname.startsWith('/lost-found/item/') ? params.get('back') : pathname + search
  if (!location) return false
  const [path, query] = location.split('?', 2)
  return /^\/lost-found\/results(?:\/(?:combined|image|context))?$/.test(path)
    && new URLSearchParams(query).get('record') === recordId
}

export function combinedLostScore(visual: number | undefined, context: number | undefined): number {
  return Math.max(visual ?? 0, context ?? 0) + Math.min(visual ?? 0, context ?? 0) * 0.1
}

/** A weaker photo resemblance needs independent support from the public record. */
export function hasLostPhotoEvidence(score: number, corroboratedByText: boolean): boolean {
  return Number.isFinite(score) && score >= (corroboratedByText ? 40 : 65)
}

// Mixed inputs use a weighted photo + text score. A perfect registration-only
// score can otherwise beat the same description backed by a strong photo match.
// Keep weaker, pending and conflicting photos in their original positions.
export function preferCorroboratedMixedMatches(
  items: Candidate[], registered: ReadonlyMap<string, number>, visual: ReadonlyMap<string, number>,
  tiers: ReadonlyMap<string, number>, group: (item: Candidate) => string,
) {
  const support = new Map<string, number>()
  for (const item of items) {
    if (tiers.get(item.id) !== 3 || (registered.get(item.id) ?? 0) <= 0) continue
    if (item.photoStatus === 'no_photo') support.set(item.id, 0)
    else if (item.photoStatus === 'verified_photo' && hasLostPhotoEvidence(visual.get(item.id) ?? 0, false)) {
      support.set(item.id, 1)
    }
  }
  return reorderDescriptionSlots(items, support, item => JSON.stringify([registered.get(item.id), group(item)]))
}

const referenceObjectTerms = Object.entries(visualTerms._LABEL_MAP).filter(([name]) => name.length > 1)
const referenceFeatureTerms = Object.entries(visualTerms._VISUAL_FEATURE_MAP).filter(([name]) => name.length > 1)
const genericReferenceGroups = new Set(['', '기타', '기타물품', '미분류'])
const referenceGroup = (category: string) => category.split('>')[0].trim()

function registeredTerms(row: FoundItem) {
  const title = [row.name, row.subject, row.notes, row.category].join(' ').normalize('NFKC').toLowerCase()
  const details = title + ' ' + (row.color ?? '').normalize('NFKC').toLowerCase()
  return {
    group: referenceGroup(row.category ?? ''),
    objects: new Set(referenceObjectTerms.filter(([word]) => title.includes(word)).map(([, term]) => term)),
    features: new Set(referenceFeatureTerms.filter(([word]) => details.includes(word)).map(([, term]) => term)),
  }
}

/** Match registered descriptions using an inferred category or evidence from strongly similar public photos. */
export function referenceDescriptionScores(
  rows: readonly FoundItem[], compared: readonly AiVisualMatchResult[], inferredCategory: string, includeFeatures = true,
  profile?: ReferenceProfile,
): Map<string, number> {
  const byId = new Map(rows.map(row => [foundCandidateId(row), row]))
  const measured = compared.filter(result => result.basis === 'photo' && Number.isFinite(result.imageSimilarity))
    .sort((a, b) => b.imageSimilarity - a.imageSimilarity)
  const related = measured.filter(result => hasLostPhotoEvidence(result.imageSimilarity, false))
  const strongest = related[0]?.imageSimilarity ?? 0
  const neighbors = related.filter(result => result.imageSimilarity >= strongest - 8).slice(0, 3)
    .flatMap(result => {
      const row = byId.get(result.id)
      return row ? [registeredTerms(row)] : []
    })
  const group = referenceGroup(inferredCategory) || (neighbors.every(row => row.group === neighbors[0]?.group) ? neighbors[0]?.group ?? '' : '')
  const inferredObjects = referenceObjectTerms.filter(([name]) => name === inferredCategory).map(([, object]) => object)
  const compatible = neighbors.filter(row => genericReferenceGroups.has(group)
    || row.group === group || genericReferenceGroups.has(row.group))
  let commonObjects = [...(compatible[0]?.objects ?? [])].filter(term => compatible.every(row => row.objects.has(term)))
  // For photo-only input a visual cue and independently photographed records can
  // suggest a shared object type. A color, broad category or lone weak shot cannot.
  if (includeFeatures && !inferredCategory && !related.length) {
    const nearby = measured.filter(result => hasLostPhotoEvidence(result.imageSimilarity, true)
      && result.imageSimilarity >= measured[0].imageSimilarity - 8)
    const records = nearby.map(result => byId.get(result.id))
    if (new Set(records.map(row => row?.imageUrl).filter(Boolean)).size >= 2 && nearby.some(result => result.referenceSupport)) {
      const objects = records.map(row => row ? registeredTerms(row).objects : new Set<string>())
      commonObjects = [...objects[0]].filter(term => objects.every(terms => terms.has(term)))
    }
  }
  const commonFeatures = includeFeatures && strongest >= 80
    ? [...(compatible[0]?.features ?? [])].filter(term => compatible.every(row => row.features.has(term)))
    : []
  const scores = new Map<string, number>()
  if (genericReferenceGroups.has(group) && !commonObjects.length && !profile?.object) return scores
  for (const [id, row] of byId) {
    const terms = registeredTerms(row)
    const typeMatch = commonObjects.some(term => terms.objects.has(term))
      || (Boolean(profile?.object && terms.objects.has(profile.object)) && (genericReferenceGroups.has(terms.group) || terms.group === group))
      || (genericReferenceGroups.has(terms.group) && inferredObjects.some(term => terms.objects.has(term)))
    const groupMatch = !genericReferenceGroups.has(group) && terms.group === group
    if (!typeMatch && !groupMatch) continue
    const featureCount = commonFeatures.filter(term => terms.features.has(term)).length
    const direct = matchingReferenceDetails(row, profile?.details)
    scores.set(id, (typeMatch ? 54 : 40) + Math.min(featureCount, 3) * 6 + Math.min(direct.length, 4) * 8)
  }
  return scores
}

/** Rank records without a public photo only when the reference supplies a matching clue. */
export function referenceRegistryMatches(rows: readonly FoundItem[], scores: ReadonlyMap<string, number>,
  readEvidence: (row: FoundItem) => readonly SearchEvidence[], restored: readonly FoundItem[] = []): FoundItem[] {
  const byId = new Map<string, FoundItem>()
  const withPhoto = new Set<string>()
  const savedOrder = new Map(restored.map((row, index) => [foundCandidateId(row), index]))
  for (const row of [...rows, ...restored]) {
    const id = foundCandidateId(row)
    if (row.imageUrl) withPhoto.add(id)
    if (!byId.has(id)) byId.set(id, row)
  }
  const matches = []
  for (const [id, row] of byId) {
    if (withPhoto.has(id) || (!scores.has(id) && !savedOrder.has(id))) continue
    const evidence = readEvidence(row)
    if (evidence.some(clue => clue.state === 'contradicted')) continue
    matches.push({ row, score: scores.get(id) ?? 0, supported: evidence.filter(clue => clue.state === 'supported').length,
      saved: savedOrder.get(id) ?? Number.MAX_SAFE_INTEGER })
  }
  return matches.sort((a, b) => b.supported - a.supported || b.score - a.score || a.saved - b.saved)
    .map(match => match.row)
}

const visualDetailRoles = new Set(['distinguishing', 'color', 'attribute', 'state', 'scene'])
const evaluatedClues = new Set(['target', ...visualDetailRoles, 'uncertain'])
const colorNames = new Set(['black', 'white', 'red', 'blue', 'yellow', 'green', 'brown', 'gray', 'silver',
  'fuchsia', 'beige', 'peach', 'orange', 'pink', 'purple', 'teal'])
const registryColorTerms = Object.entries(visualTerms._VISUAL_FEATURE_MAP).filter(([, color]) => colorNames.has(color))

// Resolve the same Korean aliases as keyword fallback, but only for complete words.
// Substring expansion would mistake 주황색 for 황색.
const colorAliases = new Map<string, string>()
for (const group of colorGroups) {
  const color = registryColorTerms.find(([name]) => group.some(word => word === name))?.[1]
  if (color) for (const term of group) colorAliases.set(term, color)
}

function publicColors(value: string, registryLabel = false): string[] {
  const text = value.normalize('NFKC').toLowerCase()
  const words = text.match(/[가-힣]+/g) ?? []
  const colorWords = new Set(words.flatMap(word => [word, word.replace(/(?:색)?(?:인|의|으로|이|은|이랑|과|와)?$/, '')]))
  const matches = new Set(registryColorTerms.filter(([term]) => registryLabel ? text.includes(term) : colorWords.has(term))
    .map(([, color]) => color))
  for (const word of colorWords) {
    const alias = colorAliases.get(word)
    if (alias) matches.add(alias)
  }
  return [...matches]
}

function blueShade(value: string): 'navy' | 'light blue' | undefined {
  const navy = /남색|네이비|navy/i.test(value)
  const light = /하늘색|스카이\s*블루|light blue|sky blue/i.test(value)
  if (navy === light) return undefined
  return navy ? 'navy' : 'light blue'
}

// Only concrete, distinct top-level registry categories. A compound query or
// a reference to the requested item anywhere in the record remains ambiguous.
const concreteGroups = ['가방', '지갑', '카드', '휴대폰']

function singleRegistryGroup(query: string) {
  const groups = concreteGroups.filter(group => query.includes(group))
  if (groups.length !== 1) return undefined
  const words = query.match(/[가-힣]+/g) ?? []
  return words.some(word => word.replace(/(?:을|를|이|가|은|는)$/, '') === groups[0]) ? groups[0] : undefined
}

/** Read clear color and folding labels from a public record, including saved results without structured clues. */
export function lostRegistryVisualEvidence(query: string, intent?: AiSearchPlan['intent']) {
  query = intent?.itemQuery || query
  const requested = publicColors(query)
  const targetGroup = singleRegistryGroup(query)
  const shade = requested.every(value => value === 'blue') ? blueShade(query) : undefined
  const color = requested.length === 1 ? requested[0] : requested.length === 0 && shade ? 'blue' : undefined
  const foldingUmbrella = /우산|umbrella/i.test(query) && /접이식|접히는|접는|[2-5이삼사오]\s*단\s*우산|foldable|folding/i.test(query)
  const foldingClue = intent?.clues?.find(clue => clue.role === 'attribute' && clue.visual === 'folding shape')
  return (row: FoundItem): SearchEvidence[] => {
    const evidence = [...(row.searchEvidence ?? [])]
    const title = row.name.normalize('NFKC')
    if (targetGroup && !evidence.some(clue => clue.role === 'target' && clue.state === 'supported')) {
      const group = referenceGroup(row.category ?? '')
      if (group !== targetGroup && concreteGroups.includes(group) && title.includes(group)
        && ![title, row.category, row.subject, row.notes].some(value => value?.includes(targetGroup))) {
        evidence.push({ id: 'registry:group', role: 'target', state: 'contradicted', basis: 'category' })
      }
    }
    if (color) {
      const registered = publicColors(row.color ?? '', true)
      const registeredShade = blueShade(title) ?? blueShade(row.color ?? '')
      const candidateColors = registered.length ? registered : publicColors(title)
      const existingColor = evidence.filter(clue => clue.role === 'color')
      // Do not merge evidence for several separate color constraints.
      if (existingColor.length <= 1) {
        const base = existingColor[0]
        const state = shade && registeredShade ? (shade !== registeredShade ? 'contradicted'
          : registered.length && !registered.includes(color) ? 'unknown' : 'supported')
          : candidateColors.length > 0 && !candidateColors.includes(color) ? 'contradicted'
          : shade && candidateColors.includes(color) ? 'unknown'
          : candidateColors.includes(color) ? 'supported' : base?.state ?? 'unknown'
        const clue: SearchEvidence = { id: base?.id ?? 'registry:color', role: 'color', state, basis: base?.basis ?? 'color' }
        if (base) evidence[evidence.indexOf(base)] = clue
        else evidence.push(clue)
      }
    }
    if (foldingUmbrella) {
      const folding = /우산|umbrella/i.test(title)
        && /접이식|접히는|접는|[2-5이삼사오]\s*단\s*우산|(?:^|[^가-힣])단우산|foldable|folding/i.test(title)
      const fullLength = /장우산|긴\s*우산/i.test(title)
      const existing = foldingClue && evidence.find(clue => clue.id === foldingClue.id && clue.role === 'attribute')
      const state = folding && fullLength ? 'unknown' : folding ? 'supported' : fullLength ? 'contradicted' : existing?.state ?? 'unknown'
      const clue: SearchEvidence = { id: foldingClue?.id ?? 'registry:umbrella-form', role: 'attribute', state, basis: 'title' }
      if (existing) evidence[evidence.indexOf(existing)] = clue
      else evidence.push(clue)
    }
    return evidence
  }
}

/** Preserve ambiguous registration and let photo evidence enter independently. */
export function hasConflictingLostTarget(evidence: readonly SearchEvidence[] | null | undefined): boolean {
  const targets = evidence?.filter(clue => clue.role === 'target') ?? []
  return targets.some(clue => clue.state === 'contradicted') && !targets.some(clue => clue.state === 'supported')
}

export function prioritizeLostShapePhotos<T extends { id: string }>(
  candidates: readonly T[],
  records: ReadonlyMap<string, FoundItem>,
): readonly T[] {
  // A couple of category matches cover photos whose registry titles use a different word.
  const extra = candidates.filter(candidate => {
    const evidence = records.get(candidate.id)?.searchEvidence ?? []
    return evidence.some(clue => clue.role === 'target' && clue.state === 'supported' && clue.basis === 'category')
      && evidence.some(clue => clue.role === 'distinguishing' && clue.state === 'unknown')
      && !evidence.some(clue => clue.state === 'contradicted')
  }).slice(0, 2)
  if (!extra.length) return candidates
  const extraIds = new Set(extra.map(item => item.id))
  const remaining = candidates.filter(item => !extraIds.has(item.id))
  return [...remaining.slice(0, 2), ...extra, ...remaining.slice(2)]
}

/** Require corroboration from registration and photo evidence for the requested shape. */
export function hasCorroboratedPhotoShape(
  result: Pick<AiVisualMatchResult, 'searchEvidence'>,
  registered: readonly SearchEvidence[],
) {
  const relevant = registered.filter(clue => clue.role === 'target' || visualDetailRoles.has(clue.role))
  if (!relevant.some(clue => clue.role === 'target' && clue.state === 'supported')
    || relevant.some(clue => clue.state === 'contradicted')) return false
  const supportsShape = (clue: SearchEvidence) => clue.role === 'distinguishing' && result.searchEvidence?.some(photo =>
    photo.id === clue.id && photo.role === clue.role && photo.state !== 'contradicted'
    && (photo.similarity ?? 0) >= 40 && (photo.contrast ?? 0) >= 0.04)
  return relevant.some(supportsShape) && relevant.every(clue => clue.state === 'supported' || supportsShape(clue))
}

export function assessLostTextPhoto(
  result: Pick<AiVisualMatchResult, 'imageSimilarity' | 'searchEvidence'>,
  registered: readonly SearchEvidence[],
  hasTextMatch: boolean,
) {
  const evidence = registered.filter(clue => clue.role === 'target' || visualDetailRoles.has(clue.role))
  const details = evidence.filter(clue => clue.role !== 'target')
  const strongPhoto = hasLostPhotoEvidence(result.imageSimilarity, false)
  const photoSupports = (clue: SearchEvidence) => result.searchEvidence?.some(photo =>
    photo.id === clue.id && photo.role === clue.role && photo.state !== 'contradicted'
    && (photo.state === 'supported' || (photo.similarity ?? 0) >= 65))
  if (evidence.some(clue => clue.state === 'contradicted' && !(strongPhoto && photoSupports(clue)))) return 'excluded'
  if (!details.length) return hasLostPhotoEvidence(result.imageSimilarity, hasTextMatch) ? 'match' : 'excluded'

  const supported = (clue: SearchEvidence) => clue.state === 'supported' || photoSupports(clue)
  const objectSupport = hasTextMatch || evidence.some(clue => clue.role === 'target' && supported(clue))
  if (evidence.every(supported) && hasLostPhotoEvidence(result.imageSimilarity, objectSupport)) return 'match'
  // A strong photo with incomplete detail can still be reviewed without displacing supported matches.
  return strongPhoto || hasCorroboratedPhotoShape(result, registered) ? 'review' : 'excluded'
}

/** In a mixed search, a clear written correction can outweigh a broad photo resemblance. */
export function assessLostMixedPhoto(
  result: Pick<AiVisualMatchResult, 'imageSimilarity' | 'textSimilarity'>,
  evidence: readonly SearchEvidence[],
) {
  if (hasConflictingLostTarget(evidence)) return 'excluded'
  const details = evidence.filter(clue => visualDetailRoles.has(clue.role))
  if (!details.length) return undefined
  if (details.some(clue => clue.state === 'contradicted')) return 'excluded'
  const targets = evidence.filter(clue => clue.role === 'target')
  const supportsInput = [...targets, ...details].every(clue => clue.state === 'supported')
  // Keep the usual photo threshold for incomplete registration, absent text scores, and photo-only searches.
  return supportsInput && result.imageSimilarity >= 24 && (result.textSimilarity ?? 0) >= 40 ? 'match' : undefined
}

/** Compare independent evidence before comparing scores calibrated for a single channel. */
export function lostIntentTier(text: readonly SearchEvidence[], photo: readonly SearchEvidence[]): number {
  const clues = text.filter(clue => evaluatedClues.has(clue.role))
  if (!clues.length) return 0
  if (clues.some(clue => clue.state === 'contradicted')) return -1
  const confirmed = clues.filter(clue => clue.state === 'supported')
  if (confirmed.length === clues.length) return 3
  const visualSupport = new Map(photo.filter(clue => (clue.similarity ?? 0) >= 65).map(clue => [clue.id, clue]))
  const hasTarget = clues.some(clue => clue.role === 'target')
  const target = clues.some(clue => clue.role === 'target' && (clue.state === 'supported' || visualSupport.has(clue.id)))
  const distinguishing = clues.some(clue => clue.role !== 'target' && (clue.state === 'supported' || visualSupport.has(clue.id)))
  if ((!hasTarget || target) && distinguishing) return 2
  return target || (!hasTarget && confirmed.length) ? 1 : 0
}

export function compareLostIntent<T extends { id: string }>(items: readonly T[], tiers: ReadonlyMap<string, number>): T[] {
  return [...items].sort((a, b) => (tiers.get(b.id) ?? 0) - (tiers.get(a.id) ?? 0))
}

/**
 * AI 점수는 축마다 눈금이 다르므로 같은 맵에 섞지 않는다. primary 축에 값이 있는
 * 후보가 먼저 오고, 그다음 secondary, 마지막에 텍스트 점수를 본다. 텍스트 점수는
 * 호출자가 AI 점수보다 낮게 잘라 넣어 부분 문자열 히트가 AI 판단을 이기지 않게 한다.
 */
export function sortByRankTier<T extends Candidate>(
  items: readonly T[],
  primary: ReadonlyMap<string, number>,
  secondary: ReadonlyMap<string, number>,
  fallback?: ReadonlyMap<string, number>,
  tieBreak?: (left: T, right: T) => number,
): T[] {
  const positions = new Map(items.map((item, index) => [item.id, index]))
  const tier = (id: string) => primary.has(id) ? 0 : secondary.has(id) ? 1 : 2
  const score = (id: string) => primary.get(id) ?? secondary.get(id) ?? fallback?.get(id) ?? 0
  return [...items].sort((left, right) =>
    tier(left.id) - tier(right.id)
    || score(right.id) - score(left.id)
    || (tieBreak?.(left, right) ?? 0)
    || (positions.get(left.id) ?? 0) - (positions.get(right.id) ?? 0),
  )
}

export const LOST_RESULT_FILTER_NAMES = {
  category: '물품 분류', color: '색상', region: '분실 예상 지역',
  from: '시작일', to: '종료일', view: '사물 방향',
} as const
export type LostResultFilterKey = keyof typeof LOST_RESULT_FILTER_NAMES
export type LostResultFilterValues = Record<LostResultFilterKey, string>

function isPhotoView(value: string): value is ReferencePhotoView {
  return REFERENCE_PHOTO_VIEWS.some(option => option.value === value)
}

export function isValidLostResultDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return false
  const date = new Date(value + 'T00:00:00Z')
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}

/** Unknown direction/date query values never become an accidental restrictive filter. */
export function readLostResultFilters(params: URLSearchParams): LostResultFilterValues {
  const view = params.get('view') ?? ''
  const from = params.get('from') ?? ''
  const to = params.get('to') ?? ''
  return {
    category: (params.get('category') ?? '').trim(),
    color: (params.get('color') ?? '').trim(),
    region: (params.get('region') ?? '').trim(),
    from: isValidLostResultDate(from) ? from : '',
    to: isValidLostResultDate(to) ? to : '',
    view: isPhotoView(view) ? view : '',
  }
}

export function validateLostResultDates(values: Pick<LostResultFilterValues, 'from' | 'to'>): string | null {
  const from = values.from.replaceAll('/', '-')
  const to = values.to.replaceAll('/', '-')
  if ((values.from && !isValidLostResultDate(from)) || (values.to && !isValidLostResultDate(to))) return '날짜를 올바르게 선택해 주세요.'
  return from && to && from > to ? '종료일을 시작일 이후로 선택해 주세요.' : null
}

/**
 * 직접 찾기에서 자연어로 읽은 기간과 사용자가 고른 기간을 합친다.
 * 사용자가 필터를 지워 날짜 키가 사라졌다고 바로 AI 기간을 다시 넣지 않도록
 * '지웠음(aiPeriodOff)' 신호를 함께 받는다.
 */
export function resolveAiDateFilters(
  params: URLSearchParams,
  aiDates: { from: string; to: string },
  aiPeriodOff = false,
): { from: string; to: string } {
  const values = readLostResultFilters(params)
  if (aiPeriodOff) return { from: values.from, to: values.to }
  return { from: values.from || aiDates.from, to: values.to || aiDates.to }
}

/** 자연어에서 읽은 지역과 사용자가 고른 지역을 합친다(기간과 같은 '지웠음' 신호 사용). */
export function resolveAiRegionFilter(
  params: URLSearchParams,
  aiRegion: string,
  aiRegionOff = false,
): string {
  const selected = readLostResultFilters(params).region
  if (aiRegionOff) return selected
  return selected || aiRegion
}

export function lostResultFilterLabel(key: LostResultFilterKey, value: string): string {
  return key === 'view' ? REFERENCE_PHOTO_VIEWS.find(option => option.value === value)?.label ?? '전체 방향' : value
}

export function readFoundRegionLookup(params: URLSearchParams) {
  return REGIONS.find(region => region === params.get('foundRegion')) ?? ''
}

/** Candidate directions are explicit sample/source metadata, not query-photo labels. */
export function filterCandidateRecords<T extends Candidate>(items: readonly T[], params: URLSearchParams, foundRegionOnly = false): T[] {
  const filters = readLostResultFilters(params)
  if (validateLostResultDates(filters)) return []
  const region = filters.region || (foundRegionOnly ? readFoundRegionLookup(params) : '')
  return items.filter(item => {
    // API 분류는 '지갑 > 여성용 지갑' 형태라 대분류만 고르면 하위 분류까지 포함한다.
    const categoryMatches = !filters.category || item.category === filters.category
      || (!filters.category.includes(' > ') && item.category.startsWith(filters.category + ' >'))
    const view = item.photoView && isPhotoView(item.photoView) ? item.photoView : 'unspecified'
    const hasDate = !!item.foundAt && isValidLostResultDate(item.foundAt)
    return (categoryMatches)
      && (!filters.color || item.color === filters.color)
      && (!region || (foundRegionOnly
        ? item.foundRegion ? item.foundRegion === region : !!item.foundPlace?.trim().startsWith(region)
        : item.region === region || !!item.foundPlace?.startsWith(region)))
      && (!filters.from || hasDate && item.foundAt! >= filters.from)
      && (!filters.to || hasDate && item.foundAt! <= filters.to)
      && (!filters.view || view === filters.view)
  })
}

function parseSourceState(value: string | null): SourceState | undefined {
  if (value === 'needs_confirmation' || value === 'needs-confirmation') return 'confirmation'
  return value && ['success', 'empty', 'error', 'loading', 'confirmation'].includes(value) ? value as SourceState : undefined
}

function sourceState(params: URLSearchParams, channel: 'image' | 'context', count?: number): SourceState {
  const explicit = parseSourceState(params.get(channel + 'State'))
  const state = params.get('state') ?? 'success'
  let result: SourceState
  if (explicit) result = explicit
  else if (state === 'loading' || state === channel + '-loading') result = 'loading'
  else if (state === 'empty' || state === channel + '-empty') result = 'empty'
  else if (['error', 'timeout', 'api-error'].includes(state) || state === channel + '-error' || state === 'partial-' + channel || state === 'model-error' && channel === 'image') result = 'error'
  else if (['interpretation-error', 'needs-confirmation', 'needs_confirmation', 'consent-required'].includes(state)) result = 'confirmation'
  else result = 'success'
  return result === 'success' && count !== undefined && (!Number.isFinite(count) || count <= 0) ? 'empty' : result
}

/** Counts refer to the filtered sources; incomplete zero results are never normal empty. */
export function lostResultChannelState(params: URLSearchParams, channel: LostResultChannel, counts?: LostResultCounts): LostResultState {
  if (channel !== 'combined') return sourceState(params, channel, counts?.[channel])
  const state = params.get('state') ?? ''
  const explicit = params.get('combinedState')
  const override = parseSourceState(explicit)
  if (override && override !== 'success') return override
  if (state === 'combined-error') return 'error'
  if (state === 'combined-empty') return 'empty'
  if (state === 'combined-loading') return 'loading'
  const image = sourceState(params, 'image', counts?.image)
  const context = sourceState(params, 'context', counts?.context)
  const states = [image, context]
  const available = states.includes('success')
  const incomplete = states.some(value => value !== 'success' && value !== 'empty')
  if (available) return incomplete || explicit === 'partial' ? 'partial' : 'success'
  if (states.includes('error')) return 'error'
  if (states.includes('confirmation')) return 'confirmation'
  if (states.includes('loading')) return 'loading'
  return 'empty'
}
