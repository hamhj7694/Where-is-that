const SVG = 'http://www.w3.org/2000/svg'
const MARKS = '.mot-clue__line, .mot-clue__detail, .mot-clue__point, .mot-white-focus circle'
const PAINT = ['fill', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-dasharray', 'stroke-dashoffset']

type WhiteRouteFrame = {
  origin: { x: number; y: number }
  artwork: SVGGElement
}

export function captureWhiteClues(root: ParentNode): WhiteRouteFrame | undefined {
  const home = root.querySelector<SVGSVGElement>('.home-cover__visual .mot-white-clues')
  const focus = home?.querySelector<SVGCircleElement>('.mot-white-focus__point')
  const matrix = focus?.getScreenCTM()
  if (!home || !focus || !matrix) return

  const artwork = document.createElementNS(SVG, 'g')
  const box = focus.getBoundingClientRect()
  const origin = { x: box.left + box.width / 2, y: box.top + box.height / 2 }

  home.querySelectorAll<SVGGeometryElement>(MARKS).forEach(mark => {
    const transform = mark.getScreenCTM()
    if (!transform) return
    const computed = getComputedStyle(mark)
    let opacity = Number(computed.opacity)
    for (let parent = mark.parentElement; parent && home.contains(parent); parent = parent.parentElement) {
      opacity *= Number(getComputedStyle(parent).opacity)
    }
    if (opacity < .02) return

    const shape = document.createElementNS(SVG, mark.localName)
    const attributes = mark.localName === 'path' ? ['d', 'pathLength'] : ['cx', 'cy', 'r']
    for (const attribute of attributes) {
      const value = mark.getAttribute(attribute)
      if (value !== null) shape.setAttribute(attribute, value)
    }
    for (const property of PAINT) shape.style.setProperty(property, computed.getPropertyValue(property))
    shape.setAttribute('transform', 'matrix(' + [transform.a, transform.b, transform.c, transform.d, transform.e, transform.f].join(' ') + ')')
    shape.setAttribute('opacity', String(opacity))
    if (mark === focus) shape.setAttribute('data-white-route-focus', '')
    artwork.append(shape)
  })
  return artwork.childElementCount ? { origin, artwork } : undefined
}

export function shrinkWhiteClues(visual: HTMLElement, frame: WhiteRouteFrame) {
  const photo = visual.querySelector<HTMLElement>('.search-example__photo')
  if (!photo || typeof photo.animate !== 'function') return
  const bounds = photo.getBoundingClientRect()
  const left = bounds.left + window.scrollX
  const top = bounds.top + window.scrollY
  const x = frame.origin.x - left
  const y = frame.origin.y - top
  // Keep the same screen position only where the home focus and photo actually overlap.
  if (x < 0 || y < 0 || x > bounds.width || y > bounds.height) return

  const layer = document.createElementNS(SVG, 'svg')
  layer.setAttribute('viewBox', '0 0 ' + bounds.width + ' ' + bounds.height)
  layer.setAttribute('class', 'search-example__white-scene')
  layer.setAttribute('aria-hidden', 'true')
  layer.setAttribute('focusable', 'false')
  const shrink = document.createElementNS(SVG, 'g')
  frame.artwork.setAttribute('transform', 'translate(' + -left + ' ' + -top + ')')
  shrink.append(frame.artwork)
  layer.append(shrink)
  photo.append(layer)
  visual.dataset.exampleArrival = 'white'

  const origin = x + 'px ' + y + 'px'
  const motion = shrink.animate([
    { transformOrigin: origin, transform: 'scale(1)', opacity: 1 },
    { transformOrigin: origin, transform: 'scale(.75)', opacity: 0 },
  ], { duration: 160, easing: 'cubic-bezier(.2,.55,.35,1)', fill: 'both' })
  function stop() {
    motion.cancel()
    layer.remove()
    delete visual.dataset.exampleArrival
    document.removeEventListener('visibilitychange', onVisibility)
  }
  function onVisibility() { if (document.hidden) stop() }
  document.addEventListener('visibilitychange', onVisibility)
  void motion.finished.then(stop, stop)
  return stop
}
