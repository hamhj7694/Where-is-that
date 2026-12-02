import { useId, useImperativeHandle, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react'
import { Pause, Play } from 'lucide-react'
import type { Theme } from '../../components/ThemeToggle'
import { captureBlackLight, type HomeLightFrame } from '../motion/black-route-light'
import { playWhiteHomeIntro } from '../motion/home-clue-intro'
import { mountHomeLight } from '../motion/home-light.js'
import { useReducedMotion } from '../motion/useReducedMotion'

const clues = [
  [75, 225, 304, 196], [125, 101, 288, 172], [257, 57, 311, 176],
  [469, 88, 358, 177], [563, 191, 361, 198], [479, 321, 351, 224], [211, 338, 312, 222],
]

function WhiteClues({ svgRef }: { svgRef: RefObject<SVGSVGElement | null> }) {
  const gradient = useId()
  return <svg ref={svgRef} className="mot-white-clues" viewBox="0 0 620 400" aria-hidden="true">
    <defs><radialGradient id={gradient}><stop stopColor="#d6ded4" stopOpacity=".64" /><stop offset=".54" stopColor="#e3e9df" stopOpacity=".36" /><stop offset="1" stopColor="#eef0ea" stopOpacity="0" /></radialGradient></defs>
    <ellipse className="mot-white-field" cx="329" cy="201" rx="245" ry="165" fill={'url(#' + gradient + ')'} />
    {clues.map(([x, y, ex, ey], index) => <g key={x} className={'mot-clue mot-clue--' + index}>
      <path className="mot-clue__line" pathLength="1" d={`M${x} ${y} Q${(x + ex) / 2} ${(y + ey) / 2 + (index % 2 ? 14 : -14)} ${ex} ${ey}`} />
      {(index === 1 || index === 3 || index === 6) && <circle className="mot-clue__detail" cx={x} cy={y} r={13} />}
      <circle className="mot-clue__point" cx={x} cy={y} r={index % 2 ? 4.5 : 5.4} />
    </g>)}
    <g className="mot-white-focus">
      <g className="mot-white-focus__rings">
        <circle className="mot-white-focus__outer" cx="329" cy="201" r="81" />
        <circle className="mot-white-focus__inner" cx="329" cy="201" r="43" />
      </g>
      <circle className="mot-white-focus__point" cx="329" cy="201" r="8.5" />
    </g>
  </svg>
}

export type HomeVisualHandle = {
  readLight: () => HomeLightFrame | undefined
}

// Shared by artwork mounts so an account update cannot restart a home visit.
export type HomeEntry = { theme: Theme; startedAt?: number; cancelled: boolean }

export type HomeMotionControls = {
  entry: HomeEntry | null
  visual: RefObject<HomeVisualHandle | null>
  paused: boolean
  togglePause: () => void
}

export default function HomeVisual({ theme, controls, children }: {
  theme: Theme
  controls: HomeMotionControls
  children?: ReactNode
}) {
  const home = useRef<HTMLDivElement>(null)
  const surface = useRef<HTMLDivElement>(null)
  const motion = useRef<ReturnType<typeof mountHomeLight> | null>(null)
  const white = useRef<SVGSVGElement>(null)
  const stopWhiteIntro = useRef<(() => void) | undefined>(undefined)
  const { visual, entry, paused, togglePause } = controls
  const reduced = useReducedMotion()
  const candidate = Boolean(children)

  useLayoutEffect(() => {
    const container = home.current
    if (!container) return

    const canEnter = () => entry?.theme === theme && !entry.cancelled &&
      container.dataset.paused !== 'true' && !matchMedia('(prefers-reduced-motion: reduce)').matches

    function attachArtwork() {
      let startedAt: number | undefined
      if (entry && canEnter()) {
        entry.startedAt ??= performance.now()
        startedAt = entry.startedAt
      }
      if (theme === 'black' && surface.current) {
        const artwork = mountHomeLight(surface.current, startedAt)
        motion.current = artwork
        artwork.play(container?.dataset.paused !== 'true' && container?.dataset.reduced !== 'true')
        return () => { artwork.destroy(); motion.current = null }
      }
      if (white.current && startedAt !== undefined) {
        const stop = playWhiteHomeIntro(white.current, startedAt)
        stopWhiteIntro.current = stop
        return () => { stop?.(); stopWhiteIntro.current = undefined }
      }
    }

    if (!document.hidden || !canEnter() || entry?.startedAt !== undefined) return attachArtwork()

    let detachArtwork: (() => void) | undefined
    container.dataset.introPending = 'true'
    function onVisibility() {
      if (document.hidden) return
      document.removeEventListener('visibilitychange', onVisibility)
      if (container) delete container.dataset.introPending
      detachArtwork = attachArtwork()
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      delete container.dataset.introPending
      detachArtwork?.()
    }
  }, [theme, entry])

  useLayoutEffect(() => {
    if (paused || reduced) {
      if (entry) entry.cancelled = true
      stopWhiteIntro.current?.()
      motion.current?.finishIntro()
    }
    motion.current?.play(!paused && !reduced)
    motion.current?.redraw()
  }, [theme, paused, reduced, candidate, entry])

  useImperativeHandle(visual, () => ({
    readLight: () => captureBlackLight(surface.current),
  }), [])

  return <div className="mot-home" ref={home} data-candidate={candidate} data-paused={paused} data-reduced={reduced}>
    <div className="mot-home__art">
      {theme === 'white' ? <WhiteClues svgRef={white} /> : <div className="mot-home__black" ref={surface} data-candidate={candidate} aria-hidden="true" />}
      {children && <div className="mot-home__object">{children}</div>}
    </div>
    {!reduced && <button type="button" className="icon-button mot-home__pause" aria-label={paused ? '홈 모션 다시 재생' : '홈 모션 일시정지'}
      onClick={togglePause}>{paused ? <Play aria-hidden="true" /> : <Pause aria-hidden="true" />}</button>}
  </div>
}
