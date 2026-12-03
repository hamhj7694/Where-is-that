import { browserGalleryEnabled, supportsBrowserPhotoModel } from './browser-photo-model'
import type { GalleryRankMap } from './gallery-search-model'

const BATCH_SIZE = 16
const THUMBNAIL_SIZE = 448
const DEVICE_BASE = 'http://127.0.0.1:5181/v1/'
const DEVICE_PROTOCOL = 'dasichatda-device-gallery-v1'
const DEVICE_UNAVAILABLE = '이 기기에 직접 연결된 사진 분석을 확인하지 못했어요. 로컬 개발 앱에서 다시 시도해 주세요.'

export interface GalleryRankCandidate {
  id: string
  file: File
}

export interface GalleryRankBatch {
  ranking: GalleryRankMap
  failedIds: string[]
  error: string
}

export class GalleryModelChanged extends Error {
  constructor() {
    super('사진 분석 모델이 바뀌었어요. 전체 사진을 다시 비교해 주세요.')
  }
}

export async function makeThumbnail(file: Blob, maxSize = THUMBNAIL_SIZE, quality = 0.86): Promise<string> {
  const bitmap = await createImageBitmap(file)
  try {
    const scale = Math.min(1, maxSize / Math.max(bitmap.width, bitmap.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(bitmap.width * scale))
    canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    const context = canvas.getContext('2d', { alpha: false })
    if (!context) throw new Error('사진을 준비하지 못했어요.')
    context.fillStyle = '#fff'
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    return canvas.toDataURL('image/jpeg', quality)
  } finally {
    bitmap.close()
  }
}

export async function requestGalleryModel(path: string, signal: AbortSignal, input?: object): Promise<unknown> {
  const response = await fetch(DEVICE_BASE + path, {
    method: input ? 'POST' : 'GET',
    headers: { 'X-Dasichatda-Device': DEVICE_PROTOCOL, ...(input ? { 'Content-Type': 'application/json' } : {}) },
    ...(input ? { body: JSON.stringify(input) } : {}),
    credentials: 'omit', redirect: 'error', cache: 'no-store', signal,
  }).catch(() => { signal.throwIfAborted(); throw new Error(DEVICE_UNAVAILABLE) })
  const body: unknown = await response.json().catch(() => null)
  if (response.ok) return body
  const detail = body && typeof body === 'object' && 'detail' in body ? body.detail : null
  const message = detail && typeof detail === 'object' && 'message' in detail && typeof detail.message === 'string' ? detail.message : ''
  throw Object.assign(new Error(message || DEVICE_UNAVAILABLE), { status: response.status })
}

export function canUseLocalPhotoDevice(): boolean {
  return import.meta.env.DEV && typeof window !== 'undefined' && window.location.origin === 'http://127.0.0.1:5179'
}

export async function rankConnectedGallery(
  query: string,
  reference: File | null,
  candidates: readonly GalleryRankCandidate[],
  signal: AbortSignal,
  events: { onReady: (revision: string) => void; onBatch: (batch: GalleryRankBatch) => void },
  expectedRevision?: string,
  scope?: string,
): Promise<void> {
  if (browserGalleryEnabled && supportsBrowserPhotoModel() && scope) {
    const { rankBrowserGallery } = await import('./browser-gallery-rank')
    return rankBrowserGallery(scope, query, reference, candidates, signal, events, expectedRevision)
  }
  if (!canUseLocalPhotoDevice()) throw new Error(DEVICE_UNAVAILABLE)
  signal.throwIfAborted()
  const device = await requestGalleryModel('status', signal)
  if (!device || typeof device !== 'object' || !('service' in device) || device.service !== DEVICE_PROTOCOL) {
    throw new Error(DEVICE_UNAVAILABLE)
  }
  if (!('rankRevision' in device) || typeof device.rankRevision !== 'string' || !device.rankRevision) {
    throw new Error('기기 내 사진 분석 서버를 최신 버전으로 다시 시작해 주세요.')
  }
  if (expectedRevision && device.rankRevision !== expectedRevision) throw new GalleryModelChanged()
  signal.throwIfAborted()
  events.onReady(device.rankRevision)
  const text = query.trim().slice(0, 1600)
  const [intent, referenceThumbnail] = await Promise.all([
    text ? requestGalleryModel('gallery-intent', signal, { query: text }) : null,
    reference ? makeThumbnail(reference).catch(() => {
      throw new Error('참고 사진을 읽지 못했어요. 다른 사진을 선택해 주세요.')
    }) : null,
  ])
  const queryPrompt = intent && typeof intent === 'object' && 'prompt' in intent && typeof intent.prompt === 'string'
    ? intent.prompt : text.slice(0, 160)
  const contextPrompt = intent && typeof intent === 'object' && 'contextPrompt' in intent && typeof intent.contextPrompt === 'string'
    ? intent.contextPrompt : text ? undefined : ''
  for (let offset = 0; offset < candidates.length; offset += BATCH_SIZE) {
    const batch = candidates.slice(offset, offset + BATCH_SIZE)
    const ranking: GalleryRankMap = Object.create(null)
    const images: { id: string; image: string }[] = []
    for (const { id, file } of batch) {
      signal.throwIfAborted()
      try {
        images.push({ id, image: await makeThumbnail(file) })
      } catch {
        // A damaged or unsupported file does not prevent checking the rest of the gallery.
      }
    }
    let error = ''
    signal.throwIfAborted()
    if (images.length) {
      try {
        const body = await requestGalleryModel('gallery-local', signal, { queryPrompt, contextPrompt, reference: referenceThumbnail, candidates: images })
        signal.throwIfAborted()
        if (!body || typeof body !== 'object' || !('results' in body) || !Array.isArray(body.results)) {
          throw new Error('사진 분석 결과를 읽지 못했어요.')
        }
        if (!('rankRevision' in body) || body.rankRevision !== device.rankRevision) throw new GalleryModelChanged()
        const ids = new Set(images.map(image => image.id))
        for (const item of body.results) {
          if (!item || !ids.has(item.id) || ![item.score, item.imageSimilarity, item.contextRelevance].every(Number.isFinite)) continue
          ranking[item.id] = {
            score: item.score,
            imageSimilarity: item.imageSimilarity,
            contextRelevance: item.contextRelevance,
          }
        }
      } catch (cause) {
        signal.throwIfAborted()
        if (cause instanceof GalleryModelChanged) throw cause
        error = cause instanceof Error ? cause.message : DEVICE_UNAVAILABLE
      }
    }
    events.onBatch({ ranking, failedIds: batch.filter(({ id }) => !Object.hasOwn(ranking, id)).map(({ id }) => id), error })
  }
}
