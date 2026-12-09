import { useEffect, useLayoutEffect, useState, type ReactNode } from 'react'
import { useLocation } from 'react-router-dom'
import { createDiagnostics, DiagnosticsContext, screenFor } from './diagnostics'

export default function DiagnosticsProvider({ children }: { children: ReactNode }) {
  const [store] = useState(createDiagnostics)
  const { pathname } = useLocation()
  const screen = screenFor(pathname)
  useLayoutEffect(() => { store.add({ screen, action: 'page' }) }, [store, screen, pathname])
  useEffect(() => {
    const error = () => store.add({ screen, action: 'runtime-error' })
    window.addEventListener('error', error)
    window.addEventListener('unhandledrejection', error)
    return () => {
      window.removeEventListener('error', error)
      window.removeEventListener('unhandledrejection', error)
    }
  }, [store, screen])
  return <DiagnosticsContext.Provider value={store}>{children}</DiagnosticsContext.Provider>
}
