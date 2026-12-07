import { useLayoutEffect, useRef, useState } from 'react'
import { fillVisibleCandidateSlots } from './visible-candidate-slots'

interface Snapshot {
  key: string
  baselineIds: string[]
  addedIds: string[]
  baselineReady: boolean
}

export interface SearchCandidateUpdates {
  baselineIds: string[]
  addedIds: string[]
  baselineReady: boolean
  isAdded: (id: string) => boolean
  isPending: (id: string) => boolean
  applyLatest: (ids: Iterable<string>) => void
}

const storagePrefix = 'dasichatda:search-candidate-updates:v1:'

function storageKey(scope: string) {
  // Search text and filters stay out of browser storage; only a short scope hash is used.
  let hash = 2166136261
  for (let index = 0; index < scope.length; index += 1) {
    hash = Math.imul(hash ^ scope.charCodeAt(index), 16777619)
  }
  return storagePrefix + (hash >>> 0).toString(16)
}

function readSnapshot(key: string): Snapshot {
  try {
    const parsed = JSON.parse(sessionStorage.getItem(key) ?? 'null') as Partial<Snapshot> | null
    if (parsed?.key === key && Array.isArray(parsed.baselineIds) && Array.isArray(parsed.addedIds)) {
      return { key, baselineIds: parsed.baselineIds.filter((id): id is string => typeof id === 'string'),
        addedIds: parsed.addedIds.filter((id): id is string => typeof id === 'string'),
        baselineReady: parsed.baselineReady === true || parsed.baselineIds.length > 0 }
    }
  } catch { /* Session storage is optional. */ }
  return { key, baselineIds: [], addedIds: [], baselineReady: false }
}

/** Keep the first displayed batch stable and remember later arrivals through detail-page visits. */
export function useAddedSearchCandidates(scope: string, candidateIds: Iterable<string>, ready: boolean,
  initialBaselineIds?: Iterable<string>, capture = true, visibleCapacity = 0): SearchCandidateUpdates {
  const key = storageKey(scope)
  const incoming = [...candidateIds]
  const incomingKey = JSON.stringify(incoming)
  const seededBaseline = initialBaselineIds ? [...initialBaselineIds] : undefined
  const seededBaselineKey = seededBaseline ? JSON.stringify(seededBaseline) : ''
  const snapshotRef = useRef<Snapshot | null>(null)
  const [snapshot, setSnapshot] = useState(() => readSnapshot(key))
  const active = snapshot.key === key ? snapshot : readSnapshot(key)

  useLayoutEffect(() => {
    const current = snapshotRef.current?.key === key ? snapshotRef.current : readSnapshot(key)
    if (!ready || (!current.baselineReady && !capture)) {
      snapshotRef.current = current
      if (snapshot.key !== key) setSnapshot(current)
      return
    }

    const baselineIds = current.baselineReady ? current.baselineIds : (seededBaseline ?? incoming)
    const baseline = new Set(baselineIds)
    const added = new Set(current.addedIds)
    for (const id of incoming) if (!baseline.has(id)) added.add(id)
    const visibleIds = visibleCapacity > 0 && current.baselineReady
      ? fillVisibleCandidateSlots(baselineIds, incoming, visibleCapacity) : baselineIds
    const next = { key, baselineIds: visibleIds, addedIds: [...added], baselineReady: true }
    snapshotRef.current = next
    if (JSON.stringify(next) !== JSON.stringify(current)) {
      try { sessionStorage.setItem(key, JSON.stringify(next)) } catch { /* Session storage is optional. */ }
      setSnapshot(next)
    } else if (snapshot.key !== key) setSnapshot(next)
  }, [capture, incomingKey, key, ready, seededBaselineKey, snapshot.key, visibleCapacity])

  const added = new Set(active.addedIds)
  const baseline = new Set(active.baselineIds)
  function applyLatest(ids: Iterable<string>) {
    const next = { ...active, baselineIds: [...new Set(ids)], baselineReady: true }
    snapshotRef.current = next
    try { sessionStorage.setItem(key, JSON.stringify(next)) } catch { /* Session storage is optional. */ }
    setSnapshot(next)
  }
  return { baselineIds: active.baselineIds, addedIds: active.addedIds, baselineReady: active.baselineReady,
    isAdded: id => added.has(id), isPending: id => added.has(id) && !baseline.has(id), applyLatest }
}
