import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { ArrowRight, MessageSquare } from 'lucide-react'
import { useDiagnosticState } from '../feedback/diagnostics'
import { Link, useLocation, useSearchParams } from 'react-router-dom'
import { GALLERY_CHANNELS, GALLERY_PREVIEW_LIMIT, createGalleryAssistantState, galleryPreviewItems, galleryRankSignature, uniqueGalleryItems, type GalleryAssistantState, type GallerySearchChannel } from '../search/gallery-search-model'
import { captureResultAnchor, moveWithAnchor, type ResultAnchor } from '../motion/loading-exit'
import { useSearchRankProtection } from '../motion/useSearchNavigation'
import { SearchMotion, SearchWaitStopped } from '../motion/SearchMotion'
import { browserGalleryEnabled, supportsBrowserPhotoModel } from '../search/browser-photo-model'
import { referenceColorIntent } from '../search/browser-reference-intent'
import type { GalleryRankCandidate } from '../search/gallery-local-rank'
import type { GallerySearchSession } from '../search/gallery-search-session'
import type { BrowserScope } from '../auth/browser-scope'
import { validateSearch, type GallerySource, type SearchDraft } from '../search/model'
import { copy } from '../search/copy'
import { resolveGalleryRank, type GalleryRankSnapshot } from '../search/history'
import SearchComposer from '../search/SearchComposer'
import { localPhotoId, photoFromFile, type AppPhoto } from './data'
import { AiSearching, DemoNotice, EmptyState, PageHeading, Pagination, PhotoImage, ResultChannelLabel, RetryButton } from './components'
import GallerySearchAssistant from './GallerySearchAssistant'
import { useRecentVisit } from '../discovery/RecentViews'
import { ResultReadBadge, useResultCardRead } from './ReadResultCards'
import { useResultCardReadIds } from './ReadResultCards'
import { SearchCandidateInbox } from './SearchCandidateInbox'
import AiQueryOptimizer from './AiQueryOptimizer'
import GalleryQuerySummary from './GalleryQuerySummary'
import Modal from '../../components/Modal'
import '../../styles/gallery-search.css'

export interface GallerySearchActions {
  assistant?: GalleryAssistantState
  onAssistantChange?: (patch: Partial<GalleryAssistantState>) => void
  onRefine?: (state: GalleryAssistantState) => void
  onCommitSearch: (draft: SearchDraft) => void
  /** 검색이 새로 커밋될 때마다 증가해 AI 사진 분석을 다시 트리거한다. */
  rankSeed?: number
  galleryScope: BrowserScope | null
  gallerySearchSession: GallerySearchSession
  galleryResult?: GalleryRankSnapshot
  onSaveGalleryResult?: (snapshot: GalleryRankSnapshot) => void
}

interface Props extends GallerySearchActions {
  gallery: GallerySource | null
  draft: SearchDraft
  channel?: GallerySearchChannel
  onEdit?: () => void
  fromHistory?: boolean
  onOpenGallery: () => void
}

const channelCopy = {
  combined: { title: '추천 사진', description: '입력한 단서로 비교한 후보예요.', more: '추천 사진 더보기' },
  image: { title: '닮은 사진', description: '참고 사진과 닮은 특징을 먼저 보여줘요.', more: '닮은 사진 더보기' },
  context: { title: '설명으로 비교한 사진', description: '입력한 설명과 비교해 가까운 순서로 보여줘요.', more: '설명 비교 결과 더보기' },
} as const

function textForChannel(which: GallerySearchChannel, hasReference: boolean, hasQuery: boolean) {
  if (which === 'image' && !hasReference) return {
    title: '사진 속 특징', description: '색상·모양 같은 사진 속 특징을 살펴봤어요.', more: '사진 특징 결과 더보기',
  }
  if (!hasQuery && which === 'combined') return { ...channelCopy.combined, description: '같은 파일은 따로 표시해요. 나머지는 참고 사진과 비교한 후보예요.' }
  if (!hasQuery && which === 'context') return { ...channelCopy.context, description: '참고 사진에서 본 특징을 기준으로 비교해요.' }
  return channelCopy[which]
}

