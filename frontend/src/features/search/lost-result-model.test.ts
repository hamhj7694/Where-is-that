import { describe, expect, it } from 'vitest'
import type { Candidate } from './catalog-model'
import type { FoundItem, SearchEvidence } from './lostfound-api'
import { assessLostMixedPhoto, assessLostTextPhoto, lostRegistryVisualEvidence, referenceDescriptionScores, referenceRegistryMatches, combinedLostScore, filterCandidateRecords, hasConflictingLostTarget, hasLostPhotoEvidence, preferCorroboratedMixedMatches, prioritizeLostShapePhotos, isLostReferenceResultPath, isValidLostResultDate, LOST_RESULT_CHANNELS, lostResultChannelState, lostResultFilterLabel, readLostResultFilters, resolveAiDateFilters, resolveAiRegionFilter, sortByRankTier, validateLostResultDates, type LostResultState } from './lost-result-model'
import { hasLostTextEvidence, lostTextEvidenceTerms } from './ai-match-model'
import { REFERENCE_PHOTO_VIEWS, type ReferencePhotoView } from './model'

it.each([
  ['/lost-found/results', '?record=same', true],
  ['/lost-found/results/image', '?record=same&page=2', true],
  ['/lost-found/item/police/F1', '?back=' + encodeURIComponent('/lost-found/results/context?record=same&page=2'), true],
  ['/lost-found/item/police/F1', '?back=' + encodeURIComponent('/direct-search?record=same'), false],
  ['/lost-found/item/police/F1', '?back=' + encodeURIComponent('https://example.test/lost-found/results?record=same'), false],
  ['/lost-found/results', '?record=other', false],
  ['/history', '?record=same', false],
])('keeps reference photos only for their own result flow · %s %s', (pathname, search, expected) => {
  expect(isLostReferenceResultPath(pathname, search, 'same')).toBe(expected)
})

function candidate(id: string, patch: Partial<Candidate> = {}): Candidate {
  return { id, title: id, image: '/sample.jpg', photoStatus: 'verified_photo', category: '지갑', color: '검정', description: '', foundAt: '2026-11-18', foundPlace: '서울 · 샘플 장소', custodyName: null, officialUrl: null, matchReasons: [], location: { status: 'missing', address: null }, ...patch }
}

it.each([
  ['바바나나', false],
  ['파란색 우산', false],
  ['2026년 11월 24일에 잃어버린 지갑을 찾고 싶어요', false],
  ['하치와레 카드', true],
  ['파란색', true],
])('공개 설명의 검색어 근거를 확인한다 · %s', (query, expected) => {
  const item = { name: '카드', notes: '하치와레 그림', color: '파란색', orgName: '지갑동 지구대' }
  expect(hasLostTextEvidence(item, lostTextEvidenceTerms(query))).toBe(expected)
})

it('붙여 쓴 복합어는 같은 등록 필드 안의 띄어쓰기만 허용한다', () => {
  const terms = lostTextEvidenceTerms('수채화팔레트')
  expect(hasLostTextEvidence({ name: '물품', notes: '수채화 팔레트' }, terms)).toBe(true)
  expect(hasLostTextEvidence({ name: '수채화', notes: '팔레트' }, terms)).toBe(false)
  expect(hasLostTextEvidence({ name: '물품', notes: '수채화용 대형 팔레트' }, terms)).toBe(false)
})

it('fully masked text supplies no clue while a partially visible name still matches', () => {
  expect(hasLostTextEvidence({ name: '보관품', notes: '***' }, ['우산', '홍길동'])).toBe(false)
  expect(hasLostTextEvidence({ name: '보관품', notes: '홍*동' }, ['홍길동'])).toBe(true)
})

it('공개 설명이 없는 사진은 더 강한 비교 근거로 독립 표시한다', () => {
  expect(hasLostPhotoEvidence(40, true)).toBe(true)
  expect(hasLostPhotoEvidence(40, false)).toBe(false)
  expect(hasLostPhotoEvidence(65, false)).toBe(true)
  expect(hasLostPhotoEvidence(0, true)).toBe(false)
})

