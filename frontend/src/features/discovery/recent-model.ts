import type { BrowserScope } from '../auth/browser-scope'

export type RecentKind = 'result' | 'detail'

export interface RecentTarget {
  key: string
  kind: RecentKind
  path: string
  label: string
  recordId?: string
}

export interface RecentEntry extends RecentTarget { viewedAt: number }

const MAX_AGE = 90 * 24 * 60 * 60 * 1000
const SAFE_ID = /^[a-zA-Z0-9_-]{1,100}$/

export function recentKey(scope: BrowserScope) { return 'dasichatda:recent:' + scope }

export function recentTarget(kind: RecentKind, pathname: string, search: string): RecentTarget | null {
  const params = new URLSearchParams(search)
  const record = params.get('record')
  const recordId = record && SAFE_ID.test(record) ? record : undefined
  const recordPath = recordId ? '?record=' + recordId : ''
  if (kind === 'result') {
    if (pathname === '/direct-search') return { key: 'direct', kind, path: pathname, label: '직접 찾기' }
    const mode = /^\/(gallery|lost-found)\/results(?:\/(combined|image|context))?$/.exec(pathname)?.[1]
    if (!mode || !recordId || params.get('view') === 'all') return null
    const label = mode === 'gallery' ? '갤러리 검색 결과' : '분실물 검색 결과'
    return { key: mode + ':' + recordId, kind, path: pathname + recordPath, label, recordId }
  }
  if (/^\/gallery\/photo\/[A-Za-z0-9_-]{1,100}$/.test(pathname)) {
    return { key: pathname, kind, path: pathname + recordPath, label: '갤러리 이미지', recordId }
  }
  if (/^\/lost-found\/item\/(police|portal)\/[A-Za-z0-9_-]{1,64}(?:%3A|:)\d{1,8}$/i.test(pathname)) {
    return { key: pathname.replace('%3a', '%3A').replace(':', '%3A'), kind, path: pathname, label: '공개 습득물' }
  }
  if (/^\/valuables\/[A-Za-z0-9_-]{1,100}$/.test(pathname) && pathname !== '/valuables/new') {
    return { key: pathname, kind, path: pathname, label: '보관한 물건' }
  }
  return null
}

export function readRecentEntries(value: unknown, now = Date.now()): RecentEntry[] {
  if (!Array.isArray(value)) return []
  const entries = value.flatMap((item): RecentEntry[] => {
    if (!item || (item.kind !== 'result' && item.kind !== 'detail') || typeof item.path !== 'string') return []
    if (typeof item.viewedAt !== 'number' || !Number.isFinite(item.viewedAt) || item.viewedAt < now - MAX_AGE || item.viewedAt > now) return []
    const [pathname, search = ''] = item.path.split('?')
    const target = recentTarget(item.kind, pathname, search)
    return target ? [{ ...target, viewedAt: item.viewedAt }] : []
  }).sort((a, b) => b.viewedAt - a.viewedAt)
  return (['result', 'detail'] as const).flatMap(kind => {
    const unique = new Set<string>()
    return entries.filter(entry => {
      if (entry.kind !== kind || unique.has(entry.key)) return false
      unique.add(entry.key)
      return true
    }).slice(0, 100)
  })
}
