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

it.each([
  ['download', new Error('download interrupted')],
  ['network', new TypeError('Failed to fetch')],
  ['upstream', new Response(null, { status: 503 })],
] as const)('preserves the first batch and reports the next batch failure as %s', async (reason, failure) => {
  const vector = new Float32Array(512)
  vector[0] = 1
  let finishPrompt!: (value: Float32Array) => void
  model.text.mockReturnValue(new Promise<Float32Array>(resolve => { finishPrompt = resolve }))
  model.image.mockResolvedValue(vector)
  const candidates = Array.from({ length: 9 }, (_, i) => ({ id: String(i), imageUrl: 'https://example.org/' + i }))
  const photos = Object.fromEntries(candidates.map(c => [c.imageUrl, 'data:image/jpeg;base64,AQ==']))
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ photos }))
  if (failure instanceof Error) fetch.mockRejectedValueOnce(failure)
  else fetch.mockResolvedValueOnce(failure)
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
  expect(reply.failures).toEqual({ '8': reason })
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

it('skips both server probes only when the current search explicitly reports no CLIP', async () => {
  const vector = new Float32Array(512)
  vector[0] = 1
  model.text.mockResolvedValue(vector)
  model.image.mockResolvedValue(vector)
  const fetch = vi.fn(async (path: string, init: RequestInit) => {
    expect(path).toBe('/api/lostfound/photos/local-thumbnails')
    const { urls } = JSON.parse(String(init.body))
    return Response.json({ photos: { [urls[0]]: 'data:image/jpeg;base64,AQ==' } })
  })
  vi.stubGlobal('fetch', fetch)
  const session = new AbortController()
  const run = (id: string) => matchPublicItemImages({
    query: '검은색 지갑', imageFeatures: [], publicClipAvailable: false,
    candidates: [{ id, imageUrl: 'https://example.org/' + id }],
  }, session.signal)
  const replies = await Promise.all([run('a'), run('b')])
  expect(replies.map(reply => reply.results[0].id)).toEqual(['a', 'b'])
  expect(fetch).toHaveBeenCalledTimes(2)
  expect(model.text).toHaveBeenCalledOnce()
  session.abort()
  await expect(run('c')).rejects.toMatchObject({ name: 'AbortError' })
  expect(fetch).toHaveBeenCalledTimes(2)
})

it('keeps the server path for available CLIP and region requests', async () => {
  const fetch = vi.fn().mockImplementation(() => Promise.resolve(Response.json({ results: [] })))
  vi.stubGlobal('fetch', fetch)
  const input = { query: '빨강 우산', imageFeatures: [], candidates: [{ id: 'one', imageUrl: 'https://example.org/1' }] }
  await matchPublicItemImages({ ...input, publicClipAvailable: true })
  await matchPublicItemImages({ ...input, publicClipAvailable: false, photoView: 'region' })
  expect(fetch.mock.calls.map(call => call[0])).toEqual(Array(2).fill('/api/ai/vision/match-public-local'))
  expect(model.text).not.toHaveBeenCalled()
})

it('reuses exact JPEGs across parallel batches but never across searches or distinct bytes', async () => {
  const vector = new Float32Array(512)
  model.text.mockResolvedValue(vector)
  model.image.mockResolvedValue(vector)
  const fetch = vi.fn(async (_path, init) => {
    const url = JSON.parse(init.body).urls[0]
    return Response.json({ photos: { [url]: 'data:image/jpeg;base64,' + (url.endsWith('3') ? 'Ag==' : 'AQ==') } })
  })
  vi.stubGlobal('fetch', fetch)
  const run = (id: string, signal: AbortSignal) =>
    comparePublicPhotosToText('가방', [], [{ id, imageUrl: 'https://example.org/' + id }], signal, signal)
  const session = new AbortController()
  const replies = await Promise.all(['1', '2', '3'].map(id => run(id, session.signal)))
  expect(replies.map(reply => reply.results[0].id)).toEqual(['1', '2', '3'])
  expect(model.image).toHaveBeenCalledTimes(2)
  session.abort()
  await run('1', new AbortController().signal)
  expect(model.image).toHaveBeenCalledTimes(3)
})

it('does not cache a failed image encoder response', async () => {
  const vector = new Float32Array(512)
  model.text.mockResolvedValue(vector)
  model.image.mockRejectedValueOnce(new Error('transient')).mockResolvedValueOnce(vector)
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ photos: { a: 'data:image/jpeg;base64,AQ==' } })))
  const { signal } = new AbortController()
  const compare = () => comparePublicPhotosToText('가방', [], [{ id: 'a', imageUrl: 'a' }], signal, signal)
  expect((await compare()).failures).toEqual({ a: 'inference' })
  expect((await compare()).results).toHaveLength(1)
  expect(model.image).toHaveBeenCalledTimes(2)
})

it('retries a shared JPEG if only the first batch times out', async () => {
  const vector = new Float32Array(512)
  model.text.mockResolvedValue(vector)
  const first = new AbortController()
  model.image.mockImplementationOnce((_blob, signal: AbortSignal) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
  })).mockResolvedValue(vector)
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ photos: {
    first: 'data:image/jpeg;base64,AQ==', next: 'data:image/jpeg;base64,AQ==',
  } })))
  const { signal } = new AbortController()
  const compare = (id: string, deadline: AbortSignal) =>
    comparePublicPhotosToText('지갑', [], [{ id, imageUrl: id }], signal, deadline)
  const expired = expect(compare('first', first.signal)).rejects.toMatchObject({ name: 'TimeoutError' })
  await vi.waitFor(() => expect(model.image).toHaveBeenCalledOnce())
  const next = compare('next', signal)
  first.abort(new DOMException('network', 'TimeoutError'))
  await expired
  expect((await next).results.map(row => row.id)).toEqual(['next'])
  expect(model.image).toHaveBeenCalledTimes(2)
})