it('does not promote a generic object match past explicit conflicting photo details', () => {
  const target: SearchEvidence = { id: 'item', role: 'target', state: 'supported', basis: 'title' }
  const color: SearchEvidence = { id: 'color', role: 'color', state: 'contradicted', basis: 'color' }
  expect(assessLostTextPhoto({ imageSimilarity: 40 }, [target, color], true)).toBe('excluded')
  expect(assessLostTextPhoto({ imageSimilarity: 83 }, [target, color], true)).toBe('excluded')
  expect(assessLostTextPhoto({ imageSimilarity: 83, searchEvidence: [
    { ...color, state: 'unknown', basis: 'photo', similarity: 78 },
  ] }, [target, color], true)).toBe('match')
  expect(assessLostTextPhoto({ imageSimilarity: 78 }, [target, { ...color, state: 'unknown' }], true)).toBe('review')
  expect(assessLostTextPhoto({ imageSimilarity: 40 }, [target], true)).toBe('match')
})

it('keeps unknown and corroborated registry objects eligible while identifying a conflicting object', () => {
  const conflict: SearchEvidence = { id: 'target', role: 'target', state: 'contradicted', basis: 'text' }
  const target: SearchEvidence = { ...conflict, id: 'other-target', state: 'supported', basis: 'category' }
  const color: SearchEvidence = { ...target, id: 'color', role: 'color', basis: 'color' }
  expect(hasConflictingLostTarget([conflict, color])).toBe(true)
  expect(hasConflictingLostTarget([conflict, target, color])).toBe(false)
  expect(hasConflictingLostTarget([{ ...conflict, state: 'unknown' }, color])).toBe(false)
})

it('checks up to two category-only shape candidates early without dropping other photos', () => {
  const records = new Map(['x', 'y', 'z'].map(id => [id, {
    searchEvidence: [
      { id: 'target', role: 'target', state: 'supported', basis: 'category' },
      { id: 'detail', role: 'distinguishing', state: 'unknown', basis: 'text' },
    ],
  } as FoundItem]))
  const candidates = ['a', 'b', 'c', 'd', 'x', 'y', 'z'].map(id => ({ id }))
  expect(prioritizeLostShapePhotos(candidates, records).map(({ id }) => id)).toEqual(['a', 'b', 'x', 'y', 'c', 'd', 'z'])
})

it('keeps a photo with independent registration and shape evidence available for review', () => {
  const target: SearchEvidence = { id: 'target', role: 'target', state: 'supported', basis: 'category' }
  const shape: SearchEvidence = { id: 'shape', role: 'distinguishing', state: 'unknown', basis: 'text' }
  const signal: SearchEvidence = { ...shape, basis: 'photo', similarity: 52, contrast: 0.08 }
  const compare = (photo: SearchEvidence, registration = target) =>
    assessLostTextPhoto({ imageSimilarity: 35, searchEvidence: [photo] }, [registration, shape], true)

  expect(compare(signal)).toBe('review')
  expect(compare({ ...signal, contrast: 0.01 })).toBe('excluded')
  expect(compare(signal, { ...target, state: 'unknown' })).toBe('excluded')
  expect(compare(signal, { ...target, state: 'contradicted' })).toBe('excluded')
})

it('reads clear blue shades and folding variants while keeping unspecified details unknown', () => {
  const evidence = lostRegistryVisualEvidence('남색 접이식 우산', {
    clues: [{ id: 'folding', role: 'attribute', visual: 'folding shape' }],
  })
  const exact = evidence(registeredPhotoCase('exact', '남색 3단우산', '블루(파랑)'))
  expect(exact.map(clue => clue.state)).toEqual(['supported', 'supported'])
  expect(assessLostTextPhoto({ imageSimilarity: 54 }, exact, true)).toBe('match')
  const wrong = evidence(registeredPhotoCase('wrong', '장우산(노란 동그라미 무늬)', '옐로우(노랑)'))
  expect(wrong.map(clue => clue.state)).toEqual(['contradicted', 'contradicted'])
  const lightBlue = evidence(registeredPhotoCase('light', '단우산(하늘색)', '블루(파랑)'))
  expect(lightBlue.map(clue => clue.state)).toEqual(['contradicted', 'supported'])
  const unspecificBlue = evidence(registeredPhotoCase('blue', '우산', '블루(파랑)'))
  expect(unspecificBlue.map(clue => clue.state)).toEqual(['unknown', 'unknown'])
  expect(assessLostTextPhoto({ imageSimilarity: 78 }, unspecificBlue, true)).toBe('review')
  expect(lostRegistryVisualEvidence('블루투스 이어폰')(registeredPhotoCase('audio', '이어폰', '검정'))).toEqual([])
})

