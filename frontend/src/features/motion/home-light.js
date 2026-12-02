// Approved REV07 home trace and light interpolation.
let nextId = 0
const INTRO_MS = 700

function fade(value) {
  const progress = Math.min(1, Math.max(0, value))
  return progress * progress * (3 - 2 * progress)
}

function bezier(points, t) {
  const u = 1 - t
  return [0, 1].map(i =>
    u * u * u * points[0][i] + 3 * u * u * t * points[1][i]
    + 3 * u * t * t * points[2][i] + t * t * t * points[3][i])
}

export function mountHomeLight(host, introStartedAt) {
  const key = 'home-light-' + (++nextId)
  host.innerHTML = (`<svg class="motion-art" viewBox="0 0 600 330" aria-hidden="true">
  <defs>
    <radialGradient id="light-field"><stop stop-color="#edf4ed" stop-opacity=".31"/><stop offset=".25" stop-color="#d6e2d9" stop-opacity=".12"/><stop offset="1" stop-color="#cbded0" stop-opacity="0"/></radialGradient>
    <radialGradient id="light-core"><stop stop-color="#fff"/><stop offset=".17" stop-color="#f8fff9" stop-opacity=".88"/><stop offset=".43" stop-color="#eff9ef" stop-opacity=".16"/><stop offset="1" stop-color="#edfbee" stop-opacity="0"/></radialGradient>
    <linearGradient id="light-tail"><stop stop-color="#cfdacf" stop-opacity="0"/><stop offset=".27" stop-color="#e5eee6" stop-opacity=".24"/><stop offset=".53" stop-color="#f5f8f5" stop-opacity=".9"/><stop offset=".83" stop-color="#e5eee6" stop-opacity=".29"/><stop offset="1" stop-color="#d6e1d6" stop-opacity="0"/></linearGradient>
    <path id="one-path" fill="none"/>
    <linearGradient id="opening-edge"><stop stop-color="white" stop-opacity="0"/><stop offset=".13" stop-color="white"/><stop offset=".87" stop-color="white"/><stop offset="1" stop-color="white" stop-opacity="0"/></linearGradient>
    <mask id="opening-mask" maskUnits="userSpaceOnUse" x="-130" y="-8" width="860" height="346">
      <rect data-opening-window y="-8" height="346" fill="url(#opening-edge)"/>
    </mask>
  </defs>
  <ellipse data-field rx="140" ry="109" fill="url(#light-field)"/>
  <g data-trace><use href="#one-path" stroke="url(#light-tail)" stroke-width="9" opacity=".08"/>
  <use href="#one-path" stroke="url(#light-tail)" stroke-width="3.8" opacity=".2"/>
  <use href="#one-path" stroke="url(#light-tail)" stroke-width="1.15"/></g>
  <circle data-glow r="34" fill="url(#light-core)"/><circle data-star r="2.6" fill="#ffffff"/>
</svg>`).replaceAll(/(light-field|light-core|light-tail|one-path|opening-edge|opening-mask)/g, name => key + '-' + name)
  const svg = host.firstElementChild
  const elements = {
    path: svg.querySelector('#' + key + '-one-path'),
    trace: svg.querySelector('[data-trace]'),
    window: svg.querySelector('[data-opening-window]'),
    field: svg.querySelector('[data-field]'),
    glow: svg.querySelector('[data-glow]'),
    star: svg.querySelector('[data-star]'),
  }
  let frame = 0
  let elapsed = 0
  let previous = 0
  let enabled = false
  let lastPaint = -Infinity
  let blend = 0
  let drawnAt = 0
  let intro = introStartedAt

  function introProgress(now) {
    return intro === undefined ? 1 : Math.max(0, Math.min(1, (now - intro) / INTRO_MS))
  }

  function draw(time, opening = introProgress(globalThis.performance.now())) {
    const phase = 2 * Math.PI * time / 7800
    const target = host.dataset.candidate === 'true' ? 1 : 0
    const frameDelta = Math.max(0, time - drawnAt)
    drawnAt = time
    blend = enabled ? blend + (target - blend) * (1 - Math.exp(-frameDelta / 145)) : target

    const offset = 11 * Math.sin(phase)
    const bend = 11 * Math.cos(phase + .32)
    const points = [[-32, 272], [235 + offset, 298 + offset], [310 + bend, 47 - bend], [631, 51]]
    elements.path.setAttribute('d', `M${points[0]} C${points[1]} ${points[2]} ${points[3]}`)
    const moving = .46 + Math.sin(phase) * .12
    const [x, y] = bezier(points, moving + (.5 - moving) * blend)
    for (const element of [elements.field, elements.glow, elements.star]) {
      element.setAttribute('cx', x)
      element.setAttribute('cy', y)
    }
    const breath = .79 + Math.sin(time * Math.PI * 2 / 5300) * .18
    const glow = fade(opening / .78)
    const trace = fade((opening - .08) / .64)
    const fieldSize = .56 + .44 * fade(opening)
    elements.field.setAttribute('opacity', (breath + (.95 - breath) * blend) * glow)
    elements.field.setAttribute('rx', (135 + 50 * blend) * fieldSize)
    elements.field.setAttribute('ry', 109 * fieldSize)
    elements.trace.setAttribute('opacity', (1 - .38 * blend) * trace)
    elements.glow.setAttribute('opacity', (breath + (.6 - breath) * blend) * glow)
    elements.star.setAttribute('opacity', (1 - blend) * fade(opening / .54))

    if (opening < 1) {
      const extent = 415 * fade((opening - .08) / .91)
      elements.window.setAttribute('x', x - extent)
      elements.window.setAttribute('width', extent * 2)
      elements.trace.setAttribute('mask', 'url(#' + key + '-opening-mask)')
    } else if (elements.trace.hasAttribute('mask')) {
      elements.trace.removeAttribute('mask')
    }
  }

  function tick(now) {
    frame = 0
    if (!enabled || globalThis.document.hidden || !host.isConnected) { previous = 0; return }
    const opening = introProgress(now)
    if (intro === undefined && previous) elapsed += Math.min(50, now - previous)
    previous = now
    if (now - lastPaint >= 29 || (intro !== undefined && opening === 1)) {
      draw(elapsed, opening)
      if (opening === 1) intro = undefined
      lastPaint = now
    }
    frame = globalThis.requestAnimationFrame(tick)
  }

  function update() {
    if (!enabled || globalThis.document.hidden) {
      globalThis.cancelAnimationFrame(frame)
      frame = 0
      previous = 0
    } else if (!frame) frame = globalThis.requestAnimationFrame(tick)
  }

  globalThis.document.addEventListener('visibilitychange', update)
  draw(0)
  return {
    play(next) { enabled = next; update() },
    redraw() { draw(elapsed) },
    finishIntro() {
      if (intro === undefined) return
      intro = undefined
      draw(elapsed)
    },
    destroy() {
      enabled = false
      update()
      globalThis.document.removeEventListener('visibilitychange', update)
      svg.remove()
    },
  }
}
