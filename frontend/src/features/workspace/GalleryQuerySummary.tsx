import { useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode, type RefObject } from 'react'
import { ChevronDown, ChevronUp, Images } from 'lucide-react'
import { usePhotoPreview } from '../search/usePhotoPreview'
import { canSubmitWithEnter, getReferencePhotos, getReferencePhotoViews, REFERENCE_PHOTO_VIEWS, type ReferencePhotoView, type SearchDraft, type SearchMode } from '../search/model'
import { localPhotoId, photoFromFile } from './data'
import { PhotoViewer } from './components'
import { AiSearchPlanView } from '../search/AiSearchControls'

interface Props {
  draft: SearchDraft
  mode?: SearchMode
  editButtonRef: RefObject<HTMLButtonElement | null>
  onEdit: (photo?: boolean, query?: string) => void
  onSearch: (query: string, signal: AbortSignal) => string | void | Promise<string | void>
  secondaryAction?: ReactNode
  feedback?: ReactNode
}

function ReferencePhoto({ file, index, view, onEdit }: { file: File; index: number; view: ReferencePhotoView; onEdit: () => void }) {
  const source = usePhotoPreview(file)
  const [open, setOpen] = useState(false)
  const label = REFERENCE_PHOTO_VIEWS.find(option => option.value === view)?.label ?? '미지정'
  return <div className="lost-query-summary__photo"><button type="button" className="gallery-query-summary__photo" aria-label={`참고 사진 ${index + 1}, ${label}, 크게 보기`} aria-haspopup="dialog" onClick={() => setOpen(true)}>{source ? <img src={source} alt={`검색 참고 사진 ${index + 1}`} /> : <Images aria-hidden="true" />}</button><span>{label}</span>
    <PhotoViewer photo={photoFromFile(file, localPhotoId(file))} open={open} onClose={() => setOpen(false)} className="gallery-reference-viewer" footer={<button type="button" className="button button--primary" onClick={() => { setOpen(false); onEdit() }}>사진 추가·편집</button>} /></div>
}