it('uses the requested item color for photo evidence when its container has another color', () => {
  const read = lostRegistryVisualEvidence('검은 가방 속에 있던 빨간 지갑', { itemQuery: '빨간 지갑' })
  expect(read(registeredPhotoCase('red', '빨간 지갑', '빨강')).map(clue => clue.state)).toEqual(['supported'])
  expect(read(registeredPhotoCase('black', '검은 지갑', '검정')).map(clue => clue.state)).toEqual(['contradicted'])
})

it('keeps explicit mixed-search clues ahead of a higher but conflicting photo score', () => {
  const findEvidence = lostRegistryVisualEvidence('남색 접이식 우산')
  const correct = findEvidence(registeredPhotoCase('folded', '남색 접이식 우산', '남색'))
  const wrong = findEvidence(registeredPhotoCase('open', '빨간 장우산', '빨강'))
  const unknown = findEvidence(registeredPhotoCase('unknown', '우산', ''))
  expect(assessLostMixedPhoto({ imageSimilarity: 37.22, textSimilarity: 58.82 }, correct)).toBe('match')
  expect(assessLostMixedPhoto({ imageSimilarity: 70.65, textSimilarity: 21.21 }, wrong)).toBe('excluded')
  expect(assessLostMixedPhoto({ imageSimilarity: 37.22, textSimilarity: 58.82 }, unknown)).toBeUndefined()
  expect(assessLostMixedPhoto({ imageSimilarity: 37.22 }, correct)).toBeUndefined()
  expect(assessLostMixedPhoto({ imageSimilarity: 22, textSimilarity: 70 }, correct)).toBeUndefined()
})

describe('자연어 지역 필터', () => {
  it('선택한 지역이 있으면 AI 추정 지역보다 우선하고, 지웠으면 다시 넣지 않는다', () => {
    expect(resolveAiRegionFilter(new URLSearchParams(), '서울')).toBe('서울')
    expect(resolveAiRegionFilter(new URLSearchParams({ region: '제주' }), '서울')).toBe('제주')
    expect(resolveAiRegionFilter(new URLSearchParams(), '서울', true)).toBe('')
  })
})

describe('AI 점수 계층 정렬', () => {
  const banana = candidate('banana')
  const kick = candidate('kick')

  it('사진 점수가 있는 후보는 텍스트 점수가 더 높아도 종합에서 먼저 온다', () => {
    const visual = new Map([['banana', 90], ['kick', 20]])
    const rank = new Map([['kick', 95]])
    const text = new Map([['banana', 100], ['kick', 100]])
    expect(sortByRankTier([kick, banana], visual, rank, text).map(item => item.id)).toEqual(['banana', 'kick'])
  })

  it('AI 점수가 없는 후보들 사이에서는 텍스트 점수와 원래 순서를 유지한다', () => {
    const text = new Map([['kick', 39], ['banana', 20]])
    expect(sortByRankTier([banana, kick], new Map(), new Map(), text).map(item => item.id)).toEqual(['kick', 'banana'])
    expect(sortByRankTier([banana, kick], new Map(), new Map(), new Map()).map(item => item.id)).toEqual(['banana', 'kick'])
  })
})

const publicRankCases = Array.from({ length: 10 }, (_, i) => i).flatMap(variant =>
  ['카드', '가방', '지갑', '의류', '휴대폰', '도서', '쇼핑백', '서류', '컴퓨터', '귀금속'].map(category =>
    ({ category, variant })),
)

it.each(publicRankCases)('공개 후보 순위 $category/$variant', ({ category, variant }) => {
  const photoOnly = candidate('photo', { category, description: '' })
  const textOnly = candidate('text', { category, image: null, photoStatus: 'no_photo', description: '등록된 설명' })
  const twoSignals = candidate('both', { category })
  const keywordOnly = candidate('keyword', { category })
  const candidates = [keywordOnly, twoSignals, textOnly, photoOnly]
  const photoScore = 90 - variant
  const contextScore = 90 - (9 - variant)
  const photos = new Map([['photo', photoScore], ['both', variant >= 7 ? photoScore - 1 : 70 + variant]])
  const descriptions = new Map([['text', contextScore], ['both', variant >= 7 ? contextScore - 1 : 62]])
  const fallback = new Map([['keyword', 39]])
  const rank = (scores: ReadonlyMap<string, number>) => sortByRankTier(candidates, scores, new Map(), fallback).map(row => row.id)
  expect(rank(photos).slice(0, 2)).toEqual(['photo', 'both'])
  expect(rank(descriptions).slice(0, 2)).toEqual(['text', 'both'])
  const combined = new Map(candidates.filter(row => photos.has(row.id) || descriptions.has(row.id)).map(row =>
    [row.id, combinedLostScore(photos.get(row.id), descriptions.get(row.id))]))
  const expected = variant >= 7 ? 'both' : variant <= 4 ? 'photo' : 'text'
  expect(rank(combined)[0]).toBe(expected)
  expect(rank(combined)[3]).toBe('keyword')
})

