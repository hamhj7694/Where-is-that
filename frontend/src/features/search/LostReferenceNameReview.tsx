import { useEffect, useRef, useState } from 'react'
import { koreanPersonName } from './ai-match-model'
import { makeThumbnail, requestGalleryModel } from './gallery-local-rank'

function detectedNames(lines: string[]) {
  const names = lines.flatMap(line => {
    const words = line.match(/[가-힣]+/g) ?? []
    // The recognizer can split a short name such as "홍길 동".
    const joined = words.length > 1 ? koreanPersonName(words.join('')) : ''
    return joined ? [joined] : words.map(koreanPersonName).filter(Boolean)
  })
  return [...new Set(names)].slice(0, 4)
}

export default function LostReferenceNameReview({ photos, disabled, onConfirm }: {
  photos: readonly File[]
  disabled: boolean
  onConfirm: (name: string) => void
}) {
  const [index, setIndex] = useState(0)
  const [review, setReview] = useState<{ options: string[]; name: string } | null>(null)
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const controller = useRef<AbortController | null>(null)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => () => controller.current?.abort(), [])
  const showingReview = review !== null
  useEffect(() => { if (showingReview) input.current?.focus() }, [showingReview])

  async function readName() {
    if (controller.current || !photos[index]) return
    const current = new AbortController()
    controller.current = current
    setBusy(true)
    setReview(null)
    setMessage('')
    try {
      const photo = await makeThumbnail(photos[index], 960, 0.75)
      current.signal.throwIfAborted()
      const response = await requestGalleryModel('lost-reference-ocr', current.signal, { photo }) as { lines?: string[] }
      current.signal.throwIfAborted()
      const options = detectedNames(response.lines ?? [])
      setReview({ options, name: options.length === 1 ? options[0] : '' })
      setMessage(options.length ? '읽은 이름을 확인하고 필요하면 고쳐 주세요.' : '이름을 읽지 못했어요. 이름을 직접 적을 수 있어요.')
    } catch (error) {
      if (!current.signal.aborted) setMessage(error instanceof Error ? error.message : '사진 속 글자를 읽지 못했어요.')
    } finally {
      if (controller.current === current) {
        controller.current = null
        if (!current.signal.aborted) setBusy(false)
      }
    }
  }

  function closeReview() {
    setReview(null)
    setMessage('')
  }

  const validName = review ? koreanPersonName(review.name.trim()) : ''
  return <div className="reference-name-review">
    <div className="reference-name-review__actions">
      {photos.length > 1 && <select aria-label="이름을 읽을 참고 사진" value={index} disabled={busy || disabled}
        onChange={event => { setIndex(Number(event.target.value)); closeReview() }}>
        {photos.map((_, position) => <option key={position} value={position}>참고 사진 {position + 1}</option>)}
      </select>}
      <button type="button" className="button button--secondary" disabled={busy || disabled} onClick={() => void readName()}>
        {busy ? '사진 속 글자를 읽는 중…' : '사진 속 이름 읽기'}
      </button>
    </div>
    {message && <p className="field__help" role="status">{message}</p>}
    {review && <div className="reference-name-review__edit">
      {review.options.length > 1 && <div className="reference-name-review__actions" aria-label="사진에서 읽은 이름 후보">
        {review.options.map(option => <button type="button" key={option} className="button button--secondary"
          onClick={() => setReview({ ...review, name: option })}>{option}</button>)}
      </div>}
      <label className="field"><span>검색에 사용할 이름</span><input ref={input} value={review.name} maxLength={3} disabled={disabled} onKeyDown={event => { if (event.key === 'Enter') event.preventDefault() }} autoComplete="off"
        onChange={event => setReview({ ...review, name: event.target.value })} /></label>
      <div className="reference-name-review__actions">
        <button type="button" className="button button--secondary" onClick={closeReview}>취소</button>
        <button type="button" className="button button--primary" disabled={!validName || disabled}
          onClick={() => { onConfirm(validName); closeReview() }}>이 이름 사용</button>
      </div>
    </div>}
  </div>
}
