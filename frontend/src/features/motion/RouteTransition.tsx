import { useLayoutEffect, useRef, type RefObject } from 'react'
import { useLocation, useNavigationType } from 'react-router-dom'
import type { Theme } from '../../components/ThemeToggle'
import type { HomeVisualHandle } from '../landing/HomeVisual'
import { shrinkBlackLight, type HomeLightFrame } from './black-route-light'
import { isDetail, routeAnnouncement, routeTransitionKind } from './route-transition-map'
import { useReducedMotion } from './useReducedMotion'
import { captureWhiteClues, shrinkWhiteClues } from './white-route-clues'

type Departure = {
  at: number
  to: string
} & ({ light: HomeLightFrame } | { clues: NonNullable<ReturnType<typeof captureWhiteClues>> })

function revealSearchExample(theme: Theme, still: boolean, source?: Departure) {
  const visual = document.querySelector<HTMLElement>('#search-panel .search-example__visual')
  if (!visual || still || document.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches) return
  const bounds = visual.getBoundingClientRect()
  // The search workspace opens at the top. Use that viewport even before its scroll reset runs.
  const top = bounds.top + window.scrollY
  if (!bounds.width || !bounds.height || top >= window.innerHeight || top + bounds.height <= 0 ||
      bounds.left >= window.innerWidth || bounds.right <= 0) return

  if (theme === 'white') return source && 'clues' in source ? shrinkWhiteClues(visual, source.clues) : undefined
  return source && 'light' in source ? shrinkBlackLight(visual, source.light) : undefined
}

export default function RouteTransition({ theme, paused, homeVisual }: {
  theme: Theme
  paused: boolean
  homeVisual: RefObject<HomeVisualHandle | null>
}) {
  const { pathname, search, hash } = useLocation()
  const navigation = useNavigationType()
  const reduced = useReducedMotion()
  const previous = useRef({ pathname, detailSearch: '' })
  const live = useRef<HTMLDivElement>(null)
  const departure = useRef<Departure | null>(null)

  useLayoutEffect(() => {
    if (pathname !== '/' || paused || reduced) return
    // Read the current SVG frame before React removes the home artwork.
    function remember(event: MouseEvent) {
      departure.current = null
      if (event.button !== 0 || event.metaKey || event.altKey || event.ctrlKey || event.shiftKey ||
          event.defaultPrevented || document.hidden) return
      const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href]') : null
      if (!link || link.origin !== location.origin || link.hash ||
          link.hasAttribute('download') || (link.target && link.target !== '_self')) return
      const to = link.pathname
      if (to !== '/lost-found' && to !== '/gallery') return
      if (theme === 'white') {
        const clues = captureWhiteClues(document)
        if (clues) departure.current = { clues, to, at: performance.now() }
      } else {
        const light = homeVisual.current?.readLight()
        if (light) departure.current = { light, to, at: performance.now() }
      }
    }

    document.addEventListener('click', remember, true)
    return () => {
      document.removeEventListener('click', remember, true)
      if (location.pathname === '/') departure.current = null
    }
  }, [pathname, theme, paused, reduced, homeVisual])

  useLayoutEffect(() => {
    const from = previous.current
    previous.current = { pathname, detailSearch: isDetail(pathname) ? search : '' }
    const kind = routeTransitionKind(from.pathname, pathname)
    if (kind === 'none') return
    const source = departure.current
    departure.current = null

    if (live.current) live.current.textContent = routeAnnouncement(pathname)
    if (kind !== 'search' && navigation === 'PUSH' && !hash && document.activeElement === document.body) {
      const main = document.querySelector<HTMLElement>('#main-content')
      if (main) {
        if (!main.hasAttribute('tabindex')) main.tabIndex = -1
        main.focus({ preventScroll: true })
      }
    }

    if (isDetail(from.pathname) && new URLSearchParams(from.detailSearch).get('back') === pathname + search) {
      const href = new URL(from.pathname + from.detailSearch, location.origin).href
      let nextFrame = 0
      const frame = requestAnimationFrame(() => {
        nextFrame = requestAnimationFrame(() => {
          const main = document.getElementById('main-content')
          const active = document.activeElement
          if (active !== document.body && active !== main) return
          const cards = Array.from(main?.querySelectorAll<HTMLAnchorElement>('a[href]') ?? [])
            .filter(link => link.href === href && link.getClientRects().length)
          const visible = cards.find(link => {
            const box = link.getBoundingClientRect()
            return box.bottom > 0 && box.top < innerHeight
          })
          const card = visible ?? cards[0]
          card?.focus({ preventScroll: true })
        })
      })
      return () => { cancelAnimationFrame(frame); cancelAnimationFrame(nextFrame) }
    }

    if (from.pathname === '/' && navigation === 'PUSH' && !hash &&
        (pathname === '/lost-found' || pathname === '/gallery')) {
      const departureFrame = source?.to === pathname && performance.now() - source.at < 500 ? source : undefined
      return revealSearchExample(theme, paused || reduced, departureFrame)
    }
  }, [pathname, search, hash, navigation, homeVisual, theme, paused, reduced])

  return <div ref={live} className="visually-hidden" role="status" aria-live="polite" aria-atomic="true" />
}