describe('공개 후보 필터의 데이터 경계', () => {
  const front = candidate('front', { photoView: 'front' })
  const side = candidate('side', { photoView: 'side', category: '가방', color: '노랑', foundAt: '2026-11-17', foundPlace: '경기 · 샘플 장소' })
  const unspecified = candidate('unspecified', { photoView: 'unspecified' })
  const missingView = candidate('no-photo', { image: null, photoStatus: 'no_photo', foundAt: null, foundPlace: null })
  const items = Object.freeze([front, side, unspecified, missingView])

  it('기존 source/순서/원참조를 보존하고 조건 없으면 사진 없는 기록도 유지한다', () => {
    const result = filterCandidateRecords(items, new URLSearchParams('record=snapshot&page=2&state=error'))
    expect(result).toEqual(items)
    expect(result).not.toBe(items)
    expect(result[0]).toBe(front)
    expect(result[3]).toBe(missingView)
    expect(items).toHaveLength(4)
  })
  it.each(REFERENCE_PHOTO_VIEWS.map(option => [option.value, option.label]))('방향 %s는 명시된 후보 메타만 적용하고 칩은 %s로 표시한다', (view, label) => {
    const record = candidate('target', { photoView: view as ReferencePhotoView })
    expect(filterCandidateRecords([record], new URLSearchParams({ view }))).toEqual([record])
    expect(lostResultFilterLabel('view', view)).toBe(label)
  })
  it('방향 누락과 미지정을 같은 값으로 취급하고 사진 없는 후보도 임의 제거하지 않는다', () => {
    expect(filterCandidateRecords(items, new URLSearchParams('view=unspecified'))).toEqual([unspecified, missingView])
    expect(filterCandidateRecords(items, new URLSearchParams('view=front'))).toEqual([front])
  })
  it('잘못된 방향 URL은 전체 방향으로 복구하고 명시적으로 다른 방향을 고르지 않는다', () => {
    expect(readLostResultFilters(new URLSearchParams('view=AUTODETECTED')).view).toBe('')
    expect(filterCandidateRecords(items, new URLSearchParams('view=AUTODETECTED'))).toEqual(items)
    expect(filterCandidateRecords(items, new URLSearchParams('view=all'))).toEqual(items)
  })
  it('분류·색상·습득지역·방향을 함께 적용하고 습득지역과 기관을 혼동하지 않는다', () => {
    expect(filterCandidateRecords(items, new URLSearchParams({ category: '가방', color: '노랑', region: '경기', view: 'side' }))).toEqual([side])
    expect(filterCandidateRecords([candidate('institution', { foundPlace: '경기', custodyName: '서울 기관' })], new URLSearchParams({ region: '서울' }))).toEqual([])
    expect(filterCandidateRecords(items, new URLSearchParams({ category: '<script>' }))).toEqual([])
  })
  it('기간은 양 끝 날짜를 포함하며 해당 필드가 없는 기록은 기간 필터에서 제외한다', () => {
    expect(filterCandidateRecords(items, new URLSearchParams('from=2026-11-17&to=2026-11-18'))).toEqual([front, side, unspecified])
    expect(filterCandidateRecords(items, new URLSearchParams('from=2026-11-18&to=2026-11-18'))).toEqual([front, unspecified])
    expect(filterCandidateRecords(items, new URLSearchParams('to=2026-11-17'))).toEqual([side])
  })
  it('불가능한 날짜 URL은 무시하고 역전된 유효 기간은 정상 결과로 표현하지 않는다', () => {
    expect(filterCandidateRecords(items, new URLSearchParams('from=2026-02-30&to=invalid'))).toEqual(items)
    expect(filterCandidateRecords(items, new URLSearchParams('from=2026-11-19&to=2026-11-18'))).toEqual([])
    expect(validateLostResultDates({ from: '2026-11-19', to: '2026-11-18' })).toBe('종료일을 시작일 이후로 선택해 주세요.')
    expect(validateLostResultDates({ from: '2026/11/19', to: '2026/11/18' })).toBe('종료일을 시작일 이후로 선택해 주세요.')
    expect(validateLostResultDates({ from: '2026/11/18', to: '2026/11/19' })).toBeNull()
    expect(validateLostResultDates({ from: 'invalid', to: '' })).toBe('날짜를 올바르게 선택해 주세요.')
    expect(validateLostResultDates({ from: '', to: '' })).toBeNull()
  })
  it.each([['2024-02-29', true], ['2026-02-29', false], ['2026-13-01', false], ['2026-01-00', false], ['2026-1-1', false], ['0000-01-01', false], ['garbage', false]])('날짜 %s의 실제 달력을 검사한다', (value, valid) => {
    expect(isValidLostResultDate(value as string)).toBe(valid)
  })
  it('사용자가 기간을 지웠으면 AI가 읽은 기간을 다시 넣지 않는다', () => {
    const aiDates = { from: '2026-10-20', to: '2026-11-20' }
    expect(resolveAiDateFilters(new URLSearchParams(''), aiDates)).toEqual(aiDates)
    expect(resolveAiDateFilters(new URLSearchParams('from=2026-11-01'), aiDates)).toEqual({ from: '2026-11-01', to: '2026-11-20' })
    expect(resolveAiDateFilters(new URLSearchParams(''), aiDates, true)).toEqual({ from: '', to: '' })
    expect(resolveAiDateFilters(new URLSearchParams('from=2026-11-01'), aiDates, true)).toEqual({ from: '2026-11-01', to: '' })
  })
})

