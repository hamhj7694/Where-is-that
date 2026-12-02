import terms from './browser-visual-terms.json'
import { browserVisualPrompts } from './browser-visual-prompts'

const tokens = /[가-힣a-z0-9][가-힣a-z0-9-]*/gi
const particle = /(?:에서는|에서|으로|이라고|처럼|만|은|는|이|가|에|와|과|도|을|를|랑|로)$/
const colorNames = new Set(['black', 'white', 'gray', 'silver', 'gold', 'brown', 'red', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink', 'beige', 'navy', 'navy blue', 'teal'])
const visualTerms: Record<string, string> = terms._VISUAL_FEATURE_MAP
const labels: Record<string, string> = { ...terms._LABEL_MAP, ...terms._FALLBACK_TERMS }

function colorFor(word: string) {
  const stem = word.replace(particle, '')
  for (const token of [word, stem, word.replace(/색$/, ''), stem.replace(/색$/, '')]) {
    const color = token === '남색' || token === '남빛' ? 'navy blue' : visualTerms[token] ?? token
    if (colorNames.has(color)) return color
  }
  return undefined
}
function subjects(text: string) {
  return [...new Set((text.match(tokens) ?? []).flatMap(word => {
    const label = labels[word] ?? labels[word.replace(particle, '')]
    return label ? [label] : []
  }))]
}

export function referenceColorIntent(query: string) {
  const normalized = query.normalize('NFKC').toLowerCase().trim()
  const connectors = [...normalized.matchAll(/하지만|다만|대신(?:에)?|이지만|비슷한데|같은데/g)]
  const contrast = connectors.at(-1)
  const otherColor = /색(?:상|깔)?(?:은|이|만)?\s*(?:다른|달라|다르|빼고)/.test(normalized)
  if (!contrast) return { prompt: '', grayscale: otherColor, replacement: false }
  const right = normalized.slice(contrast.index + contrast[0].length)
  const colors = new Set((right.match(tokens) ?? []).map(colorFor).filter((color): color is string => !!color))
  if (colors.size !== 1 || /아닌|말고|제외|빼고|또는|이거나/.test(right)) {
    return { prompt: '', grayscale: otherColor, replacement: false }
  }
  const left = normalized.slice(0, contrast.index).replace(tokens, word => colorFor(word) ? '' : word)
  const targets = subjects(right)
  const inferred = targets.length ? targets : subjects(left)
  const color = [...colors][0]
  const rewritten = browserVisualPrompts(left + ' ' + right)
  const prompt = inferred.length === 1 ? 'a photo of a ' + color + ' ' + inferred[0]
    : inferred.length ? rewritten.context || rewritten.primary : 'a photo of a ' + color + ' object'
  return { prompt, grayscale: true, replacement: true }
}
