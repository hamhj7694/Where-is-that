import { describe, expect, it } from 'vitest'
import type { PublicDiscoveryItem } from './public-feed'
import { emptyPersonalPreference, personalMatches, personalPreference, PERSONAL_SIGNAL_LIMIT } from './personal-model'

const item: PublicDiscoveryItem = {
  id: 'police:sample:1', source: 'police', atcId: 'sample', fdSn: '1', title: '검정 지갑',
  category: '지갑', color: '검정', foundAt: '2026-11-30', custodyName: '', photoStatus: 'no_photo',
}
describe('local discovery preferences', () => {
  it('defaults to off and drops data from disabled settings', () => {
    expect(personalPreference({ enabled: false, hidden: [item.id] })).toEqual(emptyPersonalPreference)
    expect(personalMatches([item], emptyPersonalPreference, [{ text: '지갑', weight: 1 }])).toEqual([])
  })

  it('uses only actual shared terms, keeps unrelated records out, and honors hiding', () => {
    const active = { enabled: true, sources: [], hidden: [] }
    expect(personalMatches([item], active, [{ text: '파랑 우산', weight: 2 }])).toEqual([])
    expect(personalMatches([item], active, [{ text: '가죽 지갑', weight: 2 }])[0].terms).toEqual(['지갑'])
    expect(personalMatches([item], { ...active, hidden: [item.id] }, [{ text: '지갑', weight: 1 }])).toEqual([])
  })

  it('bounds selected source references', () => {
    const sources = Array.from({ length: 20 }, (_, i) => ({ kind: 'search', id: 'a' + i }))
    expect(personalPreference({ enabled: true, sources }).sources).toHaveLength(PERSONAL_SIGNAL_LIMIT)
  })
})
