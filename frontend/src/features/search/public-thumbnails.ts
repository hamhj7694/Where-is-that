import { searchHeaders } from '../feedback/search-metrics'
import { publicRequestCredentials } from './public-request'
import type { PhotoFailure } from './ai-search-api'

export const PUBLIC_THUMBNAIL_BATCH = 8

export function publicJpegBlob(dataUrl: string) {
  const bytes = Uint8Array.from(atob(dataUrl.slice('data:image/jpeg;base64,'.length)), character => character.charCodeAt(0))
  return new Blob([bytes], { type: 'image/jpeg' })
}

export async function loadPublicThumbnails(urls: string[], signal: AbortSignal) {
  const response = await fetch('/api/lostfound/photos/local-thumbnails', {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...searchHeaders() }, credentials: publicRequestCredentials,
    cache: 'no-store', redirect: 'error', signal, body: JSON.stringify({ urls }),
  })
  if (!response.ok) throw new Error('공개 사진을 불러오지 못했어요.')
  return await response.json() as { photos: Record<string, string>; failures?: Record<string, PhotoFailure> }
}
