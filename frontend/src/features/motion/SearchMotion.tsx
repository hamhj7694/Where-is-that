import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { ChevronDown } from 'lucide-react'
import type { Theme } from '../../components/ThemeToggle'
import { captureResultAnchor, collapseLoadingFrame, exitDurationMs, firstRenderedResult, moveWithAnchor, type ResultAnchor } from './loading-exit'
import { mountSearchScene } from './search-scenes.js'
import { useReducedMotion } from './useReducedMotion'
import { useFirstResultScroll } from './useSearchNavigation'
import '../../styles/search-motion.css'

type Phase = 'S01' | 'S02' | 'S03' | 'S04'
const appearAfterMs = 150
const settleBeforeExitMs = 180

export interface SearchProgressMetric {
  label: string
  unit: '건' | '장' | '페이지'
  completed?: number
  total?: number
  active?: number
  failed?: number
}

export function SearchProgressDetails({ metrics }: { metrics: readonly SearchProgressMetric[] }) {
  return <ul className="mot-progress" aria-label="검색 진행 수량">{metrics.map(({ label, unit, completed, total, active, failed }) => {
    const quantity = (value: number) => value.toLocaleString('ko-KR') + unit
    const done = completed ?? 0
    const remaining = total === undefined ? null : Math.max(0, total - done - (failed ?? 0) - (active ?? 0))
    return <li key={label} className="mot-progress__row">
      <span className="mot-progress__label">{label}</span>
      {total === undefined
        ? <span>{completed === undefined ? '수량 집계 중' : quantity(completed) + ' 확인'}</span>
        : <span className="mot-progress__counts">
          <span>전체 {quantity(total)}</span>
          <span>완료 {quantity(done)}</span>
          {active !== undefined && active > 0 && <span>진행 중 {quantity(active)}</span>}
          {remaining !== null && remaining > 0 && <span>{active === undefined ? '남음' : '대기'} {quantity(remaining)}</span>}
          {failed !== undefined && failed > 0 && <span>비교 못함 {quantity(failed)}</span>}
        </span>}
    </li>
  })}</ul>
}

interface SearchArtwork {
  enabled: boolean
  theme: Theme
  phase: Phase
  pending: boolean
  reduced: boolean
}

function useSearchArtwork({ enabled, theme, phase, pending, reduced }: SearchArtwork) {
  const host = useRef<HTMLDivElement>(null)
  const scene = useRef<ReturnType<typeof mountSearchScene> | null>(null)
  useLayoutEffect(() => {
    if (!enabled || !host.current) return
    const artwork = mountSearchScene(host.current, theme)
    scene.current = artwork
    return () => { artwork.destroy(); scene.current = null }
  }, [theme, enabled])

  useLayoutEffect(() => {
    if (pending) scene.current?.setViewing(phase, 'pending', !reduced, reduced)
    else scene.current?.beginExit(exitDurationMs, !reduced)
  }, [theme, phase, pending, reduced, enabled])

  return host
}

