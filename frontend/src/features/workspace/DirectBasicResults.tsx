import { useMemo, useState, type ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'
import { foundCandidateId, toCandidate, type FoundItem } from '../search/lostfound-api'
import { Pagination, RetryButton } from './components'
import { SearchCandidateInbox } from './SearchCandidateInbox'
import { useResultCardReadIds } from './ReadResultCards'
import type { SearchCandidateUpdates } from './useAddedSearchCandidates'

const BASIC_RESULTS_PAGE_SIZE = 12
const DESKTOP_PREVIEW_COUNT = 4
const MOBILE_PREVIEW_COUNT = 2

export default function DirectBasicResults({ items, latestItems, loading, failed, partial, fallback, stopped, viewKey, unrestrictedDates, retry, renderCard, candidateUpdates }: {
  items: FoundItem[]
  latestItems: FoundItem[]
  loading: boolean
  failed: boolean
  partial: boolean
  fallback: string
  stopped: boolean
  viewKey: string
  unrestrictedDates?: boolean
  retry: () => void
  renderCard: (item: ReturnType<typeof toCandidate>, added: boolean) => ReactNode
  candidateUpdates: SearchCandidateUpdates
}) {
  const [view, setView] = useState(() => {
    try {
      const stored = sessionStorage.getItem(viewKey)
      if (stored) return JSON.parse(stored) as { page: number; expanded: boolean }
    } catch { /* Browser storage is optional. */ }
    return { page: 1, expanded: false }
  })
  const { expanded } = view
  const byId = useMemo(() => new Map(latestItems.map(item => [foundCandidateId(item), item])), [latestItems])
  const displayIds = candidateUpdates.baselineReady ? candidateUpdates.baselineIds : items.map(foundCandidateId)
  const displayedItems = displayIds.flatMap(id => {
    const item = byId.get(id)
    return item ? [item] : []
  })
  const addedItems = latestItems.filter(item => candidateUpdates.isPending(foundCandidateId(item)))
  const rankChanged = candidateUpdates.baselineReady && (displayIds.length !== latestItems.length
    || latestItems.some((item, index) => foundCandidateId(item) !== displayIds[index]))
  const readIds = useResultCardReadIds()
  const unreadAddedCount = addedItems.filter(item => !readIds.has('found:' + foundCandidateId(item))).length
  const pages = Math.ceil(displayedItems.length / BASIC_RESULTS_PAGE_SIZE)
  const page = Math.max(1, Math.min(view.page, pages))
  const visible = expanded
    ? displayedItems.slice((page - 1) * BASIC_RESULTS_PAGE_SIZE, page * BASIC_RESULTS_PAGE_SIZE)
    : displayedItems.slice(0, DESKTOP_PREVIEW_COUNT)
  const resultCount = items.length.toLocaleString('ko-KR') + '건'
  function changeView(next: typeof view) {
    setView(next)
    try { sessionStorage.setItem(viewKey, JSON.stringify(next)) } catch { /* Browser storage is optional. */ }
  }

  return <section className="direct-basic-results" data-search-passive-results aria-labelledby="direct-basic-results-title">
    <div className="direct-basic-results__heading">
      <h2 id="direct-basic-results-title">일반 검색 결과</h2>
      <span className="direct-basic-results__status" role="status">
        {unrestrictedDates && '기간 미지정 · '}
        {fallback && `‘${fallback}’ · `}
        {items.length > 0 || (!loading && !failed && !stopped) ? resultCount : null}
        {failed ? (items.length ? ' · 일부 결과만 확인했어요.' : '불러오지 못했어요.')
          : partial ? ' · 일부 출처 조회 실패' : null}
      </span>
      <span className="direct-basic-results__retry-slot">{failed && !stopped
        ? <RetryButton label="일반 검색 다시 시도" onClick={retry} />
        : <span aria-hidden="true" />}</span>
    <div className="direct-basic-results__actions">
      <SearchCandidateInbox key={viewKey} title="일반 검색 새 후보" addedItems={addedItems} latestItems={latestItems} unreadCount={unreadAddedCount}
        rankChanged={rankChanged} onApply={() => candidateUpdates.applyLatest(latestItems.map(foundCandidateId))} itemKey={foundCandidateId}
        gridClassName="gallery-result-grid direct-search__grid direct-basic-results__grid"
        renderItem={item => renderCard(toCandidate(item), candidateUpdates.isAdded(foundCandidateId(item)))} />
      {displayedItems.length > MOBILE_PREVIEW_COUNT ? <button type="button"
        className={'button button--secondary direct-basic-results__toggle' + (displayedItems.length <= DESKTOP_PREVIEW_COUNT ? ' direct-basic-results__toggle--mobile' : '')}
        aria-expanded={expanded} aria-controls="direct-basic-results-grid" onClick={() => changeView({ page: 1, expanded: !expanded })}>
        <span className="visually-hidden">일반 검색 결과 </span>{expanded ? '접기' : '더 보기'}<ChevronDown aria-hidden="true" />
      </button> : null}
      {displayedItems.length <= DESKTOP_PREVIEW_COUNT && <span className={'direct-basic-results__toggle-slot'
        + (displayedItems.length > MOBILE_PREVIEW_COUNT ? ' direct-basic-results__toggle-slot--desktop' : '')} aria-hidden="true" />}
    </div>
    </div>
    {visible.length > 0 && <div id="direct-basic-results-grid"
      className={'gallery-result-grid direct-search__grid direct-basic-results__grid' + (expanded ? '' : ' direct-basic-results__grid--preview')}>
      {visible.map(item => renderCard(toCandidate(item), candidateUpdates.isAdded(foundCandidateId(item))))}
    </div>}
    {expanded && pages > 1 && <Pagination page={page} pages={pages} onChange={next => changeView({ ...view, page: next })} inputId="direct-basic-results-page" />}
  </section>
}
