import { afterEach, expect, it, vi } from 'vitest'
import { matchPublicItemImages } from './ai-search-api'
import { comparePublicPhotosToText } from './browser-public-text-rank'

const model = vi.hoisted(() => ({
  text: vi.fn(), image: vi.fn(), close: vi.fn(),
}))
vi.mock('./browser-photo-model', async importOriginal => ({
  ...await importOriginal<typeof import('./browser-photo-model')>(),
  browserReferenceEnabled: true,
  supportsBrowserPhotoModel: () => true,
  BrowserPhotoModel: class { text = model.text; image = model.image; close = model.close },
}))
afterEach(() => { vi.resetAllMocks(); vi.unstubAllGlobals() })

it('overlaps public downloads with encoding and preserves results if the next batch fails', async () => {
  const vector = new Float32Array(512)
  vector[0] = 1
  let finishPrompt!: (value: Float32Array) => void
  model.text.mockReturnValue(new Promise<Float32Array>(resolve => { finishPrompt = resolve }))
  model.image.mockResolvedValue(vector)
  const candidates = Array.from({ length: 9 }, (_, i) => ({ id: String(i), imageUrl: 'https://example.org/' + i }))
  const photos = Object.fromEntries(candidates.map(c => [c.imageUrl, 'data:image/jpeg;base64,AQ==']))
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ photos })).mockRejectedValueOnce(new Error('network'))
  vi.stubGlobal('fetch', fetch)
  const session = new AbortController()
  const task = comparePublicPhotosToText('분홍색 가방', [], candidates, session.signal, session.signal)
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(model.image).not.toHaveBeenCalled()
  finishPrompt(vector)
  const reply = await task
  expect(fetch).toHaveBeenCalledTimes(2)
  expect(fetch.mock.invocationCallOrder[1]).toBeLessThan(model.image.mock.invocationCallOrder[0])
  expect(reply.results.map(row => row.id)).toEqual(candidates.slice(0, 8).map(c => c.id))
  expect(reply.failures).toEqual({ '8': 'download' })
  session.abort()
})

it('uses public thumbnails when server CLIP is missing and retains per-photo outcomes in the search session', async () => {
  const vector = new Float32Array(512)
  vector[0] = 1
  model.text.mockResolvedValue(vector)
  model.image.mockResolvedValue(vector)
  const session = new AbortController()
  const input = { query: '검정 지갑', imageFeatures: [], candidates: [
    { id: 'a', imageUrl: 'https://example.org/a' }, { id: 'b', imageUrl: 'https://example.org/b' },
  ] }
  const [a, b] = input.candidates
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ code: 'public_clip_unavailable' }, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ photos: { [a.imageUrl]: 'data:image/jpeg;base64,AQ==' }, failures: { [b.imageUrl]: 'gone' } }))
  vi.stubGlobal('fetch', fetch)
  const first = await matchPublicItemImages(input, session.signal)
  expect(first.results).toMatchObject([{ id: 'a', basis: 'photo', imageSimilarity: 100 }])
  expect(first.failures).toEqual({ b: 'gone' })
  expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ urls: [a.imageUrl, b.imageUrl] })
  await matchPublicItemImages({ ...input, candidates: [a] }, session.signal)
  expect(fetch).toHaveBeenCalledTimes(2)
  expect(model.text).toHaveBeenCalledTimes(1)
  expect(model.image).toHaveBeenCalledTimes(1)
  session.abort()
  expect(model.close).toHaveBeenCalledOnce()
})

it('does not switch models on unrelated outages or on region-only requests', async () => {
  const input = { query: '지갑', imageFeatures: [], candidates: [{ id: 'a', imageUrl: 'https://example.org/a' }] }
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ code: 'storage_unavailable' }, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ code: 'public_clip_unavailable' }, { status: 503 }))
  vi.stubGlobal('fetch', fetch)
  const session = new AbortController()
  await expect(matchPublicItemImages(input, session.signal)).rejects.toMatchObject({ reason: 'upstream' })
  await expect(matchPublicItemImages({ ...input, photoView: 'region' }, session.signal)).rejects.toMatchObject({ reason: 'upstream' })
  expect(model.text).not.toHaveBeenCalled()
})