type ChannelState = 'preview' | 'loading' | 'empty' | 'error'
const noExactMatches = new Set<string>()
const formatPhotoCount = (count: number) => count.toLocaleString('ko-KR') + '장'
const sourceProblems: Record<string, [string, string]> = {
  permission: ['갤러리에 접근할 수 없어요', '다시 연결하거나 사진을 직접 선택해 주세요.'],
  unsupported: ['사진을 직접 선택해 주세요', '이 환경에서는 폴더 연결을 사용할 수 없어요.'],
  'missing-source': ['갤러리를 다시 연결해 주세요', '연결이 해제되었거나 원본을 찾지 못했어요.'],
  'index-error': ['검색 준비를 완료하지 못했어요', '원본과 접근 권한을 확인해 주세요.'],
}

function useWideResults() {
  const [wide, setWide] = useState(() => window.matchMedia('(min-width: 1100px)').matches)
  useEffect(() => {
    const media = window.matchMedia('(min-width: 1100px)')
    const change = () => setWide(media.matches)
    media.addEventListener('change', change)
    return () => media.removeEventListener('change', change)
  }, [])
  return wide
}

function stateFor(params: URLSearchParams, channel: GallerySearchChannel): ChannelState {
  const specific = params.get(channel + 'State')
  if (specific && ['preview', 'loading', 'empty', 'error'].includes(specific)) return specific as ChannelState
  const state = params.get('state')
  if (state === 'loading' || state === 'indexing' || state === channel + '-loading') return 'loading'
  if (state === 'empty' || state === channel + '-empty') return 'empty'
  if (state === 'error' || state === channel + '-error' || state === 'partial-' + channel) return 'error'
  return 'preview'
}

function GalleryResultCard({ photo, to, exactMatch, score, added = false }: { photo: AppPhoto; to: string; exactMatch: boolean; score?: number; added?: boolean }) {
  const { read, activate } = useResultCardRead('gallery:' + photo.id)
  return <Link className="gallery-result-card" to={to} onClick={activate} onAuxClick={activate}
    aria-label={photo.name + ' 이미지 보기' + (exactMatch ? ' · 참고 사진과 같은 이미지' : '') + (read ? ' · 읽음' : '')}
    data-gallery-match={exactMatch ? 'same-file' : 'similarity-candidate'}
    data-rank-score={score} data-rank-basis={import.meta.env.DEV && exactMatch ? '동일 파일 우선' : undefined}>
    <div className="gallery-result-card__image"><PhotoImage photo={photo} /></div>
    {read ? <ResultReadBadge /> : added && <span className="result-card__badge found-card__added">추가됨</span>}
    <div className="gallery-result-card__caption"><strong title={photo.name}>{photo.name}</strong>
      {exactMatch ? <span className="gallery-result-card__match">참고 사진과 같은 이미지</span> : <span>{photo.kind === 'screenshot' ? '스크린샷' : '사진'}</span>}
    </div>
  </Link>
}

