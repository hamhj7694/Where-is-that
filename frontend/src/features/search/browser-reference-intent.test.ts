import { describe, expect, it } from 'vitest'
import { referenceColorIntent } from './browser-reference-intent'

describe('reference color changes', () => {
  it('uses the requested color instead of the example color', () => {
    expect(referenceColorIntent('파란 컵과 비슷하지만 빨간색 컵')).toEqual({
      prompt: 'a photo of a red cup', grayscale: true, replacement: true,
    })
  })
  it('recognizes color aliases without a 색 suffix', () => {
    expect(referenceColorIntent('보라 가방 대신 노랑 백팩').prompt).toContain('yellow')
    expect(referenceColorIntent('다만 검정으로').prompt).toBe('a photo of a black object')
  })
  it.each(['다만 작은 컵', '하지만 빨간색이 아닌 컵', '대신 빨간색 또는 파란색'])('leaves ambiguous or unrelated requests alone (%s)', query => {
    expect(referenceColorIntent(query).replacement).toBe(false)
  })
  it('does not treat 검은색 as a request for 은색', () => {
    expect(referenceColorIntent('하지만 검은색 지갑').prompt).toBe('a photo of a black wallet')
  })
})
