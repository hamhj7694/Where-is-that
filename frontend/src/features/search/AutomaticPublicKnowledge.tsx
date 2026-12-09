import { publicRequestCredentials } from './public-request'
import { useEffect, useRef, useState } from 'react'
import type { FoundItem } from './lostfound-api'

export interface KnowledgeAnnotation {
  contextScore?: number
  contextTier?: number
  photoSimilarity?: number | null
  featureSimilarity?: number | null
}

export interface KnowledgePatch {
  status: 'done'
  listing: string
  items: FoundItem[]
  annotations: Record<string, KnowledgeAnnotation>
  referenceCompared: number
}

export interface PreparedPublicKnowledge {
  status: 'ready'
  token: string
  canonical: string
  source: string
  visualHint?: string
}

function publicRows(candidates: readonly FoundItem[], compared?: ReadonlySet<string>) {
  return [...new Map(candidates.map(row => [row.id, row])).values()].slice(0, 120).map(row => ({
    id: row.id, name: (row.name ?? '').slice(0, 200), subject: (row.subject ?? '').slice(0, 1000),
    notes: (row.notes ?? '').slice(0, 1800), category: (row.category ?? '').slice(0, 100),
    color: (row.color ?? '').slice(0, 50), foundPlace: (row.foundPlace ?? '').slice(0, 200),
    imageUrl: (row.imageUrl ?? '').slice(0, 500), compared: !!compared?.has(row.id) || typeof row.visualScore === 'number',
  }))
}

async function request(path: string, payload: object, signal: AbortSignal, timeout = 20000) {
  const response = await fetch('/api/ai/public-knowledge/' + path, {
    method: 'POST', credentials: publicRequestCredentials, signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  })
  if (!response.ok) throw new Error('Public knowledge request failed')
  return response.json()
}

export async function preparePublicKnowledge(query: string, signal: AbortSignal): Promise<PreparedPublicKnowledge | null> {
  const result = await request('discover-auto', { query }, signal, 7500)
  return result.status === 'ready' ? result : null
}

export function mergeKnowledgeRows(rows: readonly FoundItem[], patch?: KnowledgePatch | null) {
  if (!patch) return rows
  const merged = new Map(rows.map(row => [row.id, row]))
  for (const extra of patch.items) {
    if (!merged.has(extra.id)) merged.set(extra.id, extra)
  }
  return [...merged.values()]
}

export function knowledgeVisual(annotations: KnowledgePatch['annotations'] | undefined, id: string) {
  return annotations?.[id]?.photoSimilarity ?? annotations?.[id]?.featureSimilarity ?? -1
}

/** Discover public evidence alongside the main search and use it once the candidates are available. */
export default function AutomaticPublicKnowledge({ query, filters, candidates, compared, ready, onApply, prepared }: {
  query: string
  filters: Record<string, string>
  candidates: readonly FoundItem[]
  compared?: ReadonlySet<string>
  ready: boolean
  onApply: (patch: KnowledgePatch) => void
  prepared?: PreparedPublicKnowledge
}) {
  const [fact, setFact] = useState<{ token: string; signal: AbortSignal } | null>(null)
  const applied = useRef<string | null>(null)
  const latest = useRef({ filters, candidates, compared, onApply })
  latest.current = { filters, candidates, compared, onApply }

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    if (prepared) {
      setFact({ token: prepared.token, signal })
      return () => controller.abort()
    }
    queueMicrotask(() => {
      if (signal.aborted) return
      // The service selects one public name before making any provider request.
      void request('discover-auto', { query }, signal).then(result => {
        if (!signal.aborted && result.status === 'ready') setFact({ token: result.token, signal })
      }).catch(() => { /* The main search continues. */ })
    })
    return () => controller.abort()
  }, [query, prepared])

  useEffect(() => {
    if (!ready || !fact || fact.signal.aborted || applied.current === fact.token) return
    applied.current = fact.token
    const { filters, candidates, compared } = latest.current
    void request('apply', {
      token: fact.token, query, filters, candidates: publicRows(candidates, compared),
    }, fact.signal).then(result => {
      if (!fact.signal.aborted && result.status === 'done') latest.current.onApply(result)
    }).catch(() => { /* The main search continues. */ })
  }, [fact, query, ready])

  return null
}
