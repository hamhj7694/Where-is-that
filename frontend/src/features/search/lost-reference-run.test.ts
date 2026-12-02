import { afterEach, describe, expect, it, vi } from 'vitest'
import { LostReferenceRun } from './lost-reference-run'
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
