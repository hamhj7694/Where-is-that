const inputRoutes = ['/gallery', '/lost-found']

type TransitionKind = 'page' | 'search' | 'none'

function resultFamily(path: string) {
  return inputRoutes.find(route => path === route + '/results' || path.startsWith(route + '/results/'))
}

export function isDetail(path: string) {
  return path.startsWith('/gallery/photo/') || path.startsWith('/lost-found/item/')
}

export function routeTransitionKind(from: string, to: string): TransitionKind {
  if (from === to || (inputRoutes.includes(from) && inputRoutes.includes(to))) return 'none'

  const before = resultFamily(from)
  const after = resultFamily(to)
  if (before && before === after) return 'none'
  if (after === from) return 'search'
  return 'page'
}

export function routeAnnouncement(path: string) {
  if (path === '/') return '다시찾다. 홈'
  if (path === '/gallery') return '갤러리에서 사진 찾기'
  if (path === '/lost-found') return '분실물 찾기'
  if (path === '/direct-search') return '직접 찾기'
  if (resultFamily(path)) return '검색 결과'
  if (isDetail(path)) return '사진 또는 물건 상세'
  if (path === '/history' || path === '/recent') return '기록'
  if (path.startsWith('/valuables')) return '보관함'
  if (path === '/settings') return '설정'
  if (path === '/account' || path.startsWith('/auth/')) return '계정'
  return '새 페이지'
}
