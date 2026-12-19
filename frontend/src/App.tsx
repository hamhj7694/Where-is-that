import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom'
import { Camera, ChevronRight, CircleHelp, Clock3, FolderOpen, History, Images, LogOut, Menu, Search, Settings, SlidersHorizontal, UserRound } from 'lucide-react'
import Modal from './components/Modal'
import BugReportButton from './features/feedback/BugReportButton'
import DiagnosticsProvider from './features/feedback/DiagnosticsProvider'
import { useRecordEvent } from './features/feedback/diagnostics'
import { startVisitCounter } from './features/feedback/visits'
import ThemeToggle, { type Theme } from './components/ThemeToggle'
import { accountLoadMessage, ContentApiError, fetchValuables, putValuable, deleteValuable, viewValuable } from './features/account/api'
import { deserializeValuable, serializeValuable } from './features/account/content'
import SearchComposer from './features/search/SearchComposer'
import SearchExample from './features/search/SearchExample'
import GalleryPreview from './features/search/GalleryPreview'
import GalleryConnection from './features/search/GalleryConnection'
import { clearGalleryRankSnapshot, clearLostResultsSnapshot, createSearchRecord, overwriteGallerySearch, overwriteLostSearch, recordPath, refineGalleryRecord, refineLostRecord, removeSearchRecord, resolveGalleryAssistant, resolveLostAssistant, updateSearchAssistant, type GalleryRankSnapshot, type SearchRecord } from './features/search/history'
import useBrowserHistory from './features/search/useBrowserHistory'
import { galleryRankSignature, uniqueGalleryItems, type GalleryAssistantState } from './features/search/gallery-search-model'
import { copy } from './features/search/copy'
import { appendGallery, collectGallery, getReferencePhotos, getReferencePhotoViews, isImageFile, MAX_LOST_REFERENCE_PHOTOS, publicSearchDraft, snapshotSearchDraft, validateSearch, type GallerySource, type ReferencePhotoView, type SearchDraft, type SearchMode } from './features/search/model'
import { canUseLostReferenceSearch, LOST_REFERENCE_UNAVAILABLE, LostReferenceRun } from './features/search/lost-reference-run'
import { isLostReferenceResultPath } from './features/search/lost-result-model'
import { loadGallery, saveGallery } from './features/search/gallery-store'
import { prepareGallerySelection } from './features/search/gallery-deduplication'
import type { GalleryImportOptions, GalleryImportResult } from './features/search/useGalleryImport'
import { prepareFileLocations, rememberFileLocations, rememberNativeFileLocations, type FileLocationAssignment } from './features/search/file-location-model'
import { flushPendingBookmarks } from './features/workspace/bookmarks'
import HomeCover from './features/landing/HomeCover'
import UsageGuide from './features/landing/UsageGuide'
import type { HomeEntry, HomeMotionControls, HomeVisualHandle } from './features/landing/HomeVisual'
import { useHomeKeyCopy } from './features/landing/useHomeKeyCopy'
import type { HomeKeyCopy } from './features/landing/home-key-copies'
import { discoveryFlags } from './features/discovery/flags'
import PublicDiscovery from './features/discovery/PublicDiscovery'
import { RecentViewsProvider } from './features/discovery/RecentViews'
import { ReadResultCardsProvider } from './features/workspace/ReadResultCards'
import WorkspaceRouter from './features/workspace/WorkspaceRouter'
import { useAuth } from './features/auth/AuthContext'
import { browserScope, type BrowserScope } from './features/auth/browser-scope'
import { initialValuables, localPhotoId, type AppPhoto, type Valuable } from './features/workspace/data'
import RouteTransition from './features/motion/RouteTransition'
import './styles/pages.css'

const modePaths = { gallery: '/gallery', lost: '/lost-found' } as const
const modeTabOrder = ['lost', 'gallery'] as const
const LAST_SEARCH_PATH_KEY = 'geugeo-eodi:last-search-path'
const LAST_DIRECT_SEARCH_PATH_KEY = 'geugeo-eodi:last-direct-search-path'
const USAGE_GUIDE_HIDDEN_UNTIL_KEY = 'dasichatda:usage-guide-hidden-until'
type Overlay = 'menu' | 'account-menu' | 'logout' | 'disconnect' | 'guide' | null
type AccountSnapshot = { userId: number }
type LostResultPhotos = { recordId: string; scope: BrowserScope; photos: File[]; photoViews: ReferencePhotoView[] }

function readLastSearchPath(): '/gallery' | '/lost-found' {
  try { return window.localStorage.getItem(LAST_SEARCH_PATH_KEY) === '/lost-found' ? '/lost-found' : '/gallery' } catch { return '/gallery' }
}

function readLastDirectSearchPath(scope: BrowserScope | null): string {
  if (!scope) return '/direct-search'
  try {
    const value = window.localStorage.getItem(LAST_DIRECT_SEARCH_PATH_KEY + ':' + scope)
    return value && value.startsWith('/direct-search') ? value : '/direct-search'
  } catch { return '/direct-search' }
}

