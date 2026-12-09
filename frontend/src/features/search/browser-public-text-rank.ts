import { BrowserImageError, BrowserPhotoModel, browserSimilarity } from './browser-photo-model'
import { browserVisualPrompts } from './browser-visual-prompts'
import { loadPublicThumbnails, PUBLIC_THUMBNAIL_BATCH, publicJpegBlob } from './public-thumbnails'
import type { AiVisualMatchResponse, PhotoFailure } from './ai-search-api'

type Run = {
  model: BrowserPhotoModel
  prompts: Map<string, Promise<Float32Array>>
  vectors: Map<string, Float32Array>
}
const runs = new WeakMap<AbortSignal, Run>()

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
    run = { model, prompts: new Map(), vectors: new Map() }
    runs.set(session, run)
    session.addEventListener('abort', () => { model.close(); runs.delete(session) }, { once: true })
  }
  const { model, prompts, vectors } = run
  let pending = prompts.get(prompt)
  if (!pending) {
    pending = model.text(prompt, session).catch(error => { prompts.delete(prompt); throw error })
    prompts.set(prompt, pending)
  }
  const text = await pending
  deadline.throwIfAborted()
  const urls = [...new Set(candidates.map(row => row.imageUrl).filter(url => url && !vectors.has(url)))]
  const failed = new Map<string, PhotoFailure>()
  for (let index = 0; index < urls.length; index += PUBLIC_THUMBNAIL_BATCH) {
    const batch = urls.slice(index, index + PUBLIC_THUMBNAIL_BATCH)
    try {
      const thumbnails = await loadPublicThumbnails(batch, deadline)
      for (const url of batch) {
        const data = thumbnails.photos[url]
        if (!data?.startsWith('data:image/jpeg;base64,')) {
          failed.set(url, thumbnails.failures?.[url] ?? 'unavailable')
          continue
        }
        try {
          const vector = await model.image(publicJpegBlob(data), deadline)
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
