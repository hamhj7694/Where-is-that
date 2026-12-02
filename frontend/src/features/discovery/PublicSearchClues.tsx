import type { Candidate } from '../search/catalog-model'

export function publicClueDraft(item: Pick<Candidate, 'title' | 'category' | 'color' | 'foundPlace'>) {
  const type = item.category.split('>').map(value => value.trim()).filter(Boolean).at(-1) ?? ''
  const values = [...new Set([item.title.trim(), type, item.color.trim(), item.foundPlace?.trim() ?? ''].filter(Boolean))]
  return values.filter((value, index) => !values.slice(0, index).some(prior => prior.includes(value))).join(' ').slice(0, 300)
}

export default function PublicSearchClues({ item, onApply }: { item: Candidate; onApply: (query: string) => void }) {
  const values = [
    ['물건명', item.title], ['분류', item.category], ['색상', item.color],
    ['습득 지역', item.foundPlace], ['습득일', item.foundAt],
  ].filter(([, value]) => value?.trim())
  const query = publicClueDraft(item)
  if (!values.length || !query) return null

  return <section className="public-search-clues" aria-labelledby="public-search-clues-title">
    <h2 id="public-search-clues-title">이 물건을 찾는 단서</h2>
    <p>공개 기록에 적힌 정보예요. 단서를 검색창으로 가져가 수정할 수 있어요.</p>
    <dl className="detail-facts">{values.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
    <button type="button" className="button button--secondary" onClick={() => onApply(query)}>이 단서로 다시 찾기</button>
  </section>
}
