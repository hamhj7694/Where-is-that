import type { BrowserScope } from '../auth/browser-scope'
import type { SearchRecord } from '../search/history'
import type { Valuable } from '../workspace/data'
import type { PublicDiscoveryItem } from './public-feed'

export const PERSONAL_SIGNAL_LIMIT = 8
export type PersonalSource = { kind: 'valuable' | 'search'; id: string }
export interface PersonalPreference { enabled: boolean; sources: PersonalSource[]; hidden: string[] }
export const emptyPersonalPreference: PersonalPreference = { enabled: false, sources: [], hidden: [] }

export function personalKey(scope: BrowserScope) { return 'dasichatda:personal:' + scope }

export function personalPreference(value: unknown): PersonalPreference {
  if (!value || typeof value !== 'object' || !('enabled' in value) || value.enabled !== true) return emptyPersonalPreference
  const sources = 'sources' in value && Array.isArray(value.sources) ? value.sources : []
  const hidden = 'hidden' in value && Array.isArray(value.hidden) ? value.hidden : []
  return {
    enabled: true,
    sources: sources.filter((source): source is PersonalSource =>
      source && (source.kind === 'valuable' || source.kind === 'search') &&
      typeof source.id === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(source.id)
    ).map(source => ({ kind: source.kind, id: source.id })).slice(0, PERSONAL_SIGNAL_LIMIT),
    hidden: hidden.filter((id): id is string => typeof id === 'string' && /^(police|portal):[A-Za-z0-9_-]{1,64}:\d{1,8}$/.test(id)).slice(0, 40),
  }
}

export function selectedPersonalText(sources: PersonalSource[], valuables: Valuable[], records: SearchRecord[]) {
  return sources.flatMap(source => {
    if (source.kind === 'valuable') {
      const item = valuables.find(item => item.id === source.id)
      return item ? [{ text: item.name + ' ' + item.category, weight: 2 }] : []
    }
    const record = records.find(record => record.id === source.id && record.mode === 'lost')
    return record?.draft.query ? [{ text: record.draft.query, weight: 1 }] : []
  })
}

const ignoredTerms = new Set(['기억', '기억나는', '찾기', '찾아요', '분실물', '잃어버린', '물건', '있어요', '있는', '사진', '검색'])
function textTerms(text: string) {
  return new Set(text.normalize('NFKC').toLowerCase().match(/[\p{L}]{2,}/gu)?.filter(word => !ignoredTerms.has(word)).slice(0, 20) ?? [])
}

export function personalMatches(feed: PublicDiscoveryItem[], preference: PersonalPreference, signals: { text: string; weight: number }[]) {
  if (!preference.enabled) return []
  const hints = signals.slice(0, PERSONAL_SIGNAL_LIMIT).map(signal => ({ terms: textTerms(signal.text), weight: signal.weight }))
  return feed.slice(0, 12).flatMap(item => {
    if (preference.hidden.includes(item.id)) return []
    const terms = textTerms([item.title, item.category, item.color].join(' '))
    const matched = new Set<string>()
    let score = 0
    for (const hint of hints) {
      for (const word of terms) {
        if (!hint.terms.has(word)) continue
        score += hint.weight
        matched.add(word)
      }
    }
    return matched.size ? [{ item, score, terms: [...matched].slice(0, 3) }] : []
  }).sort((left, right) => right.score - left.score || right.item.foundAt.localeCompare(left.item.foundAt))
}
