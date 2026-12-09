import { createContext, useCallback, useContext, useEffect } from 'react'
import { useLocation } from 'react-router-dom'

export const screens = {
  home: '홈', 'lost-found': '분실물 찾기', 'lost-results': '분실물 결과', item: '분실물 상세',
  gallery: '갤러리', 'gallery-results': '갤러리 결과', 'direct-search': '직접 찾기',
  history: '찾은 기록', valuables: '보관함', settings: '설정', account: '내 계정',
  auth: '로그인·가입', privacy: '사진 처리 안내', other: '기타 화면',
}
export const actions = {
  page: '화면 열기', 'text-search': '글로 검색', 'photo-search': '사진으로 검색', 'mixed-search': '글과 사진으로 검색',
  'basic-search': '일반 검색', 'ai-search': 'AI 검색', loading: '목록 조회 중', results: '결과 표시',
  'photo-comparison': '사진 비교', partial: '일부 처리 실패', error: '기능 오류',
  stopped: '대기 중단', 'runtime-error': '화면 실행 오류',
}
type Screen = keyof typeof screens
type Action = keyof typeof actions
type Entry = { screen: Screen; action: Action; compared?: number; failed?: number }
export type DiagnosticEvent = Entry & { secondsAgo: number }

export function screenFor(path: string): Screen {
  const [, root, section] = path.split(/[/?#]/)
  if (!root) return 'home'
  if (root === 'lost-found' && section === 'item') return 'item'
  if (root === 'lost-found' && section === 'results') return 'lost-results'
  if (root === 'gallery' && section === 'results') return 'gallery-results'
  return Object.hasOwn(screens, root) ? root as Screen : 'other'
}

export function createDiagnostics() {
  const entries: (Entry & { at: number })[] = []
  return {
    add(entry: Entry) {
      const previous = entries.at(-1)
      if (previous?.screen === entry.screen && previous.action === entry.action) entries.pop()
      entries.push({ ...entry, at: Date.now() })
      if (entries.length > 30) entries.shift()
    },
    snapshot(): DiagnosticEvent[] {
      const now = Date.now()
      return entries.filter(e => e.at >= now - 900_000).map(({ at, ...entry }) => ({
        ...entry, secondsAgo: Math.max(0, Math.floor((now - at) / 1000)),
      }))
    },
  }
}
export const DiagnosticsContext = createContext<ReturnType<typeof createDiagnostics> | null>(null)

export function useRecordEvent() {
  const store = useContext(DiagnosticsContext)
  const screen = screenFor(useLocation().pathname)
  return useCallback((action: Action, compared?: number, failed?: number) => {
    store?.add({ screen, action, compared, failed })
  }, [store, screen])
}

export function useDiagnosticState(action: Action | null, compared?: number, failed?: number) {
  const record = useRecordEvent()
  useEffect(() => { if (action) record(action, compared, failed) }, [record, action, compared, failed])
}
