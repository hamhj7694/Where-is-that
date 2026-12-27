import { BrowserImageError, BrowserPhotoModel, browserSimilarity } from './browser-photo-model'
import { browserVisualPrompts } from './browser-visual-prompts'
import { loadPublicThumbnails, PUBLIC_THUMBNAIL_BATCH, publicJpegBlob } from './public-thumbnails'
import { PhotoRequestError, type AiVisualMatchResponse, type PhotoFailure } from './ai-search-api'

type Run = {
  model: BrowserPhotoModel
  prompts: Map<string, Promise<Float32Array>>
  vectors: Map<string, Float32Array>
  thumbnails: Map<string, Promise<Float32Array>>
}
const runs = new WeakMap<AbortSignal, Run>()

// A public record ID (or even its URL) need not identify a unique picture.
// Share only identical thumbnail bytes in this one search. Keep no image data.
async function publicVector(run: Run, jpeg: Blob, deadline: AbortSignal) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', await jpeg.arrayBuffer()))
  deadline.throwIfAborted()
  const key = String.fromCharCode(...hash)
  const existing = run.thumbnails.get(key)
  if (existing) {
    try {
      const vector = await existing
      deadline.throwIfAborted()
      return vector
    } catch (error) {
      deadline.throwIfAborted()
      // The original batch may have timed out independently.
      if (!(error instanceof DOMException && ['AbortError', 'TimeoutError'].includes(error.name))) throw error
    }
  }
  const pending = run.model.image(jpeg, deadline)
  run.thumbnails.set(key, pending)
  try {
    return await pending
  } catch (error) {
    if (run.thumbnails.get(key) === pending) run.thumbnails.delete(key)
    throw error
  }
}

export async function comparePublicPhotosToText(
  query: string, features: readonly string[], candidates: readonly { id: string; imageUrl: string }[],
  session: AbortSignal, deadline: AbortSignal,
): Promise<AiVisualMatchResponse> {
  deadline.throwIfAborted()
  const prompt = browserVisualPrompts([query, ...features].join(' ')).primary
  if (!prompt) throw new Error('비교할 시각적 특징을 입력해 주세요.')
  let run = runs.get(session)
  if (!run) {
    const model = new BrowserPhotoModel()
    run = { model, prompts: new Map(), vectors: new Map(), thumbnails: new Map() }
    runs.set(session, run)
    session.addEventListener('abort', () => { model.close(); runs.delete(session) }, { once: true })
  }
  const { model, prompts, vectors } = run
  let pending = prompts.get(prompt)
  if (!pending) {
    pending = model.text(prompt, session).catch(error => { prompts.delete(prompt); throw error })
    prompts.set(prompt, pending)
  }
  const urls = [...new Set(candidates.map(row => row.imageUrl).filter(url => url && !vectors.has(url)))]
  // Fetch only the next public batch while the worker encodes the prompt
  // or the current batch. Keep the same search deadline and per-URL errors.
  const fetchBatch = (index: number) => {
    const batch = urls.slice(index, index + PUBLIC_THUMBNAIL_BATCH)
    if (!batch.length) return null
    return loadPublicThumbnails(batch, deadline).catch((error): PhotoFailure =>
      error instanceof PhotoRequestError ? error.reason : 'download')
  }
  let next = fetchBatch(0)
  const text = await pending
  deadline.throwIfAborted()
  const failed = new Map<string, PhotoFailure>()
  for (let index = 0; index < urls.length; index += PUBLIC_THUMBNAIL_BATCH) {
    const batch = urls.slice(index, index + PUBLIC_THUMBNAIL_BATCH)
    const thumbnails = await next
    deadline.throwIfAborted()
    next = fetchBatch(index + PUBLIC_THUMBNAIL_BATCH)
    if (!thumbnails || typeof thumbnails === 'string') {
      for (const url of batch) failed.set(url, thumbnails ?? 'download')
      continue
    }
    try {
      for (const url of batch) {
        const data = thumbnails.photos[url]
        if (!data?.startsWith('data:image/jpeg;base64,')) {
          failed.set(url, thumbnails.failures?.[url] ?? 'unavailable')
          continue
        }
        try {
          const vector = await publicVector(run, publicJpegBlob(data), deadline)
          vectors.set(url, vector)
        } catch (error) {
          deadline.throwIfAborted()
          failed.set(url, error instanceof BrowserImageError && error.stage === 'input' ? 'decode' : 'inference')
        }
      }
    } catch {
      deadline.throwIfAborted()
      for (const url of batch) if (!vectors.has(url)) failed.set(url, 'download')
    }
  }
  deadline.throwIfAborted()
  const results: AiVisualMatchResponse['results'] = []
  const failures: Record<string, PhotoFailure> = {}
  for (const { id, imageUrl } of candidates) {
    const vector = vectors.get(imageUrl)
    if (vector) results.push({ id, basis: 'photo', imageSimilarity: Math.round(browserSimilarity(vector, text, 'text')),
      reason: '입력한 특징과 공개 사진을 이 기기에서 비교했어요.' })
    else failures[id] = failed.get(imageUrl) ?? 'missing'
  }
  return { source: 'vision-model', results, failures, usedFeatures: [] }
}
