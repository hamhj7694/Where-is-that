import { browserImageRevision, browserVectorDimension } from './browser-photo-model'

const STORE = 'vectors'
const CONNECTIONS = 'connections'
type Connection = { generation: number; connected: boolean }
const MODEL_KEY = ['v1', browserImageRevision]
type Entry = { key: string[]; scope: string; vector: Float32Array }
let database: Promise<IDBDatabase> | undefined

function openDatabase() {
  database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('dasichatda-browser-gallery-vectors', 2)
    request.onupgradeneeded = ({ oldVersion }) => {
      if (oldVersion < 1) request.result.createObjectStore(STORE, { keyPath: 'key' }).createIndex('scope', 'scope')
      request.result.createObjectStore(CONNECTIONS)
    }
    request.onsuccess = () => {
      const db = request.result
      db.onversionchange = () => { db.close(); database = undefined }
      resolve(db)
    }
    request.onerror = () => reject(request.error)
    request.onblocked = () => reject(new Error('사진 분석 저장소를 열지 못했어요.'))
  }).catch(error => { database = undefined; throw error })
  return database
}

async function transaction<T>(
  mode: IDBTransactionMode,
  operation: (store: IDBObjectStore, connections: IDBObjectStore) => () => T,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted()
  const db = await openDatabase()
  signal?.throwIfAborted()
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction([STORE, CONNECTIONS], mode)
    const abort = () => {
      try { tx.abort() } catch { /* The transaction may already have committed. */ }
    }
    signal?.addEventListener('abort', abort, { once: true })
    const finish = () => signal?.removeEventListener('abort', abort)
    tx.oncomplete = () => {
      finish()
      if (signal?.aborted) reject(signal.reason)
      else resolve(result())
    }
    tx.onabort = () => { finish(); reject(signal?.aborted ? signal.reason : tx.error) }
    let result: () => T
    try { result = operation(tx.objectStore(STORE), tx.objectStore(CONNECTIONS)) }
    catch (error) { tx.abort(); reject(error) }
  })
}

function key(scope: string, digest: string) {
  return [scope, ...MODEL_KEY, digest]
}

function valid(entry: Entry | undefined) {
  const vector = entry?.vector
  return vector instanceof Float32Array && vector.length === browserVectorDimension
    && Math.abs(vector.reduce((total, value) => total + value * value, 0) - 1) < 0.01 ? vector : undefined
}

export async function readGalleryVectors(scope: string, digests: readonly string[], signal: AbortSignal) {
  return transaction('readonly', store => {
    const reads = digests.map(digest => ({ digest, request: store.get(key(scope, digest)) }))
    return () => {
      const vectors = new Map<string, Float32Array>()
      for (const { digest, request } of reads) {
        const vector = valid(request.result as Entry | undefined)
        if (vector) vectors.set(digest, vector)
      }
      return vectors
    }
  }, signal).catch(error => { signal.throwIfAborted(); console.info('사진 분석 재사용이 제한돼요.', error?.name); return new Map<string, Float32Array>() })
}

export async function browserGalleryIndexGeneration(scope: string, signal: AbortSignal) {
  return transaction('readonly', (_store, connections) => {
    const read = connections.get(scope)
    return () => {
      const connection = read.result as Connection | undefined
      return connection?.connected === false ? null : connection?.generation ?? 0
    }
  }, signal).catch(() => { signal.throwIfAborted(); return null })
}

export async function storeGalleryVectors(scope: string, vectors: ReadonlyMap<string, Float32Array>, generation: number | null, signal: AbortSignal) {
  if (!vectors.size || generation === null) return
  await transaction('readwrite', (store, connections) => {
    const read = connections.get(scope)
    read.onsuccess = () => {
      const connection = read.result as Connection | undefined
      if (connection?.connected === false || (connection?.generation ?? 0) !== generation) return
      for (const [digest, vector] of vectors) store.put({ key: key(scope, digest), scope, vector } satisfies Entry)
    }
    return () => undefined
  }, signal).catch(error => { signal.throwIfAborted(); console.info('사진 분석을 이 브라우저에 저장하지 못했어요.', error?.name) })
}

export async function activateBrowserGalleryIndex(scope: string) {
  await transaction('readwrite', (_store, connections) => {
    const read = connections.get(scope)
    read.onsuccess = () => {
      const connection = read.result as Connection | undefined
      if (connection?.connected === false) connections.put({ ...connection, connected: true } satisfies Connection, scope)
    }
    return () => undefined
  })
}

export async function clearBrowserGalleryIndex(scope: string) {
  await transaction('readwrite', (store, connections) => {
    const read = connections.get(scope)
    read.onsuccess = () => {
      const connection = read.result as Connection | undefined
      connections.put({ generation: (connection?.generation ?? 0) + 1, connected: false } satisfies Connection, scope)
    }
    const cursor = store.index('scope').openKeyCursor(IDBKeyRange.only(scope))
    cursor.onsuccess = () => {
      if (!cursor.result) return
      store.delete(cursor.result.primaryKey)
      cursor.result.continue()
    }
    return () => undefined
  })
}