export default function GalleryQuerySummary({ draft, mode = 'gallery', editButtonRef, onEdit, onSearch, secondaryAction, feedback }: Props) {
  const source = usePhotoPreview(mode === 'gallery' ? draft.photo : null)
  const [query, setQuery] = useState(draft.query)
  const [expanded, setExpanded] = useState(false)
  const [canExpand, setCanExpand] = useState(false)
  const [viewerOpen, setViewerOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const text = useRef<HTMLTextAreaElement>(null)
  const composing = useRef(false)
  const pending = useRef<AbortController | null>(null)
  const textId = useId()
  const changed = query.trim() !== draft.query.trim()
  const photos = mode === 'lost' ? getReferencePhotos(draft) : []
  const views = mode === 'lost' ? getReferencePhotoViews(draft) : []
  const hasPhoto = mode === 'lost' ? photos.length > 0 : !!draft.photo
  useLayoutEffect(() => () => pending.current?.abort(), [])
  useLayoutEffect(() => {
    if (expanded || !text.current) return
    const element = text.current
    const measure = () => setCanExpand(query.includes('\n') || element.scrollHeight > element.clientHeight + 1)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [query, expanded])

  function cancelPending() {
    pending.current?.abort()
    pending.current = null
    setBusy(false)
  }

  function cancel() {
    cancelPending()
    setQuery(draft.query)
    setError('')
    setExpanded(false)
    text.current?.focus()
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!changed || pending.current) return
    const controller = new AbortController()
    pending.current = controller
    setBusy(true)
    setError('')
    try {
      const message = await onSearch(query.trim(), controller.signal)
      if (!controller.signal.aborted) setError(message ?? '')
    } finally {
      if (pending.current === controller) {
        pending.current = null
        if (!controller.signal.aborted) setBusy(false)
      }
    }
  }

  function editPhoto() {
    cancelPending()
    onEdit(true, query)
  }

  const editButton = <button type="button" className="button button--secondary gallery-query-summary__edit" ref={editButtonRef} onClick={() => onEdit(false, query)}>검색 수정</button>
  return <><div className={'query-summary gallery-query-summary' + (hasPhoto ? '' : ' gallery-query-summary--text-only') + (mode === 'lost' ? ' lost-query-summary' + (photos.length > 1 ? ' lost-query-summary--multiple' : '') : '')}>
    {mode === 'gallery' && draft.photo && <button type="button" className="gallery-query-summary__photo" aria-label="검색 참고 사진 크게 보기" aria-haspopup="dialog" onClick={() => setViewerOpen(true)}>{source ? <img src={source} alt="검색에 참고한 사진" /> : <Images aria-hidden="true" />}</button>}
    <form className="gallery-query-summary__content" onSubmit={event => void submit(event)}>
      <label htmlFor={textId} className="visually-hidden">검색어</label>
      <textarea id={textId} ref={text} className={'gallery-query-summary__text' + (expanded ? ' is-expanded' : '')}
        value={query} placeholder={draft.referenceSearch ? '참고 사진으로 찾은 결과' : hasPhoto ? '검색어 추가' : '검색어를 입력해 주세요'} rows={expanded ? 4 : 1} maxLength={300}
        spellCheck={false} autoComplete="off" aria-invalid={!!error} aria-describedby={error ? textId + '-error' : undefined}
        onChange={event => { cancelPending(); setQuery(event.target.value); setError('') }}
        onCompositionStart={() => { composing.current = true }} onCompositionEnd={() => { composing.current = false }}
        onKeyDown={event => {
          if (!canSubmitWithEnter({ key: event.key, shiftKey: event.shiftKey, isComposing: composing.current || event.nativeEvent.isComposing, keyCode: event.nativeEvent.keyCode })) return
          event.preventDefault()
          event.currentTarget.form?.requestSubmit()
        }} />
      {(canExpand || expanded) && <button type="button" className="gallery-query-summary__expand" aria-expanded={expanded} aria-controls={textId} onClick={() => setExpanded(previous => !previous)}>{expanded ? '접기' : '펼치기'}{expanded ? <ChevronUp aria-hidden="true" /> : <ChevronDown aria-hidden="true" />}</button>}
      {changed ? <div className="gallery-query-summary__actions">
        <button type="button" className="button button--secondary" onClick={cancel}>취소</button>
        <button type="submit" className="button button--primary" disabled={busy}>{busy ? '검색 준비 중…' : '다시 검색'}</button>
      </div> : mode === 'lost' || secondaryAction ? <div className={mode === 'lost' ? 'lost-query-summary__actions' : 'gallery-query-summary__tools'}>{secondaryAction}{editButton}</div> : editButton}
      {error && <p id={textId + '-error'} className="form-error gallery-query-summary__error" role="alert">{error}</p>}
    </form>
    {mode === 'lost' && (hasPhoto || draft.referenceSearch) && <div className="lost-query-summary__references">
      {hasPhoto ? <>
        <p className="field__help">참고 사진 {photos.length}장</p>
        <div className="lost-query-summary__photos">{photos.map((file, index) => <ReferencePhoto key={localPhotoId(file) + '-' + index} file={file} index={index} view={views[index]} onEdit={editPhoto} />)}</div>
      </> : <div className="lost-query-summary__reattach">
        <p className="field__help">이 기록에는 검색 조건과 후보가 남아 있어요.</p>
        <button type="button" className="text-button" onClick={editPhoto}>사진 다시 선택</button>
      </div>}
    </div>}
    {!changed && feedback && <div className="lost-query-summary__feedback">{feedback}</div>}
  </div>{mode === 'gallery' && draft.aiPlan && <AiSearchPlanView plan={draft.aiPlan} originalQuery={draft.aiPlan.originalQuery || draft.query} />}
  {mode === 'gallery' && draft.photo && <PhotoViewer photo={photoFromFile(draft.photo, localPhotoId(draft.photo))} open={viewerOpen} onClose={() => setViewerOpen(false)} className="gallery-reference-viewer"
    footer={<button type="button" className="button button--primary" onClick={() => { setViewerOpen(false); editPhoto() }}>사진 변경·수정</button>} />}</>
}
