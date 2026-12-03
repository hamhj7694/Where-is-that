import { BrowserImageError, type BrowserPhotoModel } from './browser-photo-model'

// Calibrated independently of the device OpenCLIP scores.
const TINYCLIP_MIN = 0.20
const TINYCLIP_GAP = 0.026
type Catalog = Record<string, string[]>
type Labels = Map<string, Float32Array[]>
let publicLabels: Labels | undefined

async function labelVectors(model: BrowserPhotoModel, signal: AbortSignal) {
  if (publicLabels) return publicLabels
  const response = await fetch('/api/lostfound/reference-categories', { signal, credentials: 'omit' })
  if (!response.ok) return new Map<string, Float32Array[]>()
  const catalog: Catalog = await response.json()
  const vectors: Labels = new Map()
  for (const [category, prompts] of Object.entries(catalog)) {
    // Both types look like bags in this model. The main lookup still checks all categories.
    const group = category === '쇼핑백' ? '가방' : category
    const examples = vectors.get(group) ?? []
    for (const prompt of prompts) examples.push(await model.text(prompt, signal))
    vectors.set(group, examples)
  }
  publicLabels = vectors
  return vectors
}

function cosine(a: Float32Array, b: Float32Array) {
  return a.reduce((dot, value, index) => dot + value * b[index], 0)
}

export async function inferBrowserReferenceCategory(model: BrowserPhotoModel, files: readonly File[], signal: AbortSignal) {
  const vectors = await labelVectors(model, signal)
  if (vectors.size < 2) return ''
  const selections = new Set<string>()
  for (const file of files) {
    try {
      const image = await model.image(file, signal)
      const [first, second] = Array.from(vectors, ([category, prompts]) => ({
        category, score: Math.max(...prompts.map(prompt => cosine(image, prompt))),
      })).sort((a, b) => b.score - a.score)
      selections.add(first.score >= TINYCLIP_MIN && first.score - second.score >= TINYCLIP_GAP ? first.category : '')
    } catch (error) {
      signal.throwIfAborted()
      if (!(error instanceof BrowserImageError)) throw error
    }
    if (selections.size > 1) return ''
  }
  return selections.values().next().value ?? ''
}
