import { beginSearch } from '../feedback/search-metrics'
import { useEffect, useRef, useState, type ClipboardEvent, type ReactNode, type RefObject } from 'react'
import { ImagePlus, Search, X } from 'lucide-react'
import { assertImageReadable, canSubmitWithEnter, clipboardImageFiles, getReferencePhotos, getReferencePhotoViews, MAX_LOST_REFERENCE_PHOTOS, snapshotSearchDraft, REFERENCE_PHOTO_VIEWS, type ReferencePhotoView, type SearchDraft } from './model'
import { usePhotoPreview } from './usePhotoPreview'
import { copy } from './copy'
import LostReferenceDialog from './LostReferenceDialog'
import LostReferenceNameReview from './LostReferenceNameReview'
import { canUseLocalPhotoDevice } from './gallery-local-rank'
import { localPhotoId } from '../workspace/data'
import { prepareAiSearch } from './ai-search-api'
import { canUseLostReferenceSearch, verifyLostReferenceDevice } from './lost-reference-run'

function AttachedPhoto({ file, index, view, onEdit, onRemove }: { file: File; index: number; view: ReferencePhotoView; onEdit: (button: HTMLButtonElement) => void; onRemove: () => void }) {
  const source = usePhotoPreview(file)
  return <div className="lost-attachment"><div><button type="button" className="attachment__preview-button" aria-label={`참고 사진 ${index + 1} 편집`} aria-haspopup="dialog" onClick={event => onEdit(event.currentTarget)}>{source && <img src={source} alt={`참고 사진 ${index + 1}`} draggable={false} />}</button><span className="lost-attachment__view">{REFERENCE_PHOTO_VIEWS.find(option => option.value === view)?.label ?? '미지정'}</span></div>
    <button type="button" className="icon-button" aria-label={`참고 사진 ${index + 1} 삭제`} onClick={onRemove}><X aria-hidden="true" /></button></div>
}

interface Props {
  draft: SearchDraft; error: string; textareaRef: RefObject<HTMLTextAreaElement | null>
  onDraft: (patch: Partial<SearchDraft>) => void; onSubmit: (draft?: SearchDraft, autoRankConsent?: boolean) => void; onError: (message: string) => void
  initialAttachmentOpen?: boolean; ready?: boolean; submitLabel?: string; secondaryAction?: ReactNode
}

