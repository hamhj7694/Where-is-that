import { localPhotoId, rememberLocalPhotoId } from '../workspace/data'
import type { BrowserScope } from '../auth/browser-scope'
import type { GallerySource } from './model'

const DB_NAME = 'geugeo-eodi'
const STORE = 'gallery'
const detachedPhotos = new WeakSet<File>()

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1)
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE)
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

async function run<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>, signal?: AbortSignal): Promise<T> {
  const database = await openDatabase()
  try {
    signal?.throwIfAborted()
    return await new Promise<T>((resolve, reject) => {
      const transaction = database.transaction(STORE, mode)
      const request = action(transaction.objectStore(STORE))
      transaction.oncomplete = () => resolve(request.result)
      transaction.onabort = () => reject(transaction.error)
    })
  } finally {
    database.close()
  }
}

/** File 복제 시 사라지는 브라우저 상대경로와 북마크가 가리키는 사진 ID를 따로 보관한다. */
interface StoredGallery extends GallerySource { paths?: string[]; ids?: string[]; detachedIds?: string[] }

/** 연결한 갤러리의 File 목록을 브라우저에 보관해 새로고침 후에도 복원한다. */
export async function loadGallery(scope: BrowserScope): Promise<GallerySource | null | undefined> {
  if (typeof indexedDB === 'undefined') return undefined
  try {
    // The old shared name "current" has no owner, so never restore it automatically.
    const value = await run<StoredGallery | null | undefined>('readonly', store => store.get(scope))
    if (!value?.files?.length) return value === null ? null : undefined
    const detachedIds = new Set(value.detachedIds)
    value.files.forEach((file, index) => {
      const path = value.paths?.[index]
      if (path) Object.defineProperty(file, 'webkitRelativePath', { value: path, configurable: true })
      const id = value.ids?.[index]
      if (id) {
        rememberLocalPhotoId(file, id)
        if (detachedIds.has(id)) detachedPhotos.add(file)
      }
    })
    return { name: value.name, files: value.files }
  } catch { return undefined }
}

export async function saveGallery(scope: BrowserScope, gallery: GallerySource | null, signal?: AbortSignal): Promise<void> {
  if (typeof indexedDB === 'undefined') return
  try {
    // Record an explicit disconnection without retaining any photos.
    if (!gallery) { await run('readwrite', store => store.put(null, scope), signal); return }
    const paths = gallery.files.map(file => file.webkitRelativePath || '')
    const ids = gallery.files.map(file => localPhotoId(file))
    const files: File[] = []
    const detachedIds: string[] = []
    for (const [index, original] of gallery.files.entries()) {
      signal?.throwIfAborted()
      let file = original
      if (!detachedPhotos.has(original)) {
        try {
          // Picker files can remain bound to the original path even in IndexedDB.
          file = new File([await original.arrayBuffer()], original.name, { type: original.type, lastModified: original.lastModified })
          detachedPhotos.add(file)
        } catch { /* Keep the connection entry so a failed read doesn't silently remove photos. */ }
      }
      if (detachedPhotos.has(file)) detachedIds.push(ids[index])
      files.push(file)
    }
    const stored = { name: gallery.name, files, paths, ids, detachedIds }
    await run('readwrite', store => store.put(stored, scope), signal).catch(error => {
      if (!(error instanceof DOMException) || error.name !== 'QuotaExceededError') throw error
      // If copies exceed this browser's quota, the original path can still be used while it remains available.
      const original = { ...stored, files: gallery.files, detachedIds: ids.filter((_, index) => detachedPhotos.has(gallery.files[index])) }
      return run('readwrite', store => store.put(original, scope), signal)
    })
  } catch { /* Storage is optional; in-memory gallery still works. */ }
}
