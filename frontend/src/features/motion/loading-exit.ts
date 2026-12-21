export const exitDurationMs = 500

const resultCardSelector = 'a.gallery-result-card, a.found-card, a.context-card'
const automaticScroll = new WeakMap<HTMLElement, () => void>()

export function scrollToFirstResult(surface: HTMLElement, card: HTMLElement, reduced: boolean, align: 'start' | 'end' = 'start') {
  automaticScroll.get(surface)?.()
  const inputs = new AbortController()
  let frame = 0
  const start = performance.now()
  const keepUntil = start + (reduced ? 120 : 1_550)
  const stop = () => {
    cancelAnimationFrame(frame)
    inputs.abort()
    automaticScroll.delete(surface)
  }
  automaticScroll.set(surface, stop)
  const passive = { signal: inputs.signal, passive: true }
  window.addEventListener('wheel', stop, passive)
  window.addEventListener('touchmove', stop, passive)
  window.addEventListener('pointerdown', stop, passive)
  window.addEventListener('keydown', event => { if (isSearchScrollKey(event)) stop() }, { signal: inputs.signal })
  window.addEventListener('focusin', stop, { signal: inputs.signal })

  card.scrollIntoView({ block: align, behavior: reduced ? 'instant' : 'smooth' })
  const style = getComputedStyle(card)
  const margin = Number.parseFloat(align === 'end' ? style.scrollMarginBottom : style.scrollMarginTop) || 0
  const track = (now: number) => {
    if (!card.isConnected || !surface.contains(card) || !card.getClientRects().length) { stop(); return }
    // The first scroll uses the browser's motion. Keep its destination aligned
    // as the loading frame shrinks above the first card.
    if (reduced || now - start >= 500) {
      const scrolling = document.scrollingElement
      const limit = scrolling ? Math.max(0, scrolling.scrollHeight - scrolling.clientHeight) : Infinity
      const bounds = card.getBoundingClientRect()
      const offset = align === 'end' ? bounds.bottom + margin - window.innerHeight : bounds.top - margin
      const top = Math.max(0, Math.min(limit, window.scrollY + offset))
      if (Math.abs(top - window.scrollY) > 1) window.scrollTo({ top, behavior: 'instant' })
    }
    if (now < keepUntil) frame = requestAnimationFrame(track)
    else stop()
  }
  frame = requestAnimationFrame(track)
}

export function firstRenderedResult(
  surface: HTMLElement | null,
  { includeReview = true, includePassive = false }: { includeReview?: boolean | 'preview'; includePassive?: boolean } = {},
) {
  if (!surface) return
  for (const card of surface.querySelectorAll<HTMLAnchorElement>(resultCardSelector)) {
    if (card.closest('dialog') || (!includePassive && card.closest('[data-search-passive-results]'))) continue
    if (card.closest('[data-search-review]') && (!includeReview || (includeReview === 'preview' && card.closest('details')))) continue
    if (card.getClientRects().length) return card
  }
}

export interface ResultAnchor {
  element: HTMLElement
  top: number
}

export function captureResultAnchor(result: HTMLElement | null): ResultAnchor | undefined {
  if (!result || automaticScroll.has(result)) return
  const visible = (element: HTMLElement) => {
    if (element.closest('dialog')) return false
    const rect = element.getBoundingClientRect()
    return rect.bottom > 24 && rect.top < window.innerHeight - 24
  }
  const focus = document.activeElement
  const element = focus instanceof HTMLElement && result.contains(focus) && visible(focus)
    ? focus
    : window.scrollY > 0
      ? [...result.querySelectorAll<HTMLElement>(resultCardSelector)].find(visible)
      : undefined
  if (element) return {element,top:element.getBoundingClientRect().top}
}

export function moveWithAnchor(anchor: ResultAnchor | undefined) {
  if (!anchor?.element.isConnected) return
  const delta = anchor.element.getBoundingClientRect().top - anchor.top
  if (Math.abs(delta) > 0.55) window.scrollBy({top:delta,behavior:'instant'})
}

const scrollKeys = new Set(['ArrowDown','ArrowUp','PageDown','PageUp','Home','End',' '])

export function isSearchScrollKey(event: KeyboardEvent) {
  return scrollKeys.has(event.key) && !(event.target instanceof HTMLElement
    && event.target.closest('input, textarea, select, [contenteditable], button'))
}

export function collapseLoadingFrame(
  frame: HTMLElement,
  preserve: ResultAnchor | undefined,
  animate: boolean,
  finish: () => void,
) {
  const fullHeight = frame.getBoundingClientRect().height
  const scene = frame.firstElementChild as HTMLElement
  let canceled = false
  let tracking = 0
  let anchor = preserve
  const inputs = new AbortController()

  function releaseAnchor() {
    anchor = undefined
    document.documentElement.removeAttribute('data-mot-anchor')
    inputs.abort()
  }

  if (anchor) {
    document.documentElement.setAttribute('data-mot-anchor','')
    const passive = {signal:inputs.signal,passive:true}
    window.addEventListener('wheel',releaseAnchor,passive)
    window.addEventListener('touchmove',releaseAnchor,passive)
    window.addEventListener('pointerdown',releaseAnchor,passive)
    window.addEventListener('keydown',event => {
      if (isSearchScrollKey(event)) releaseAnchor()
    },{signal:inputs.signal})
    moveWithAnchor(anchor)
  }

  function end() {
    if (canceled) return
    frame.style.height = '0px'
    moveWithAnchor(anchor)
    releaseAnchor()
    cancelAnimationFrame(tracking)
    finish()
  }

  if (!animate || fullHeight === 0 || typeof frame.animate !== 'function') {
    end()
    return () => { frame.style.removeProperty('height') }
  }

  const sizing = frame.animate([
    {height:fullHeight+'px',offset:0},
    {height:fullHeight+'px',offset:.10},
    {height:'0px',offset:1},
  ],{duration:exitDurationMs,easing:'cubic-bezier(.32,0,.19,1)',fill:'forwards'})
  const fading = scene.animate([
    {opacity:1,offset:0},{opacity:.83,offset:.22},{opacity:.33,offset:.58},{opacity:0,offset:.96},{opacity:0,offset:1},
  ],{duration:exitDurationMs,fill:'forwards'})

  function track() {
    if (!anchor || canceled) return
    moveWithAnchor(anchor)
    tracking = requestAnimationFrame(track)
  }
  if (anchor) tracking = requestAnimationFrame(track)
  void sizing.finished.then(end,()=>{})

  return () => {
    canceled = true
    cancelAnimationFrame(tracking)
    releaseAnchor()
    sizing.cancel()
    fading.cancel()
    frame.style.removeProperty('height')
  }
}
