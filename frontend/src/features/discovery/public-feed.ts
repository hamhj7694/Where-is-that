import { publicRequestCredentials } from '../search/public-request'
export interface PublicDiscoveryItem {
  id: string
  source: 'police' | 'portal'
  atcId: string
  fdSn: string
  title: string
  category: string
  color: string
  foundAt: string
  custodyName: string
  photoStatus: 'no_photo' | 'withheld' | 'verified_photo'
  /** Only trust the URL when the public feed explicitly verifies display. */
  imageUrl?: string | null
}

export interface PublicDiscoveryFeed {
  items: PublicDiscoveryItem[]
  fetchedAt: string
  freshnessBasis: 'foundAt'
  partial: boolean
  stale: boolean
}

export const DISCOVERY_REFRESH_MS = 15 * 60 * 1000

export async function fetchPublicFeed(signal: AbortSignal): Promise<PublicDiscoveryFeed> {
  const response = await fetch('/api/discovery/public', { credentials: publicRequestCredentials, signal })
  if (!response.ok) throw new Error('최근 공개 목록을 불러오지 못했어요.')
  return response.json() as Promise<PublicDiscoveryFeed>
}

export function publicDetailPath(item: PublicDiscoveryItem) {
  return '/lost-found/item/' + item.source + '/' + encodeURIComponent(item.atcId + ':' + item.fdSn) + '?back=%2F'
}
