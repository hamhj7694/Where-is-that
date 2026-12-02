import { useState } from 'react'
import { useBrowserScope, type BrowserScope } from '../auth/browser-scope'
import type { SearchRecord } from '../search/history'
import type { Valuable } from '../workspace/data'
import { discoveryFlags } from './flags'
import { emptyPersonalPreference, PERSONAL_SIGNAL_LIMIT, personalKey, personalPreference, type PersonalPreference, type PersonalSource } from './personal-model'

export function erasePersonalDiscovery(scope: BrowserScope) {
  try { localStorage.removeItem(personalKey(scope)) } catch { /* Storage may be unavailable. */ }
}

export function usePersonalDiscovery() {
  const scope = useBrowserScope()
  const [preference, setState] = useState(() => {
    if (!discoveryFlags.personal || !scope) return emptyPersonalPreference
    try { return personalPreference(JSON.parse(localStorage.getItem(personalKey(scope)) ?? 'null')) }
    catch { return emptyPersonalPreference }
  })
  function update(next: PersonalPreference) {
    if (!scope || !discoveryFlags.personal) return
    const supported = personalPreference(next)
    setState(supported)
    if (!supported.enabled) { erasePersonalDiscovery(scope); return }
    try { localStorage.setItem(personalKey(scope), JSON.stringify(supported)) } catch { /* The view can still compare in memory. */ }
  }
  return { preference, update }
}

export default function PersonalDiscoverySettings({ records, items }: { records: SearchRecord[]; items: Valuable[] }) {
  const scope = useBrowserScope()
  const { preference, update } = usePersonalDiscovery()
  const available = [
    { label: '등록한 물건', entries: items.slice(0, 20).map((item): PersonalSource & { title: string } => ({ kind: 'valuable', id: item.id, title: item.name })) },
    { label: '찾은 분실물 검색', entries: records.filter(record => record.mode === 'lost' && record.draft.query.trim()).slice(0, 20).map((record): PersonalSource & { title: string } => ({ kind: 'search', id: record.id, title: record.draft.query })) },
  ]
  if (!scope) return null

  function select(source: PersonalSource, selected: boolean) {
    const remaining = preference.sources.filter(entry => entry.id !== source.id || entry.kind !== source.kind)
    update({ ...preference, sources: selected ? [...remaining, source] : remaining })
  }

  return <section className="settings-group personal-discovery-settings" aria-labelledby="personal-discovery-title">
    <h2 id="personal-discovery-title">개인 맞춤 탐색</h2>
    <label className="checkbox-row"><input type="checkbox" checked={preference.enabled}
      onChange={event => update({ ...emptyPersonalPreference, enabled: event.target.checked })} />내가 고른 단서와 공개 목록 비교</label>
    <p className="field__help">선택한 텍스트를 브라우저에서 비교해요. 끄면 이 브라우저에 저장한 선택과 숨김 목록을 지워요.</p>
    {preference.enabled && <>
      <p className="field__help">최대 {PERSONAL_SIGNAL_LIMIT}개를 선택할 수 있어요. 홈을 열어 두는 동안 확인합니다.</p>
      <div className="personal-discovery-settings__sources">{available.map(group => <fieldset key={group.label}>
        <legend>{group.label}</legend>
        {group.entries.length ? group.entries.map(entry => {
          const picked = preference.sources.some(source => source.id === entry.id && source.kind === entry.kind)
          return <label className="checkbox-row" key={entry.id}><input type="checkbox" checked={picked}
            disabled={!picked && preference.sources.length >= PERSONAL_SIGNAL_LIMIT}
            onChange={event => select({ kind: entry.kind, id: entry.id }, event.target.checked)} />{entry.title}</label>
        }) : <p className="field__help">고를 수 있는 항목이 없어요.</p>}
      </fieldset>)}</div>
      {preference.hidden.length > 0 && <button type="button" className="button button--secondary" onClick={() => update({ ...preference, hidden: [] })}>숨긴 후보 다시 보기</button>}
    </>}
  </section>
}
