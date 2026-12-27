import { afterEach, describe, expect, it, vi } from 'vitest'
import { LostReferenceRun } from './lost-reference-run'
import { loadPublicThumbnails } from './public-thumbnails'
import { publicSearchDraft } from './model'
import { makeThumbnail, requestGalleryModel } from './gallery-local-rank'

vi.mock('./gallery-local-rank', () => ({
  canUseLocalPhotoDevice: () => true,
  requestGalleryModel: vi.fn(),
  makeThumbnail: vi.fn(),
}))

const status = { service: 'dasichatda-device-gallery-v1', lostReferenceSearch: true, rankRevision: 'fixture' }
const thumbnail = 'data:image/jpeg;base64,public'
const first = { id: 'public-a', imageUrl: 'https://www.lost112.go.kr/test.jpg' }

afterEach(() => { vi.resetAllMocks(); vi.unstubAllGlobals() })

describe('temporary reference searches', () => {
  it('distinguishes a download timeout from cancellation by the user', async () => {
    const timedOut = AbortSignal.abort(new DOMException('deadline', 'TimeoutError'))
    const cancelled = AbortSignal.abort()
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')))
    await expect(loadPublicThumbnails([first.imageUrl], timedOut)).rejects.toMatchObject({ reason: 'timeout' })
    await expect(loadPublicThumbnails([first.imageUrl], cancelled)).rejects.toBe(cancelled.reason)
  })

  it.each([
    [503, 'upstream'], [504, 'timeout'], [408, 'timeout'], [429, 'rate_limit'],
  ])('reports HTTP %i before attempting photo inference', async (code, reason) => {
    vi.mocked(makeThumbnail).mockResolvedValue('private-thumbnail')
    vi.mocked(requestGalleryModel).mockResolvedValueOnce(status)
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: code })))
    const run = new LostReferenceRun('one', 'guest', 'nav', [new File(['p'], 'ref.jpg')])
    await expect(run.compare('', [first], new AbortController().signal)).rejects.toMatchObject({ reason })
    expect(requestGalleryModel).toHaveBeenCalledTimes(1)
    run.release()
  })

  it('only stores a mode marker in the sanitized browser record', () => {
    const file = new File(['private'], 'private-name.jpg')
    expect(publicSearchDraft({ query: '', photo: file, photos: [file], referenceSearch: true }))
      .toEqual({ query: '', photo: null, referenceSearch: true })
  })

  it('deduplicates approved public photos and sends selected thumbnails only to the device', async () => {
    vi.mocked(makeThumbnail).mockResolvedValue('private-thumbnail')
    vi.mocked(requestGalleryModel).mockResolvedValueOnce(status).mockResolvedValueOnce({
      rankRevision: 'fixture', results: [{ id: first.id, imageSimilarity: 84 }],
    })
    const fetchPublic = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ photos: { [first.imageUrl]: thumbnail } }) })
    vi.stubGlobal('fetch', fetchPublic)
    const run = new LostReferenceRun('one', 'guest', 'nav', [new File(['p'], 'private-name.jpg')])
    const signal = new AbortController().signal
    expect((await run.compare('', [first], signal)).results.map(result => result.id)).toEqual(['public-a'])
    expect((await run.compare('', [{ ...first, id: 'public-b' }], signal)).results.map(result => result.id)).toEqual(['public-b'])
    expect(fetchPublic).toHaveBeenCalledTimes(1)
    expect(JSON.parse(fetchPublic.mock.calls[0][1].body)).toEqual({ urls: [first.imageUrl] })
    expect(requestGalleryModel).toHaveBeenLastCalledWith('lost-reference-local', expect.any(AbortSignal), {
      query: '', references: ['private-thumbnail'], candidates: [{ id: first.id, image: thumbnail }],
    })
    run.release()
    expect(run.active).toBe(false)
    await expect(run.compare('', [first], signal)).rejects.toMatchObject({ name: 'AbortError' })
  })
})
