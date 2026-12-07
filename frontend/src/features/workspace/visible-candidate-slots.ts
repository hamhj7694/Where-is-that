/** Fill vacancies in the visible row without reordering surviving cards. */
export function fillVisibleCandidateSlots(pinned: string[], ranked: string[], capacity: number): string[] {
  const eligible = new Set(ranked)
  const reserved = new Set(pinned)
  const arrivals = [...eligible].filter(id => !reserved.has(id))
  let nextArrival = 0
  const result: string[] = []
  for (const [index, id] of pinned.entries()) {
    if (eligible.has(id)) result.push(id)
    else if (index < capacity && nextArrival < arrivals.length) result.push(arrivals[nextArrival++])
  }
  while (result.length < capacity && nextArrival < arrivals.length) result.push(arrivals[nextArrival++])
  return result
}
