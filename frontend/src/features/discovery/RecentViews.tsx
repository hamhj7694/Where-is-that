import { createContext, useCallback, useContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { useBrowserScope, type BrowserScope } from '../auth/browser-scope'
import type { SearchRecord } from '../search/history'
import type { GallerySource } from '../search/model'
import { EmptyState, PageHeading } from '../workspace/components'
import { localPhotoId, type Valuable } from '../workspace/data'
import { discoveryFlags } from './flags'
import { readRecentEntries, recentKey, recentTarget, type RecentEntry, type RecentKind, type RecentTarget } from './recent-model'

interface Store { enabled: boolean; entries: RecentEntry[] }
const inactive: Store = { enabled: false, entries: [] }

function readStore(scope: BrowserScope | null): Store {
  if (!scope || !discoveryFlags.recentViews) return inactive
  try {
    const saved = JSON.parse(localStorage.getItem(recentKey(scope)) ?? 'null')
    return saved?.enabled === true ? { enabled: true, entries: readRecentEntries(saved.entries) } : inactive
  } catch { return inactive }
}

export function eraseRecentViews(scope: BrowserScope) {
  try { localStorage.removeItem(recentKey(scope)) } catch { /* Storage can be unavailable. */ }
}

interface RecentContextValue extends Store {
  record: (target: RecentTarget) => void
  setEnabled: (enabled: boolean) => void
  forget: (kind: RecentKind, key?: string) => void
}
const RecentContext = createContext<RecentContextValue | null>(null)

export function RecentViewsProvider({ scope, children }: { scope: BrowserScope | null; children: ReactNode }) {
  const [store, setStore] = useState(() => readStore(scope))
  const current = useRef(store)
  const save = useCallback((next: Store) => {
    if (!scope || !discoveryFlags.recentViews) return
    current.current = next
    setStore(next)
    if (!next.enabled) { eraseRecentViews(scope); return }
    try { localStorage.setItem(recentKey(scope), JSON.stringify(next)) } catch { /* The current tab still works. */ }
  }, [scope])

  const record = useCallback((target: RecentTarget) => {
    const previous = current.current
    if (!previous.enabled) return
    const now = Date.now()
    save({ ...previous, entries: readRecentEntries([{ ...target, viewedAt: now }, ...previous.entries], now) })
  }, [save])

  function setEnabled(next: boolean) { save(next ? { ...current.current, enabled: true } : inactive) }
  function forget(kind: RecentKind, key?: string) {
    const previous = current.current
    save({ ...previous, entries: previous.entries.filter(entry => entry.kind !== kind || (key !== undefined && entry.key !== key)) })
  }

  return <RecentContext.Provider value={{ ...store, setEnabled, forget, record }}>{children}</RecentContext.Provider>
}

export function useRecentVisit(kind: RecentKind, ready: boolean) {
  const { pathname, search } = useLocation()
  const record = useContext(RecentContext)?.record
  useLayoutEffect(() => {
    if (!ready || !discoveryFlags.recentViews) return
    const target = recentTarget(kind, pathname, search)
    if (target) record?.(target)
  }, [kind, pathname, search, ready, record])
}

export default function RecentViews({ records, items, gallery, ready }: { records: SearchRecord[]; items: Valuable[]; gallery: GallerySource | null; ready: boolean }) {
  const scope = useBrowserScope()
  const store = useContext(RecentContext)
  const [kind, setKind] = useState<RecentKind>('result')
  const [limit, setLimit] = useState(10)
  if (!scope || !store || !ready) return <main id="main-content" className="content-workspace"><PageHeading title="최근 본" /><p role="status">기록을 불러오고 있어요.</p></main>

  function canReopen(entry: RecentEntry) {
    if (entry.recordId && !records.some(record => record.id === entry.recordId)) return false
    if (entry.path.startsWith('/valuables/')) return items.some(item => '/valuables/' + item.id === entry.path)
    if (entry.path.startsWith('/gallery/photo/')) {
      const localId = entry.path.split('?')[0].split('/').at(-1)
      const photos = entry.recordId ? records.find(record => record.id === entry.recordId)?.gallery?.files : gallery?.files
      return photos?.some(photo => localPhotoId(photo) === localId) ?? false
    }
    return true
  }

  const entries = readRecentEntries(store.entries).filter(entry => entry.kind === kind && canReopen(entry))
  function entryTitle(entry: RecentEntry) {
    if (entry.kind === 'result' && entry.recordId) return records.find(record => record.id === entry.recordId)?.draft.query.trim() || entry.label
    if (entry.path.startsWith('/valuables/')) return items.find(item => '/valuables/' + item.id === entry.path)?.name || entry.label
    return entry.label
  }
  return <main id="main-content" className="content-workspace recent-views">
    <PageHeading title="최근 본" description="이 브라우저에서 열어 본 검색 결과와 상세 페이지를 다시 열 수 있어요." />
    <label className="checkbox-row recent-views__setting">
      <input type="checkbox" checked={store.enabled} onChange={event => store.setEnabled(event.target.checked)} />최근 본 기록 저장
    </label>
    <p className="field__help">켜면 열린 화면을 90일간 저장해요. 끄면 이 범위의 최근 본 목록을 지워요.</p>
    {store.enabled && <>
      <div className="recent-views__tabs" role="group" aria-label="최근 본 화면 분류">
        <button type="button" className={'button ' + (kind === 'result' ? 'button--primary' : 'button--secondary')} aria-pressed={kind === 'result'}
          onClick={() => { setKind('result'); setLimit(10) }}>검색 결과</button>
        <button type="button" className={'button ' + (kind === 'detail' ? 'button--primary' : 'button--secondary')} aria-pressed={kind === 'detail'}
          onClick={() => { setKind('detail'); setLimit(10) }}>상세 페이지</button>
        {entries.length > 0 && <button type="button" className="button button--secondary recent-views__clear" onClick={() => store.forget(kind)}>이 목록 지우기</button>}
      </div>
      {entries.length ? <ul className="recent-views__list">{entries.slice(0, limit).map((entry, index) => <li key={entry.key}>
        <Link to={entry.path}><strong>{entryTitle(entry)}</strong><time dateTime={new Date(entry.viewedAt).toISOString()}>{new Date(entry.viewedAt).toLocaleString('ko-KR')}</time>{entry.key === 'direct' && <small>마지막 검색을 열어요.</small>}</Link>
        <button type="button" className="button button--secondary" aria-label={entry.label + ' ' + (index + 1) + ' 지우기'} onClick={() => store.forget(kind, entry.key)}>지우기</button>
      </li>)}</ul> : <EmptyState title={kind === 'result' ? '최근 본 검색 결과가 없어요' : '최근 본 상세 페이지가 없어요'} />}
      {entries.length > limit && <button type="button" className="button button--secondary" onClick={() => setLimit(value => value + 10)}>더 보기</button>}
    </>}
  </main>
}
