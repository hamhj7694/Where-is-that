import { createContext, useContext, useEffect, useState, type MouseEvent, type ReactNode } from 'react'
import type { BrowserScope } from '../auth/browser-scope'

const emptyReadIds: ReadonlySet<string> = new Set()
const ReadResultCards = createContext<{ ids: ReadonlySet<string>; markRead: (id: string) => void } | null>(null)

function readStoragePrefix(scope: BrowserScope) { return 'dasichatda:read-result:' + scope + ':' }

export function eraseReadResultCards(scope: BrowserScope) {
  const prefix = readStoragePrefix(scope)
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(prefix)) localStorage.removeItem(key)
    }
  } catch { /* Storage can be unavailable. */ }
}

function storedReadIds(prefix: string | null): ReadonlySet<string> {
  if (!prefix) return emptyReadIds
  try {
    return new Set(Object.keys(localStorage).filter(key => key.startsWith(prefix)).map(key => key.slice(prefix.length)))
  } catch { return emptyReadIds }
}

export function ReadResultCardsProvider({ scope, children }: { scope: BrowserScope | null; children: ReactNode }) {
  const prefix = scope ? readStoragePrefix(scope) : null
  const [ids, setIds] = useState(() => storedReadIds(prefix))

  useEffect(() => {
    if (!prefix) return
    const sync = (event: StorageEvent) => {
      if (event.storageArea !== localStorage) return
      if (event.key === null) { setIds(emptyReadIds); return }
      if (!event.key.startsWith(prefix)) return
      const id = event.key.slice(prefix.length)
      setIds(previous => {
        const next = new Set(previous)
        if (event.newValue === '1') next.add(id)
        else next.delete(id)
        return next
      })
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [prefix])

  function markRead(id: string) {
    if (!prefix || ids.has(id)) return
    // One marker per item lets tabs mark different cards without replacing each other's data.
    try { localStorage.setItem(prefix + id, '1') } catch { /* Keep the marker in this tab. */ }
    setIds(previous => previous.has(id) ? previous : new Set([...previous, id]))
  }

  return <ReadResultCards.Provider value={{ ids, markRead }}>{children}</ReadResultCards.Provider>
}

export function useResultCardRead(id: string) {
  const store = useContext(ReadResultCards)
  function activate(event: MouseEvent<HTMLAnchorElement>) {
    if (!event.defaultPrevented && (event.button === 0 || event.button === 1)) store?.markRead(id)
  }
  return { read: store?.ids.has(id) ?? false, activate }
}

export function useResultCardReadIds() {
  return useContext(ReadResultCards)?.ids ?? emptyReadIds
}

export function ResultReadBadge() {
  return <span className="result-card__badge result-card__badge--read">읽음</span>
}
