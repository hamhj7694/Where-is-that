import { useId, useState, type ReactNode } from 'react'
import { Pagination } from './components'
import { filterInbox, stableArrivals } from './inbox-model'
import Modal from '../../components/Modal'

type Tab = 'new' | 'latest'

interface Props<T> {
  title: string
  addedItems: readonly T[]
  latestItems: readonly T[]
  unreadCount: number
  rankChanged?: boolean
  onApply: () => void
  itemKey: (item: T) => string
  renderItem: (item: T) => ReactNode
  searchText?: (item: T) => string
  gridClassName?: string
}

/** New results stay out of document flow; the dialog offers both arrivals and current rank. */
const PAGE_SIZE = 24

export function SearchCandidateInbox<T>({ title, addedItems, latestItems, unreadCount, rankChanged, onApply, itemKey, renderItem,
  searchText, gridClassName = 'gallery-result-grid' }: Props<T>) {
  const id = useId()
  const [open, setOpen] = useState(false)
  const [applied, setApplied] = useState(false)
  const [tab, setTab] = useState<Tab>('new')
  const [page, setPage] = useState(1)
  const [query, setQuery] = useState('')
  const [order, setOrder] = useState<string[]>([])
  const arrivals = open && searchText ? stableArrivals(addedItems, order, itemKey) : addedItems
  if (open && searchText && (order.length !== arrivals.length || arrivals.some((item, i) => itemKey(item) !== order[i]))) {
    setOrder(arrivals.map(itemKey))
  }
  const searchable = open && searchText && (latestItems.length > PAGE_SIZE || !!query)
  const visibleItems = filterInbox(tab === 'new' ? arrivals : latestItems, open ? query : '', searchText)
  const pages = Math.max(1, Math.ceil(visibleItems.length / PAGE_SIZE))
  const currentPage = Math.min(page, pages)
  const hasChanges = addedItems.length > 0 || !!rankChanged
  const ranks = open && (tab === 'new' || !!query.trim()) ? new Map(latestItems.map((item, index) => [itemKey(item), index + 1])) : null
  const label = unreadCount > 0 ? `새 후보 ${unreadCount.toLocaleString('ko-KR')}건`
    : addedItems.length > 0 ? '추가 후보 확인' : '최신 순위 보기'

  function selectTab(value: Tab) { setTab(value); setPage(1) }

  function reset() { setQuery(''); setOrder([]); setOpen(false) }

  return <>
    {hasChanges || open || applied
      ? <button type="button" className="search-candidate-inbox__trigger" aria-haspopup="dialog"
        aria-label={label + ' · ' + title} aria-expanded={open} onClick={event => { event.currentTarget.focus({ preventScroll: true }); selectTab(addedItems.length ? 'new' : 'latest'); setOpen(true) }}>{label}</button>
      : <span className="search-candidate-inbox__slot" aria-hidden="true" />}
    <Modal open={open} title={title} focusKey={id} className="search-candidate-inbox" onClose={reset}>
      <p className="search-candidate-inbox__intro">{searchable
        ? '후보함에서만 좁혀 볼 수 있어요. 반영하면 전체 최신 순위가 적용돼요.'
        : '결과를 반영하면 이 목록의 새 후보와 최신 순위가 검색 화면에 표시돼요.'}</p>
      <div className="search-candidate-inbox__tabs" role="group" aria-label={title}>
        <button type="button" aria-pressed={tab === 'new'} aria-controls={id + '-panel'}
          onClick={() => selectTab('new')}>새 후보 {addedItems.length.toLocaleString('ko-KR')}</button>
        <button type="button" aria-pressed={tab === 'latest'} aria-controls={id + '-panel'}
          onClick={() => selectTab('latest')}>최신 순위 {latestItems.length.toLocaleString('ko-KR')}</button>
      </div>
      {searchable && <div className="search-candidate-inbox__filter">
        <input type="search" aria-label="후보함에서 찾기" aria-controls={id + '-panel'} autoComplete="off"
          placeholder="물품명, 색상, 장소" value={query} onChange={event => { setQuery(event.target.value); setPage(1) }} />
        <span role="status">표시 {visibleItems.length.toLocaleString('ko-KR')}건</span>
      </div>}
      <div id={id + '-panel'} className="search-candidate-inbox__panel" key={tab + ':' + currentPage + ':' + query}>
        {visibleItems.length > 0
          ? <div className={gridClassName + ' search-candidate-inbox__grid'}>
            {open && visibleItems.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE).map((item, index) => (
              <div className="search-candidate-inbox__item" key={itemKey(item)}>
                <p>최신 순위 {ranks?.get(itemKey(item)) ?? ((currentPage - 1) * PAGE_SIZE + index + 1)}위</p>
                {renderItem(item)}
              </div>
            ))}
          </div>
          : <p className="search-candidate-inbox__empty">{query.trim() ? '조건에 맞는 후보가 없어요.' : '새 후보가 아직 없어요.'}</p>}
      </div>
      <div className="search-candidate-inbox__footer">
        {pages > 1 && <div className="search-candidate-inbox__pages" aria-label="후보함 페이지" role="group">
          {searchText ? <>
            <Pagination page={currentPage} pages={pages} onChange={setPage} inputId={id + '-jump'} />
            <span className="visually-hidden" role="status">{pages}페이지 중 {currentPage}페이지</span>
          </> : <>
            <button className="button button--secondary" type="button" disabled={currentPage === 1} onClick={() => setPage(currentPage - 1)}>이전</button>
            <span role="status">{currentPage} / {pages}</span>
            <button className="button button--secondary" type="button" disabled={currentPage === pages} onClick={() => setPage(currentPage + 1)}>다음</button>
          </>}
        </div>}
        <button type="button" className="button button--primary search-candidate-inbox__apply" disabled={!hasChanges}
          onClick={() => { onApply(); setApplied(true); reset() }}>검색 결과 반영하기</button>
      </div>
    </Modal>
  </>
}
