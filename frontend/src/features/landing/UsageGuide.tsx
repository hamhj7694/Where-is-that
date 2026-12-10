import { useId, useRef, useState, type KeyboardEvent } from 'react'
import { ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react'
import Modal from '../../components/Modal'
import type { Theme } from '../../components/ThemeToggle'
import KakaoMapPanel from '../workspace/KakaoMapPanel'
import { guideTopicGroups, guideTopics, type GuideCapture } from './usage-guide-content'
import './usage-guide.css'

function GuideImage({ capture, caption, theme, home = false }: { capture: GuideCapture; caption: string; theme: Theme; home?: boolean }) {
  const blackFrame = theme === 'black' ? capture.black : undefined
  const frame = blackFrame ?? capture
  const focusStyle = frame.focus && {
    left: `${frame.focus[0]}%`, top: `${frame.focus[1]}%`,
    width: `${frame.focus[2]}%`, height: `${frame.focus[3]}%`,
  }

  return <figure className={home ? 'usage-guide__screen usage-guide__screen--home' : 'usage-guide__screen'} data-capture-theme={blackFrame ? 'black' : undefined}>
    <figcaption>{caption}</figcaption>
    <div className="usage-guide__capture">
      <img src={frame.src} alt={capture.alt} />
      {focusStyle && <span className="usage-guide__highlight" style={focusStyle} aria-hidden="true" />}
    </div>
  </figure>
}

export default function UsageGuide({ open, onClose, todayOption, theme }: {
  open: boolean
  onClose: () => void
  todayOption?: { checked: boolean; onChange: (checked: boolean) => void }
  theme: Theme
}) {
  const id = useId()
  const [active, setActive] = useState(0)
  const [stepIndex, setStepIndex] = useState(0)
  const tabs = useRef<Array<HTMLButtonElement | null>>([])
  const panel = useRef<HTMLElement>(null)
  const topic = guideTopics[active]
  const step = topic.steps[stepIndex]
  const lastStep = topic.steps.length - 1

  function selectTopic(index: number) {
    if (index === active) return
    setActive(index)
    setStepIndex(0)
    panel.current?.scrollTo(0, 0)
  }

  function navigateTabs(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next: number
    switch (event.key) {
      case 'ArrowDown':
      case 'ArrowRight':
        next = (index + 1) % guideTopics.length
        break
      case 'ArrowUp':
      case 'ArrowLeft':
        next = (index + guideTopics.length - 1) % guideTopics.length
        break
      case 'Home':
        next = 0
        break
      case 'End':
        next = guideTopics.length - 1
        break
      default:
        return
    }
    event.preventDefault()
    selectTopic(next)
    tabs.current[next]?.focus()
  }

  function changeStep(direction: number) {
    const next = stepIndex + direction
    if (next < 0 || next >= topic.steps.length) return
    if (next === lastStep) panel.current?.focus({ preventScroll: true })
    setStepIndex(next)
    panel.current?.scrollTo(0, 0)
  }

  return <Modal open={open} title="다시찾다 사용 가이드" className="usage-guide" focusKey="usage-guide" onClose={onClose}>
    <div className="usage-guide__topic-picker">
      <select aria-label="기능 선택" aria-controls={`${id}-panel`} value={active} onChange={event => selectTopic(Number(event.target.value))}>
        {guideTopicGroups.map(group => <optgroup key={group.label} label={group.label}>
          {group.topics.map(item => <option key={item.id} value={guideTopics.indexOf(item)}>{item.label}</option>)}
        </optgroup>)}
      </select>
      <ChevronDown aria-hidden="true" />
    </div>
    <div className="usage-guide__topics" role="tablist" aria-label="기능 선택">
      {guideTopicGroups.map(group => <div key={group.label} className="usage-guide__topic-group" role="group" aria-label={group.label}>
        <p className="usage-guide__topic-heading" aria-hidden="true">{group.label}</p>
        {group.topics.map(item => {
          const index = guideTopics.indexOf(item)
          const Icon = item.icon
          return <button key={item.id} ref={button => { tabs.current[index] = button }} type="button" className="usage-guide__tab" role="tab"
            id={`${id}-tab-${item.id}`} aria-controls={`${id}-panel`} aria-selected={index === active} tabIndex={index === active ? 0 : -1}
            onClick={() => selectTopic(index)} onKeyDown={event => navigateTabs(event, index)}><Icon aria-hidden="true" />{item.label}</button>
        })}
      </div>)}
    </div>
    <section ref={panel} className="usage-guide__panel" role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-tab-${topic.id}`} tabIndex={0}>
      <div className="usage-guide__step" aria-live="polite" aria-atomic="true">
        <div className="usage-guide__step-heading">
          <h3>{step.title}</h3>
          <span className="usage-guide__progress" aria-label={`총 ${topic.steps.length}단계 중 ${stepIndex + 1}단계`}>{stepIndex + 1} / {topic.steps.length}</span>
        </div>
        <p>{step.instruction}</p>
        {step.clues && <dl className="usage-guide__clues">
          {step.clues.map(({ label, examples }) => <div key={label}>
            <dt>{label}</dt><dd>{examples}</dd>
          </div>)}
        </dl>}
      </div>
      {step.capture && <GuideImage capture={step.capture} caption={stepIndex === 0 ? 'PC 홈 화면' : '실제 화면'} theme={theme} home={stepIndex === 0} />}
      {step.walkthrough && <div className="usage-guide__walkthrough" role="group" aria-label={`${step.title} 화면 예시`}>
        {step.walkthrough.map(({ caption, capture }) => <GuideImage key={caption} capture={capture} caption={caption} theme={theme} />)}
        {open && step.mapExample && <KakaoMapPanel item={step.mapExample} example />}
      </div>}
      {step.example && <p className="usage-guide__example-text"><strong>예시</strong> {step.example}</p>}
      {step.note && <p className="usage-guide__detail-note">{step.note}</p>}
      <div className="usage-guide__step-controls" role="group" aria-label="가이드 단계">
        <button className="button button--secondary" type="button" aria-disabled={stepIndex === 0} onClick={() => changeStep(-1)}><ChevronLeft aria-hidden="true" />이전 단계</button>
        {stepIndex < lastStep && <button className="button button--secondary" type="button" onClick={() => changeStep(1)}>다음 단계<ChevronRight aria-hidden="true" /></button>}
      </div>
    </section>
    {todayOption && <label className="usage-guide__hide-today">
      <input type="checkbox" checked={todayOption.checked} onChange={event => todayOption.onChange(event.target.checked)} />
      오늘은 그만 보기
    </label>}
  </Modal>
}
