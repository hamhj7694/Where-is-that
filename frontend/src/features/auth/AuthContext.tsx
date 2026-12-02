import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  completeKakaoLogin as completeKakaoRequest,
  deleteAccount as deleteAccountRequest,
  fetchMe,
  login as loginRequest,
  logout as logoutRequest,
  signup as signupRequest,
  startKakaoLogin,
  updateProfile as updateProfileRequest,
  type SignupInput,
} from './api'
import type { AuthUser } from './types'
import { deleteAccountGalleryHistory } from '../search/browser-history-store'

interface AuthValue {
  user: AuthUser | null
  authenticated: boolean
  ready: boolean
  sessionIssue: 'unavailable' | 'expired' | null
  refreshSession: (checkExpiration?: boolean) => Promise<void>
  signIn: (email: string, password: string) => Promise<void>
  signUp: (input: SignupInput) => Promise<void>
  signOut: () => Promise<void>
  beginKakaoLogin: (returnTo: string) => Promise<void>
  finishKakaoLogin: (code: string, state: string) => Promise<string>
  updateProfile: (nickname: string, profileImage: string) => Promise<void>
  deleteAccount: (confirmation: string) => Promise<void>
}

const AuthContext = createContext<AuthValue | null>(null)
const SESSION_CHANGED_KEY = 'geugeo-eodi:session-changed'

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null)
  const [ready, setReady] = useState(false)
  const [sessionIssue, setSessionIssue] = useState<AuthValue['sessionIssue']>(null)
  const revision = useRef(0)
  const logoutInFlight = useRef<Promise<void> | null>(null)

  const refreshSession = useCallback(async (checkExpiration = false) => {
    const current = ++revision.current
    if (!checkExpiration) setReady(false)
    try {
      const next = await fetchMe()
      if (current !== revision.current) return
      setUser(next)
      setSessionIssue(!next && checkExpiration ? 'expired' : null)
    } catch {
      if (current === revision.current) setSessionIssue('unavailable')
    } finally {
      if (current === revision.current) setReady(true)
    }
  }, [])

  useEffect(() => {
    const onSessionChange = (event: StorageEvent) => {
      if (event.key !== SESSION_CHANGED_KEY) return
      setUser(null)
      void refreshSession()
    }
    void refreshSession()
    window.addEventListener('storage', onSessionChange)
    return () => { revision.current++; window.removeEventListener('storage', onSessionChange) }
  }, [refreshSession])

  const setSession = useCallback((next: AuthUser | null) => {
    revision.current++
    setUser(next)
    setReady(true)
    setSessionIssue(null)
    // The signal lets other tabs recheck the session without storing user data.
    try { window.localStorage.setItem(SESSION_CHANGED_KEY, `${Date.now()}:${Math.random()}`) } catch { /* Storage is optional. */ }
  }, [])

  const signIn = useCallback(async (email: string, password: string) => {
    setSession(await loginRequest(email, password))
  }, [setSession])

  const signUp = useCallback(async (input: SignupInput) => {
    setSession(await signupRequest(input))
  }, [setSession])

  const signOut = useCallback(() => {
    if (logoutInFlight.current) return logoutInFlight.current
    const current = ++revision.current
    const task = logoutRequest().then(async () => {
      if (current === revision.current) setSession(null)
      else await refreshSession()
    }).finally(() => { logoutInFlight.current = null })
    logoutInFlight.current = task
    return task
  }, [refreshSession, setSession])

  const beginKakaoLogin = useCallback(async (returnTo: string) => {
    window.location.assign(await startKakaoLogin(returnTo))
  }, [])

  const finishKakaoLogin = useCallback(async (code: string, state: string) => {
    const result = await completeKakaoRequest(code, state)
    setSession(result.user)
    return result.returnTo
  }, [setSession])

  const updateProfile = useCallback(async (nickname: string, profileImage: string) => {
    const current = revision.current
    const next = await updateProfileRequest(nickname, profileImage)
    if (current === revision.current) setUser(next)
  }, [])

  const deleteAccount = useCallback(async (confirmation: string) => {
    await deleteAccountRequest(confirmation)
    setSession(null)
    if (user) void import('../search/browser-gallery-index')
      .then(({ clearBrowserGalleryIndex }) => clearBrowserGalleryIndex('account:' + user.id)).catch(() => {})
    if (user) void deleteAccountGalleryHistory(`account:${user.id}`).catch(() => undefined)
  }, [setSession, user])

  const value = useMemo<AuthValue>(() => ({
    user,
    authenticated: user !== null,
    ready,
    sessionIssue,
    refreshSession,
    signIn,
    signUp,
    signOut,
    beginKakaoLogin,
    finishKakaoLogin,
    updateProfile,
    deleteAccount,
  }), [user, ready, sessionIssue, refreshSession, signIn, signUp, signOut, beginKakaoLogin, finishKakaoLogin, updateProfile, deleteAccount])

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth(): AuthValue {
  const context = useContext(AuthContext)
  if (!context) throw new Error('useAuth는 AuthProvider 안에서만 사용할 수 있어요.')
  return context
}
