import terms from './browser-visual-terms.json'

const wordPattern = /[가-힣a-z0-9][가-힣a-z0-9-]*/gi
const suffix = /(?:에서|에는|으로|이나|하고|처럼|까지|부터|을|를|은|는|이|가|에|와|과|도)$/
const relation = /모양|그림|무늬|문양|로고|프린트|캐릭터/
const labels: Record<string, string> = { ...terms._LABEL_MAP, ...terms._FALLBACK_TERMS }
const features: Record<string, string> = { ...terms._VISUAL_FEATURE_MAP, ...terms.STATE_WORDS }
const scenes: Record<string, string> = terms.SCENES
const unique = (words: string[]) => [...new Set(words)]

// This is the prompt path calibrated with TinyCLIP in DATA-002 EXP.
function experimentPrompt(text: string, subject: string) {
  if (/[a-z]{3,}/i.test(text)) return text.slice(0, 120)
  const fallback = Object.entries(terms._FALLBACK_TERMS).filter(([name]) => text.includes(name)).map(([, label]) => label)
  if (fallback.length) return 'a photo of ' + fallback.join(' ')
  const labels = unique(Object.entries(terms._EXP_LABEL_MAP)
    .filter(([name]) => text.includes(name)).map(([, label]) => label)).slice(0, 6)
  const prompts = labels.map(label => 'a photo of ' + label)
  const features = unique(Object.entries(terms._EXP_VISUAL_FEATURE_MAP)
    .filter(([name]) => name === '은색' ? /(^|[^가-힣])은색/.test(text) : text.includes(name))
    .map(([, value]) => value))
  for (const feature of features) {
    const target = subject || labels[0]
    prompts.push(target ? 'a photo of ' + target + ' with ' + feature : 'a photo of ' + feature)
  }
  return unique(prompts).slice(0, 8).at(-1)
}

/** Local counterpart of gallery_search_prompts using the existing visual vocabulary. */
export function browserVisualPrompts(query: string) {
  const text = query.normalize('NFKC').toLowerCase().trim().slice(0, 1600)
  const targets: string[] = []
  const attributes: string[] = []
  const setting: string[] = []
  const entityWords = new Set<string>()
  for (const [aliases, visual] of Object.values(terms.PUBLIC_ENTITIES)) {
    const recognized = (aliases as string[]).find(alias => text.includes(alias))
    if (!recognized) continue
    attributes.push(visual as string)
    for (const word of recognized.match(wordPattern) ?? []) entityWords.add(word)
  }
  const modifier = text.search(relation)
  for (const token of text.matchAll(wordPattern)) {
    const word = token[0]
    const stem = word.replace(suffix, '')
    if (entityWords.has(word) || entityWords.has(stem)) continue
    const label = labels[word] ?? labels[stem]
    const scene = scenes[word] ?? scenes[stem]
    const feature = features[word] ?? features[stem]
    if (label && modifier > token.index) attributes.push(label + ' illustration')
    else if (label) targets.push(label)
    else if (scene) setting.push(scene)
    else if (feature) attributes.push(feature)
    else if (/^[a-z][a-z0-9-]*$/.test(word) && !/^(a|an|the|in|and|with|of|photo|picture)$/.test(word)) attributes.push(word)
  }
  const subject = unique(targets).join(' and ')
  const details = unique(attributes).join(' and ')
  const background = unique(setting).join(' and ')
  const seen = subject || background || details
  const primary = seen ? 'a photo of ' + (subject ? details ? details + ' ' + subject : subject : seen) : text
  const context = subject && (details || background)
    ? 'a photo of ' + subject + (details ? ' with ' + details : '') + (background ? ' in a scene with ' + background : '')
    : background && details ? 'a photo of ' + background + ' with ' + details : ''
  const exactSubject = unique(targets).length === 1 ? subject : ''
  const calibrated = modifier < 0 && !background && unique(targets).length <= 1
    ? experimentPrompt(text, exactSubject) : undefined
  return { primary: (calibrated || primary).slice(0, 160), context: context.slice(0, 160) }
}

export function asksForDifferentPhotoColor(query: string) {
  const alternative = query.split(/하지만|다만|대신/).slice(1).join(' ')
  return !!alternative && Object.keys(features).some(word => word.endsWith('색') && alternative.includes(word))
}
