import { useEffect, useState } from 'react'
import { Link, useLocation, useParams, useSearchParams, type Location } from 'react-router-dom'
import type { Candidate, CandidateLocation } from '../search/catalog-model'
import { LostFoundApiError, fetchLostFoundDetail, formatDescription, formatFoundDateTime, toCandidate, type LostFoundSource } from '../search/lostfound-api'
import { clearPublicCard, publicCardPreview } from './found-detail-preview'
import BookmarkButton from './BookmarkButton'
import { useRecentVisit } from '../discovery/RecentViews'
import PublicSearchClues from '../discovery/PublicSearchClues'
import { discoveryFlags } from '../discovery/flags'
import { currentDetailPath } from './bookmarks'
import { DemoNotice, EmptyState, LocationCard, NoPhoto, PageHeading, RetryButton } from './components'
import KakaoMapPanel from './KakaoMapPanel'
import { OFFICIAL_SEARCH_URL, safeReturn, sampleCandidates } from './data'
export { default as LostResults } from './LostSearchResults'

// The auth scope can remount this page on a direct visit. React Router keeps the
// same location object for that navigation. A new navigation gets a fresh request.
const detailByVisit = new WeakMap<Location, ReturnType<typeof fetchLostFoundDetail>>()

export function FoundDetail({ onUsePublicClues }: { onUsePublicClues?: (query: string) => void }) {
  const { source, id } = useParams()
  const visit = useLocation()
  const [preview] = useState(() => publicCardPreview(source + ':' + id))
  useEffect(() => { clearPublicCard(preview) }, [preview])
  const [locationState, setLocationState] = useState<'ready' | 'pending' | 'failed' | 'expired'>('ready')
  const [params] = useSearchParams()
  const [imageError, setImageError] = useState(false)
  const [detail, setDetail] = useState<Candidate | null>(null)
  const [loading, setLoading] = useState(source !== 'demo')
  const [error, setError] = useState<string | null>(null)
  const [reloadToken, setReloadToken] = useState(0)
  const fromDiscovery = discoveryFlags.publicFeed && params.get('back') === '/'
  const back = fromDiscovery ? '/' : safeReturn(params.get('back'), '/lost-found/results')
  const backLabel = fromDiscovery ? '홈으로' : '검색 결과로'
  const isDemo = source === 'demo'

  // Use the public record as soon as it arrives. Only coordinates may need a second request.
  useEffect(() => {
    if (isDemo || !source || !id) return
    const split = id.lastIndexOf(':')
    if (split < 0) { setError('상세 정보를 찾을 수 없어요.'); setLoading(false); return }
    let active = true
    setLoading(true)
    setError(null)
    const request = detailByVisit.get(visit) ?? fetchLostFoundDetail(
      source as LostFoundSource, id.slice(0, split), id.slice(split + 1), { location: 'defer' },
    )
    detailByVisit.set(visit, request)
    request.then(payload => {
      if (!active) return
      const record = toCandidate(payload, true)
      if (record.id !== source + ':' + id) throw new Error('선택한 물건의 상세 정보를 확인할 수 없어요.')
      setDetail(record)
      setLocationState(payload.locationPending ? 'pending' : 'ready')
      setLoading(false)
    }).catch((cause: unknown) => {
      if (!active) return
      detailByVisit.delete(visit)
      setError(cause instanceof Error && cause.message ? cause.message : '상세 정보를 불러오지 못했어요.')
      setLoading(false)
    })
    return () => { active = false }
  }, [isDemo, source, id, visit, reloadToken])

  useEffect(() => {
    if (locationState !== 'pending' || !detail?.source || !detail.atcId || !detail.fdSn) return
    const controller = new AbortController()
    const { signal } = controller
    fetchLostFoundDetail(detail.source as LostFoundSource, detail.atcId, detail.fdSn, { location: 'cached', signal })
      .then(payload => {
        if (signal.aborted) return
        const resolved = toCandidate(payload, true)
        if (resolved.id !== detail.id) { setLocationState('failed'); return }
        setDetail(resolved)
        setLocationState('ready')
      })
      .catch((cause: unknown) => {
        if (!signal.aborted) setLocationState(cause instanceof LostFoundApiError && cause.code === 'lostfound_cache_expired'
          ? 'expired' : 'failed')
      })
    return () => controller.abort()
  }, [detail, locationState])

  useRecentVisit('detail', !isDemo && !loading && !error && !!detail)
  if (isDemo) {
    const item = sampleCandidates.find(candidate => candidate.id === id)
    if (!item || params.get('state') === 'removed') return <main id="main-content" className="content-workspace"><PageHeading title="후보 상세" back={{ to: back, label: backLabel }} /><EmptyState title="이 기록을 확인할 수 없어요" description="검색 결과에서 다른 후보를 확인해 주세요." error><Link to={back} className="button button--primary">검색 결과로</Link></EmptyState></main>
    const mapState = params.get('location')
    const validMapStates = ['verified', 'address_only', 'ambiguous', 'missing', 'provider_error']
    const customLocation: CandidateLocation = mapState && validMapStates.includes(mapState) ? { status: mapState as CandidateLocation['status'], address: ['verified', 'address_only', 'provider_error'].includes(mapState) ? '샘플 주소 · 실제 주소가 아니에요' : null, ...(mapState === 'verified' ? { latitude: 0, longitude: 0 } : {}) } : item.location
    const hasPhoto = !!item.image && item.photoStatus === 'verified_photo' && params.get('state') !== 'no-photo' && !imageError
    const noPhoto = params.get('state') === 'no-photo' || item.photoStatus === 'no_photo'
    const bookmark = { id: 'lost:demo:' + item.id, kind: 'lost' as const, title: item.title, subtitle: item.category ? '샘플 분실물 · ' + item.category : '샘플 분실물', image: item.image ?? null, path: currentDetailPath() }
    return <main id="main-content" className="content-workspace"><PageHeading title={item.title} back={{ to: back, label: backLabel }} action={<BookmarkButton entry={bookmark} />} /><DemoNotice>샘플 기록 · 물품·기관·날짜는 예시예요.</DemoNotice>
      <div className="detail-layout"><div className="detail-photo">{hasPhoto ? <img src={item.image!} alt={item.title + ' 샘플 사진'} onError={() => setImageError(true)} /> : <NoPhoto unavailable={!noPhoto} message={imageError ? '사진을 불러오지 못했어요' : undefined} category={item.category} />}</div>
        <div><dl className="detail-facts">{[['물품 분류', item.category], ['색상', item.color], ['습득일', item.foundAt], ['습득 장소', item.foundPlace]].filter(([, value]) => value).map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl><p className="field__help">{item.description}</p><p className="storage-note">이 물건이 본인의 물건이 맞는지는 보관기관에 직접 연락하거나 방문해서 확인해 주세요.</p></div></div>
      <LocationCard item={item} location={customLocation} />
    </main>
  }

  const heading = <PageHeading title="후보 상세" back={{ to: back, label: backLabel }} />
  if (loading) return <DetailLoading preview={reloadToken ? undefined : preview} back={back} backLabel={backLabel} />
  if (error || !detail) return <main id="main-content" className="content-workspace lost-detail-page">{heading}<EmptyState title={error ?? '상세 정보를 찾을 수 없어요'} description="검색 결과에서 다른 후보를 확인해 주세요." error><RetryButton onClick={() => setReloadToken(token => token + 1)} /></EmptyState><Link to={back} className="button button--secondary">검색 결과로</Link></main>

  const item = detail
  const hasPhoto = !!item.image && item.photoStatus === 'verified_photo' && !imageError
  const bookmark = { id: 'lost:' + source + ':' + id, kind: 'lost' as const, title: item.title, subtitle: item.atcId ? '습득물 · ' + item.atcId : '습득물', image: item.image ?? null, path: currentDetailPath() }
  return <main id="main-content" className="content-workspace lost-detail-page"><PageHeading title={item.title} back={{ to: back, label: backLabel }} action={<BookmarkButton entry={bookmark} />} />
    <div className="detail-layout"><div className="detail-photo">{hasPhoto ? <img src={item.image!} alt={item.title + ' 사진'} onError={() => setImageError(true)} /> : <NoPhoto unavailable={item.photoStatus !== 'no_photo'} message={imageError ? '사진을 불러오지 못했어요' : undefined} category={[item.category, item.title].filter(Boolean).join(' ')} />}</div>
      <div><dl className="detail-facts">{[['물품 분류', item.category], ['색상', item.color], ['습득일시', formatFoundDateTime(item.foundAt, item.foundTime)], ['습득 장소', item.foundPlace], ['보관상태', item.custodyStatus], ['관리번호', item.atcId], ['연락처', item.tel]].filter(([, value]) => value).map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl><p className="field__help detail-description">{formatDescription(item.description)}</p><p className="storage-note">이 물건이 본인의 물건이 맞는지는 보관기관에 직접 연락하거나 방문해서 확인해 주세요.</p></div></div>
    <KakaoMapPanel item={item} locationState={locationState} onRetryLocation={() => {
      if (locationState === 'expired') {
        detailByVisit.delete(visit)
        setImageError(false)
        setReloadToken(token => token + 1)
      } else setLocationState('pending')
    }} />
    <div className="institution-note">
      <p>실제 보관 여부는 연락처로 문의 부탁드립니다.</p>
      <div className="institution-note__links">
        {item.mapUrl && <a href={item.mapUrl} target="_blank" rel="noreferrer">카카오맵에서 보기</a>}
        <a href={item.officialUrl ?? OFFICIAL_SEARCH_URL} target="_blank" rel="noreferrer">{item.officialUrl ? '공식 정보 확인' : '공식 검색 안내'}</a>
      </div>
    </div>
    {onUsePublicClues && <PublicSearchClues item={item} onApply={onUsePublicClues} />}
  </main>
}

function DetailLoading({ back, backLabel, preview }: {
  back: string; backLabel: string; preview?: ReturnType<typeof publicCardPreview>
}) {
  const [failed, setFailed] = useState(false)
  return <main id="main-content" className="content-workspace lost-detail-page lost-detail-page--loading" aria-busy="true">
    <PageHeading title={preview?.title || '후보 상세'} back={{ to: back, label: backLabel }} action={<span className="detail-loading__bookmark-slot" aria-hidden="true" />} />
    <p className={preview ? 'field__help' : 'visually-hidden'} role="status">{preview
      ? '검색 목록에서 본 물건이에요. 보관기관과 상세 정보를 확인하고 있어요.'
      : '분실물 상세 정보를 불러오고 있어요.'}</p>
    <div className="detail-layout detail-loading__layout">
      <div className="detail-photo">{preview?.image && !failed
        ? <img src={preview.image} alt={preview.title + ' 목록 사진'} onError={() => setFailed(true)} />
        : <span className="detail-loading__surface detail-loading__photo" aria-hidden="true" />}</div>
      <div className="detail-loading__facts" aria-hidden="true">
        {Array.from({ length: 7 }, (_, index) => <div className="detail-loading__fact" key={index}><span /><i /></div>)}
        <div className="detail-loading__description"><i /><i /><i /><i /></div>
        <div className="detail-loading__note"><i /><i /></div>
      </div>
    </div>
    <section className="map-panel detail-loading__map" aria-hidden="true">
      <div className="section-heading"><i /><span /></div>
      <div className="map-panel__grid">
        <div className="map-panel__map"><span className="detail-loading__surface" /></div>
        <div className="detail-loading__map-info"><i />
          {Array.from({ length: 4 }, (_, index) => <div className="detail-loading__fact" key={index}><span /><i /></div>)}
          <div className="detail-loading__route"><i /><i /><i /></div>
        </div>
      </div>
    </section>
    <div className="institution-note detail-loading__institution" aria-hidden="true"><i /><i /></div>
  </main>
}
