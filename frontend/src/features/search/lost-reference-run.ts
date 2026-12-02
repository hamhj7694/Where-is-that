import { PUBLIC_BATCH_TIMEOUT, searchSignal } from './public-search-work'
import type { AiVisualMatchResponse, AiVisualMatchResult, PhotoFailure } from './ai-search-api'
import { canUseLocalPhotoDevice, makeThumbnail, requestGalleryModel } from './gallery-local-rank'

import { browserModelRevision, browserReferenceEnabled, supportsBrowserPhotoModel } from './browser-photo-model'
import type { BrowserReferenceRank } from './browser-reference-rank'

export function canUseLostReferenceSearch() {
  return (browserReferenceEnabled && supportsBrowserPhotoModel()) || canUseLocalPhotoDevice()
}

export const LOST_REFERENCE_BATCH_SIZE = 8
export const LOST_REFERENCE_UNAVAILABLE = '이 환경에서는 참고 사진을 비교할 수 없어요. 사진을 빼고 글로 검색해 주세요.'

export async function verifyLostReferenceDevice(signal: AbortSignal): Promise<string> {
  signal.throwIfAborted()
  if (browserReferenceEnabled && supportsBrowserPhotoModel()) return browserModelRevision
  if (!canUseLocalPhotoDevice()) throw new Error(LOST_REFERENCE_UNAVAILABLE)
  const status = await requestGalleryModel('lost-reference-status', signal)
  if (!status || typeof status !== 'object' || !('service' in status) || status.service !== 'dasichatda-device-gallery-v1'
    || !('lostReferenceSearch' in status) || status.lostReferenceSearch !== true
    || !('rankRevision' in status) || typeof status.rankRevision !== 'string' || !status.rankRevision) {
    throw new Error(LOST_REFERENCE_UNAVAILABLE)
  }
  return status.rankRevision
}

type ScoredImage = Pick<AiVisualMatchResult, 'imageSimilarity' | 'textSimilarity'>
type PublicPhoto = { id: string; imageUrl: string }
const withReferenceDeadline = (own: AbortSignal, outer: AbortSignal) => searchSignal(AbortSignal.any([own, outer]), PUBLIC_BATCH_TIMEOUT)

/** Retains only the selected input and public scores for one visible search. */
export class LostReferenceRun {
  private readonly controller = new AbortController()
  private readonly scores = new Map<string, ScoredImage>()
  private thumbnails: Promise<string[]> | null = null
  private revision: string | null = null
  private browser: BrowserReferenceRank | null = null
  private files: File[]

  constructor(readonly recordId: string, readonly scope: string, readonly sourceKey: string, files: readonly File[]) {
    this.files = [...files]
  }

  get active() { return !this.controller.signal.aborted }

  release() {
    this.controller.abort()
    this.files = []
    this.thumbnails = null
    this.browser?.close()
    this.browser = null
    this.scores.clear()
  }

  private async compareInBrowser(query: string, candidates: { id: string; image: string }[], signal: AbortSignal) {
    const { BrowserReferenceRank } = await import('./browser-reference-rank')
    signal.throwIfAborted()
    const analysis = this.browser ??= new BrowserReferenceRank()
    const abort = () => {
      analysis.close()
      if (this.browser === analysis) this.browser = null
    }
    signal.addEventListener('abort', abort, { once: true })
    try {
      return await analysis.compare(query, this.files, candidates, signal)
    } catch (error) {
      abort()
      throw error
    } finally {
      signal.removeEventListener('abort', abort)
    }
  }

  async compare(query: string, candidates: readonly PublicPhoto[], searchSignal: AbortSignal): Promise<AiVisualMatchResponse> {
    const signal = withReferenceDeadline(this.controller.signal, searchSignal)
    signal.throwIfAborted()
    if (!this.revision) this.revision = await verifyLostReferenceDevice(signal)
    signal.throwIfAborted()
    const browser = this.revision === browserModelRevision
    if (!browser && !this.thumbnails) {
      this.thumbnails = Promise.allSettled(this.files.map(makeThumbnail)).then(decoded => {
        this.controller.signal.throwIfAborted()
        this.files = []
        const photos = decoded.flatMap(entry => entry.status === 'fulfilled' ? [entry.value] : [])
        if (photos.length !== decoded.length || !photos.length) {
          throw new Error('참고 사진을 읽지 못했어요. 사진을 다시 선택해 주세요.')
        }
        return photos
      })
    }
    const pending = new Map(candidates.filter(photo => !this.scores.has(photo.imageUrl)).map(photo => [photo.imageUrl, photo.id]))
    const failures: Record<string, PhotoFailure> = {}
    if (pending.size) {
      const references = browser ? null : await this.thumbnails
      signal.throwIfAborted()
      // This request contains only the URLs of public records. The device request is separate.
      const publicReply = await fetch('/api/lostfound/photos/local-thumbnails', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'omit',
        cache: 'no-store', redirect: 'error', signal, body: JSON.stringify({ urls: [...pending.keys()] }),
      })
      if (!publicReply.ok) throw new Error('공개 사진을 불러오지 못했어요.')
      const { photos, failures: failedUrls } = await publicReply.json() as {
        photos: Record<string, string>; failures?: Record<string, PhotoFailure>
      }
      for (const candidate of candidates) {
        if (failedUrls?.[candidate.imageUrl]) failures[candidate.id] = failedUrls[candidate.imageUrl]
      }
      const pairs = [...pending].filter(([url]) => /^data:image\/jpeg;base64,/.test(photos?.[url] ?? ''))
      if (pairs.length) {
        const batch = pairs.map(([url, id]) => ({ id, image: photos[url] }))
        const checked = browser
          ? await this.compareInBrowser(query, batch, signal)
          : await requestGalleryModel('lost-reference-local', signal, {
            query: query.slice(0, 300), references, candidates: batch,
          }) as { results?: AiVisualMatchResult[]; rankRevision?: string }
        signal.throwIfAborted()
        if (checked?.rankRevision !== this.revision || !Array.isArray(checked.results)) {
          this.release()
          throw new Error('사진 분석 연결이 바뀌었어요. 사진을 다시 선택해 주세요.')
        }
        const urls = new Map(pairs.map(([url, id]) => [id, url]))
        for (const result of checked.results) {
          const url = urls.get(result.id)
          if (!url || !Number.isFinite(result.imageSimilarity)) continue
          this.scores.set(url, { imageSimilarity: result.imageSimilarity,
            ...(Number.isFinite(result.textSimilarity) ? { textSimilarity: result.textSimilarity } : {}) })
        }
      }
    }
    signal.throwIfAborted()
    const results: AiVisualMatchResult[] = candidates.flatMap(candidate => {
      const score = this.scores.get(candidate.imageUrl)
      return score ? [{ id: candidate.id, ...score, basis: 'photo', reason: '기기에서 참고 사진과 공개 사진을 비교했어요.' }] : []
    })
    return { source: 'vision-model', usedFeatures: [], results, failures }
  }
}