export default function App() {
  const { ready, user } = useAuth()
  const { pathname } = useLocation()
  // Let a reviewer open /privacy first and opt out before the first visit.
  const trackVisits = import.meta.env.PROD && !/^\/(privacy|preview|pipeline)(\/|$)/.test(pathname)
  useEffect(() => {
    if (trackVisits) return startVisitCounter()
  }, [trackVisits])
  const [theme, setTheme] = useState<Theme>(() => document.documentElement.dataset.theme === 'black' ? 'black' : 'white')
  const isHome = pathname === '/'
  const homeKeyCopy = useHomeKeyCopy(theme, isHome)
  const homeVisual = useRef<HomeVisualHandle>(null)
  const [homePaused, setHomePaused] = useState(false)
  const [homeEntry, setHomeEntry] = useState<HomeEntry | null>(() => isHome ? { theme, cancelled: false } : null)
  const [guideClosedForVisit, setGuideClosedForVisit] = useState(false)
  const [guideHiddenToday, setGuideHiddenToday] = useState(() => {
    try {
      const storedUntil = Number(localStorage.getItem(USAGE_GUIDE_HIDDEN_UNTIL_KEY))
      return Number.isFinite(storedUntil) && Date.now() < storedUntil
    } catch { return false }
  })
  const autoShowGuide = ready && !user && isHome && !guideClosedForVisit && !guideHiddenToday

  function updateGuideVisibilityToday(hideToday: boolean) {
    setGuideHiddenToday(hideToday)
    try {
      if (hideToday) localStorage.setItem(USAGE_GUIDE_HIDDEN_UNTIL_KEY, String(new Date().setHours(24, 0, 0, 0)))
      else localStorage.removeItem(USAGE_GUIDE_HIDDEN_UNTIL_KEY)
    } catch { /* The preference still applies for this visit. */ }
  }

  // Give this visit one clock before the home artwork mounts. Account remounts share it.
  if (isHome !== Boolean(homeEntry)) setHomeEntry(isHome ? { theme, cancelled: false } : null)

  useLayoutEffect(() => {
    if (homeEntry && homeEntry.theme !== theme) homeEntry.cancelled = true
  }, [homeEntry, theme])

  useEffect(() => {
    if (!isHome) return
    function restoreHome(event: PageTransitionEvent) {
      if (event.persisted) setHomeEntry({ theme, cancelled: false })
    }
    window.addEventListener('pageshow', restoreHome)
    return () => window.removeEventListener('pageshow', restoreHome)
  }, [isHome, theme])

  const homeMotion: HomeMotionControls = {
    visual: homeVisual,
    entry: homeEntry,
    paused: homePaused,
    togglePause: () => setHomePaused(value => !value),
  }
  // Keep the OAuth callback mounted until it redirects to the signed-in workspace.
  const scope = ready && !pathname.startsWith('/auth/') ? browserScope(user?.id ?? null) : null
  return <>
    <RecentViewsProvider key={scope ?? 'auth'} scope={scope}>
      <ReadResultCardsProvider scope={scope}>
        <DiagnosticsProvider><WorkspaceApp scope={scope} theme={theme} onThemeChange={setTheme} homeKeyCopy={homeKeyCopy} homeMotion={homeMotion}
          autoShowGuide={autoShowGuide} onGuideDismiss={() => setGuideClosedForVisit(true)} guideHiddenToday={guideHiddenToday} onGuideHiddenTodayChange={updateGuideVisibilityToday} /></DiagnosticsProvider>
      </ReadResultCardsProvider>
    </RecentViewsProvider>
    <RouteTransition theme={theme} paused={homePaused} homeVisual={homeVisual} />
  </>
}

