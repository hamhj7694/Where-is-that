import type { Candidate } from '../search/catalog-model'

// A single, short-lived handoff from a public result card. Never part of the
// URL, router history, persistent storage, bookmarks or contact information.
type Preview = Pick<Candidate, 'id' | 'title' | 'image'>
let selected: Preview | undefined

export function rememberPublicCard(item: Candidate, showImage: boolean) {
  if (item.source !== 'police' && item.source !== 'portal') return
  const preview = { id: item.id, title: item.title, image: showImage ? item.image : null }
  selected = preview
  setTimeout(() => { if (selected === preview) selected = undefined }, 15_000)
}

export function publicCardPreview(id: string) {
  return selected?.id === id ? selected : undefined
}

export function clearPublicCard(preview?: Preview) {
  if (selected === preview) selected = undefined
}