describe('두 검색 원천과 세 결과 채널 상태', () => {
  it('종합/맥락/사진 특징 순서로 결과 채널을 제공한다', () => expect(LOST_RESULT_CHANNELS).toEqual(['combined', 'context', 'image']))
  it.each<[string, LostResultState, LostResultState]>([
    ['success', 'success', 'success'], ['loading', 'loading', 'loading'], ['empty', 'empty', 'empty'],
    ['error', 'error', 'error'], ['timeout', 'error', 'error'], ['api-error', 'error', 'error'],
    ['image-error', 'error', 'success'], ['context-error', 'success', 'error'],
    ['partial-image', 'error', 'success'], ['partial-context', 'success', 'error'],
    ['model-error', 'error', 'success'], ['image-loading', 'loading', 'success'],
    ['context-loading', 'success', 'loading'], ['image-empty', 'empty', 'success'],
    ['context-empty', 'success', 'empty'], ['interpretation-error', 'confirmation', 'confirmation'],
    ['needs-confirmation', 'confirmation', 'confirmation'], ['needs_confirmation', 'confirmation', 'confirmation'],
    ['consent-required', 'confirmation', 'confirmation'], ['stale', 'success', 'success'],
  ])('기존 state=%s의 image/context 동작을 유지한다', (state, image, context) => {
    const params = new URLSearchParams({ state })
    expect(lostResultChannelState(params, 'image')).toBe(image)
    expect(lostResultChannelState(params, 'context')).toBe(context)
  })
  it.each<[string, string, number, number, LostResultState]>([
    ['success', 'success', 3, 4, 'success'], ['success', 'success', 0, 4, 'success'],
    ['success', 'success', 0, 0, 'empty'], ['error', 'success', 7, 4, 'partial'],
    ['success', 'error', 3, 12, 'partial'], ['error', 'success', 7, 0, 'error'],
    ['success', 'error', 0, 7, 'error'], ['error', 'error', 7, 7, 'error'],
    ['loading', 'loading', 3, 3, 'loading'], ['confirmation', 'confirmation', 3, 3, 'confirmation'],
    ['loading', 'success', 3, 0, 'loading'], ['loading', 'success', 3, 4, 'partial'],
    ['confirmation', 'success', 3, 4, 'partial'], ['error', 'loading', 3, 3, 'error'],
    ['empty', 'empty', 3, 3, 'empty'], ['empty', 'error', 3, 3, 'error'],
  ])('image=%s/context=%s 후보 수 %i/%i → %s', (imageState, contextState, image, context, expected) => {
    expect(lostResultChannelState(new URLSearchParams({ imageState, contextState }), 'combined', { image, context })).toBe(expected)
  })
  it('잘못된 override는 기존 state로 복구하고 원천별 정상 재시도는 다른 오류를 감추지 않는다', () => {
    expect(lostResultChannelState(new URLSearchParams('state=image-error&imageState=invalid'), 'image')).toBe('error')
    const retry = new URLSearchParams('state=error&imageState=success')
    expect(lostResultChannelState(retry, 'image', { image: 4, context: 3 })).toBe('success')
    expect(lostResultChannelState(retry, 'context', { image: 4, context: 3 })).toBe('error')
    expect(lostResultChannelState(retry, 'combined', { image: 4, context: 3 })).toBe('partial')
  })
  it('명시 partial도 정상 후보 없이 오류나 0건을 부분 성공으로 위장하지 않는다', () => {
    expect(lostResultChannelState(new URLSearchParams('combinedState=partial&state=error'), 'combined', { image: 5, context: 5 })).toBe('error')
    expect(lostResultChannelState(new URLSearchParams('combinedState=partial'), 'combined', { image: 0, context: 0 })).toBe('empty')
    expect(lostResultChannelState(new URLSearchParams('combinedState=partial'), 'combined', { image: 2, context: 0 })).toBe('partial')
  })
  it.each(['error', 'empty', 'loading', 'confirmation'] as const)('명시 combinedState=%s를 원천 상태와 독립적으로 표시한다', combinedState => {
    expect(lostResultChannelState(new URLSearchParams({ combinedState }), 'combined', { image: 4, context: 4 })).toBe(combinedState)
  })
  it('상태 계산과 필터는 params를 변경하지 않는다', () => {
    const params = new URLSearchParams('record=snapshot&view=side&state=image-error&page=2')
    const before = params.toString()
    lostResultChannelState(params, 'combined', { image: 4, context: 3 })
    filterCandidateRecords([candidate('side', { photoView: 'side' })], params)
    expect(params.toString()).toBe(before)
  })
})

