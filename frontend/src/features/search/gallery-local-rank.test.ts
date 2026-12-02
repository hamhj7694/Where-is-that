import { afterEach, expect, it, vi } from 'vitest'
import { GalleryModelChanged, rankConnectedGallery, type GalleryRankBatch } from './gallery-local-rank'
import { GALLERY_CHANNELS, sortGalleryByRank, type GalleryRankMap } from './gallery-search-model'

afterEach(() => vi.unstubAllGlobals())

it('ranks a candidate beyond the first batch and skips an unreadable image', async () => {
  const files = Array.from({ length: 19 }, (_, index) => ({
    id: 'img-' + index,
    file: new File(['image'], index === 17 ? 'unreadable.jpg' : `photo-${index}.jpg`),
  }))
  vi.stubGlobal('window', { location: { origin: 'http://127.0.0.1:5179' } })
  vi.stubGlobal('createImageBitmap', async (file: File) => {
    if (file.name === 'unreadable.jpg') throw new Error('Invalid image')
    return { width: 600, height: 300, close: vi.fn() }
  })
  vi.stubGlobal('document', {
    createElement: () => ({
      getContext: () => ({ fillRect: vi.fn(), drawImage: vi.fn() }),
      toDataURL: () => 'data:image/jpeg;base64,AAAA',
    }),
  })
  const sizes: number[] = []
  const request = vi.fn(async (path: string, input: RequestInit) => {
    expect(path).toMatch(/^http:\/\/127\.0\.0\.1:5181\/v1\//)
    expect(input.credentials).toBe('omit')
    expect(input.redirect).toBe('error')
    if (path.endsWith('status')) return Response.json({ service: 'dasichatda-device-gallery-v1', rankRevision: 'clip-test' })
    if (path.endsWith('gallery-intent')) {
      expect(input.body).toBe(JSON.stringify({ query: '너트' }))
      return Response.json({ prompt: 'a hex nut' })
    }
    const { candidates } = JSON.parse(input.body as string) as { candidates: { id: string; image: string }[] }
    sizes.push(candidates.length)
    return Response.json({ rankRevision: 'clip-test', results: candidates.map(({ id }) => {
      const score = id === 'img-18' ? 80 : 5
      return { id, score, imageSimilarity: score, contextRelevance: score }
    }) })
  })
  vi.stubGlobal('fetch', request)
  const batches: GalleryRankBatch[] = []
  const ranks: GalleryRankMap = {}
  const onReady = vi.fn()
  await rankConnectedGallery('너트', null, files, new AbortController().signal, {
    onReady,
    onBatch: batch => {
      batches.push(batch)
      Object.assign(ranks, batch.ranking)
      expect(sizes).toHaveLength(batches.length)
    },
  })
  expect(sizes).toEqual([16, 2])
  expect(onReady).toHaveBeenCalledExactlyOnceWith('clip-test')
  expect(batches.map(batch => Object.keys(batch.ranking).length)).toEqual([16, 2])
  expect(batches.map(batch => batch.failedIds)).toEqual([[], ['img-17']])
  expect(Object.keys(ranks)).toHaveLength(18)
  expect(ranks['img-17']).toBeUndefined()
  for (const channel of GALLERY_CHANNELS) {
    expect(sortGalleryByRank(files, ranks, channel)[0].id).toBe('img-18')
  }
})

it('keeps connected photos from being sent to a remote web host', async () => {
  vi.stubGlobal('window', { location: { origin: 'https://example.com' } })
  const request = vi.fn()
  vi.stubGlobal('fetch', request)
  await expect(rankConnectedGallery('지갑', null, [], new AbortController().signal, { onReady: vi.fn(), onBatch: vi.fn() }))
    .rejects.toThrow('직접 연결')
  expect(request).not.toHaveBeenCalled()
})

it('stops before processing photos if the local device identity cannot be verified', async () => {
  vi.stubGlobal('window', { location: { origin: 'http://127.0.0.1:5179' } })
  const request = vi.fn().mockResolvedValue(Response.json({ service: 'other' }))
  const decode = vi.fn()
  vi.stubGlobal('fetch', request)
  vi.stubGlobal('createImageBitmap', decode)
  await expect(rankConnectedGallery('지갑', new File(['fixture'], 'private.png'), [], new AbortController().signal, { onReady: vi.fn(), onBatch: vi.fn() }))
    .rejects.toThrow('직접 연결')
  expect(decode).not.toHaveBeenCalled()
  expect(request).toHaveBeenCalledExactlyOnceWith('http://127.0.0.1:5181/v1/status', expect.objectContaining({ method: 'GET' }))
})

it('refuses to send a reference or decode photos when resuming against a different model revision', async () => {
  vi.stubGlobal('window', { location: { origin: 'http://127.0.0.1:5179' } })
  const request = vi.fn().mockResolvedValue(Response.json({ service: 'dasichatda-device-gallery-v1', rankRevision: 'new' }))
  const decode = vi.fn()
  vi.stubGlobal('fetch', request)
  vi.stubGlobal('createImageBitmap', decode)
  await expect(rankConnectedGallery('지갑', new File(['fixture'], 'private.png'), [], new AbortController().signal, {
    onReady: vi.fn(), onBatch: vi.fn(),
  }, 'old')).rejects.toBeInstanceOf(GalleryModelChanged)
  expect(decode).not.toHaveBeenCalled()
  expect(request).toHaveBeenCalledTimes(1)
})
