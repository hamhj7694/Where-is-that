import { BrowserPhotoModel, browserModelRevision, browserSimilarity } from './browser-photo-model'
import { asksForDifferentPhotoColor, browserVisualPrompts } from './browser-visual-prompts'
import { referenceColorIntent } from './browser-reference-intent'

type Candidate = { id: string; image: string }
type Context = { query: string; references: readonly Float32Array[]; grayscale: boolean; text: Float32Array | null }

function publicImage(dataUrl: string) {
  const bytes = Uint8Array.from(atob(dataUrl.slice('data:image/jpeg;base64,'.length)), character => character.charCodeAt(0))
  return new Blob([bytes], { type: 'image/jpeg' })
}

/** The selected files and their vectors live only for the active F2 search. */
export class BrowserReferenceRank {
  private readonly model = new BrowserPhotoModel()
  private context: Context | null = null

  close() { this.context = null; this.model.close() }

  async compare(query: string, files: readonly File[], candidates: readonly Candidate[], signal: AbortSignal) {
    if (!this.context || this.context.query !== query) {
      if (files.length < 1 || files.length > 6) throw new Error('참고 사진을 1장부터 6장까지 선택해 주세요.')
      const intent = referenceColorIntent(query)
      const grayscale = intent.replacement || asksForDifferentPhotoColor(query)
      const references: Float32Array[] = []
      for (const file of files) references.push(await this.model.image(file, signal, grayscale))
      const { primary, context } = browserVisualPrompts(query)
      const prompt = intent.prompt || context || primary
      const text = prompt ? await this.model.text(prompt, signal) : null
      signal.throwIfAborted()
      this.context = { query, references, grayscale, text }
    }

    const { references, grayscale, text } = this.context
    const results = []
    for (const { id, image } of candidates) {
      signal.throwIfAborted()
      try {
        const blob = publicImage(image)
        const vector = await this.model.image(blob, signal, grayscale)
        const textVector = grayscale && text ? await this.model.image(blob, signal) : vector
        results.push({
          id, basis: 'photo' as const, reason: '기기에서 참고 사진과 공개 사진을 비교했어요.',
          imageSimilarity: Math.max(...references.map(reference => browserSimilarity(vector, reference, 'image'))),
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