function registeredPhotoCase(id: string, name: string, color = '', category = '기타물품 > 기타'): FoundItem {
  return { source: 'police', atcId: id, fdSn: '1', id: 'police:' + id + ':1', name, color, category,
    subject: '', notes: '', imageUrl: null, foundDate: '', foundTime: '', foundPlace: '', storagePlace: '',
    orgName: '', tel: '', status: '', address: '', mapUrl: null, lat: null, lng: null }
}

it('orders photo-less records by details from the reference itself, including notes, without borrowing a photo', () => {
  const create = (id: string, notes: string, type = '지갑') => ({
    ...registeredPhotoCase(id, type, '', type + ' > 기타'), notes,
  })
  const plain = create('plain', '')
  const full = create('full', '블랙 가죽, 지퍼가 달림')
  const one = create('one', '갈색 레더 / 지퍼 없음')
  const other = create('other', '검정색 가죽 지퍼', '가방')
  const rows = [plain, one, other, full]
  const profile = { category: '지갑', object: 'wallet', details: ['검정', '가죽', '지퍼'] }
  const scores = referenceDescriptionScores(rows, [], profile.category, true, profile)
  expect(referenceRegistryMatches(rows, scores, lostRegistryVisualEvidence('')).map(row => row.id))
    .toEqual([full.id, one.id, plain.id])
  expect(scores.get(one.id)! - scores.get(plain.id)!).toBe(8)
  expect(referenceDescriptionScores(rows, [], '지갑').get(full.id)).toBe(referenceDescriptionScores(rows, [], '지갑').get(plain.id))
})

it('uses stronger photo evidence to match a related description even when the category classifier abstains', () => {
  const anchor = registeredPhotoCase('pic', '접이식 우산', '남색')
  const close = registeredPhotoCase('close', '남색 접이식 우산')
  const differentColor = registeredPhotoCase('other-color', '빨간 우산')
  const differentObject = registeredPhotoCase('unrelated', '남색 가방')
  const rows = [anchor, close, differentColor, differentObject]
  const inferred = referenceDescriptionScores(rows, [{ id: anchor.id, basis: 'photo', imageSimilarity: 92, reason: '' }], '')
  expect(inferred.get(close.id)).toBeGreaterThan(inferred.get(differentColor.id)!)
  const mixed = referenceDescriptionScores(rows, [{ id: anchor.id, basis: 'photo', imageSimilarity: 92, reason: '' }], '', false)
  expect(mixed.get(close.id)).toBe(mixed.get(differentColor.id))
  expect(inferred.has(differentObject.id)).toBe(false)
  expect(referenceDescriptionScores(rows, [{ id: anchor.id, basis: 'photo', imageSimilarity: 60, reason: '' }], '').size).toBe(0)
  expect(referenceDescriptionScores(rows, [
    { id: anchor.id, basis: 'photo', imageSimilarity: 92, reason: '' },
    { id: differentObject.id, basis: 'photo', imageSimilarity: 90, reason: '' },
  ], '').size).toBe(0)
})