export default function GallerySearchResults({ gallery, draft, channel, fromHistory, onOpenGallery, assistant: savedAssistant, onAssistantChange, onRefine, onCommitSearch, rankSeed, galleryScope, gallerySearchSession, galleryResult, onSaveGalleryResult }: Props) {
  const [params, setParams] = useSearchParams()
  const location = useLocation()
  const [localAssistant, setLocalAssistant] = useState(createGalleryAssistantState)
  const [editor, setEditor] = useState<{ draft: SearchDraft; photoEdit: boolean } | null>(null)
  const [editorError, setEditorError] = useState('')
  const [editNotice, setEditNotice] = useState('')
  const wide = useWideResults()
  const panelId = useId()
  const toggle = useRef<HTMLButtonElement>(null)
  const assistantInput = useRef<HTMLTextAreaElement>(null)
  const editorInput = useRef<HTMLTextAreaElement>(null)
  const editButton = useRef<HTMLButtonElement>(null)
  const restoringScroll = useRef(true)
  const assistant = savedAssistant ?? localAssistant
  const open = !editor && (assistant.open ?? wide)
  const photos = useMemo(() => uniqueGalleryItems((gallery?.files ?? []).map(file => photoFromFile(file, localPhotoId(file)))), [gallery])
  const recordId = params.get('record')
  const referencePhoto = draft.photo
  const galleryFiles = gallery?.files
  const hasQuery = !!draft.query.trim()
  const resultSurface = useRef<HTMLDivElement>(null)
  const resultAnchor = useRef<ResultAnchor | undefined>(undefined)
  const rankAnchor = useRef<ResultAnchor | undefined>(undefined)
  const subscribe = useCallback((notify: () => void) => gallerySearchSession.subscribe(() => {
    if (!restoringScroll.current) rankAnchor.current ??= captureResultAnchor(resultSurface.current)
    if (gallerySearchSession.isProtected()) {
      const nextRun = gallerySearchSession.getSnapshot()
      if (nextRun && nextRun.analysis !== 'running' && !nextRun.hashPending) resultAnchor.current = rankAnchor.current
    }
    notify()
  }), [gallerySearchSession])
  const current = useSyncExternalStore(subscribe, gallerySearchSession.getSnapshot)
  const candidates = useMemo(() => photos.filter((item): item is AppPhoto & GalleryRankCandidate => !!item.file), [photos])
  const candidateIds = useMemo(() => candidates.map(photo => photo.id), [candidates])
  const photosById = useMemo(() => new Map(photos.map(photo => [photo.id, photo])), [photos])
  const referenceId = referencePhoto ? localPhotoId(referencePhoto) : ''
  const rankSignature = galleryRankSignature(draft.query, referenceId, candidateIds)
  const rankKey = JSON.stringify([galleryScope, recordId, rankSeed, rankSignature])
  const run = current?.key === rankKey ? current : null
  const protectedView = useRef(gallerySearchSession.isProtected())
  const protect = useSearchRankProtection(resultSurface, protectedView, rankKey, () => undefined, gallerySearchSession.protect)
  useLayoutEffect(() => {
    if (!galleryScope || !candidates.length || (!hasQuery && !referencePhoto)) return
    if (gallerySearchSession.getSnapshot()?.key === rankKey) return
    resultAnchor.current = undefined
    const saved = recordId ? resolveGalleryRank(galleryResult, recordId, draft.query, referenceId, candidateIds) : null
    const descriptions = Array.isArray(draft.aiPlan?.imageDescriptions)
      ? draft.aiPlan.imageDescriptions.filter((text): text is string => typeof text === 'string').map(text => text.trim()).filter(Boolean)
      : []
    gallerySearchSession.open({
      key: rankKey, recordId, signature: rankSignature, query: draft.query, reference: referencePhoto, candidates, scope: galleryScope ?? undefined,
      skipExactPriority: !!referencePhoto && browserGalleryEnabled && supportsBrowserPhotoModel()
        && referenceColorIntent(draft.query).replacement,
      descriptions, saved, save: onSaveGalleryResult,
    })
  }, [galleryScope, candidates, hasQuery, referencePhoto, gallerySearchSession, rankKey, recordId, galleryResult,
    draft.query, draft.aiPlan, referenceId, candidateIds, rankSignature, onSaveGalleryResult])
  useLayoutEffect(() => {
    const anchor = rankAnchor.current
    rankAnchor.current = undefined
    moveWithAnchor(anchor)
  }, [run])
  const ranking = run?.ranking
  const exactMatches = run?.exact ?? noExactMatches
  const rankedCount = ranking ? Object.keys(ranking).length : 0
  const failedCount = run?.failed.size ?? 0
  const unreadCount = Math.max(0, candidates.length - rankedCount - failedCount)
  const hasResults = !!run?.displayed.combined.length
  const readCardIds = useResultCardReadIds()
  const rankBusy = run?.analysis === 'running'
  const exactBusy = run?.hashPending
  const unconfirmed = run?.analysis === 'complete' && !exactBusy && hasResults && exactMatches.size === 0
  const reviewDescription = '일치 여부를 확인해 주세요. 아래는 검색 단서와 비교한 유사 후보예요.'
  const searching = rankBusy || (exactBusy && run?.attempt !== 0)
  const stopped = run?.analysis === 'stopped'
  const retryable = run?.analysis === 'error' || run?.analysis === 'partial'
  const rankError = retryable ? run.error : ''
  useDiagnosticState(stopped ? 'stopped' : run?.analysis === 'error' ? 'error' : retryable ? 'partial'
    : searching ? 'photo-comparison' : run?.analysis === 'complete' ? 'results' : null, rankedCount, failedCount)
  const referenceDescriptions = run?.descriptions ?? []
  const scrollPositions = gallerySearchSession.scrollPositions
  const scrollAnchors = gallerySearchSession.scrollAnchors
  function stopWaiting() {
    resultAnchor.current = captureResultAnchor(resultSurface.current)
    gallerySearchSession.stop()
  }
  const pageKey = location.pathname + location.search
  useLayoutEffect(() => {
    const saved = scrollPositions.get(pageKey) ?? 0
    restoringScroll.current = true
    let restoreFrame = 0
    const frame = requestAnimationFrame(() => {
      restoreFrame = requestAnimationFrame(() => {
        const previous = scrollAnchors.get(pageKey)
        const card = previous && Array.from(resultSurface.current?.querySelectorAll<HTMLAnchorElement>('.gallery-result-card') ?? [])
          .find(link => link.href === previous.href)
        const top = card ? window.scrollY + card.getBoundingClientRect().top - previous.top : saved
        window.scrollTo({ top, left: 0, behavior: 'instant' })
        restoringScroll.current = false
      })
    })
    const remember = () => {
      if (restoringScroll.current) return
      scrollPositions.set(pageKey, window.scrollY)
    }
    window.addEventListener('scroll', remember, { passive: true })
    return () => { cancelAnimationFrame(frame); cancelAnimationFrame(restoreFrame); window.removeEventListener('scroll', remember) }
  }, [gallerySearchSession, pageKey, scrollAnchors, scrollPositions])

  function changeAssistant(patch: Partial<GalleryAssistantState>) {
    if (onAssistantChange) onAssistantChange(patch)
    else setLocalAssistant(previous => ({ ...previous, ...patch }))
  }
  function showAssistant(next: boolean) {
    changeAssistant({ open: next })
    requestAnimationFrame(() => { if (next) assistantInput.current?.focus(); else toggle.current?.focus() })
  }
  function startEditing(photoEdit = false, query = draft.query) {
    setEditor({ draft: { ...draft, query }, photoEdit }); setEditorError(''); setEditNotice('')
    if (!photoEdit) requestAnimationFrame(() => editorInput.current?.focus())
  }
  function cancelEditing() {
    setEditor(null); setEditorError('')
    requestAnimationFrame(() => editButton.current?.focus())
  }
  function commitEditing(submittedDraft?: SearchDraft) {
    if (!editor) return
    setEditorError(commitSearch(submittedDraft ?? editor.draft) ?? '')
  }
  function commitSearch(nextDraft: SearchDraft) {
    const problem = validateSearch('gallery', nextDraft, gallery)
    if (problem) return problem === 'empty' ? copy.emptyInput : copy.missingGallery
    onCommitSearch({ query: nextDraft.query.trim(), photo: nextDraft.photo })
    const next = new URLSearchParams(params)
    for (const key of ['page', 'state', 'combinedState', 'imageState', 'contextState']) next.delete(key)
    const nextKey = location.pathname + (next.size ? '?' + next.toString() : '')
    scrollPositions.set(nextKey, 0)
    scrollAnchors.delete(nextKey)
    if (next.toString() !== params.toString()) { restoringScroll.current = true; setParams(next, { replace: true }) }
    setEditor(null); setEditorError(''); setLocalAssistant(createGalleryAssistantState()); setEditNotice('검색 내용을 수정했어요.')
    requestAnimationFrame(() => editButton.current?.focus())
  }
  function rememberScroll(link?: HTMLAnchorElement) {
    scrollPositions.set(pageKey, window.scrollY)
    if (link?.matches('.gallery-result-card')) scrollAnchors.set(pageKey, { href: link.href, top: link.getBoundingClientRect().top })
    else scrollAnchors.delete(pageKey)
    restoringScroll.current = true
  }
  function linkTo(which?: GallerySearchChannel) {
    const next = new URLSearchParams(params)
    next.delete('view'); next.delete('page')
    return '/gallery/results' + (which ? '/' + which : '') + (next.size ? '?' + next.toString() : '')
  }
  function photoLink(photo: AppPhoto, which: GallerySearchChannel) {
    const next = new URLSearchParams({ back: pageKey, resultChannel: which })
    if (params.get('record')) next.set('record', params.get('record')!)
    return '/gallery/photo/' + photo.id + '?' + next.toString()
  }
  function retry(which: GallerySearchChannel) {
    const next = new URLSearchParams(params); next.set(which + 'State', 'preview'); setParams(next)
  }
  function changePage(nextPage: number) {
    rememberScroll()
    const next = new URLSearchParams(params); next.set('page', String(nextPage)); setParams(next)
  }

  function renderCandidateInbox(which: GallerySearchChannel) {
    const latest = (run?.latest[which] ?? []).flatMap(photoId => {
      const photo = photosById.get(photoId)
      return photo ? [photo] : []
    })
    const displayed = run?.displayed[which] ?? []
    const displayedSet = new Set(displayed)
    const isAdded = (id: string) => !displayedSet.has(id)
    const added = latest.filter(photo => isAdded(photo.id))
    const unread = added.filter(photo => !readCardIds.has('gallery:' + photo.id)).length
    const text = textForChannel(which, !!draft.photo, hasQuery)
    const axis = which === 'combined' ? 'score' : which === 'image' ? 'imageSimilarity' : 'contextRelevance'
    return <SearchCandidateInbox key={which + ':' + rankKey} title={text.title + ' 새 후보'} addedItems={added} latestItems={latest} unreadCount={unread}
      rankChanged={latest.length !== displayed.length || latest.some((photo, index) => photo.id !== displayed[index])}
      onApply={() => gallerySearchSession.applyLatest(which)} itemKey={photo => photo.id}
      renderItem={photo => <GalleryResultCard key={photo.id} photo={photo} to={photoLink(photo, which)}
        exactMatch={exactMatches.has(photo.id)} score={import.meta.env.DEV ? ranking?.[photo.id]?.[axis] : undefined}
        added={isAdded(photo.id)} />} />
  }

  useRecentVisit('result', !!recordId && !!gallery && (rankedCount > 0 || exactMatches.size > 0) && !searching && !stopped)
  if (fromHistory && !galleryFiles?.length) return <main id="main-content" className="content-workspace">
    <PageHeading title="찾은 이미지" back={{ to: '/history', label: '찾은 기록으로' }} />
    <EmptyState title="이 기록에 저장된 사진이 없어요" description="기존 검색어는 남아 있어요. 갤러리를 연결해 다시 검색할 수 있어요.">
      <Link className="button button--primary" to="/gallery">갤러리에서 다시 검색</Link>
    </EmptyState>
  </main>
  if (!gallery) return <main id="main-content" className="content-workspace"><PageHeading title="찾은 이미지" /><EmptyState title="갤러리를 연결해 주세요" description="사진이나 폴더를 연결한 다음 검색할 수 있어요."><button type="button" className="button button--primary" onClick={onOpenGallery}>갤러리 연결</button></EmptyState></main>
  const sourceProblem = sourceProblems[params.get('state') ?? '']
  if (sourceProblem) return <main id="main-content" className="content-workspace"><PageHeading title="찾은 이미지" /><EmptyState title={sourceProblem[0]} description={sourceProblem[1]} error><button type="button" className="button button--primary" onClick={onOpenGallery}>갤러리 연결</button><RetryButton onClick={() => { const next = new URLSearchParams(params); next.delete('state'); setParams(next) }} /></EmptyState></main>
  if (!draft.query.trim() && !draft.photo) return <main id="main-content" className="content-workspace"><PageHeading title="찾은 이미지" /><EmptyState title="찾고 싶은 사진을 알려 주세요"><Link className="button button--primary" to="/gallery">갤러리에서 사진 찾기</Link></EmptyState></main>

  function renderChannel(which: GallerySearchChannel, full = false) {
    const text = textForChannel(which, !!draft.photo, hasQuery)
    const state = stateFor(params, which)
    const axis = which === 'combined' ? 'score' : which === 'image' ? 'imageSimilarity' : 'contextRelevance'
    const ranked = run?.displayed[which].flatMap(id => photosById.get(id) ?? []) ?? []
    const totalPages = Math.max(1, Math.ceil(ranked.length / 12))
    const page = Math.min(totalPages, Math.max(1, Math.floor(Number(params.get('page')) || 1)))
    const shown = full ? ranked.slice((page - 1) * 12, page * 12) : galleryPreviewItems(ranked)
    return <section className={'gallery-result-section' + (!full && which !== 'combined' ? ' gallery-result-section--secondary' : '')} key={which} aria-labelledby={panelId + '-' + which}>
      {full ? <><h2 className="visually-hidden" id={panelId + '-' + which}>{text.title}</h2>
        {unconfirmed && <p className="field__help">{reviewDescription}</p>}</>
        : <div className="gallery-result-section__heading"><ResultChannelLabel channel={which} id={panelId + '-' + which} title={text.title}
            description={which === 'combined' && unconfirmed ? reviewDescription : text.description} />
          <div className="gallery-result-section__actions">
            {renderCandidateInbox(which)}
            {state === 'preview' && ranked.length > GALLERY_PREVIEW_LIMIT
              ? <Link className="gallery-result-section__more" to={linkTo(which)} aria-label={text.more}>더 보기<ArrowRight aria-hidden="true" /></Link>
              : <span className="gallery-result-section__more-slot" aria-hidden="true" />}
          </div>
        </div>}
      {state === 'error' ? <EmptyState title="결과를 불러오지 못했어요" description="다른 결과를 살펴보거나 다시 시도해 주세요." error><RetryButton onClick={() => retry(which)} /></EmptyState>
        : state === 'loading' ? <AiSearching compact label="사진을 골라보고 있어요" />
        : state === 'empty' || !shown.length ? <EmptyState search={full || which === 'combined'} title="조건에 맞는 사진이 없어요"
          description={full || which === 'combined' ? '검색어를 바꿔 다시 검색해 보세요.' : undefined} />
        : <>{full && totalPages > 1 && <Pagination page={page} pages={totalPages} onChange={changePage} inputId={'gallery-' + which + '-page-top'} position="top" />}
          <div className="gallery-result-grid">{shown.map(photo => <GalleryResultCard photo={photo} key={photo.id} to={photoLink(photo, which)}
            exactMatch={exactMatches.has(photo.id)} score={import.meta.env.DEV ? ranking?.[photo.id]?.[axis] : undefined} />)}</div>
          {full && totalPages > 1 && <Pagination page={page} pages={totalPages} onChange={changePage} inputId={'gallery-' + which + '-page-bottom'} />}
        </>}
    </section>
  }

  const assistantToggle = <button type="button" className="button button--secondary" ref={toggle} aria-controls={panelId} aria-expanded={open} disabled={!!editor} onClick={() => showAssistant(!open)}><MessageSquare aria-hidden="true" />{open ? '도우미 접기' : '검색 도우미'}</button>
  const pageActions = channel || wide ? <div className="gallery-results__page-actions">
    {channel && renderCandidateInbox(channel)}
    {wide && assistantToggle}
  </div> : undefined
  const renderQuerySummary = (action?: ReactNode, feedback?: ReactNode) => <GalleryQuerySummary
    key={draft.query + ':' + (draft.photo ? localPhotoId(draft.photo) : 'text')} draft={draft} editButtonRef={editButton}
    onEdit={startEditing} onSearch={query => commitSearch({ ...draft, query })} secondaryAction={action} feedback={feedback} />
  return <div className={'gallery-search-shell' + (wide && open ? ' gallery-search-shell--open' : '')}><main id="main-content" className="content-workspace gallery-results" onClickCapture={event => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.button !== 0 || !(event.target instanceof Element)) return
    const link = event.target.closest('a')
    if (link) rememberScroll(link.closest('dialog') ? undefined : link)
  }}>
    <PageHeading title={channel ? textForChannel(channel, !!draft.photo, hasQuery).title : '찾은 이미지'} back={channel ? { to: linkTo(), label: '찾은 이미지로' } : fromHistory ? { to: '/history', label: '찾은 기록으로' } : undefined} action={pageActions} />
    <div className="result-search-tools">
      {editor ? <div className="gallery-query-editor"><SearchComposer mode="gallery" draft={editor.draft} error={editorError} textareaRef={editorInput} initialAttachmentOpen={editor.photoEdit} submitLabel="다시 검색"
        onDraft={patch => { setEditor(previous => previous ? { ...previous, draft: { ...previous.draft, ...patch } } : previous); setEditorError('') }} onSubmit={commitEditing} onError={setEditorError}
        secondaryAction={<button type="button" className="button button--secondary gallery-query-editor__cancel" onClick={cancelEditing}>취소</button>} />
        {editorError && <p id="search-error" className="form-error" role="alert">{editorError}</p>}
      </div> : onRefine ? <AiQueryOptimizer mode="gallery" baseQuery={draft.query} state={assistant} onChange={changeAssistant} onApply={onRefine}
        renderInline={renderQuerySummary} /> : renderQuerySummary()}
      {!editor && referenceDescriptions.length > 0 && <details className="gallery-reference-analysis">
        <summary>참고 사진에서 본 특징</summary>
        {referenceDescriptions.map((description, index) => <p key={index}>{description}</p>)}
      </details>}
      <p role="status" className="visually-hidden">{editNotice}</p>
    </div>
    <div className="gallery-results__toolbar"><p>{gallery.name} · {gallery.files.length.toLocaleString('ko-KR')}장</p>
      {!wide && assistantToggle}
    </div>
    <DemoNotice><span role="status">
      {exactBusy && !rankBusy && '같은 파일 확인 중 · '}
      {`분석 완료 ${formatPhotoCount(rankedCount)}`}
      {failedCount > 0 && ` · 실패 ${formatPhotoCount(failedCount)}`}
      {unreadCount > 0 && ` · 미분석 ${formatPhotoCount(unreadCount)}`}
    </span></DemoNotice>
    <SearchMotion key={rankKey} pending={!!searching} partial={hasResults}
      autoScrollKey={!channel && run?.attempt ? rankKey : undefined} continuing={hasResults && (run?.attempt ?? 0) > 1}
      kind="gallery" results={resultSurface} anchor={resultAnchor} onStop={stopWaiting} />
    <div className="gallery-results__sections" ref={resultSurface}
      onFocusCapture={event => { if ((event.target as HTMLElement).closest('.gallery-result-section')) protect() }}
      onPointerDownCapture={event => { if ((event.target as HTMLElement).closest('a, button, input')) protect() }}>
      {stopped && <SearchWaitStopped onRetry={gallerySearchSession.retry} retained={hasResults} />}
      {(hasResults || (!!run && !searching && !retryable && !stopped))
        && (channel ? renderChannel(channel, true) : GALLERY_CHANNELS.map(which => renderChannel(which)))}
    </div>
    {retryable && <div className="result-search-tools__error">
      <p className="form-error" role="alert">{rankError || (failedCount
        ? '일부 사진을 분석하지 못했어요. 파일을 옮겼다면 사진이나 폴더를 다시 연결해 주세요.'
        : '아직 분석하지 않은 사진이 있어요. 확인한 사진을 보거나 분석을 다시 시작할 수 있어요.')}</p>
      <button type="button" className="button button--secondary" onClick={gallerySearchSession.retry}>
        {run.restartRequired ? '전체 사진 다시 분석' : '사진 분석 다시 시도'}
      </button>
    </div>}
  </main>
    {wide ? open && <div className="gallery-assistant-dock"><GallerySearchAssistant id={panelId} wide state={assistant} baseQuery={draft.query} inputRef={assistantInput} onChange={changeAssistant} onClose={() => showAssistant(false)} onApply={onRefine} /></div>
      : <Modal open={open} title="검색 도우미" focusKey={panelId} className="gallery-assistant-modal" initialFocus={assistantInput} onClose={() => showAssistant(false)}><GallerySearchAssistant id={panelId} wide={false} hideHeading state={assistant} baseQuery={draft.query} inputRef={assistantInput} onChange={changeAssistant} onClose={() => showAssistant(false)} onApply={onRefine} /></Modal>}
  </div>
}
