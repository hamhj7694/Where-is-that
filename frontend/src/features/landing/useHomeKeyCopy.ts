import { useLayoutEffect, useRef, useState } from 'react'
import { homeKeyCopies, type HomeKeyCopy, type HomeTheme } from './home-key-copies'

export function useHomeKeyCopy(theme: HomeTheme, isHome: boolean) {
  const [keyCopy, setKeyCopy] = useState<HomeKeyCopy>(() => homeKeyCopies[theme][0])
  const displayedTheme = useRef<HomeTheme | null>(null)
  const lastByTheme = useRef<Partial<Record<HomeTheme, string>>>({})

  useLayoutEffect(() => {
    if (!isHome) {
      displayedTheme.current = null
      return
    }
    if (displayedTheme.current === theme) return
    displayedTheme.current = theme

    const storageKey = 'dasichatda:home-key-copy:' + theme
    let previous = lastByTheme.current[theme]
    try {
      previous ??= sessionStorage.getItem(storageKey) ?? undefined
    } catch { /* Compare with the in-memory history if storage is unavailable. */ }

    const copies = homeKeyCopies[theme]
    const alternatives = copies.filter(copy => copy.id !== previous)
    const next = alternatives[Math.floor(Math.random() * alternatives.length)] ?? copies[0]
    lastByTheme.current[theme] = next.id
    try {
      sessionStorage.setItem(storageKey, next.id)
    } catch { /* The current page visit still has an in-memory selection. */ }
    setKeyCopy(next)
  }, [isHome, theme])

  return keyCopy
}
