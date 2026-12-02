export const exitDurationMs = 500

const resultCardSelector = 'a.gallery-result-card, a.found-card, a.context-card'

export function firstRenderedResult(surface: HTMLElement | null) {
  if (!surface) return
  for (const card of surface.querySelectorAll<HTMLAnchorElement>(resultCardSelector)) {
    if (card.getClientRects().length) return card
  }
}

export interface ResultAnchor {
  element: HTMLElement
  top: number
}

export function captureResultAnchor(result: HTMLElement | null): ResultAnchor | undefined {
  if (!result) return
  const visible = (element: HTMLElement) => {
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

function moveWithAnchor(anchor: ResultAnchor | undefined) {
  if (!anchor?.element.isConnected) return
  const delta = anchor.element.getBoundingClientRect().top - anchor.top
  if (Math.abs(delta) > 0.55) window.scrollBy({top:delta,behavior:'instant'})
}

const scrollKeys = new Set(['ArrowDown','ArrowUp','PageDown','PageUp','Home','End',' '])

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
      if (scrollKeys.has(event.key)) releaseAnchor()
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
