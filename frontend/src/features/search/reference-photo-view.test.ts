import { describe, expect, it } from 'vitest'
import { hasSharedPhotoPattern } from './reference-photo-view'

describe('reference photo corroboration', () => {
  const specks = [0.3, 0.2, 0, 0, 0, 0, 0, 0.7, 0.8, 0, 0, 0]
  it('recognizes shared small color accents in different proportions', () => {
    expect(hasSharedPhotoPattern(specks, specks.map(x => x * 2))).toBe(true)
  })
  it('keeps solid and neighboring hues from counting as shared patterns', () => {
    expect(hasSharedPhotoPattern(specks, specks.map(x => x * 20))).toBe(false)
    expect(hasSharedPhotoPattern(specks, [0.4, 0.3, 0.2, 0, 0, 0, 0, 0, 0, 0, 0, 0])).toBe(false)
    expect(hasSharedPhotoPattern([0, 0, 0, 0, 0, 0, 0, 1, .5, .7, 0, 0], [0, 0, 0, 0, 0, 0, 0, 1, .5, .7, 0, 0])).toBe(false)
  })
})
