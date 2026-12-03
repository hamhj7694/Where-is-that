import assets from './browser-model-assets.json'

export const browserGalleryEnabled = import.meta.env.VITE_DATA002_BROWSER_F1 === '1'
export const browserReferenceEnabled = import.meta.env.VITE_DATA002_BROWSER_F2 === '1'
export const browserVectorDimension = 512
export const browserImageRevision = [
  'tinyclip-9463a9c', 'raw-rgb224-v1', '512',
  assets['models/c/onnx/c-image.onnx'].sha256, assets['models/c/preprocessor_config.json'].sha256,
].join(':')
export const browserModelRevision = [
  browserImageRevision, 'calibrated-prompts-v3',
  assets['models/c/onnx/c-text.onnx'].sha256, assets['models/c/tokenizer.json'].sha256,
].join(':')

export function supportsBrowserPhotoModel() {
  return typeof Worker !== 'undefined' && typeof WebAssembly !== 'undefined' && !!globalThis.crypto?.subtle
}

const MODEL_UNAVAILABLE = '이 브라우저에서 사진 분석을 시작하지 못했어요. 다시 시도해 주세요.'

export class BrowserImageError extends Error {
  constructor(message: string, readonly stage: 'input' | 'inference') { super(message) }
}

type WorkerReply = { id: number; error?: string; referenceStage?: 'input' | 'inference'; vector?: Float32Array }
type WorkerRequest = { resolve: (response: WorkerReply) => void; reject: (error: unknown) => void; cleanup: () => void }

export class BrowserPhotoModel {
  private readonly worker: Worker
  private readonly pending = new Map<number, WorkerRequest>()
  private nextId = 0
  private closed = false

  constructor() {
    if (!supportsBrowserPhotoModel()) throw new Error(MODEL_UNAVAILABLE)
    this.worker = new Worker(new URL('./browser-embedding-worker.js', import.meta.url), { type: 'module' })
    this.worker.onmessage = ({ data }: MessageEvent<WorkerReply>) => {
      const request = this.pending.get(data.id)
      if (!request) return
      request.cleanup()
      if (data.error) request.reject(data.referenceStage
        ? new BrowserImageError(data.error, data.referenceStage) : new Error(data.error))
      else request.resolve(data)
    }
    this.worker.onerror = () => this.close(new Error(MODEL_UNAVAILABLE))
  }

  close(reason: unknown = new DOMException('검색이 중단됐어요.', 'AbortError')) {
    if (this.closed) return
    this.closed = true
    this.worker.terminate()
    for (const request of this.pending.values()) {
      request.cleanup()
      request.reject(reason)
    }
  }

  private request(kind: 'ready' | 'image' | 'text', signal: AbortSignal, value?: Blob | string, grayscale = false) {
    signal.throwIfAborted()
    if (this.closed) throw new Error(MODEL_UNAVAILABLE)
    const id = ++this.nextId
    return new Promise<WorkerReply>((resolve, reject) => {
      const abort = () => { cleanup(); reject(signal.reason) }
      const cleanup = () => {
        this.pending.delete(id)
        signal.removeEventListener('abort', abort)
      }
      signal.addEventListener('abort', abort, { once: true })
      this.pending.set(id, { resolve, reject, cleanup })
      try { this.worker.postMessage({ id, kind, value, grayscale }) }
      catch (error) { cleanup(); reject(error) }
    })
  }

  ready(signal: AbortSignal) { return this.request('ready', signal) }

  async image(value: Blob, signal: AbortSignal, grayscale = false) {
    return this.vector(await this.request('image', signal, value, grayscale))
  }

  async text(value: string, signal: AbortSignal) {
    return this.vector(await this.request('text', signal, value))
  }

  private vector({ vector }: WorkerReply) {
    if (!vector || vector.length !== browserVectorDimension) throw new Error(MODEL_UNAVAILABLE)
    return vector
  }
}

/** Reuse the DATA-002 experiment's cosine calibration. Scores are ordering signals. */
export function browserSimilarity(a: Float32Array, b: Float32Array, kind: 'image' | 'text') {
  let total = 0
  for (let i = 0; i < browserVectorDimension; i++) total += a[i] * b[i]
  const cosine = Math.max(-1, Math.min(1, total))
  if (kind === 'image') return Math.max(0, (cosine - 0.45) / 0.55) * 100
  return cosine > 0.45 ? 95 + 5 * (cosine - 0.45) / 0.55 : Math.max(0, (cosine - 0.10) / 0.35) * 95
}