it('uses a confident category while keeping the broader unlabeled descriptions out', () => {
  const wallet = registeredPhotoCase('wallet', '남성용 반지갑', '', '지갑 > 남성용 지갑')
  const unknown = registeredPhotoCase('unknown', '물건 1개')
  const inferred = referenceDescriptionScores([wallet, unknown], [], '지갑')
  expect([...inferred.keys()]).toEqual([wallet.id])
})

it('shows a photo-less registered description for a reference, independently of direct photo matches', () => {
  const plain = registeredPhotoCase('plain', '반지갑', '블랙', '지갑 > 기타')
  const description = { ...registeredPhotoCase('notes', '습득물'), notes: '검정 지갑을 보관합니다.' }
  const unrelated = registeredPhotoCase('bag', '가방', '블랙', '가방')
  const pictured = { ...plain, atcId: 'photo', imageUrl: '/wallet.jpg' }
  const rows = [plain, description, unrelated, pictured, { ...pictured, imageUrl: null }]
  const scores = referenceDescriptionScores(rows, [], '지갑')
  const matches = referenceRegistryMatches(rows, scores, lostRegistryVisualEvidence(''))
  expect(matches.map(row => row.atcId).sort()).toEqual(['notes', 'plain'])
  expect(referenceRegistryMatches(rows, new Map(), lostRegistryVisualEvidence(''))).toEqual([])
  expect(referenceRegistryMatches([], new Map(), lostRegistryVisualEvidence(''), matches)).toEqual(matches)
  expect(referenceRegistryMatches([{ ...plain, imageUrl: '/new.jpg' }], new Map(), lostRegistryVisualEvidence(''), [plain])).toEqual([])
})

it('honors explicit color conflicts in mixed reference searches and never assigns a photo score', () => {
  const black = registeredPhotoCase('black', '지갑', '블랙(검정)', '지갑')
  const red = registeredPhotoCase('red', '지갑', '레드(빨강)', '지갑')
  const rows = [red, black]
  const matches = referenceRegistryMatches(rows, referenceDescriptionScores(rows, [], '지갑'), lostRegistryVisualEvidence('검정 지갑'))
  expect(matches).toEqual([black])
  expect(matches[0].visualScore).toBeUndefined()
})

it('uses a shared object only when separate reference neighbors agree and one has additional visual support', () => {
  const a = { ...registeredPhotoCase('a', '빨간 카메라'), imageUrl: '/a.jpg' }
  const b = { ...registeredPhotoCase('b', '은색 카메라'), imageUrl: '/b.jpg' }
  const noPhoto = registeredPhotoCase('c', '검정 카메라')
  const unrelated = registeredPhotoCase('d', '빨간 지갑')
  const neighbors = [
    { id: a.id, basis: 'photo' as const, imageSimilarity: 49, reason: '' },
    { id: b.id, basis: 'photo' as const, imageSimilarity: 46, reason: '', referenceSupport: 'frame' as const },
  ]
  const rows = [a, b, noPhoto, unrelated]
  const inferred = referenceDescriptionScores(rows, neighbors, '')
  expect(inferred.get(noPhoto.id)).toBe(inferred.get(a.id))
  expect(inferred.has(noPhoto.id)).toBe(true)
  expect(inferred.has(unrelated.id)).toBe(false)
  expect(referenceDescriptionScores(rows, neighbors, '', false).size).toBe(0)
  expect(referenceDescriptionScores(rows, neighbors.map(row => ({ ...row, referenceSupport: undefined })), '').size).toBe(0)
  expect(referenceDescriptionScores([a, { ...b, imageUrl: a.imageUrl }], neighbors, '').size).toBe(0)
  expect(referenceDescriptionScores([a, { ...b, name: '다른 지갑' }], neighbors, '').size).toBe(0)
})

