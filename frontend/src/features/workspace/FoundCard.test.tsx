import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { expect, it } from 'vitest'
import type { Candidate } from '../search/catalog-model'
import { FoundCard } from './components'

function card(matchLabel: string, image: string | null = null, visualScore?: number) {
  const item: Candidate = {
    id: 'test', title: '지갑', image, photoStatus: image ? 'verified_photo' : 'no_photo',
    matchLabel, visualScore, matchTier: 0, matchReasons: [], category: '', color: '', description: '',
    foundAt: null, foundPlace: null, custodyName: null, officialUrl: null, location: { status: 'missing', address: null },
  }
  return renderToStaticMarkup(<MemoryRouter><FoundCard item={item} to="/item" /></MemoryRouter>)
}

it.each([
  ['물품명 일치', '물품명에 검색어가 있어요'],
  ['공개 기록 일치', '등록 내용에 검색어가 있어요'],
  ['물품 단서 일치', '물품 종류가 비슷해요'],
  ['AI+검색어+조건 필터 일치', '검색어와 조건이 맞아요'],
  ['AI+검색어+필터 일치', '검색어와 조건이 맞아요'],
  ['알 수 없는 근거', '공개 정보에서 찾았어요'],
])('maps %s without promising a photo match', (label, expected) => {
  for (const image of [null, '/test.jpg']) {
    const result = card(label, image)
    expect(result).toContain(expected)
    expect(result).not.toContain('모두 맞아요')
    expect(result).not.toContain('사진 특징 반영')
  }
})

it('requires a public photo and visual evidence for visual badges', () => {
  for (const result of [card('AI 사진 일치', null, 81), card('AI 사진 일치', '/test.jpg'), card('AI 사진 일치', '/test.jpg', 0)]) {
    expect(result).not.toContain('사진이 닮았어요')
    expect(result).not.toContain('사진 특징 반영')
  }
  const result = card('AI 사진 일치', '/test.jpg', 81)
  expect(result).toContain('사진이 닮았어요')
  expect(result).toContain('사진 특징 반영')
})
