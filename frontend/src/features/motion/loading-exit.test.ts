import { expect, it } from 'vitest'
import { bottomRevealTop, firstRenderedResult } from './loading-exit'

function card(ancestors: string[] = [], visible = true) {
  return {
    closest: (selector: string) => ancestors.includes(selector) ? {} : null,
    getClientRects: () => visible ? [{}] : [],
  }
}

function results(...cards: ReturnType<typeof card>[]) {
  return { querySelectorAll: () => cards } as unknown as HTMLElement
}

it('folds for a visible photo preview without automatically scrolling to an unconfirmed match', () => {
  const review = '[data-search-review]'
  const ignored = [card([], false), card(['dialog']), card([review, 'details'])]
  expect(firstRenderedResult(results(...ignored), { includeReview: 'preview' })).toBeUndefined()
  const preview = card([review])
  const primary = card()
  const surface = results(...ignored, preview, primary)
  expect(firstRenderedResult(surface, { includeReview: 'preview' })).toBe(preview)
  expect(firstRenderedResult(surface, { includeReview: false })).toBe(primary)
})

it('allows direct search to fold on regular results while keeping automatic scroll for AI results', () => {
  const regular = card(['[data-search-passive-results]'])
  const surface = results(regular)
  expect(firstRenderedResult(surface, { includeReview: false })).toBeUndefined()
  expect(firstRenderedResult(surface, { includeReview: 'preview', includePassive: true })).toBe(regular)
})

it('keeps a partially visible card stable as the summary and its margin disappear', () => {
  expect(bottomRevealTop(84, 96 + 12, 575)).toBe(108)
  expect(bottomRevealTop(126, 104 + 12, 529)).toBe(126)
  expect(bottomRevealTop(50, 200, 70)).toBe(70)
})