describe('글과 사진이 함께 있는 추천 결과', () => {
  const missing = candidate('registration', { image: null, photoStatus: 'no_photo' })
  const photo = candidate('corroborated')
  const items = [missing, candidate('other'), photo]
  function ordered({ tier = 3, text = 100, similarity = 97.2, sameGroup = true } = {}) {
    return preferCorroboratedMixedMatches(items,
      new Map([[missing.id, 100], [photo.id, text]]), new Map([[photo.id, similarity]]),
      new Map([[missing.id, 3], [photo.id, tier]]), item => sameGroup ? 'same' : item.id)
  }
  it('설명 점수와 근거가 같을 때 강한 사진 일치를 앞세우고 다른 후보의 자리는 보존한다', () => {
    expect(ordered()).toEqual([photo, items[1], missing])
    expect(ordered({ text: 98 })).toEqual(items)
    expect(ordered({ sameGroup: false })).toEqual(items)
  })
  it('근거 부족, 모순, 약한 사진, 비교 대기에는 가점을 주지 않는다', () => {
    expect(ordered({ tier: 2 })).toEqual(items)
    expect(ordered({ tier: -1 })).toEqual(items)
    expect(ordered({ similarity: 64 })).toEqual(items)
    expect(ordered({ similarity: 0 })).toEqual(items)
  })
})

it.each([
  ['분홍색', '핑크(분홍)', '오렌지(주황)'],
  ['주황색', '오렌지(주황)', '핑크(분홍)'],
  ['까만', '블랙(검정)', '화이트(흰색)'],
  ['흑색', '검은색', '흰색'],
  ['백색', '흰색', '검정'],
  ['붉은', '레드(빨강)', '블루(파랑)'],
  ['푸른', '블루(파랑)', '레드(빨강)'],
  ['핑크', '분홍색', '주황색'],
])('keeps %s photo-less records and rejects a clearer photo with an explicitly different color', (query, same, other) => {
  const read = lostRegistryVisualEvidence(query + ' 지갑')
  const match = registeredPhotoCase('match', '지갑', same, '지갑')
  const conflict = registeredPhotoCase('other', '지갑', other, '지갑')
  const rows = [conflict, match]
  expect(assessLostMixedPhoto({ imageSimilarity: 98, textSimilarity: 86 }, read(conflict))).toBe('excluded')
  expect(referenceRegistryMatches(rows, referenceDescriptionScores(rows, [], '지갑'), read)).toEqual([match])
  expect(read(match).some(clue => clue.state === 'supported')).toBe(true)
})
it('does not use a single color constraint for multiple colors or an unrelated place', () => {
  for (const query of ['분홍색과 주황색 지갑', '분홍 또는 빨간 지갑', '주황동 가방', '회색동 가방']) {
    expect(lostRegistryVisualEvidence(query)(registeredPhotoCase('a', '지갑', '흰색'))).toEqual([])
  }
})
it('keeps a contradicted object from contributing to a mixed match, preserving ambiguous targets', () => {
  const high = { imageSimilarity: 99, textSimilarity: 90 }
  const wrong: SearchEvidence = { id: 'a', role: 'target', state: 'contradicted', basis: 'category' }
  expect(assessLostMixedPhoto(high, [wrong])).toBe('excluded')
  expect(assessLostMixedPhoto(high, [wrong, { ...wrong, id: 'b', state: 'supported' }])).toBeUndefined()
  expect(assessLostMixedPhoto(high, [])).toBeUndefined()
})

it('requires the title and category to agree before treating an unannotated record as a different object', () => {
  const read = lostRegistryVisualEvidence('검은색 가죽 지갑')
  const bag = registeredPhotoCase('x', '검은색 가죽 가방', '검정', '가방 > 기타가방')
  expect(hasConflictingLostTarget(read(bag))).toBe(true)
  for (const ambiguous of [{ ...bag, category: '' }, { ...bag, name: '가방 속 지갑' },
    { ...bag, notes: '지갑 포함' }, { ...bag, name: '미상' }]) {
    expect(hasConflictingLostTarget(read(ambiguous))).toBe(false)
  }
  expect(hasConflictingLostTarget(lostRegistryVisualEvidence('가방 또는 지갑')(bag))).toBe(false)
  expect(hasConflictingLostTarget(lostRegistryVisualEvidence('카드 지갑')(bag))).toBe(false)
})
