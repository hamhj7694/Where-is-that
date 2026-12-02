import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { ArrowLeft, ArrowRight, Pause, Play } from 'lucide-react'
import { Link } from 'react-router-dom'
import type { Theme } from '../../components/ThemeToggle'
import HomeVisual, { type HomeMotionControls } from '../landing/HomeVisual'
import { NoPhoto } from '../workspace/components'
import type { Valuable } from '../workspace/data'
import type { SearchRecord } from '../search/history'
import { usePersonalDiscovery } from './PersonalDiscovery'
import { personalMatches, selectedPersonalText } from './personal-model'
import { DISCOVERY_REFRESH_MS, fetchPublicFeed, publicDetailPath, type PublicDiscoveryFeed, type PublicDiscoveryItem } from './public-feed'
import '../../styles/discovery.css'

const POSITION = 'dasichatda:discovery-position'
const ROTATE_MS = 8000

function savedPosition() {
  try { return sessionStorage.getItem(POSITION) ?? '' } catch { return '' }
}

function DiscoveryPhoto({ item }: { item: PublicDiscoveryItem }) {
  const [failed, setFailed] = useState(false)
  let photo: URL | undefined
  if (item.photoStatus === 'verified_photo' && item.imageUrl && !failed) {
    try {
      const url = new URL(item.imageUrl, location.origin)
      const supported = url.protocol === 'https:' || (url.protocol === 'http:' && url.origin === location.origin)
      if (supported && !url.username && !url.password) photo = url
    } catch { /* Invalid feed URL uses the existing no-photo treatment. */ }
  }
  if (photo) return <img className="public-discovery__photo" src={photo.href} alt={item.title + ' 사진'}
    decoding="async" referrerPolicy="no-referrer" onError={() => setFailed(true)} />
  return <NoPhoto category={item.category} unavailable={item.photoStatus !== 'no_photo'}
    message={item.photoStatus === 'withheld' ? '사진은 공식 기록에서 확인해 주세요' : failed ? '사진 표시 오류' : undefined} />
}

