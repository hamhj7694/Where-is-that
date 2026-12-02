import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { ArrowDown } from 'lucide-react'
import type { Theme } from '../../components/ThemeToggle'
import { captureResultAnchor, collapseLoadingFrame, exitDurationMs, firstRenderedResult, type ResultAnchor } from './loading-exit'
import { mountSearchScene } from './search-scenes.js'
import { useReducedMotion } from './useReducedMotion'
import '../../styles/search-motion.css'

type Phase = 'S01' | 'S02' | 'S03' | 'S04'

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

function SearchStage({ pending, partial, kind, results, anchor, progress, onStop, onExit }: {
  pending: boolean
  partial: boolean
  kind: 'gallery' | 'lost' | 'direct'
  results: RefObject<HTMLDivElement | null>
  anchor?: RefObject<ResultAnchor | undefined>
  progress?: readonly SearchProgressMetric[]
  onStop: () => void
  onExit: () => void
}) {
  const reduced = useReducedMotion()
  const jumpId = useId()
  const [hasCard, setHasCard] = useState(false)
  const canJump = pending && partial && hasCard
  const stage = useRef<HTMLDivElement>(null)
  const [phase, setPhase] = useState<Phase>('S01')
  const theme: Theme = document.documentElement.dataset.theme === 'black' ? 'black' : 'white'
  const artwork = useSearchArtwork({ theme, phase: partial ? 'S04' : reduced ? 'S03' : phase, pending, reduced })

  useEffect(() => {
    const surface = results.current
    if (!pending || !partial || !surface) return
    // A channel can have candidates before it renders a page of actionable cards.
    const sync = () => setHasCard(Boolean(firstRenderedResult(surface)))
    sync()
    const observer = new MutationObserver(sync)
    observer.observe(surface, { childList: true, subtree: true })
    return () => observer.disconnect()
  }, [pending, partial, results])

  function viewFirstResult() {
    const card = firstRenderedResult(results.current)
    if (!card) return
    card.focus({ preventScroll: true })
    const bounds = card.getBoundingClientRect()
    if (bounds.top + bounds.height / 2 > window.innerHeight / 2) {
      card.scrollIntoView({ block: 'center', behavior: reduced ? 'instant' : 'smooth' })
    }
  }

  useEffect(() => {
    if (!pending || partial || reduced) return
    // Visual pacing only. None of these beats describe backend work or delay data.
    const trace = window.setTimeout(() => setPhase('S02'), 720)
    const explore = window.setTimeout(() => setPhase('S03'), 2180)
    const focus = window.setTimeout(() => setPhase('S04'), 3900)
    return () => { clearTimeout(trace); clearTimeout(explore); clearTimeout(focus) }
  }, [pending, partial, reduced])

  useLayoutEffect(() => {
    if (pending || !stage.current) return
    const previous = anchor?.current
    const preserve = previous?.element.isConnected ? previous : captureResultAnchor(results.current)
    return collapseLoadingFrame(stage.current, preserve, !reduced, onExit)
  }, [pending, reduced, results, anchor, onExit])

  const label = partial && hasCard ? kind === 'gallery' ? '먼저 찾은 사진이 있어요' : '먼저 찾은 물건이 있어요'
    : kind === 'gallery' ? '연결한 사진을 살펴보고 있어요'
      : kind === 'direct' ? '공개 정보를 찾아보고 있어요' : '비슷한 물건을 찾아보고 있어요'
  const subtitle = partial && hasCard ? '검색은 계속 진행돼요.'
    : theme === 'black' ? '기억나는 단서에서 시작해요.' : '작은 단서를 하나씩 이어봐요.'
  return <div className="mot-loading-frame" ref={stage} data-search-motion={pending ? 'pending' : 'exiting'}>
    <section className="mot-scene" aria-label="검색 상태" aria-hidden={!pending} inert={!pending}>
      <div className="mot-scene__landscape" ref={artwork} aria-hidden="true" />
      <div className="mot-scene__veil" aria-hidden="true" />
      <div className="mot-scene__caption">
        <div role="status" aria-live="polite">
          <p className="mot-scene__title">{canJump ? <label htmlFor={jumpId}>{label}</label> : label}</p>
          <p className="mot-scene__subtitle">{subtitle}</p>
        </div>
        {canJump && <button id={jumpId} type="button" className="button button--secondary mot-scene__jump"
          aria-label="먼저 살펴보기" onClick={viewFirstResult}>먼저 살펴보기 <ArrowDown aria-hidden="true" /></button>}
      </div>
      {progress && <div className="mot-scene__progress" aria-live="polite">
        <SearchProgressDetails metrics={progress} />
      </div>}
      <div className="mot-scene__actions">
        <button type="button" className="button button--secondary" disabled={!pending} onClick={onStop}>대기 중단</button>
      </div>
    </section>
  </div>
}

export function SearchMotion(props: Omit<Parameters<typeof SearchStage>[0], 'onExit'>) {
  const [retain, setRetain] = useState(props.pending)
  // Mark ownership before the first pending paint, so terminal results and exit coexist.
  if (props.pending && !retain) setRetain(true)
  const exit = useCallback(() => setRetain(false), [])
  return props.pending || retain ? <SearchStage {...props} onExit={exit} /> : null
}

export function SearchWaitStopped({ onRetry, retained = false, direct = false }: { onRetry: () => void; retained?: boolean; direct?: boolean }) {
  const retry = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => { retry.current?.focus({ preventScroll: true }) }, [])
  return <div className="mot-search-stopped" role="status">
    <p>검색 대기를 중단했어요.{retained && (direct ? ' 먼저 찾은 물건은 계속 볼 수 있어요.' : ' 먼저 찾은 사진은 계속 볼 수 있어요.')}</p>
    <button type="button" className="button button--secondary" ref={retry} onClick={onRetry}>다시 검색</button>
  </div>
}

function CompactArt({ partial }: { partial: boolean }) {
  const reduced = useReducedMotion()
  const theme: Theme = document.documentElement.dataset.theme === 'black' ? 'black' : 'white'
  const artwork = useSearchArtwork({ theme, phase: partial ? 'S04' : 'S02', pending: true, reduced })
  return <div className="mot-inline__art" aria-hidden="true"><div ref={artwork} /></div>
}

export function InlineSearchMotion({ label, detail, progress, exploratory = false, partial = false }: {
  label: string
  detail?: ReactNode
  progress?: readonly SearchProgressMetric[]
  exploratory?: boolean
  partial?: boolean
}) {
  return <div className="mot-inline" data-search-motion={exploratory ? 'explore' : 'inline'} role="status">
    {exploratory ? <CompactArt partial={partial} /> : <span className="mot-inline__light" aria-hidden="true" />}
    <span>{label}</span>
    {detail && <small>{detail}</small>}
    {progress && <SearchProgressDetails metrics={progress} />}
  </div>
}
