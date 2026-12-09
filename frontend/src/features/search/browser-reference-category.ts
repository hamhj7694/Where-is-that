import { publicRequestCredentials } from './public-request'
import { BrowserImageError, type BrowserPhotoModel } from './browser-photo-model'
import { referenceFacets, type ReferenceProfile } from './reference-attributes'
import { referenceDetailView } from './reference-detail-view'

// Calibrated independently of the device OpenCLIP scores.
const TINYCLIP_MIN = 0.20
const TINYCLIP_GAP = 0.026
type Catalog = Record<string, string[]>
type Labels = Map<string, { object: string; vector: Float32Array }[]>
let publicLabels: Labels | undefined
// Only vectors for public, fixed descriptions are cached. Image vectors belong to one search.
const attributeVectors = new Map<string, Float32Array>()
async function publicPrompt(prompt: string, model: BrowserPhotoModel, signal: AbortSignal) {
  const cached = attributeVectors.get(prompt)
  if (cached) return cached
  const vector = await model.text(prompt, signal)
  attributeVectors.set(prompt, vector)
  return vector
}

async function labelVectors(model: BrowserPhotoModel, signal: AbortSignal) {
  if (publicLabels) return publicLabels
  const response = await fetch('/api/lostfound/reference-categories', { signal, credentials: publicRequestCredentials })
  if (!response.ok) return new Map() as Labels
  const catalog: Catalog = await response.json()
  const vectors: Labels = new Map()
  for (const [category, prompts] of Object.entries(catalog)) {
    // Both types look like bags in this model. The main lookup still checks all categories.
    const group = category === '쇼핑백' ? '가방' : category
    const examples = vectors.get(group) ?? []
    for (const prompt of prompts) examples.push({ object: prompt.replace(/^a photo of a /, ''), vector: await model.text(prompt, signal) })
    vectors.set(group, examples)
  }
  publicLabels = vectors
  return vectors
}

function cosine(a: Float32Array, b: Float32Array) {
  return a.reduce((dot, value, index) => dot + value * b[index], 0)
}

export async function inferBrowserReferenceProfile(model: BrowserPhotoModel, files: readonly File[], signal: AbortSignal,
  onCategory: (profile: ReferenceProfile) => void): Promise<ReferenceProfile> {
  const vectors = await labelVectors(model, signal)
  if (vectors.size < 2) return { category: '' }
  const selections: {category: string; object: string; target: Float32Array; image: Float32Array; file: Blob}[] = []
  for (const file of files) {
    try {
      const image = await model.image(file, signal)
      const [first, second] = Array.from(vectors, ([category, prompts]) => {
        const best = prompts.map(({object, vector}) => ({object, score: cosine(image, vector)})).sort((a, b) => b.score - a.score)
        return { category, ...best[0], objectGap: best.length > 1 ? best[0].score - best[1].score : Infinity }
      }).sort((a, b) => b.score - a.score)
      if (first.score < TINYCLIP_MIN || first.score - second.score < TINYCLIP_GAP) return { category: '' }
      const target = vectors.get(first.category)!.find(entry => entry.object === first.object)!.vector
      selections.push({ category: first.category, object: first.objectGap >= .014 ? first.object : '', target, image, file })
    } catch (error) {
      signal.throwIfAborted()
      if (!(error instanceof BrowserImageError)) throw error
    }
  }
  if (!selections.length || !selections.every(p => p.category === selections[0].category)) return { category: '' }
  const { category } = selections[0]
  const object = selections.every(p => p.object === selections[0].object) ? selections[0].object : ''
  if (!category && (!object || object === 'outdoor landscape' || object === 'room with objects')) return { category }
  const subject = object || ({ '가방': 'bag', '의류': 'garment', '전자기기': 'electronic device' }[category] ?? 'object')
  const profile: ReferenceProfile = { category, object: object || undefined }
  onCategory(profile)
  const views = []
  for (const selection of selections) views.push({ full: selection.image, region: await referenceDetailView(selection.file, selection.target, model, signal) })
  const details: string[] = []
  for (const facet of referenceFacets) {
    // Prompts describe the recognized object. A busy background alone is poor evidence.
    const targets: {label: string; color: string; vector: Float32Array; texture?: Float32Array}[] = []
    for (const option of facet) {
      const prompt = 'a photo of a ' + option.phrase.replace('ITEM', subject)
      const texture = facet === referenceFacets[1] ? await publicPrompt('a close up photograph of ' +
        (option.phrase.startsWith('ITEM made of ') ? option.phrase.slice(13) : 'an unknown material') + ' texture', model, signal) : undefined
      targets.push({ label: option.label, color: option.phrase.split(' ')[0], vector: await publicPrompt(prompt, model, signal), texture })
    }
    const votes = views.map(({full, region}) => {
      const ranked = (image: Float32Array, texture = false) => targets.map(entry => ({
        ...entry, score: cosine(image, texture && entry.texture ? entry.texture : entry.vector),
      })).sort((a, b) => b.score - a.score)
      const whole = ranked(full), crop = ranked(region.vector)
      if (crop[0].score < TINYCLIP_MIN) return ''
      if (facet === referenceFacets[0]) {
        // Resolve visually close colors using pixels in the object-bearing region.
        const choices = crop.slice(0, 2).filter(v => v.label && v.score >= crop[0].score - .015
          && whole.slice(0, 2).some(w => w.label === v.label) && (region.colors.get(v.color) ?? 0) >= .18)
        return choices.sort((a, b) => (region.colors.get(b.color) ?? 0) - (region.colors.get(a.color) ?? 0))[0]?.label ?? ''
      }
      if (facet === referenceFacets[1]) {
        const surface = ranked(region.vector, true)
        const texture = surface[0]
        return texture.score - surface[1].score >= .015 && crop.slice(0, 2).some(entry => entry.label === texture.label)
          && whole.slice(0, 2).some(entry => entry.label === texture.label) ? texture.label : ''
      }
      return whole[0].label === crop[0].label && whole[0].score - whole[1].score >= .018 &&
        crop[0].score - crop[1].score >= .018 ? whole[0].label : ''
    })
    if (votes[0] && votes.every(value => value === votes[0])) details.push(votes[0])
  }
  return { ...profile, details }
}