export default function PublicDiscovery({ records, valuables, theme, homeMotion }: {
  records: SearchRecord[]
  valuables: Valuable[]
  theme: Theme
  homeMotion: HomeMotionControls
}) {
  const { preference, update } = usePersonalDiscovery()
  const [showPersonal, setShowPersonal] = useState(false)
  const [personalActive, setPersonalActive] = useState('')
  const personal = preference.enabled && showPersonal
  const [feed, setFeed] = useState<PublicDiscoveryFeed | null>(null)
  const [failure, setFailure] = useState('')
  const [retry, setRetry] = useState(0)
  const [active, setActive] = useState(savedPosition)
  const [paused, setPaused] = useState(false)
  const [focused, setFocused] = useState(false)
  const [hovered, setHovered] = useState(false)
  const [visible, setVisible] = useState(!document.hidden)
  const [reduced, setReduced] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches)
  const pointer = useRef<{ id: number; x: number; y: number } | null>(null)
  const dragged = useRef(false)
  const matches = useMemo(() => feed && preference.enabled
    ? personalMatches(feed.items, preference, selectedPersonalText(preference.sources, valuables, records)) : [],
  [feed, preference, records, valuables])
  const entries = useMemo(() => personal ? matches.map(match => match.item) : feed?.items ?? [], [personal, matches, feed])
  const index = Math.max(entries.findIndex(entry => entry.id === (personal ? personalActive : active)), 0)
  const item = entries[index]
  const reason = personal ? matches[index]?.terms : undefined
  const rotates = entries.length > 1 && !paused && !focused && !hovered && visible && !reduced

  useEffect(() => {
    const motion = matchMedia('(prefers-reduced-motion: reduce)')
    const visibility = () => setVisible(!document.hidden)
    const reducedMotion = () => setReduced(motion.matches)
    motion.addEventListener('change', reducedMotion)
    document.addEventListener('visibilitychange', visibility)
    return () => {
      motion.removeEventListener('change', reducedMotion)
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [])

  useEffect(() => {
    if (!visible) return
    const controller = new AbortController()
    const load = () => {
      setFailure('')
      void fetchPublicFeed(controller.signal).then(next => {
        if (!controller.signal.aborted) setFeed(next)
      }).catch((error: Error) => {
        if (!controller.signal.aborted) setFailure(error.message)
      })
    }
    const start = window.setTimeout(load, 0)
    const interval = window.setInterval(load, DISCOVERY_REFRESH_MS)
    return () => { controller.abort(); window.clearTimeout(start); window.clearInterval(interval) }
  }, [visible, retry])

  const select = useCallback((id: string) => {
    if (personal) { setPersonalActive(id); return }
    setActive(id)
    try { sessionStorage.setItem(POSITION, id) } catch { /* Position is optional. */ }
  }, [personal])

  useEffect(() => {
    if (!rotates) return
    const next = entries[(index + 1) % entries.length].id
    const timer = window.setTimeout(() => select(next), ROTATE_MS)
    return () => window.clearTimeout(timer)
  }, [entries, index, rotates, select])

  function move(direction: number) {
    if (entries.length < 2) return
    select(entries[(index + direction + entries.length) % entries.length].id)
  }

  function handleKey(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    move(event.key === 'ArrowRight' ? 1 : -1)
  }

  function handlePointerUp(event: PointerEvent<HTMLElement>) {
    const start = pointer.current
    pointer.current = null
    if (!start || event.pointerId !== start.id) return
    const change = event.clientX - start.x
    if (Math.abs(change) < 38 || Math.abs(change) < Math.abs(event.clientY - start.y)) return
    dragged.current = true
    move(change < 0 ? 1 : -1)
  }

  return <section className="public-discovery" aria-label="공개 습득물 발견" aria-roledescription="캐러셀"
    onFocusCapture={() => setFocused(true)} onBlurCapture={event => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false) }}
    onPointerEnter={event => { if (event.pointerType === 'mouse') setHovered(true) }} onPointerLeave={() => setHovered(false)}
    onKeyDown={handleKey}>
    <h2>{personal ? '내 단서와 닮은 물건' : '최근 습득된 물건'}</h2>
    {preference.enabled && <button type="button" className="button button--secondary public-discovery__mode" aria-pressed={personal}
      onClick={() => setShowPersonal(current => !current)}>{personal ? '공개 목록 보기' : '내 단서로 비교'}</button>}
    <HomeVisual theme={theme} controls={homeMotion}>{item ? (
      <Link className="public-discovery__object" to={publicDetailPath(item)} aria-label={item.title + ' 후보 상세'}
        draggable={false} onPointerDown={event => {
          dragged.current = false
          if (event.isPrimary && event.button === 0) pointer.current = { id: event.pointerId, x: event.clientX, y: event.clientY }
        }} onPointerUp={handlePointerUp} onPointerCancel={() => { pointer.current = null }}
        onClick={event => {
          if (dragged.current && event.detail > 0) { event.preventDefault(); dragged.current = false }
          else select(item.id)
        }}>
        <DiscoveryPhoto key={item.id + ':' + (item.imageUrl ?? '')} item={item} />
      </Link>
    ) : null}</HomeVisual>
    {item ? <>
      <div className="public-discovery__info" aria-live={rotates ? 'off' : 'polite'}>
        <div><h3>{item.title}</h3><p>{[item.foundAt, item.custodyName, item.source === 'police' ? '경찰청' : '포털기관'].filter(Boolean).join(' · ')}</p></div>
        <Link to={publicDetailPath(item)} onClick={() => select(item.id)}>후보 상세 <ArrowRight aria-hidden="true" size={16} /></Link>
      </div>
      {reason?.length ? <div className="public-discovery__reason">
        <p>공개 정보와 겹친 단서 · {reason.join(' · ')}</p>
        <button type="button" className="text-button" onClick={() => update({ ...preference, hidden: [item.id, ...preference.hidden] })}>후보 숨기기</button>
      </div> : null}
      <div className="public-discovery__controls">
        <button type="button" className="icon-button" aria-label="이전 물건" disabled={entries.length < 2} onClick={() => move(-1)}><ArrowLeft aria-hidden="true" /></button>
        <button type="button" className="icon-button" aria-label="다음 물건" disabled={entries.length < 2} onClick={() => move(1)}><ArrowRight aria-hidden="true" /></button>
        <span>{index + 1} / {entries.length}</span>
        <button type="button" className="icon-button public-discovery__pause" disabled={reduced || entries.length < 2} aria-label={paused ? '자동 전환 재개' : '자동 전환 정지'}
          onClick={() => setPaused(value => !value)}>{paused ? <Play aria-hidden="true" /> : <Pause aria-hidden="true" />}</button>
      </div>
      {feed && <p className="public-discovery__freshness">목록 확인 <time dateTime={feed.fetchedAt}>{new Date(feed.fetchedAt).toLocaleString('ko-KR')}</time>{(feed.stale || failure) && ' · 이전 목록'}{feed.partial && ' · 일부 출처 확인'}</p>}
    </> : <div className="public-discovery__placeholder" role="status">
      <p>{failure || (feed ? personal ? '지금 공개 목록에서 겹치는 단서를 찾지 못했어요.' : '확인한 범위에 공개된 물건이 없어요.' : '최근 공개 목록을 확인하고 있어요.')}</p>
      {failure && <button type="button" className="button button--secondary" onClick={() => setRetry(value => value + 1)}>다시 시도</button>}
      {feed && !failure && <Link className="button button--secondary" to={personal ? '/settings' : '/direct-search'}>{personal ? '비교할 단서 설정' : '직접 찾기'}</Link>}
    </div>}
  </section>
}
