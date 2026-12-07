import facets from '../../../../backend/app/reference_attributes.json'
import type { FoundItem } from './lostfound-api'

export interface ReferenceProfile { category: string; object?: string; details?: string[] }
export const referenceFacets = facets
const vocabulary = new Map(facets.flat().filter(entry => entry.label).map(entry => [entry.label, entry.terms]))

/** A public field must actually mention the inferred feature. Missing evidence adds no points. */
export function matchingReferenceDetails(row: FoundItem, details: readonly string[] = []): string[] {
  const fields = [row.name, row.subject, row.notes, row.color].filter(Boolean).map(s => s.normalize('NFKC').toLowerCase())
  return details.filter(label => vocabulary.get(label)?.some(term => fields.some(field => {
    const escaped = /^[a-z ]+$/.test(term) ? '\\b' + term + '\\b' : term
    const occurrences = field.matchAll(new RegExp(escaped, 'gu'))
    for (const match of occurrences) {
      const tail = field.slice(match.index! + match[0].length)
      if (!/^(?:색|무늬|형)?\s*(?:이|은|는|가)?\s*(?:아니|아님|없|아닌|아닙)/u.test(tail)) return true
    }
    return false
  })))
}
