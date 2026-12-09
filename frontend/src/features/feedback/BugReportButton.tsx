import { useContext, useId, useRef, useState, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import Modal from '../../components/Modal'
import { publicRequestCredentials } from '../search/public-request'
import { actions, DiagnosticsContext, screens, type DiagnosticEvent } from './diagnostics'

export default function BugReportButton() {
  const diagnostics = useContext(DiagnosticsContext)
  const [events, setEvents] = useState<DiagnosticEvent[] | null>(null)
  return <><button type="button" aria-haspopup="dialog" onClick={() => setEvents(diagnostics?.snapshot() ?? [])}>오류 신고</button>
    {events && createPortal(<ReportDialog events={events} close={() => setEvents(null)} />, document.body)}</>
}

function ReportDialog({ events, close }: { events: DiagnosticEvent[]; close: () => void }) {
  const formId = useId()
  const input = useRef<HTMLTextAreaElement>(null)
  const attempt = useRef<{ payload: string; id: string } | null>(null)
  const inFlight = useRef(false)
  const [description, setDescription] = useState('')
  const [includeLogs, setIncludeLogs] = useState(true)
  const [saving, setSaving] = useState(false)
  const [receipt, setReceipt] = useState('')
  const [error, setError] = useState('')

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (inFlight.current || !description.trim()) return
    inFlight.current = true
    setSaving(true)
    setError('')
    const details = { description: description.trim(), events: includeLogs ? events : [] }
    const payload = JSON.stringify(details)
    try {
      if (attempt.current?.payload !== payload) attempt.current = { payload, id: crypto.randomUUID() }
      const { id } = attempt.current
      const response = await fetch('/api/bug-reports', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: publicRequestCredentials,
        referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(20_000),
        body: JSON.stringify({ requestId: id, ...details }),
      })
      if (response.status === 429) { setError('신고가 몰리고 있어요. 1분 뒤 다시 보내 주세요.'); return }
      if (!response.ok || (await response.json()).receipt !== id) throw new Error()
      setReceipt(id)
    } catch {
      setError('접수를 확인하지 못했어요. 작성한 내용으로 다시 보낼 수 있어요.')
    } finally { inFlight.current = false; setSaving(false) }
  }

  return <Modal open title={receipt ? '신고를 접수했어요' : '오류 신고'} focusKey={receipt || 'report'}
    initialFocus={receipt ? undefined : input} onClose={close} closeDisabled={saving}
    footer={receipt ? <button type="button" className="button button--primary" onClick={close}>확인</button> :
      <div className="button-row"><button type="button" className="button button--secondary" onClick={close} disabled={saving}>취소</button>
        <button className="button button--primary" type="submit" form={formId} disabled={saving || !description.trim()}>{saving ? '보내는 중…' : '신고 보내기'}</button></div>}>
    {receipt ? <p role="status">접수번호 <strong>{receipt}</strong></p> :
      <form id={formId} onSubmit={submit} className="bug-report-form">
        <label htmlFor={formId + '-text'}>어떤 문제가 있었나요?</label>
        <textarea id={formId + '-text'} ref={input} rows={4} maxLength={2000} required disabled={saving}
          placeholder="예: 사진을 넣어 검색했는데 결과 카드가 뜨지 않았어요." value={description} onChange={e => setDescription(e.target.value)} />
        <p className="field__help">이름, 연락처, 비밀번호 등 개인정보는 적지 마세요.</p>
        <label><input type="checkbox" checked={includeLogs} disabled={saving} onChange={e => setIncludeLogs(e.target.checked)} /> 최근 사용 기록 함께 보내기</label>
        <p className="field__help">최근 15분의 화면 이동과 기능 상태를 최대 30건까지 첨부해요. 검색어와 사진은 포함하지 않아요.</p>
        {includeLogs && <details><summary>첨부할 기록 보기 ({events.length}건)</summary><ol>
          {events.map((e, i) => <li key={i}>{e.secondsAgo}초 전 · {screens[e.screen]} · {actions[e.action]}
            {e.compared != null && ` · 비교 ${e.compared}장`}{e.failed != null && ` · 실패 ${e.failed}장`}</li>)}
        </ol></details>}
        {error && <p role="alert" className="form-error">{error}</p>}
      </form>}
  </Modal>
}
