import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import { captureResultAnchor, firstRenderedResult, isSearchScrollKey, scrollToFirstResult } from './loading-exit'

const readingIdleMs = 420
const attempted = new Set<string>()

export function useSearchRankProtection(
  surface: RefObject<HTMLDivElement | null>,
  protectedView: RefObject<boolean>,
  searchKey: string,
  onIdle: () => void,
  onProtect?: () => void,
) {
  const callbacks = useRef({ onIdle, onProtect })
  const timer = useRef<number | undefined>(undefined)
  useLayoutEffect(() => { callbacks.current = { onIdle, onProtect } })
  const protect = useCallback(() => {
    protectedView.current = true
    callbacks.current.onProtect?.()
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => {
      protectedView.current = false
      callbacks.current.onIdle()
    }, readingIdleMs)
  }, [protectedView])
  useEffect(() => {
    const scrolling = () => {
      if (captureResultAnchor(surface.current)) protect()
    }
    // A retained order can outlive the result page when opening a detail.
    if (protectedView.current) protect()
    window.addEventListener('scroll', scrolling, { passive: true })
    return () => {
      window.removeEventListener('scroll', scrolling)
      window.clearTimeout(timer.current)
    }
  }, [protect, protectedView, searchKey, surface])
  return protect
}

function consume(key: string) {
  attempted.add(key)
  if (attempted.size > 120) attempted.delete(attempted.values().next().value!)
}

export function useFirstResultScroll(
  surface: RefObject<HTMLDivElement | null>,
  key: string | undefined,
  hasCandidate: boolean,
  reduced: boolean,
) {
  useEffect(() => {
    const root = surface.current
    if (!key || attempted.has(key) || !root) return
    const events = new AbortController()
    const cancel = () => { consume(key); events.abort() }
    const passive = { passive: true, signal: events.signal }
    window.addEventListener('wheel', cancel, passive)
    window.addEventListener('touchmove', cancel, passive)
    const initialTop = window.scrollY
    window.addEventListener('scroll', () => {
      if (window.scrollY > 24 && Math.abs(window.scrollY - initialTop) > 2) cancel()
    }, passive)
    window.addEventListener('keydown', event => { if (isSearchScrollKey(event)) cancel() }, { signal: events.signal })
    window.addEventListener('pointerdown', event => {
      if (event.clientX >= document.documentElement.clientWidth || event.target instanceof Node && root.contains(event.target)) cancel()
    }, passive)
    root.addEventListener('focusin', cancel, { signal: events.signal })

    if (!hasCandidate) return () => events.abort()
    let frame = 0
    const find = () => {
      if (attempted.has(key) || frame) return
      const card = firstRenderedResult(root, { includeReview: false })
      if (!card) return
      frame = requestAnimationFrame(() => {
        frame = 0
        if (attempted.has(key) || !card.isConnected) return
        cancel()
        const viewportTop = document.querySelector('header')?.getBoundingClientRect().bottom ?? 0
        const bounds = card.getBoundingClientRect()
        const visible = bounds.bottom > Math.max(0, viewportTop) + 24 && bounds.top < window.innerHeight - 24
        if (!visible) scrollToFirstResult(root, card, reduced)
        else if (bounds.bottom > window.innerHeight && bounds.height + 24 < window.innerHeight - Math.max(0, viewportTop)) {
          // After the loading panel folds the thumbnail can be visible while
          // its title is still below the fold. Reveal just the rest of the card.
          scrollToFirstResult(root, card, reduced, 'end')
        }
      })
    }
    const observer = new MutationObserver(find)
    observer.observe(root, { childList: true, subtree: true })
    find()
    return () => { events.abort(); observer.disconnect(); cancelAnimationFrame(frame) }
  }, [hasCandidate, key, reduced, surface])
}
