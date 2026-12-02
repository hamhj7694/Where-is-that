const SVG = 'http://www.w3.org/2000/svg'

export type HomeLightFrame = {
  bounds: DOMRect
  defs: SVGDefsElement
  light: SVGGElement
}

export function captureBlackLight(host: HTMLElement | null): HomeLightFrame | undefined {
  const home = host?.querySelector<SVGSVGElement>('svg')
  const field = home?.querySelector<SVGEllipseElement>('[data-field]')
  const matrix = field?.getScreenCTM()
  if (!host || !home || !field || !matrix) return

  const bounds = field.getBoundingClientRect()
  const opacity = Number(getComputedStyle(home).opacity) * Number(getComputedStyle(host).opacity)
  if (!bounds.width || !bounds.height || Number(getComputedStyle(field).opacity) * opacity < .02) return

  const defs = document.createElementNS(SVG, 'defs')
  for (const gradient of home.querySelectorAll('defs radialGradient')) defs.append(gradient.cloneNode(true))

  const light = document.createElementNS(SVG, 'g')
  light.setAttribute('transform', 'matrix(' + [matrix.a, matrix.b, matrix.c, matrix.d, matrix.e, matrix.f].join(' ') + ')')
  light.setAttribute('opacity', String(opacity))
  for (const mark of home.querySelectorAll('[data-field], [data-glow], [data-star]')) light.append(mark.cloneNode(false))

  return { bounds, defs, light }
}

export function shrinkBlackLight(visual: HTMLElement, frame: HomeLightFrame) {
  const layer = document.createElementNS(SVG, 'svg')
  layer.setAttribute('class', 'search-example__black-scene')
  layer.setAttribute('aria-hidden', 'true')
  layer.setAttribute('focusable', 'false')
  visual.prepend(layer)
  const clip = layer.getBoundingClientRect()
  // Match the search workspace's top-of-page position after its scroll reset.
  const left = clip.left + window.scrollX
  const top = clip.top + window.scrollY
  const { bounds } = frame
  if (!clip.width || !clip.height ||
      bounds.right <= left || bounds.left >= left + clip.width ||
      bounds.bottom <= top || bounds.top >= top + clip.height) {
    layer.remove()
    return
  }

  layer.setAttribute('viewBox', '0 0 ' + clip.width + ' ' + clip.height)
  const shrink = document.createElementNS(SVG, 'g')
  const placement = document.createElementNS(SVG, 'g')
  placement.setAttribute('transform', 'translate(' + -left + ' ' + -top + ')')
  placement.append(frame.light)
  shrink.append(placement)
  layer.append(frame.defs, shrink)

  const origin = [bounds.left + bounds.width / 2 - left, bounds.top + bounds.height / 2 - top]
    .map(value => value + 'px').join(' ')
  const motion = shrink.animate([
    { transformOrigin: origin, transform: 'scale(1)', opacity: 1 },
    { transformOrigin: origin, transform: 'scale(.75)', opacity: 0 },
  ], { duration: 160, easing: 'cubic-bezier(.2,.55,.35,1)', fill: 'both' })

  function stop() {
    motion.cancel()
    layer.remove()
    document.removeEventListener('visibilitychange', onVisibility)
    window.removeEventListener('resize', stop)
  }
  function onVisibility() { if (document.hidden) stop() }
  document.addEventListener('visibilitychange', onVisibility)
  window.addEventListener('resize', stop)
  void motion.finished.then(stop, stop)
  return stop
}
