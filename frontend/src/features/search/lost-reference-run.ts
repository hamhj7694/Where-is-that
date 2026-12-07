import { PUBLIC_BATCH_TIMEOUT, searchSignal } from './public-search-work'
import type { AiVisualMatchResponse, AiVisualMatchResult, PhotoFailure } from './ai-search-api'
import { canUseLocalPhotoDevice, makeThumbnail, requestGalleryModel } from './gallery-local-rank'

import { browserModelRevision, browserReferenceEnabled, supportsBrowserPhotoModel } from './browser-photo-model'
import type { BrowserReferenceRank } from './browser-reference-rank'
import type { ReferenceProfile } from './reference-attributes'

export function canUseLostReferenceSearch() {
  return (browserReferenceEnabled && supportsBrowserPhotoModel()) || canUseLocalPhotoDevice()
}

export const LOST_REFERENCE_BATCH_SIZE = 8

export class LostReferenceUnreadable extends Error {
  constructor() { super('참고 사진을 읽지 못했어요. 다른 사진을 선택하거나 찾는 물건을 글로 알려 주세요.') }
}

export function lostReferencePartialMessage(failed: number, usable: number) {
  return `참고 사진 ${failed}장을 읽거나 분석하지 못했어요. 사용할 수 있는 사진 ${usable}장으로 검색해요.`
}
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

type ScoredImage = Pick<AiVisualMatchResult, 'imageSimilarity' | 'textSimilarity' | 'referenceSupport'>
type PublicPhoto = { id: string; imageUrl: string }
type DeviceComparison = { results?: AiVisualMatchResult[]; rankRevision?: string }
const DEVICE_RETRY_DELAYS = [350, 900, 2000, 4000]

function waitForDevice(milliseconds: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted()
    const cancel = () => {
      clearTimeout(timer)
      reject(signal.reason)
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', cancel)
      resolve()
    }, milliseconds)
    signal.addEventListener('abort', cancel, { once: true })
  })
}

async function requestDeviceComparison(input: object, signal: AbortSignal): Promise<DeviceComparison> {
  for (const delay of DEVICE_RETRY_DELAYS) {
    try {
      return await requestGalleryModel('lost-reference-local', signal, input) as DeviceComparison
    } catch (error) {
      if (!(error instanceof Error && 'status' in error && error.status === 429)) throw error
      await waitForDevice(delay, signal)
    }
  }
  return await requestGalleryModel('lost-reference-local', signal, input) as DeviceComparison
}

const withReferenceDeadline = (own: AbortSignal, outer: AbortSignal) => searchSignal(AbortSignal.any([own, outer]), PUBLIC_BATCH_TIMEOUT)

/** Retains only the selected input and public scores for one visible search. */
export class LostReferenceRun {
  private readonly controller = new AbortController()
  private readonly scores = new Map<string, ScoredImage>()
  private thumbnails: Promise<string[]> | null = null
  private revision: string | null = null
  private browser: BrowserReferenceRank | null = null
  private files: File[]
  private readonly selectedCount: number
  private usableCount: number | null = null

  get referenceCounts() {
    return this.usableCount === null ? null : { failed: this.selectedCount - this.usableCount, usable: this.usableCount }
  }

  constructor(readonly recordId: string, readonly scope: string, readonly sourceKey: string, files: readonly File[]) {
    this.files = [...files]
    this.selectedCount = files.length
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

  private referenceThumbnails() {
    return this.thumbnails ??= Promise.allSettled(this.files.map(file => makeThumbnail(file))).then(decoded => {
      this.controller.signal.throwIfAborted()
      this.files = []
      const photos = decoded.flatMap(entry => entry.status === 'fulfilled' ? [entry.value] : [])
      this.usableCount = photos.length
      return photos
    })
  }

  async inferProfile(signal: AbortSignal, onCategory: (profile: ReferenceProfile) => void): Promise<ReferenceProfile> {
    const deadline = searchSignal(AbortSignal.any([signal, this.controller.signal]), 30000)
    const revision = await verifyLostReferenceDevice(deadline)
    if (revision === browserModelRevision) {
      const { BrowserReferenceRank } = await import('./browser-reference-rank')
      deadline.throwIfAborted()
      const analysis = this.browser ??= new BrowserReferenceRank()
      return analysis.inferProfile(this.files, deadline, onCategory)
    }
    const references = await this.referenceThumbnails()
    if (!references.length) return { category: '' }
    const result = await requestGalleryModel('lost-reference-category', deadline, { references }) as {
      category?: string; rankRevision?: string; object?: string; details?: string[]
    }
    return result.rankRevision === revision
      ? { category: result.category ?? '', object: result.object, details: result.details } : { category: '' }
  }

  private async browserRank(query: string, signal: AbortSignal) {
    const { BrowserReferenceRank } = await import('./browser-reference-rank')
    signal.throwIfAborted()
    const analysis = this.browser ??= new BrowserReferenceRank()
    const abort = () => {
      analysis.close()
      if (this.browser === analysis) this.browser = null
    }
    signal.addEventListener('abort', abort, { once: true })
    try {
      const context = await analysis.prepare(query, this.files, signal)
      this.usableCount = context.references.length
      return analysis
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
    const thumbnails = browser ? null : this.referenceThumbnails()
    const pending = new Map(candidates.filter(photo => !this.scores.has(photo.imageUrl)).map(photo => [photo.imageUrl, photo.id]))
    const failures: Record<string, PhotoFailure> = {}
    if (pending.size) {
      const references = await thumbnails
      const analysis = browser ? await this.browserRank(query, signal) : null
      signal.throwIfAborted()
      if (!this.usableCount) throw new LostReferenceUnreadable()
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
        const checked = analysis
          ? await analysis.compare(query, this.files, batch, signal)
          : await requestDeviceComparison({
            query: query.slice(0, 300), references, candidates: batch,
          }, signal)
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
            ...(result.referenceSupport === 'frame' || result.referenceSupport === 'pattern'
              ? { referenceSupport: result.referenceSupport } : {}),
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