export default function LostSearchComposer({ draft, error, textareaRef, onDraft, onSubmit, onError, initialAttachmentOpen = false, ready = true, submitLabel, secondaryAction }: Props) {
  const [editor, setEditor] = useState<{ selected: number; dropped: File[]; open?: boolean } | null>(initialAttachmentOpen ? { selected: 0, dropped: [] } : null)
  const [guideOpen, setGuideOpen] = useState(true)
  const [aiBusy, setAiBusy] = useState(false)
  const preparation = useRef<AbortController | null>(null)
  useEffect(() => () => preparation.current?.abort(), [])
  const form = useRef<HTMLFormElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const opener = useRef<HTMLElement | null>(null)
  const composing = useRef(false)
  const photos = getReferencePhotos(draft)
  const photoSearch = canUseLostReferenceSearch()
  const views = getReferencePhotoViews(draft)
  const editorOpen = !!editor && editor.open !== false
  const attachmentKey = photos.map((file, index) => localPhotoId(file) + ':' + views[index]).join('|')
  function cancelPreparation() {
    if (!preparation.current) return
    preparation.current.abort()
    preparation.current = null
    setAiBusy(false)
  }
  function openEditor(selected = -1, dropped: File[] = [], button: HTMLElement | null = trigger.current) { cancelPreparation(); opener.current = button; setEditor({ selected: editor ? selected : Math.max(0, selected), dropped, open: true }) }
  function closeEditor() { setEditor(null); requestAnimationFrame(() => { if (initialAttachmentOpen) textareaRef.current?.focus(); else (opener.current?.isConnected ? opener.current : trigger.current)?.focus() }) }
  function commit(files: File[], photoViews: ReferencePhotoView[]) { cancelPreparation(); onDraft({ photo: files[0] ?? null, photos: [...files], photoViews: [...photoViews], aiPlan: undefined }); onError('') }
  function applyReferenceName(name: string) {
    cancelPreparation()
    const query = draft.query.trim()
    if (!query.includes(name)) {
      const next = [query, name].filter(Boolean).join(' ')
      if (next.length > 300) {
        onError('이름을 추가할 수 있도록 검색 내용을 조금 줄여 주세요.')
        return
      }
      onDraft({ query: next, aiPlan: undefined })
    }
    onError('')
    textareaRef.current?.focus()
  }

  async function pasteImages(event: ClipboardEvent<HTMLTextAreaElement>) {
    const files = clipboardImageFiles(event.clipboardData)
    if (!files.length) return
    event.preventDefault()
    const room = MAX_LOST_REFERENCE_PHOTOS - photos.length
    if (room <= 0) { onError(`참고 사진은 ${MAX_LOST_REFERENCE_PHOTOS}장까지 추가할 수 있어요.`); return }
    const accepted = files.slice(0, room)
    try {
      const checks = await Promise.allSettled(accepted.map(assertImageReadable))
      const readable = accepted.filter((_, index) => checks[index].status === 'fulfilled')
      if (readable.length) commit([...photos, ...readable], [...views, ...readable.map((): ReferencePhotoView => 'unspecified')])
      if (readable.length !== accepted.length) onError(readable.length
        ? `참고 사진 ${accepted.length - readable.length}장을 읽지 못했어요. 읽을 수 있는 사진만 추가했어요.`
        : '참고 사진을 읽지 못했어요. 다른 사진을 선택하거나 찾는 물건을 글로 알려 주세요.')
    } catch (error) {
      onError(error instanceof Error ? error.message : '사진을 읽지 못했어요.')
    }
  }
  async function submitSearch() {
    if (preparation.current) return
    const selected = snapshotSearchDraft('lost', photoSearch ? draft : { ...draft, photo: null, photos: [], referenceSearch: false })
    const usePhotos = getReferencePhotos(selected).length > 0
    if (!selected.query && !usePhotos) {
      onError(photos.length ? '이 환경에서는 글로 검색할 수 있어요. 기억나는 특징을 적어 주세요.' : copy.emptyInput)
      textareaRef.current?.focus()
      return
    }
    const controller = new AbortController()
    const measurement = beginSearch(usePhotos ? (selected.query ? 'mixed' : 'photo') : 'text')
    preparation.current = controller
    setAiBusy(true)
    try {
      if (usePhotos) await verifyLostReferenceDevice(controller.signal)
      const aiPlan = selected.query ? await prepareAiSearch('lost', selected.query, [], {}, controller.signal).catch(() => undefined) : undefined
      // Comparing public records is independent of the optional query interpretation.
      if (!controller.signal.aborted) {
        measurement?.('ready')
        onSubmit({ ...selected, aiPlan }, true)
      } else measurement?.('stopped')
    } catch (cause) {
      measurement?.(controller.signal.aborted ? 'stopped' : 'error')
      if (!controller.signal.aborted) onError(cause instanceof Error ? cause.message : '사진 비교를 시작하지 못했어요.')
    } finally {
      if (preparation.current === controller) {
        preparation.current = null
        setAiBusy(false)
      }
    }
  }
  return <><form ref={form} className={`composer ${error ? 'composer--error' : ''}`} aria-label="분실물 찾기 입력" aria-busy={!ready} onSubmit={event => {
    event.preventDefault()
    if (!ready || editorOpen || aiBusy) return
    void submitSearch()
  }}
    onDragOver={event => { event.preventDefault(); event.dataTransfer.dropEffect = ready ? 'copy' : 'none' }} onDrop={event => { event.preventDefault(); if (ready && event.dataTransfer.files.length) openEditor(photos.length, Array.from(event.dataTransfer.files)) }}>
    <div className="composer__body"><label htmlFor="search-query">{copy.lost.inputLabel}</label><textarea ref={textareaRef} id="search-query" value={draft.query} disabled={!ready} placeholder={ready ? copy.lost.placeholder : '검색을 준비하고 있어요. 잠시만 기다려 주세요.'} rows={3} maxLength={300} spellCheck={false} autoComplete="off" aria-invalid={!!error} aria-describedby={error ? 'search-error' : undefined}
      onChange={event => { cancelPreparation(); onDraft({ query: event.target.value.slice(0, 300), aiPlan: undefined }) }} onCompositionStart={() => { composing.current = true }} onCompositionEnd={() => { composing.current = false }}
      onPaste={event => void pasteImages(event)}
      onKeyDown={event => { if (canSubmitWithEnter({ key: event.key, shiftKey: event.shiftKey, isComposing: composing.current || event.nativeEvent.isComposing, keyCode: event.nativeEvent.keyCode })) { event.preventDefault(); if (!editorOpen) form.current?.requestSubmit() } }} />
      {!!photos.length && <div className="lost-attachments" aria-label={`참고 사진 ${photos.length}장`}>{photos.map((file, index) => <AttachedPhoto key={index} file={file} index={index} view={views[index]} onEdit={button => openEditor(index, [], button)} onRemove={() => { commit(photos.filter((_, position) => position !== index), views.filter((_, position) => position !== index)); requestAnimationFrame(() => trigger.current?.focus()) }} />)}<span>{photos.length}/{MAX_LOST_REFERENCE_PHOTOS}장</span></div>}
      {!!photos.length && canUseLocalPhotoDevice() && <LostReferenceNameReview key={attachmentKey} photos={photos}
        disabled={aiBusy || editorOpen} onConfirm={applyReferenceName} />}
    </div><div className="composer__toolbar"><button ref={trigger} type="button" className="attachment-button" aria-haspopup="dialog" disabled={!ready} onClick={() => openEditor()}><ImagePlus aria-hidden="true" /><span>{photos.length ? '참고 사진 편집' : photoSearch ? '참고 사진 추가' : '참고 사진 미리 보기'}</span></button>
      <span className="keyboard-hint" aria-hidden="true">줄바꿈 <kbd>Shift</kbd> <kbd>↵</kbd> · 이미지 붙여넣기</span>{secondaryAction}<button type="submit" className="button button--primary search-button" disabled={!ready || aiBusy}><Search aria-hidden="true" /><span role="status">{!ready ? '검색 준비 중…' : aiBusy ? '검색 중…' : photoSearch && photos.length ? (draft.query.trim() ? '글과 사진으로 찾기' : '사진으로 찾기') : submitLabel ?? copy.lost.action}</span></button></div>
    {!!photos.length && <p className="field__help">{photoSearch ? '검색하면 선택한 사진을 이 기기에서만 비교해요. 사진은 검색 기록에 저장하지 않아요.' : '참고 사진은 미리 보기예요. 검색은 글로 해요.'}</p>}
  </form>{editor && <LostReferenceDialog key={attachmentKey} open={editorOpen} photos={photos} views={views} selected={editor.selected} dropped={editor.dropped} guideOpen={guideOpen} onGuideToggle={setGuideOpen} onClose={closeEditor} onConfirm={commit} />}</>
}
