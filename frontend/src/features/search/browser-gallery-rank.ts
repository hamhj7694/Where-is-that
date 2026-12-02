import { galleryFileDigest } from './gallery-deduplication'
import { GalleryModelChanged, type GalleryRankBatch, type GalleryRankCandidate } from './gallery-local-rank'
import { browserGalleryIndexGeneration, readGalleryVectors, storeGalleryVectors } from './browser-gallery-index'
import { BrowserPhotoModel, browserModelRevision, browserSimilarity } from './browser-photo-model'
import { browserVisualPrompts } from './browser-visual-prompts'
import { referenceColorIntent } from './browser-reference-intent'

export async function embedBrowserGalleryQuery(model: BrowserPhotoModel, query: string, reference: File | null, signal: AbortSignal) {
  const { primary, context } = browserVisualPrompts(query)
  const corrected = reference ? referenceColorIntent(query).prompt : ''
  const prompt = corrected || primary
  const text = prompt ? await model.text(prompt, signal) : null
  const contextVector = context && context !== prompt ? await model.text(context, signal) : null
  const referenceVector = reference ? await model.image(reference, signal).catch(() => {
    signal.throwIfAborted()
    throw new Error('참고 사진을 읽지 못했거나 사진 모델을 열지 못했어요. 다시 시도해 주세요.')
  }) : null
  return { text, contextVector, referenceVector }
}

export function scoreBrowserGallery(vector: Float32Array, query: Awaited<ReturnType<typeof embedBrowserGalleryQuery>>) {
  const { text, contextVector, referenceVector } = query
  const textScore = text ? browserSimilarity(vector, text, 'text') : null
  const imageSimilarity = referenceVector ? browserSimilarity(vector, referenceVector, 'image') : textScore ?? 0
  const contextRelevance = contextVector ? browserSimilarity(vector, contextVector, 'text')
    : referenceVector ? textScore : null
  const score = referenceVector && textScore !== null ? 0.3 * imageSimilarity + 0.7 * textScore : imageSimilarity
  return { score, imageSimilarity, contextRelevance: contextRelevance ?? 0 }
}

export async function rankBrowserGallery(
  scope: string,
  query: string,
  reference: File | null,
  candidates: readonly GalleryRankCandidate[],
  signal: AbortSignal,
  events: { onReady: (revision: string) => void; onBatch: (batch: GalleryRankBatch) => void },
  expectedRevision?: string,
) {
  signal.throwIfAborted()
  if (expectedRevision && expectedRevision !== browserModelRevision) throw new GalleryModelChanged()
  const generation = await browserGalleryIndexGeneration(scope, signal)
  const model = new BrowserPhotoModel()
  try {
    await model.ready(signal)
    events.onReady(browserModelRevision)
    const queryVectors = await embedBrowserGalleryQuery(model, query, reference, signal)
    const batchSize = 8
    for (let offset = 0; offset < candidates.length; offset += batchSize) {
      signal.throwIfAborted()
      const batch = candidates.slice(offset, offset + batchSize)
      const ranking: GalleryRankBatch['ranking'] = Object.create(null)
      const failedIds: string[] = []
      const prepared = await Promise.all(batch.map(async ({ id, file }) => {
        const digest = await galleryFileDigest(file, signal).catch(() => { signal.throwIfAborted(); return null })
        return { id, file, digest }
      }))
      const cached = await readGalleryVectors(scope, prepared.flatMap(({ digest }) => digest ? [digest] : []), signal)
      const indexed = new Map<string, Float32Array>()
      let error = ''
      for (const { id, file, digest } of prepared) {
        signal.throwIfAborted()
        try {
          const existing = digest ? cached.get(digest) ?? indexed.get(digest) : undefined
          const vector = existing ?? await model.image(file, signal)
          if (digest && !existing) indexed.set(digest, vector)
          ranking[id] = scoreBrowserGallery(vector, queryVectors)
        } catch (cause) {
          signal.throwIfAborted()
          failedIds.push(id)
          error = cause instanceof Error ? cause.message : '사진을 읽지 못했어요.'
        }
      }
      signal.throwIfAborted()
      events.onBatch({ ranking, failedIds, error })
      await storeGalleryVectors(scope, indexed, generation, signal)
    }
  } finally {
    model.close()
  }
}
