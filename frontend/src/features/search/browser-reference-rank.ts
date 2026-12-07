import { BrowserImageError, BrowserPhotoModel, browserModelRevision, browserSimilarity } from './browser-photo-model'
import { asksForDifferentPhotoColor, browserVisualPrompts } from './browser-visual-prompts'
import { referenceColorIntent } from './browser-reference-intent'
import { inferBrowserReferenceProfile } from './browser-reference-category'
import type { ReferenceProfile } from './reference-attributes'
import { hasSharedPhotoPattern, referencePhotoView } from './reference-photo-view'

type Candidate = { id: string; image: string }
type Context = { query: string; files: readonly File[]; references: readonly Float32Array[]; grayscale: boolean; text: Float32Array | null }
type PhotoView = Awaited<ReturnType<typeof referencePhotoView>>

function publicImage(dataUrl: string) {
  const bytes = Uint8Array.from(atob(dataUrl.slice('data:image/jpeg;base64,'.length)), character => character.charCodeAt(0))
  return new Blob([bytes], { type: 'image/jpeg' })
}

/** The selected files and their vectors live only for the active F2 search. */
export class BrowserReferenceRank {
  private readonly model = new BrowserPhotoModel()
  private context: Context | null = null
  private extraReferences: { views: PhotoView[]; fitted?: Float32Array[] } | null = null

  inferProfile(files: readonly File[], signal: AbortSignal, onCategory: (profile: ReferenceProfile) => void) {
    return inferBrowserReferenceProfile(this.model, files, signal, onCategory)
  }

  close() { this.context = null; this.extraReferences = null; this.model.close() }

  private async corroborate(
    files: readonly File[], blob: Blob, scores: readonly number[], signal: AbortSignal,
  ): Promise<'frame' | 'pattern' | undefined> {
    const extra = this.extraReferences ??= { views: await Promise.all(files.map(referencePhotoView)) }
    const view = await referencePhotoView(blob)
    const checkFrame = scores.some(score => score >= 42)
    const similarPattern = extra.views.map((reference, index) => scores[index] >= 24 && hasSharedPhotoPattern(reference.palette, view.palette))
    if (!checkFrame && !similarPattern.includes(true)) return
    extra.fitted ??= await Promise.all(extra.views.map(reference => this.model.image(reference.fitted, signal)))
    const expanded = await this.model.image(view.fitted, signal)
    const fittedScores = extra.fitted.map(reference => browserSimilarity(expanded, reference, 'image'))
    if (fittedScores.some((score, index) => scores[index] >= 42 && score >= 59)) return 'frame'
    if (fittedScores.some((score, index) => similarPattern[index] && score >= 22)) return 'pattern'
  }

  async prepare(query: string, files: readonly File[], signal: AbortSignal) {
    if (!this.context || this.context.query !== query) {
      if (files.length < 1 || files.length > 6) throw new Error('참고 사진을 1장부터 6장까지 선택해 주세요.')
      const intent = referenceColorIntent(query)
      const grayscale = intent.replacement || asksForDifferentPhotoColor(query)
      const usable: File[] = []
      const references: Float32Array[] = []
      let failedInference = false
      for (const file of files) {
        try {
          references.push(await this.model.image(file, signal, grayscale))
          usable.push(file)
        } catch (error) {
          signal.throwIfAborted()
          if (!(error instanceof BrowserImageError)) throw error
          failedInference ||= error.stage === 'inference'
        }
      }
      if (!references.length && failedInference) throw new Error('브라우저 사진 분석을 마치지 못했어요. 다시 시도해 주세요.')
      const { primary, context } = browserVisualPrompts(query)
      const prompt = intent.prompt || context || primary
      const text = prompt && references.length ? await this.model.text(prompt, signal) : null
      signal.throwIfAborted()
      this.context = { query, files: usable, references, grayscale, text }
      this.extraReferences = null
    }
    return this.context
  }

  async compare(query: string, files: readonly File[], candidates: readonly Candidate[], signal: AbortSignal) {
    const { references, files: usable, grayscale, text } = await this.prepare(query, files, signal)
    const results = []
    for (const { id, image } of candidates) {
      signal.throwIfAborted()
      try {
        const blob = publicImage(image)
        const vector = await this.model.image(blob, signal, grayscale)
        const textVector = grayscale && text ? await this.model.image(blob, signal) : vector
        const scores = references.map(reference => browserSimilarity(vector, reference, 'image'))
        const imageSimilarity = Math.max(...scores)
        const referenceSupport = !grayscale && imageSimilarity >= 24 && imageSimilarity < 65
          ? await this.corroborate(usable, blob, scores, signal).catch(() => { signal.throwIfAborted(); return undefined }) : undefined
        results.push({
          id, basis: 'photo' as const, reason: '기기에서 참고 사진과 공개 사진을 비교했어요.',
          imageSimilarity, ...(referenceSupport ? { referenceSupport } : {}),
          ...(text ? { textSimilarity: browserSimilarity(textVector, text, 'text') } : {}),
        })
      } catch (cause) {
        signal.throwIfAborted()
        // An unreadable public image must not discard earlier candidates.
        if (candidates.length === 1) throw cause
      }
    }
    if (candidates.length && !results.length) throw new Error('공개 사진을 비교하지 못했어요. 다시 시도해 주세요.')
    return { rankRevision: browserModelRevision, results }
  }
}
