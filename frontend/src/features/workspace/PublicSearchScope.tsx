import type { PublicSearchCoverage } from '../search/lostfound-api'

export default function PublicSearchScope({ coverage, inline = false }: { coverage: PublicSearchCoverage; inline?: boolean }) {
  const phase = coverage.phase === 'priority' ? '우선 조회' : coverage.phase === 'followup' ? '추가 조회'
    : coverage.phase === 'loss-to-present' ? '분실일부터 조회' : ''
  const heading = <>{phase && phase + ' · '}{coverage.from} ~ {coverage.to} · {coverage.complete ? '조회 완료' : '일부 조회'}</>
  const information = <>
    <p>경찰청 {coverage.sources.police?.pagesRead ?? 0}페이지 · 포털기관 {coverage.sources.portal?.pagesRead ?? 0}페이지 확인</p>
    <p>{coverage.basis === 'explicit' ? '선택한 기간' : coverage.basis === 'inferred' ? '입력에서 확인한 기간' : '기본 최근 2개월'}
      {coverage.clipped && ' · 최대 6개월 적용'}</p>
    {coverage.unrestrictedNameLookup && <p>물품명으로는 기간 제한 없이 확인했어요.</p>}
    {coverage.phase === 'followup' && <p>우선 조회 기간 {coverage.priorityFrom} ~ {coverage.priorityTo}</p>}
    {coverage.phase === 'loss-to-present' && <p>분실일 {coverage.priorityFrom}의 목록을 따로 우선 확인해요.</p>}
    {coverage.phase === 'priority' && coverage.followupPending && <p>우선 범위를 확인한 뒤 더 최근 공개 목록을 이어서 살펴봐요.</p>}
    {coverage.basis === 'inferred' && coverage.dateBufferDays !== undefined &&
      <p>분실일과 습득일이 다를 수 있어, 말해 준 시점의 {coverage.dateBufferDays}일 전부터 {coverage.clipped ? '최대 조회일' : '오늘'}까지 살펴봐요.</p>}
  </>
  if (inline) return <div className="public-search-scope"><strong>{heading}</strong>{information}</div>
  return <details className="lost-ai-criteria public-search-scope"><summary>{heading}</summary>{information}</details>
}
