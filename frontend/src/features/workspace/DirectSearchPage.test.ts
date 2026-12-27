import { afterEach, describe, expect, it, vi } from 'vitest'
import { browseSearchKey, canResumeBrowseJob, mergeDirectBrowseItems, priorScoresForSearch } from './DirectSearchPage'
import type { FoundItem, LostBrowseFilters, LostSearchHints } from '../search/lostfound-api'
import * as api from '../search/lostfound-api'
import { compareDirectCandidates, directDisplayOrder, mergeDirectCandidates, resumeDirectBrowseJob, watchDirectBrowseJob } from '../search/direct-browse-job'

type StoredJob = Parameters<typeof priorScoresForSearch>[0]
type LiveState = Parameters<typeof priorScoresForSearch>[1]

it('점수가 갱신된 동일 ID만 교체하고, 제목과 사진이 같은 다른 출처는 보존한다', () => {
  const first = { id: 'police:A:1', name: '지갑', imageUrl: 'https://example.invalid/a.jpg', rankingScore: 50 } as FoundItem
  const other = { ...first, id: 'portal:B:1', rankingScore: 70 }
  const ranked = mergeDirectCandidates([first], [other, { ...first, rankingScore: 60 }]).sort(compareDirectCandidates)
  expect(ranked.map(({ id, rankingScore }) => [id, rankingScore])).toEqual([[other.id, 70], [first.id, 60]])
  expect(directDisplayOrder([first.id], ranked)).toEqual([first.id, other.id])
})

it('부분 순위에도 서버와 같은 일치 등급, 점수, 최신 날짜 순서를 적용한다', () => {
  const ranked = [
    { id: 'older', matchTier: 1, rankingScore: 90, foundDate: '2026-11-01' },
    { id: 'newer', matchTier: 1, rankingScore: 90, foundDate: '2026-11-02' },
    { id: 'exact', matchTier: 0, rankingScore: 30, foundDate: '2026-11-01' },
  ] as FoundItem[]
  expect(ranked.sort(compareDirectCandidates).map(item => item.id)).toEqual(['exact', 'newer', 'older'])
})

function liveWith(raw: Array<{ id: string; visualScore?: number }>, visualScores: Record<string, number> = {}): LiveState {
  return { raw, visualScores } as unknown as LiveState
}

it('추가 검색에서 기존 후보를 모두 보존하며 새 순위의 중복을 제거한다', () => {
  const item = (id: string, visualScore?: number) => ({ id, name: id, visualScore }) as FoundItem
  const earlier = [item('old-a', 80), item('old-b', 65)]
  const ranked = [item('new', 90), item('old-a', 85)]
  expect(mergeDirectBrowseItems(earlier, ranked).map(({ id, visualScore }) => [id, visualScore]))
    .toEqual([['new', 90], ['old-a', 85], ['old-b', 65]])
})

describe('직접 찾기 사진 점수 이어받기', () => {
  const oldJob = { jobId: 'old', keyword: '류영진', reloadToken: 0, skipVisual: 0, priorVisualScores: { 'police:old': 90 } } as StoredJob

  it('검색어를 바꾸면 이전 검색의 사진 점수를 넘기지 않는다', () => {
    const live = liveWith([{ id: 'police:card', visualScore: 90 }], { 'police:card': 90 })
    expect(priorScoresForSearch(oldJob, live, false)).toEqual({})
  })

  it('같은 검색을 이어볼 때만 저장된 점수와 화면 점수를 합친다', () => {
    const live = liveWith([{ id: 'police:card', visualScore: 85 }], { 'police:another': 70 })
    expect(priorScoresForSearch(oldJob, live, true)).toEqual({
      'police:old': 90,
      'police:another': 70,
      'police:card': 85,
    })
  })

  it('저장된 작업이 없어도 이어보기에서는 현재 화면 점수를 유지한다', () => {
    expect(priorScoresForSearch(null, liveWith([{ id: 'police:card', visualScore: 80 }]), true)).toEqual({ 'police:card': 80 })
  })
})

