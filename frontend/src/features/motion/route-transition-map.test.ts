import { describe, expect, it } from 'vitest'
import { routeTransitionKind } from './route-transition-map'

describe('route motion and navigation announcements', () => {
  it.each([
    ['/', '/lost-found', 'page'],
    ['/', '/gallery', 'page'],
    ['/', '/direct-search', 'page'],
    ['/gallery', '/', 'page'],
    ['/lost-found', '/', 'page'],
    ['/direct-search', '/', 'page'],
    ['/lost-found/item/police/fixture', '/', 'page'],
    ['/settings', '/', 'page'],
    ['/', '/', 'none'],
    ['/lost-found', '/lost-found/results', 'search'],
    ['/gallery', '/gallery/results', 'search'],
    ['/gallery', '/lost-found', 'none'],
    ['/lost-found/results', '/lost-found/results/image', 'none'],
    ['/direct-search', '/direct-search', 'none'],
    ['/lost-found/results', '/lost-found/item/police/fixture', 'page'],
    ['/gallery/photo/fixture', '/gallery/results', 'page'],
    ['/history', '/gallery/results', 'page'],
    ['/history', '/settings', 'page'],
  ])('%s → %s is %s', (from, to, expected) => {
    expect(routeTransitionKind(from, to)).toBe(expected)
  })
})
