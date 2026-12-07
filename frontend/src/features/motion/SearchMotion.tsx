import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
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
  theme: Theme
  phase: Phase
  pending: boolean
  reduced: boolean
}

function useSearchArtwork({ theme, phase, pending, reduced }: SearchArtwork) {
  const host = useRef<HTMLDivElement>(null)
  const scene = useRef<ReturnType<typeof mountSearchScene> | null>(null)
  useLayoutEffect(() => {
    if (!host.current) return
    const artwork = mountSearchScene(host.current, theme)
    scene.current = artwork
    return () => { artwork.destroy(); scene.current = null }
  }, [theme])

  useLayoutEffect(() => {
    if (pending) scene.current?.setViewing(phase, 'pending', !reduced, reduced)
    else scene.current?.beginExit(exitDurationMs, !reduced)
  }, [theme, phase, pending, reduced])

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
  const [compact] = useState(continuing || kind === 'direct')
  const [initialSearch] = useState(!continuing)
  const stage = useRef<HTMLDivElement>(null)
  const [phase, setPhase] = useState<Phase>('S01')
  const theme: Theme = document.documentElement.dataset.theme === 'black' ? 'black' : 'white'
  const artwork = useSearchArtwork({
    theme, phase: compact || reduced ? 'S03' : discovered ? 'S04' : phase, pending: !exiting, reduced,
  })

  useEffect(() => {
    const surface = results.current
    if (kind === 'direct' || !pending || !partial || discovered || !surface) return
    // A channel can have candidates before it renders a page of actionable cards.
    const sync = () => {
      if (!firstRenderedResult(surface, { includeReview: false })) return
      setDiscovered(true)
    }
    sync()
    const observer = new MutationObserver(sync)
    observer.observe(surface, { childList: true, subtree: true })
    return () => observer.disconnect()
  }, [kind, pending, partial, discovered, results])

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
    : discovered ? kind === 'gallery' ? '먼저 찾은 사진이 있어요' : '먼저 찾은 물건이 있어요'
    : kind === 'gallery' ? '연결한 사진을 살펴보고 있어요'
      : kind === 'direct' ? '공개 정보를 찾아보고 있어요' : '비슷한 물건을 찾아보고 있어요'
  const subtitle = discovered ? '검색은 계속 진행돼요.'
    : theme === 'black' ? '기억나는 단서에서 시작해요.' : '작은 단서를 하나씩 이어봐요.'
  return <div className="mot-loading-frame" ref={stage} data-search-motion={exiting ? 'exiting' : 'pending'}>
    <section className={'mot-scene' + (compact ? ' mot-scene--compact' : '') + (kind === 'direct' ? ' mot-scene--direct' : '')} data-search-stage={exiting ? 'terminal' : compact ? 'explore' : discovered ? 'discovery' : 'initial'} aria-label="검색 상태" aria-hidden={exiting} inert={exiting}>
      <div className="mot-scene__landscape" ref={artwork} aria-hidden="true" />
      <div className="mot-scene__veil" aria-hidden="true" />
      <div className="mot-scene__caption">
        <div role="status" aria-live="polite">
          <p className="mot-scene__title">{label}</p>
          {!compact && <p className="mot-scene__subtitle">{subtitle}</p>}
        </div>
      </div>
      {progress && <div className="mot-scene__progress" aria-live="polite">
        <SearchProgressDetails metrics={progress} />
      </div>}
      <div className="mot-scene__actions">
        {kind === 'direct' && <button type="button" className="button button--primary" disabled={!pending || !onViewFirst} onClick={onViewFirst}>먼저 보기</button>}
        <button type="button" className="button button--secondary" disabled={exiting} onClick={pending ? onStop : undefined}>대기 중단</button>
      </div>
    </section>
  </div>
}

export function SearchMotion({ autoScrollKey, ...props }: Omit<Parameters<typeof SearchStage>[0], 'exiting' | 'onExit'> & { autoScrollKey?: string }) {
  const { pending, results } = props
  const [display, setDisplay] = useState<'hidden' | 'playing' | 'exiting'>('hidden')
  const appearAnchor = useRef<ResultAnchor | undefined>(undefined)
  const reduced = useReducedMotion()
  useFirstResultScroll(props.results, autoScrollKey, props.partial, reduced)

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
