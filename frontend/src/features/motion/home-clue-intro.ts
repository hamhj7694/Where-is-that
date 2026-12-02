const INTRO_MS = 690

export function playWhiteHomeIntro(svg: SVGSVGElement, startedAt: number) {
  const elapsed = performance.now() - startedAt
  if (elapsed >= INTRO_MS || typeof svg.animate !== 'function') return

  const animations: Animation[] = []
  const add = (node: SVGElement, frames: Keyframe[], delay = 0) => {
    const animation = node.animate(frames, {
      delay,
      duration: INTRO_MS - delay,
      easing: 'cubic-bezier(.22,.63,.34,1)',
      fill: 'both',
    })
    animation.currentTime = elapsed
    animations.push(animation)
  }

  // Expand each existing clue about the focus. Its line and dot keep the same geometry.
  svg.querySelectorAll<SVGGElement>('.mot-clue').forEach((clue, index) => {
    const origin = { transformOrigin: '329px 201px' }
    add(clue, [
      { ...origin, opacity: 0, transform: 'scale(.045)' },
      { ...origin, opacity: 1, transform: 'scale(1)' },
    ], index * 17)
  })
  svg.querySelectorAll<SVGElement>('.mot-white-field, .mot-white-focus__rings').forEach(node => {
    add(node, [{ opacity: 0 }, { opacity: 1 }], 115)
  })

  const stop = () => animations.forEach(animation => animation.cancel())
  void Promise.all(animations.map(animation => animation.finished)).then(stop, () => {})
  return stop
}
