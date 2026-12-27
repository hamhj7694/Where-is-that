/** Preserve reading order, using fresh card data and appending only new keys. */
export function stableArrivals<T>(items: readonly T[], previous: readonly string[], key: (item: T) => string) {
  const remaining = new Map(items.map(item => [key(item), item]))
  const ordered: T[] = []
  for (const id of previous) {
    const item = remaining.get(id)
    if (item !== undefined) ordered.push(item)
    remaining.delete(id)
  }
  return ordered.concat([...remaining.values()])
}

export function filterInbox<T>(items: readonly T[], query: string, text?: (item: T) => string) {
  if (!text || !query.trim()) return items
  const terms = query.trim().toLowerCase().split(/\s+/)
  return items.filter(item => {
    const data = text(item).toLowerCase()
    return terms.every(term => data.includes(term))
  })
}