function SearchStage({ pending, exiting, partial, continuing = false, kind, results, anchor, progress, onStop, onViewFirst, onExit }: {
  pending: boolean
  exiting: boolean
  partial: boolean
  continuing?: boolean
  kind: 'gallery' | 'lost' | 'direct'
  results: RefObject<HTMLDivElement | null>
  anchor?: RefObject<ResultAnchor | undefined>
  progress?: readonly SearchProgressMetric[]
  onStop: () => void
  onViewFirst?: () => void
  onExit: () => void
}) {
  const reduced = useReducedMotion()
  const [discovered, setDiscovered] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const progressId = useId()
  const foldAnchor = useRef<ResultAnchor | undefined>(undefined)
  const [compact] = useState(continuing || kind === 'direct')
  const [initialSearch] = useState(!continuing)
  const stage = useRef<HTMLDivElement>(null)
  const [phase, setPhase] = useState<Phase>('S01')
  const theme: Theme = document.documentElement.dataset.theme === 'black' ? 'black' : 'white'
  const artwork = useSearchArtwork({
    theme, phase: compact || reduced ? 'S03' : phase, pending: !exiting, reduced, enabled: !discovered,
  })

  useLayoutEffect(() => {
    if (discovered) {
      moveWithAnchor(foldAnchor.current)
      foldAnchor.current = undefined
      return
    }
    const surface = results.current
    if (exiting || !partial || !surface) return
    // A channel can have candidates before it renders a page of actionable cards.
    const sync = () => {
      // A regular result or visible photo preview can fold the panel without
      // becoming an automatic scroll target. Exclude secondary review drawers.
      if (!firstRenderedResult(surface, { includeReview: 'preview', includePassive: kind === 'direct' })) return false
      foldAnchor.current = captureResultAnchor(surface)
      setDiscovered(true)
      return true
    }
    if (sync()) return
    const observer = new MutationObserver(sync)
    observer.observe(surface, { childList: true, subtree: true })
    return () => observer.disconnect()
  }, [kind, exiting, partial, discovered, results])

  useEffect(() => {
    if (exiting || discovered || compact || reduced) return
    // Visual pacing only. None of these beats describe backend work or delay data.
    const trace = window.setTimeout(() => setPhase('S02'), 950)
    const explore = window.setTimeout(() => setPhase('S03'), 2850)
    const focus = window.setTimeout(() => setPhase('S04'), 5100)
    return () => { clearTimeout(trace); clearTimeout(explore); clearTimeout(focus) }
  }, [exiting, discovered, compact, reduced])

  useLayoutEffect(() => {
    if (!exiting || !stage.current) return
    const previous = anchor?.current
    const preserve = captureResultAnchor(results.current) ?? (previous?.element.isConnected ? previous : undefined)
    return collapseLoadingFrame(stage.current, preserve, !reduced, onExit)
  }, [exiting, reduced, results, anchor, onExit])

  const label = !initialSearch ? kind === 'gallery' ? '남은 사진을 살펴보고 있어요' : '추가 후보를 찾아보고 있어요'
    : kind === 'gallery' ? '연결한 사진을 살펴보고 있어요'
      : kind === 'direct' ? '공개 정보를 찾아보고 있어요' : '비슷한 물건을 찾아보고 있어요'
  const subtitle = theme === 'black' ? '기억나는 단서에서 시작해요.' : '작은 단서를 하나씩 이어봐요.'
  const metric = progress?.[0]
  const showPhotoCount = kind === 'lost' && metric?.unit === '장' && metric.total !== undefined
  const status = kind === 'gallery' ? '사진 분석 중' : '추가 검색 중'
  const layout = discovered ? ' mot-scene--summary' : compact ? ' mot-scene--compact' : ''
  const stageName = exiting ? 'terminal' : discovered ? 'discovery' : compact ? 'explore' : 'initial'
  return <div className="mot-loading-frame" ref={stage} data-search-motion={exiting ? 'exiting' : 'pending'}>
    <section className={'mot-scene' + layout + (kind === 'direct' ? ' mot-scene--direct' : '')}
      data-search-stage={stageName} aria-label="검색 상태" aria-hidden={exiting} inert={exiting}>
      {!discovered && <div className="mot-scene__landscape" ref={artwork} aria-hidden="true" />}
      {!discovered && <div className="mot-scene__veil" aria-hidden="true" />}
      {discovered ? <div className="mot-summary">
        <span className="visually-hidden" role="status">먼저 찾은 결과가 있어요. 검색은 계속 진행돼요.</span>
        {metric ? <button type="button" aria-expanded={expanded} aria-controls={progressId}
          onClick={() => setExpanded(open => !open)}>
          {status}<ChevronDown size={16} aria-hidden="true" />
        </button> : <span>{status}</span>}
        {metric && metric.completed !== undefined && <span className={'mot-summary__count' + (showPhotoCount ? ' mot-summary__count--photo' : '')}>
          <span className="mot-summary__label">{metric.label}</span> {metric.completed.toLocaleString('ko-KR')}
          {metric.total !== undefined && ' / ' + metric.total.toLocaleString('ko-KR')}{metric.unit}
        </span>}
      </div> : <div className="mot-scene__caption">
        <div role="status" aria-live="polite">
          <p className="mot-scene__title">{label}</p>
          {!compact && <p className="mot-scene__subtitle">{subtitle}</p>}
        </div>
      </div>}
      {progress && <div id={progressId} hidden={discovered && !expanded} className="mot-scene__progress" aria-live="polite">
        <SearchProgressDetails metrics={progress} />
      </div>}
      <div className="mot-scene__actions">
        {kind === 'direct' && <button type="button" className="button button--primary" disabled={!pending || !onViewFirst} onClick={onViewFirst}>먼저 보기</button>}
        <button type="button" className="button button--secondary" disabled={!pending} onClick={onStop}>대기 중단</button>
      </div>
    </section>
  </div>
}

export function SearchMotion({ autoScrollKey, ...props }: Omit<Parameters<typeof SearchStage>[0], 'exiting' | 'onExit'> & { autoScrollKey?: string }) {
  const { pending, results } = props
  const [display, setDisplay] = useState<'hidden' | 'playing' | 'exiting'>('hidden')
  const appearAnchor = useRef<ResultAnchor | undefined>(undefined)
  const reduced = useReducedMotion()
  // Fast list responses can precede the delayed summary. Do not consume
  // the one automatic reveal until its effect on card position is known.
  const awaitingPanel = pending && display === 'hidden' && props.kind === 'lost'
  useFirstResultScroll(props.results, autoScrollKey, props.partial && !awaitingPanel, reduced)

  useLayoutEffect(() => {
    if (pending && display === 'exiting') {
      setDisplay('playing')
      return
    }
    if (pending && display === 'hidden') {
      if (props.kind === 'direct') {
        appearAnchor.current = captureResultAnchor(results.current)
        setDisplay('playing')
        return
      }
      const timer = window.setTimeout(() => {
        appearAnchor.current = captureResultAnchor(results.current)
        setDisplay('playing')
      }, appearAfterMs)
      return () => window.clearTimeout(timer)
    }
    if (!pending && display === 'playing') {
      // Keep the same scene through brief handoffs between search steps.
      const timer = window.setTimeout(() => setDisplay('exiting'), settleBeforeExitMs)
      return () => window.clearTimeout(timer)
    }
  }, [pending, display, results, props.kind])

  useLayoutEffect(() => {
    moveWithAnchor(appearAnchor.current)
    appearAnchor.current = undefined
  }, [display])

  const exit = useCallback(() => setDisplay('hidden'), [])
  return display === 'hidden' ? null : <SearchStage {...props} exiting={!pending && display === 'exiting'} onExit={exit} />
}

export function SearchWaitStopped({ onRetry, retained = false, direct = false }: { onRetry: () => void; retained?: boolean; direct?: boolean }) {
  const retry = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => { retry.current?.focus({ preventScroll: true }) }, [])
  return <div className="mot-search-stopped" role="status">
    <p>검색 대기를 중단했어요.{retained && (direct ? ' 먼저 찾은 물건은 계속 볼 수 있어요.' : ' 먼저 찾은 사진은 계속 볼 수 있어요.')}</p>
    <button type="button" className="button button--secondary" ref={retry} onClick={onRetry}>다시 검색</button>
  </div>
}
