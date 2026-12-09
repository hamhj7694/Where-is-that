import { publicRequestCredentials } from './public-request'
import { searchSignal } from './public-search-work'

export interface DescriptionDocument { id: string; text: string }

export async function scoreDescriptions(query: string, candidates: DescriptionDocument[], signal: AbortSignal) {
  const response = await fetch('/api/ai/search/rerank-descriptions-local', {
    method: 'POST', credentials: publicRequestCredentials, signal: searchSignal(signal, 10_000),
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query, candidates }),
  })
  if (!response.ok) throw new Error('Description comparison unavailable')
  const body = await response.json()
  const scores = new Map<string, number>()
  if (!body?.scores || Object.keys(body.scores).length !== candidates.length) throw new Error('Invalid description scores')
  for (const { id } of candidates) {
    const value = body.scores[id]
    if (!Object.hasOwn(body.scores, id) || !Number.isFinite(value)) throw new Error('Invalid description score')
    scores.set(id, value)
  }
  return scores
}

/** Exchange scored slots only. Dates, evidence tiers and all unscored positions stay intact. */
export function reorderDescriptionSlots<T extends { id: string }>(baseline: T[], scores: ReadonlyMap<string, number>,
  group: (item: T) => string): T[] {
  if (scores.size < 2) return baseline
  const slots = new Map<string, number[]>()
  baseline.forEach((item, index) => {
    if (!scores.has(item.id)) return
    const key = group(item)
    const indices = slots.get(key)
    if (indices) indices.push(index)
    else slots.set(key, [index])
  })
  const result = [...baseline]
  for (const indices of slots.values()) {
    const ordered = indices.map(index => baseline[index]).sort((a, b) => scores.get(b.id)! - scores.get(a.id)!)
    indices.forEach((index, offset) => { result[index] = ordered[offset] })
  }
  return result
}