describe('AI 조건 반영을 위한 작업 재사용', () => {
  const filters: LostBrowseFilters = { category: '', color: '', region: '', from: '', to: '' }
  const rawHints: LostSearchHints = { apiKeywords: [], include: [], any: [], exclude: [], prefer: [], imageFeatures: [] }
  const walletHints: LostSearchHints = {
    apiKeywords: ['지갑'], include: ['지갑'], any: ['검은색'], exclude: [], prefer: ['지하철'], imageFeatures: [],
  }
  const rawKey = browseSearchKey(rawHints, filters)
  const walletKey = browseSearchKey(walletHints, filters)

  it('AI가 조건을 찾기 전후의 조회 키는 다르다', () => {
    expect(walletKey).not.toBe(rawKey)
  })

  it('검색어가 같아도 조건이 바뀌면 이전 작업을 재사용하지 않는다', () => {
    const stored = { jobId: 'raw', keyword: '지갑', reloadToken: 0, skipVisual: 0, searchKey: rawKey } as StoredJob
    expect(canResumeBrowseJob(stored, rawKey, '지갑', 'ai', 0, 0)).toBe(true)
    expect(canResumeBrowseJob(stored, walletKey, '지갑', 'ai', 0, 0)).toBe(false)
  })

  it('필터만 바뀌어도 새로 조회한다', () => {
    const datedKey = browseSearchKey(walletHints, { ...filters, from: '2026-11-22' })
    expect(canResumeBrowseJob(
      { jobId: 'old', keyword: '지갑', reloadToken: 0, skipVisual: 0, searchKey: walletKey } as StoredJob,
      datedKey, '지갑', 'ai', 0, 0,
    )).toBe(false)
  })

  it('조건을 모르던 이전 저장 작업은 재사용하지 않는다', () => {
    const stored = { jobId: 'old', keyword: '지갑', reloadToken: 0, skipVisual: 0 } as StoredJob
    expect(canResumeBrowseJob(stored, rawKey, '지갑', 'ai', 0, 0)).toBe(false)
  })
})

describe('저장된 직접 찾기 작업 복원', () => {
  afterEach(() => vi.restoreAllMocks())

  it('서버에서 사라진 작업은 한 번의 조회 후 새 작업을 시작할 수 있게 반환한다', async () => {
    const lookup = vi.spyOn(api, 'getBrowseJob')
      .mockRejectedValue(new api.LostFoundApiError('browse_job_not_found', '검색 작업을 찾지 못했어요.', 404))
    await expect(resumeDirectBrowseJob('expired', new AbortController().signal, vi.fn(), 3)).resolves.toBeUndefined()
    expect(lookup).toHaveBeenCalledExactlyOnceWith('expired', expect.any(AbortSignal), 3)
  })

  it('다른 서버 오류는 새 작업을 시작하지 않도록 호출부에 전달한다', async () => {
    const error = new api.LostFoundApiError('storage_unavailable', '저장소 연결 오류', 503)
    vi.spyOn(api, 'getBrowseJob').mockRejectedValue(error)
    await expect(resumeDirectBrowseJob('saved', new AbortController().signal, vi.fn())).rejects.toBe(error)
  })

  it('서버에 남아 있는 작업은 완료 결과를 그대로 사용한다', async () => {
    const status: api.BrowseJobStatus = { jobId: 'saved', status: 'done' }
    vi.spyOn(api, 'getBrowseJob').mockResolvedValue(status)
    await expect(resumeDirectBrowseJob('saved', new AbortController().signal, vi.fn())).resolves.toBe(status)
  })
})

describe('완료된 직접 찾기 작업', () => {
  afterEach(() => vi.restoreAllMocks())

  it('빈 목록도 완료 결과이며 다시 조회하지 않는다', async () => {
    const lookup = vi.spyOn(api, 'getBrowseJob')
    const controller = new AbortController()
    const job = { jobId: 'finished', status: 'done', result: { items: [], total: 0 } as unknown as api.BrowsePayload, visualTotal: 8 }
    await expect(watchDirectBrowseJob(job, controller.signal, vi.fn())).resolves.toEqual(job)
    controller.abort()
    await expect(watchDirectBrowseJob(job, controller.signal, vi.fn())).resolves.toBeUndefined()
    expect(lookup).not.toHaveBeenCalled()
  })

  it.each(['pending', 'done', 'error'])('결과가 없는 %s 응답은 기존 조회 경로를 유지한다', async status => {
    const done: api.BrowseJobStatus = { jobId: 'other', status: 'done' }
    const lookup = vi.spyOn(api, 'getBrowseJob').mockResolvedValue(done)
    await expect(watchDirectBrowseJob({ jobId: 'other', status }, new AbortController().signal, vi.fn())).resolves.toBe(done)
    expect(lookup).toHaveBeenCalledExactlyOnceWith('other', expect.any(AbortSignal), 0)
  })
})