function WorkspaceApp({ scope, theme, onThemeChange, homeKeyCopy, homeMotion, autoShowGuide, onGuideDismiss, guideHiddenToday, onGuideHiddenTodayChange }: {
  scope: BrowserScope | null
  theme: Theme
  onThemeChange: (theme: Theme) => void
  homeKeyCopy: HomeKeyCopy
  homeMotion: HomeMotionControls
  autoShowGuide: boolean
  onGuideDismiss: () => void
  guideHiddenToday: boolean
  onGuideHiddenTodayChange: (checked: boolean) => void
}) {
  const { pathname, search, key: locationKey } = useLocation()
  const recordEvent = useRecordEvent()
  const navigate = useNavigate()
  const mode: SearchMode = pathname.startsWith('/lost-found') ? 'lost' : 'gallery'
  const [lastSearchPath, setLastSearchPath] = useState<'/gallery' | '/lost-found'>(readLastSearchPath)
  const [lastDirectSearchPath, setLastDirectSearchPath] = useState(() => readLastDirectSearchPath(scope))
  const isHome = pathname === '/'
  const isInputPage = pathname.replace(/\/+$/, '') === modePaths[mode]
  // 상세 페이지가 직접 찾기에서 열렸으면 헤더도 직접 찾기 흐름으로 표시한다.
  const fromDirectSearch = new URLSearchParams(search).get('back')?.startsWith('/direct-search') ?? false
  const [drafts, setDrafts] = useState<Record<SearchMode, SearchDraft>>({ gallery: { query: '', photo: null }, lost: { query: '', photo: null } })
  const lostReference = useRef<LostReferenceRun | null>(null)
  const [lostResultPhotos, setLostResultPhotos] = useState<LostResultPhotos | null>(null)
  const currentBoundary = useRef({ scope, locationKey })
  const [errors, setErrors] = useState<Record<SearchMode, string>>({ gallery: '', lost: '' })
  const [storedGallery, setStoredGallery] = useState<GallerySource | null | undefined>(undefined)
  const [galleryLoaded, setGalleryLoaded] = useState(false)
  const [galleryChanged, setGalleryChanged] = useState(false)
  const browserHistory = useBrowserHistory(scope)
  const searchSubmitted = useRef(false)
  const [autoRankRecordId, setAutoRankRecordId] = useState<string | null>(null)
  const [galleryRankSeed, setGalleryRankSeed] = useState(0)
  const [galleryError, setGalleryError] = useState('')
  const [showGalleryManager, setShowGalleryManager] = useState(false)
  const [overlay, setOverlay] = useState<Overlay>(null)
  const [logoutBusy, setLogoutBusy] = useState(false)
  const [logoutError, setLogoutError] = useState('')
  const [announcement, setAnnouncement] = useState('')
  const { user, authenticated: session, ready, signOut, refreshSession } = useAuth()
  const [items, setItems] = useState<Valuable[]>(initialValuables)
  const [contentError, setContentError] = useState('')
  const [accountLoadError, setAccountLoadError] = useState('')
  const [accountLoadAttempt, setAccountLoadAttempt] = useState(0)
  const loadedAccount = useRef<AccountSnapshot | null>(null)
  const accountWrites = useRef(Promise.resolve())
  const [settledUserId, setSettledUserId] = useState<number | null>(null)
  const accountLoading = !!user && settledUserId !== user.id
  const historyReady = ready && browserHistory.ready
  const records = [...browserHistory.records].sort((a, b) => b.createdAt - a.createdAt)
  const gallery = storedGallery ?? null
  const textarea = useRef<HTMLTextAreaElement>(null)
  const draft = drafts[mode]
  const error = errors[mode]
  const needsGallery = mode === 'gallery' && (!gallery || showGalleryManager)
  const showGalleryConnectionGuide = mode === 'gallery' && galleryLoaded && !gallery
  const guideOpen = overlay === 'guide' || (autoShowGuide && overlay === null)

  function closeGuide() {
    onGuideDismiss()
    setOverlay(null)
  }

  function changeGuideHiddenToday(checked: boolean) {
    setOverlay('guide')
    onGuideHiddenTodayChange(checked)
  }

  useEffect(() => {
    if (isHome) document.title = '다시찾다. — 내 사진 · 내 물건 찾기'
    else if (isInputPage) document.title = copy[mode].name + ' — 다시찾다.'
    window.scrollTo(0, 0)
  }, [mode, isHome, isInputPage, pathname])

  useEffect(() => { searchSubmitted.current = false }, [locationKey])

  useLayoutEffect(() => {
    const changedScope = currentBoundary.current.scope !== scope
    currentBoundary.current = { scope, locationKey }
    const reference = lostReference.current
    if (reference && (reference.scope !== scope || (
      locationKey !== reference.sourceKey
      && !((pathname === '/lost-found/results' || pathname.startsWith('/lost-found/results/'))
        && new URLSearchParams(search).get('record') === reference.recordId)
    ))) {
      reference.release()
      lostReference.current = null
    }
    if (changedScope) setDrafts(previous => getReferencePhotos(previous.lost).length
      ? { ...previous, lost: publicSearchDraft(previous.lost) } : previous)
    setLostResultPhotos(previous => previous && previous.scope === scope
      && isLostReferenceResultPath(pathname, search, previous.recordId) ? previous : null)
  }, [locationKey, pathname, scope, search])
  useEffect(() => () => lostReference.current?.release(), [])

  // 해제 예정으로 남아 있던 북마크는 페이지를 떠날 때 정리한다.
  useEffect(() => { if (scope) flushPendingBookmarks(scope) }, [pathname, search, scope])

  useEffect(() => {
    const next = pathname.startsWith('/lost-found') ? '/lost-found' : pathname.startsWith('/gallery') ? '/gallery' : null
    if (!next || next === lastSearchPath) return
    setLastSearchPath(next)
    try { window.localStorage.setItem(LAST_SEARCH_PATH_KEY, next) } catch { /* Storage is optional; in-memory state still works. */ }
  }, [pathname, lastSearchPath])

  // 직접 찾기의 페이지·검색 조건을 기억해 헤더로 다시 들어와도 유지한다.
  useEffect(() => {
    if (pathname !== '/direct-search' || !scope) return
    const next = pathname + search
    if (next === lastDirectSearchPath) return
    setLastDirectSearchPath(next)
    try { window.localStorage.setItem(LAST_DIRECT_SEARCH_PATH_KEY + ':' + scope, next) } catch { /* Storage is optional. */ }
  }, [pathname, search, lastDirectSearchPath, scope])

  // 연결한 폴더·사진은 브라우저에 보관해 페이지 이동과 새로고침 후에도 되살린다.
  useEffect(() => {
    if (!scope) return
    let active = true
    void loadGallery(scope).then(source => {
      if (!active) return
      setStoredGallery(source)
      setGalleryLoaded(true)
    })
    return () => { active = false }
  }, [scope])

  useEffect(() => {
    if (!scope || !galleryChanged || storedGallery === undefined) return
    const controller = new AbortController()
    void saveGallery(scope, storedGallery, controller.signal)
    return () => controller.abort()
  }, [scope, galleryChanged, storedGallery])

  useEffect(() => {
    if (!scope || !user) return
    const controller = new AbortController()
    loadedAccount.current = null
    void fetchValuables(user.id, controller.signal).then(valuables => {
      if (controller.signal.aborted) return
      setItems(valuables.map(deserializeValuable))
      loadedAccount.current = { userId: user.id }
      setAccountLoadError('')
      setContentError('')
    }).catch(reason => {
      if (controller.signal.aborted) return
      setAccountLoadError(accountLoadMessage(reason))
      if (reason instanceof ContentApiError && (reason.status === 401 || reason.code === 'account_changed')) {
        void refreshSession(true)
      }
    }).finally(() => { if (!controller.signal.aborted) setSettledUserId(user.id) })
    return () => { controller.abort(); loadedAccount.current = null }
  }, [scope, user?.id, accountLoadAttempt, refreshSession])

  function retryAccountLoad() {
    if (!user || accountLoading) return
    setSettledUserId(null)
    setAccountLoadAttempt(attempt => attempt + 1)
  }

  function openLogout() {
    setLogoutError('')
    setOverlay('logout')
  }

  async function confirmLogout() {
    if (logoutBusy) return
    setLogoutBusy(true)
    setLogoutError('')
    try {
      await signOut()
      setOverlay(null)
      navigate('/', { replace: true })
    } catch {
      setLogoutError('서버에서 세션이 종료됐는지 확인하지 못했어요. 연결 상태를 확인하고 다시 시도해 주세요.')
    } finally {
      setLogoutBusy(false)
    }
  }

  function changeValuable(action: (userId: number, checkAccount: () => void) => Promise<void>) {
    const account = loadedAccount.current
    const checkAccount = () => {
      if (!user || account?.userId !== user.id || loadedAccount.current !== account) {
        throw new Error('보관함을 다시 불러온 뒤 시도해 주세요.')
      }
    }
    const write = accountWrites.current.then(async () => {
      checkAccount()
      await action(account!.userId, checkAccount)
      checkAccount()
      setContentError('')
    })
    accountWrites.current = write.catch(() => undefined)
    return write
  }

  function saveValuable(item: Valuable) {
    return changeValuable(async (userId, checkAccount) => {
      const payload = await serializeValuable(item)
      checkAccount()
      await putValuable(userId, payload)
      checkAccount()
      setItems(previous => previous.some(value => value.id === item.id)
        ? previous.map(value => value.id === item.id ? { ...item, viewedAt: value.viewedAt ?? item.viewedAt } : value)
        : [...previous, item])
    })
  }

  function removeValuable(id: string) {
    return changeValuable(async (userId, checkAccount) => {
      await deleteValuable(userId, id)
      checkAccount()
      setItems(previous => previous.filter(value => value.id !== id))
    })
  }

  function markValuableViewed(id: string) {
    void changeValuable(async (userId, checkAccount) => {
      const { viewedAt } = await viewValuable(userId, id)
      checkAccount()
      setItems(previous => previous.map(value => value.id === id ? { ...value, viewedAt } : value))
    }).catch(() => setContentError('보관함의 마지막 조회 시간을 저장하지 못했어요.'))
  }

  function updateRecord(id: string, update: (previous: SearchRecord[]) => SearchRecord[]) {
    if (records.some(record => record.id === id)) browserHistory.setRecords(update)
  }

  function saveGalleryResult(id: string, galleryResult: GalleryRankSnapshot) {
    updateRecord(id, previous => previous.map(record => {
      if (record.id !== id || record.mode !== 'gallery') return record
      const ids = uniqueGalleryItems((record.gallery?.files ?? []).map(file => ({ id: localPhotoId(file) }))).map(({ id }) => id)
      const referenceId = record.draft.photo ? localPhotoId(record.draft.photo) : ''
      return galleryResult.signature === galleryRankSignature(record.draft.query, referenceId, ids)
        ? { ...record, galleryResult } : record
    }))
  }

  function deleteRecord(id: string) {
    clearGalleryRankSnapshot(id)
    clearLostResultsSnapshot('record:' + id)
    setLostResultPhotos(previous => previous?.recordId === id ? null : previous)
    browserHistory.setRecords(previous => removeSearchRecord(previous, id))
  }

  function prepareLostReference(recordId: string, nextDraft: SearchDraft, photos: File[]) {
    lostReference.current?.release()
    lostReference.current = photos.length && scope ? new LostReferenceRun(recordId, scope, locationKey, photos) : null
    setLostResultPhotos(photos.length && scope
      ? { recordId, scope, photos: [...photos], photoViews: getReferencePhotoViews(nextDraft) }
      : null)
  }

  function changeDraft(patch: Partial<SearchDraft>) {
    setDrafts(previous => {
      const next = { ...previous[mode], ...patch }
      if (mode === 'gallery') return { ...previous, gallery: next }
      const previousPhotos = getReferencePhotos(previous.lost)
      const previousViews = getReferencePhotoViews(previous.lost)
      const photos = patch.photos !== undefined ? [...patch.photos]
        : Object.hasOwn(patch, 'photo') ? patch.photo ? [patch.photo] : []
          : [...previousPhotos]
      const views = patch.photoViews !== undefined ? [...patch.photoViews]
        : Object.hasOwn(patch, 'photo') && patch.photos === undefined ? photos.map((): ReferencePhotoView => 'unspecified')
          : patch.photos === undefined ? [...previousViews]
          : photos.map(file => {
            const previousIndex = previousPhotos.indexOf(file)
            return previousIndex < 0 ? 'unspecified' : previousViews[previousIndex]
          })
      const normalized = { ...next, photo: photos[0] ?? null, photos, photoViews: views }
      return { ...previous, lost: { ...normalized, photoViews: getReferencePhotoViews(normalized) } }
    })
    setErrors(previous => ({ ...previous, [mode]: '' })); setAnnouncement('')
  }

  function changeMode(next: SearchMode) { navigate(modePaths[next]); setAnnouncement('') }
  function handleModeKeys(event: KeyboardEvent<HTMLDivElement>) {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    const next = event.key === 'Home' ? modeTabOrder[0] : event.key === 'End' ? modeTabOrder[1] : mode === modeTabOrder[0] ? modeTabOrder[1] : modeTabOrder[0]
    changeMode(next); requestAnimationFrame(() => document.getElementById('mode-' + next)?.focus())
  }

  function submit(nextDraft: SearchDraft = draft, authorizeContextRank = false) {
    if (searchSubmitted.current || currentBoundary.current.scope !== scope || currentBoundary.current.locationKey !== locationKey) return
    if (!browserHistory.ready) {
      setErrors(previous => ({ ...previous, [mode]: '검색 기록을 불러오고 있어요. 잠시 뒤 다시 검색해 주세요.' }))
      return
    }
    const problem = validateSearch(mode, nextDraft, gallery)
    if (problem) {
      setErrors(previous => ({ ...previous, [mode]: problem === 'empty' ? copy.emptyInput : problem === 'too-many-photos' ? '참고 사진은 ' + MAX_LOST_REFERENCE_PHOTOS + '장까지 추가할 수 있어요.' : copy.missingGallery }))
      if (problem === 'gallery') openGallery(); else textarea.current?.focus()
      return
    }
    const referenceFiles = mode === 'lost' ? getReferencePhotos(nextDraft) : []
    if (referenceFiles.length && (!scope || !canUseLostReferenceSearch())) {
      setErrors(previous => ({ ...previous, lost: LOST_REFERENCE_UNAVAILABLE }))
      return
    }
    const savedDraft = mode === 'lost' ? publicSearchDraft({ ...nextDraft, referenceSearch: !!referenceFiles.length }) : snapshotSearchDraft(mode, nextDraft)
    const record = createSearchRecord(mode, savedDraft, gallery)
    const hasPhoto = mode === 'lost' ? referenceFiles.length > 0 : !!nextDraft.photo
    recordEvent(hasPhoto ? nextDraft.query.trim() ? 'mixed-search' : 'photo-search' : 'text-search')
    prepareLostReference(record.id, nextDraft, referenceFiles)
    searchSubmitted.current = true
    browserHistory.setRecords(previous => [record, ...previous])
    setAutoRankRecordId(mode === 'lost' && (authorizeContextRank || referenceFiles.length) ? record.id : null)
    // The lost-search input keeps the attached files in this workspace's memory.
    if (mode === 'gallery') {
      setDrafts(previous => ({ ...previous, gallery: savedDraft }))
      setGalleryRankSeed(value => value + 1)
    }
    navigate(recordPath(record))
  }

  function openGallery() { setGalleryError(''); setShowGalleryManager(true); navigate('/gallery') }
  function refineGallerySearch(parent: SearchRecord, assistant: GalleryAssistantState) {
    const base = resolveGalleryAssistant(records, parent).baseQuery
    const next = refineGalleryRecord({ ...parent, assistantBaseQuery: base }, assistant)
    if (!next) return
    applyRefinedSearch(next)
  }
  function commitGallerySearch(id: string | null, nextDraft: SearchDraft) {
    if (id) {
      clearGalleryRankSnapshot(id)
      updateRecord(id, previous => overwriteGallerySearch(previous, id, nextDraft))
    }
    setDrafts(previous => ({ ...previous, gallery: snapshotSearchDraft('gallery', nextDraft) }))
    setGalleryRankSeed(value => value + 1)
  }
  function refineLostSearch(parent: SearchRecord, assistant: GalleryAssistantState) {
    const base = resolveLostAssistant(records, parent).baseQuery
    const next = refineLostRecord({ ...parent, assistantBaseQuery: base }, assistant)
    if (!next) return
    applyRefinedSearch(next)
  }
  function applyRefinedSearch(next: SearchRecord) {
    if (next.mode === 'gallery') clearGalleryRankSnapshot(next.id)
    else clearLostResultsSnapshot('record:' + next.id)
    updateRecord(next.id, previous => previous.map(record => record.id === next.id ? next : record))
    setDrafts(previous => ({ ...previous, [next.mode]: snapshotSearchDraft(next.mode, next.draft) }))
    if (next.mode === 'gallery') setGalleryRankSeed(value => value + 1)
    const params = new URLSearchParams(search)
    for (const key of ['page', 'state', 'combinedState', 'imageState', 'contextState']) params.delete(key)
    if (params.toString() !== search.replace(/^\?/, '')) navigate({ pathname, search: params.toString() }, { replace: true })
  }
  function commitLostSearch(id: string | null, nextDraft: SearchDraft, authorizeContextRank = false) {
    if (currentBoundary.current.scope !== scope || currentBoundary.current.locationKey !== locationKey) return
    const referenceFiles = getReferencePhotos(nextDraft)
    const savedDraft = publicSearchDraft({ ...nextDraft, referenceSearch: !!referenceFiles.length })
    if ((!savedDraft.query && !referenceFiles.length) || (referenceFiles.length && (!scope || !canUseLostReferenceSearch()))) return
    if (!id && !historyReady) return
    let recordId = id
    if (id) {
      clearLostResultsSnapshot('record:' + id)
      prepareLostReference(id, nextDraft, referenceFiles)
      updateRecord(id, previous => overwriteLostSearch(previous, id, savedDraft))
    }
    else {
      const next = createSearchRecord('lost', savedDraft, null)
      recordId = next.id
      prepareLostReference(next.id, nextDraft, referenceFiles)
      browserHistory.setRecords(previous => [next, ...previous]); navigate(recordPath(next))
    }
    setDrafts(previous => ({ ...previous, lost: savedDraft }))
    setAutoRankRecordId(authorizeContextRank || referenceFiles.length ? recordId : null)
  }
  function returnFromGallery() {
    setShowGalleryManager(false)
    setGalleryError('')
    navigate(-1)
  }
  function prepareLocations(files: readonly File[], options?: GalleryImportOptions): FileLocationAssignment[] {
    return options?.basePath?.trim() ? prepareFileLocations(files.filter(isImageFile), options.basePath) : []
  }
  async function connectGallery(files: readonly File[], signal: AbortSignal, options?: GalleryImportOptions): Promise<GalleryImportResult> {
    let locations: FileLocationAssignment[]
    try { locations = prepareLocations(files, options) } catch (reason) { return { added: 0, duplicateCount: 0, error: reason instanceof Error ? reason.message : '폴더 경로를 확인해 주세요.' } }
    const selection = await prepareGallerySelection([], files, signal)
    signal.throwIfAborted()
    const source = collectGallery(selection.files)
    if (!source) return { added: 0, duplicateCount: selection.duplicateCount, error: '선택한 항목에서 이미지를 찾지 못했어요. 다른 사진이나 폴더를 골라 주세요.' }
    if (scope) await import('./features/search/browser-gallery-index')
      .then(({ activateBrowserGalleryIndex }) => activateBrowserGalleryIndex(scope)).catch(() => {})
    signal.throwIfAborted()
    const connected = new Set(source.files)
    rememberFileLocations(locations.filter(location => connected.has(location.file)))
    rememberNativeFileLocations(options?.nativeLocations?.filter(location => connected.has(location.file)) ?? [])
    setGalleryError(''); setStoredGallery(source); setGalleryChanged(true); setErrors(previous => ({ ...previous, gallery: '' }))
    setAnnouncement(source.files.length.toLocaleString('ko-KR') + '장의 이미지를 연결했어요.' + (selection.duplicateCount ? ' 중복 ' + selection.duplicateCount.toLocaleString('ko-KR') + '장은 건너뛰었어요.' : '')); setShowGalleryManager(false)
    requestAnimationFrame(() => textarea.current?.focus())
    return { added: source.files.length, duplicateCount: selection.duplicateCount }
  }

  async function addGallery(files: readonly File[], signal: AbortSignal, options?: GalleryImportOptions): Promise<GalleryImportResult> {
    let locations: FileLocationAssignment[]
    try { locations = prepareLocations(files, options) } catch (reason) { return { added: 0, duplicateCount: 0, error: reason instanceof Error ? reason.message : '폴더 경로를 확인해 주세요.' } }
    const selection = await prepareGallerySelection(gallery?.files ?? [], files, signal)
    signal.throwIfAborted()
    if (!selection.imageCount) return { added: 0, duplicateCount: 0, error: '선택한 항목에서 이미지를 찾지 못했어요. 다른 사진이나 폴더를 골라 주세요.' }
    if (!selection.files.length) return { added: 0, duplicateCount: selection.duplicateCount }
    const added = new Set(selection.files)
    rememberFileLocations(locations.filter(location => added.has(location.file)))
    rememberNativeFileLocations(options?.nativeLocations?.filter(location => added.has(location.file)) ?? [])
    setStoredGallery(previous => appendGallery(previous === undefined ? gallery : previous, selection.files))
    setGalleryChanged(true)
    setAnnouncement(selection.files.length.toLocaleString('ko-KR') + '장의 이미지를 추가했어요.' + (selection.duplicateCount ? ' 중복 ' + selection.duplicateCount.toLocaleString('ko-KR') + '장은 건너뛰었어요.' : ''))
    requestAnimationFrame(() => textarea.current?.focus())
    return { added: selection.files.length, duplicateCount: selection.duplicateCount }
  }

  function disconnectGallery() {
    if (scope) void import('./features/search/browser-gallery-index')
      .then(({ clearBrowserGalleryIndex }) => clearBrowserGalleryIndex(scope)).catch(() => {})
    setStoredGallery(null); setGalleryChanged(true); setShowGalleryManager(false)
    setGalleryError(''); setOverlay(null)
    setAnnouncement('갤러리 연결을 해제했어요. 찾은 기록에서 결과를 다시 볼 수 있어요.')
    requestAnimationFrame(() => document.getElementById('gallery-connect-heading')?.focus())
  }

  async function transferPhoto(photos: readonly AppPhoto[]) {
    const boundary = currentBoundary.current
    const selected = photos.slice(0, MAX_LOST_REFERENCE_PHOTOS)
    if (!selected.length) throw new Error('photo unavailable')
    const files = await Promise.all(selected.map(async photo => {
      let file = photo.file
      if (!file && photo.sampleUrl?.startsWith('/images/')) {
        const response = await fetch(photo.sampleUrl)
        if (!response.ok) throw new Error('sample unavailable')
        const blob = await response.blob(); file = new File([blob], photo.name + '.jpg', { type: blob.type })
      }
      if (!file) throw new Error('photo unavailable')
      return file
    }))
    if (currentBoundary.current !== boundary) return
    setDrafts(previous => ({ ...previous, lost: { query: '', photo: files[0], photos: files, photoViews: selected.map(photo => photo.photoView ?? 'unspecified') } })); setErrors(previous => ({ ...previous, lost: '' }))
    setAnnouncement(`참고 사진 ${files.length}장을 선택했어요.`); navigate('/lost-found')
  }

  const closeMenu = () => setOverlay(null)
  const recordNavigation = <>
    <NavLink to="/history" onClick={closeMenu}><History className="mobile-nav__icon" aria-hidden="true" />찾은 기록</NavLink>
    {discoveryFlags.recentViews && <NavLink to="/recent" onClick={closeMenu}><Clock3 className="mobile-nav__icon" aria-hidden="true" />최근 본</NavLink>}
    <NavLink to="/valuables" onClick={closeMenu}><Camera className="mobile-nav__icon" aria-hidden="true" />사진 등록해 두기</NavLink>
  </>
  const supportNavigation = <>
    <NavLink to="/settings" onClick={closeMenu}><Settings className="mobile-nav__icon" aria-hidden="true" />설정</NavLink>
    <button type="button" aria-haspopup="dialog" disabled={!ready} onClick={() => setOverlay('guide')}><CircleHelp className="mobile-nav__icon" aria-hidden="true" />도움말</button>
  </>
  return <div className={isHome ? 'app-shell app-shell--cover' : isInputPage ? 'app-shell app-shell--search' : 'app-shell app-shell--content'}><a className="skip-link" href="#main-content">본문으로 바로 가기</a>
    <header className="site-header"><div className="site-header__inner"><Link className="brand" to="/" aria-label="다시찾다. 홈"><span>다시찾다<span className="brand__point">.</span></span></Link><NavLink className={({ isActive }) => 'brand-description' + (isActive && !fromDirectSearch ? ' active' : '')} to={lastSearchPath} aria-label="내 사진 · 내 물건 찾기 검색으로 이동">내 사진 · 내 물건 찾기</NavLink><NavLink className={({ isActive }) => 'header-direct-link' + (isActive || fromDirectSearch ? ' active' : '')} to={lastDirectSearchPath}>직접 찾기</NavLink>
      <nav className="desktop-nav" aria-label="주 메뉴">{recordNavigation}{supportNavigation}</nav><div className="header-actions"><ThemeToggle theme={theme} onChange={onThemeChange} />{session
        ? <><button type="button" className="login-link desktop-account-trigger" aria-label="계정 메뉴 열기" aria-haspopup="dialog" aria-expanded={overlay === 'account-menu'} onClick={() => setOverlay('account-menu')}>{user?.nickname ?? '내 계정'}</button><Link className="login-link mobile-account-link" to="/account">{user?.nickname ?? '내 계정'}</Link></>
        : <Link className="login-link" to="/auth/login">로그인</Link>}<button type="button" className="icon-button menu-toggle" aria-label="메뉴 열기" aria-haspopup="dialog" aria-expanded={overlay === 'menu'} onClick={() => setOverlay('menu')}><Menu /></button></div></div></header>
    {isInputPage && <nav className="mode-bar" aria-label="검색 기능"><div className="mode-bar__inner"><div className="mode-tabs" role="tablist" aria-label="검색 방식 선택" onKeyDown={handleModeKeys}>
      {modeTabOrder.map(item => <button type="button" key={item} id={'mode-' + item} role="tab" aria-selected={mode === item} aria-controls="search-panel" tabIndex={mode === item ? 0 : -1} onClick={() => changeMode(item)}>{item === 'gallery' ? <Images aria-hidden="true" /> : <SearchModeIcon />}<span className="mode-label">{copy[item].name}</span></button>)}
    </div></div></nav>}
    {isHome ? <HomeCover keyCopy={homeKeyCopy} theme={theme} homeMotion={homeMotion} galleryConnected={Boolean(gallery)}
      discovery={discoveryFlags.publicFeed && scope ? <PublicDiscovery records={records} valuables={items} theme={theme} homeMotion={homeMotion} /> : undefined} /> : isInputPage ? <main id="main-content" className="search-workspace">
      <section className="search-area" aria-labelledby="page-heading">
        <div className="page-intro">
          <h1 id="page-heading">{needsGallery ? galleryLoaded ? '사진을 연결해 주세요' : '갤러리에서 사진 찾기' : copy[mode].title}</h1>
          {!needsGallery && mode === 'gallery' && <p>{copy.gallery.description}</p>}
        </div>
        <div id="search-panel" className={needsGallery && !showGalleryConnectionGuide ? 'search-area__panel search-area__panel--connect' : 'search-area__panel'} role="tabpanel" aria-labelledby={'mode-' + mode}>
          <div className="search-area__main">
            {mode === 'gallery' && !galleryLoaded ? <p role="status">연결한 갤러리를 불러오고 있어요.</p>
              : needsGallery ? <GalleryConnection gallery={gallery} error={galleryError} onConnect={connectGallery} onCancel={returnFromGallery} onDisconnect={() => setOverlay('disconnect')} /> : <>
              <div className={mode === 'gallery' ? 'search-scope' : 'search-scope search-scope--public'}>
                <div className="gallery-scope__header">
                  <div className="search-scope__text">
                    <strong>{mode === 'gallery' && gallery
                      ? gallery.name + ' · ' + gallery.files.length.toLocaleString('ko-KR') + '장'
                      : copy.publicScope}</strong>
                  </div>
                  {mode === 'gallery' && <div className="gallery-scope__actions">
                    <button type="button" className="scope-action" onClick={openGallery}><FolderOpen aria-hidden="true" /><span>갤러리 관리</span><ChevronRight aria-hidden="true" /></button>
                    <button type="button" className="scope-action scope-action--quiet" onClick={() => setOverlay('disconnect')}>갤러리 해제</button>
                  </div>}
                </div>
              </div>
              <SearchComposer mode={mode} draft={draft} textareaRef={textarea} error={error} onDraft={changeDraft} onSubmit={submit}
                ready={!!scope && historyReady} onError={message => setErrors(previous => ({ ...previous, [mode]: message }))} />
              {error && <p id="search-error" role="alert" className="form-error">{error}</p>}
              <div className="search-notes">
                <details className="privacy-details">
                  <summary>사진 처리 안내</summary>
                  <p>{mode === 'lost' ? canUseLostReferenceSearch()
                    ? '참고 사진은 검색할 때만 이 기기에서 비교해요. 사진과 벡터는 기록에 저장하지 않아요.'
                    : '입력한 글로 공개 습득물 목록을 검색해요. 이 환경에서 참고 사진은 미리 보기에만 사용해요.'
                    : '연결한 사진은 이 기기에서 분석해요. 검색 기록은 이 브라우저에 저장해요.'}</p>
                </details>
              </div>
              {mode === 'gallery' && <div className="search-gallery-preview"><GalleryPreview key={gallery?.files[0] ? localPhotoId(gallery.files[0]) : 'disconnected'} gallery={gallery} onAdd={addGallery} /></div>}
            </>}
            <p className="announcement" role="status" aria-live="polite">{announcement}</p>
          </div>
          {showGalleryConnectionGuide && <figure className="gallery-connection-guide">
            <img src="/brand/gallery-folder-guide.webp" width={880} height={660} alt="인화 사진이 담긴 폴더" />
          </figure>}
          {!needsGallery && <SearchExample mode={mode} />}
        </div>
      </section>
    </main>
      : <WorkspaceRouter gallery={gallery} galleryReady={galleryLoaded} historyReady={historyReady} authReady={ready} accountLoading={accountLoading} accountLoadError={accountLoadError} onRetryAccountLoad={retryAccountLoad} drafts={{ gallery: drafts.gallery, lost: publicSearchDraft(drafts.lost) }} records={records} autoRankRecordId={autoRankRecordId} galleryRankSeed={galleryRankSeed} galleryScope={scope} onSaveGalleryResult={saveGalleryResult} onConsumeAiRankConsent={recordId => setAutoRankRecordId(current => current === recordId ? null : current)} onDeleteRecord={deleteRecord} onEditRecord={record => { setDrafts(previous => ({ ...previous, [record.mode]: snapshotSearchDraft(record.mode, record.draft) })); navigate(modePaths[record.mode]) }} session={session} items={items} onOpenGallery={openGallery} onAddGallery={addGallery} onDisconnect={disconnectGallery}
        onAssistantChange={(id, patch) => updateRecord(id, previous => updateSearchAssistant(previous, id, patch))} onRefineRecord={(parent, assistant) => parent.mode === 'lost' ? refineLostSearch(parent, assistant) : refineGallerySearch(parent, assistant)}
        onCommitGallerySearch={commitGallerySearch} onCommitLostSearch={commitLostSearch} lostReference={lostReference.current?.scope === scope ? lostReference.current : null}
        lostResultPhotos={lostResultPhotos?.scope === scope ? lostResultPhotos : null}
        onUsePublicClues={query => { setDrafts(previous => ({ ...previous, lost: { query, photo: null } })); setErrors(previous => ({ ...previous, lost: '' })); navigate('/lost-found') }}
        onLogout={openLogout} onSave={saveValuable}
        onDelete={removeValuable} onView={markValuableViewed} onTransfer={transferPhoto} />}
    {contentError && <p className="content-sync-error" role="alert">{contentError}</p>}
    {browserHistory.storageError && <p className="content-sync-error" role="alert">이 브라우저에 검색 기록을 저장하지 못했어요.</p>}
    <footer className="site-footer"><p>다시찾다. <span>내 사진 · 내 물건 찾기</span></p><div><Link to="/privacy">사진 처리 안내</Link><BugReportButton /></div></footer>
    <Modal open={overlay !== null && overlay !== 'guide'} focusKey={overlay ?? ''} className={overlay === 'menu' ? 'mobile-menu' : undefined}
      title={overlay === 'logout' ? '로그아웃할까요?' : overlay === 'account-menu' ? '계정 메뉴' : overlay === 'disconnect' ? '갤러리 연결을 해제할까요?' : '메뉴'}
      closeDisabled={overlay === 'logout' && logoutBusy} onClose={() => setOverlay(null)}>
      {overlay === 'menu' && <nav className="mobile-nav" aria-label="모바일 주 메뉴">
        <section className="mobile-nav__group" aria-labelledby="mobile-nav-search">
          <h3 id="mobile-nav-search">검색</h3>
          <NavLink to="/gallery" onClick={closeMenu}><Images className="mobile-nav__icon" aria-hidden="true" />{copy.gallery.name}</NavLink>
          <NavLink to="/lost-found" onClick={closeMenu}><Search className="mobile-nav__icon" aria-hidden="true" />{copy.lost.name}</NavLink>
          <NavLink className={({ isActive }) => isActive || fromDirectSearch ? 'active' : ''} to={lastDirectSearchPath} onClick={closeMenu}><SlidersHorizontal className="mobile-nav__icon" aria-hidden="true" />직접 찾기</NavLink>
        </section>
        <section className="mobile-nav__group" aria-labelledby="mobile-nav-records">
          <h3 id="mobile-nav-records">기록·보관</h3>
          {recordNavigation}
        </section>
        <section className="mobile-nav__group" aria-labelledby="mobile-nav-support">
          <h3 id="mobile-nav-support">설정·도움말</h3>
          {supportNavigation}
        </section>
        {session && <section className="mobile-nav__group" aria-labelledby="mobile-nav-account">
          <h3 id="mobile-nav-account">계정</h3>
          <NavLink to="/account" onClick={closeMenu}><UserRound className="mobile-nav__icon" aria-hidden="true" />내 계정</NavLink>
          <button type="button" onClick={openLogout}><LogOut className="mobile-nav__icon" aria-hidden="true" />로그아웃</button>
        </section>}
      </nav>}
      {overlay === 'account-menu' && <div className="button-row"><Link className="button button--secondary" to="/account" onClick={() => setOverlay(null)}>내 계정</Link><button type="button" className="button button--secondary" onClick={openLogout}><LogOut aria-hidden="true" />로그아웃</button></div>}
      {overlay === 'logout' && <><p>계정에 등록한 사진과 이 브라우저의 검색 기록은 보관돼요.</p>
        {logoutError && <p className="inline-error" role="alert">{logoutError}</p>}
        <div className="button-row"><button type="button" className="button button--secondary" disabled={logoutBusy} onClick={() => setOverlay(null)}>취소</button><button type="button" className="button button--primary" disabled={logoutBusy} onClick={() => { void confirmLogout() }}>{logoutBusy ? '로그아웃 중…' : logoutError ? '다시 시도' : '로그아웃'}</button></div></>}
      {overlay === 'disconnect' && <><p>갤러리 연결을 해제해도 찾은 기록에서 저장된 결과를 다시 볼 수 있어요.</p><div className="button-row"><button type="button" className="button button--secondary" onClick={() => setOverlay(null)}>취소</button><button type="button" className="button button--danger" onClick={disconnectGallery}>갤러리 해제</button></div></>}
    </Modal>
    <UsageGuide open={guideOpen} onClose={closeGuide} todayOption={session ? undefined : { checked: guideHiddenToday, onChange: changeGuideHiddenToday }} theme={theme} />
  </div>
}

function SearchModeIcon() { return <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 2.5H3v3M14 2.5h3v3M17 14.5v3h-3M6 17.5H3v-3" /><circle cx="9" cy="9" r="3.5" /><path d="m11.5 11.5 3 3" /></svg> }
