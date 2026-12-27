/* global URL, self, fetch, crypto, Response */
import assets from './browser-model-assets.json'

const root = new URL('/local-models/data002-c-v1/', self.location.origin)
const dimension = 512
let shared
const sessions = new Map()

function prepare() {
  shared ??= Promise.all([
    import(/* @vite-ignore */ new URL('vendor/ort/ort.webgpu.bundle.min.mjs', root).href),
    import(/* @vite-ignore */ new URL('vendor/transformers.mjs', root).href),
  ]).then(([ort, transformers]) => {
    ort.env.wasm.wasmPaths = new URL('vendor/ort/', root).href
    ort.env.wasm.numThreads = 1
    transformers.env.allowRemoteModels = false
    transformers.env.allowLocalModels = true
    transformers.env.localModelPath = new URL('models/', root).href
    transformers.env.useBrowserCache = true
    return { ort, transformers }
  }).catch(error => {
    shared = undefined
    throw error
  })
  return shared
}

async function graph(path) {
  const url = new URL(path, root).href
  const source = assets[path]
  const cache = await self.caches?.open('dasichatda-data002-c-public-graphs-v1').catch(() => null)
  const cached = await cache?.match(url)
  // The model files live on the app origin, including access-controlled previews.
  const response = cached ?? await fetch(url, { mode: 'same-origin', credentials: 'same-origin', redirect: 'error' })
  if (!response.ok) throw new Error('브라우저 모델 파일을 불러오지 못했어요.')
  const bytes = await response.arrayBuffer()
  const sha256 = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), value => value.toString(16).padStart(2, '0')).join('')
  if (bytes.byteLength !== source.bytes || sha256 !== source.sha256) {
    await cache?.delete(url).catch(() => {})
    throw new Error('브라우저 모델 파일의 버전을 확인하지 못했어요.')
  }
  if (!cached) await cache?.put(url, new Response(bytes, { headers: { 'Content-Type': 'application/octet-stream' } })).catch(() => {})
  return bytes
}

function sessionFor(kind) {
  if (!sessions.has(kind)) {
    sessions.set(kind, (async () => {
      const { ort, transformers } = await prepare()
      const [bytes, preprocess] = await Promise.all([
        graph('models/c/onnx/c-' + kind + '.onnx'),
        kind === 'image' ? transformers.AutoProcessor.from_pretrained('c') : transformers.AutoTokenizer.from_pretrained('c'),
      ])
      const session = await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' })
      return { ort, transformers, session, preprocess }
    })().catch(error => {
      // A transient load failure must not poison the user's retry.
      sessions.delete(kind)
      throw error
    }))
  }
  return sessions.get(kind)
}

function normalized(data) {
  const norm = Math.sqrt(data.reduce((sum, value) => sum + value * value, 0))
  if (data.length !== dimension || !Number.isFinite(norm) || norm === 0) {
    throw new Error('사진 분석 결과를 읽지 못했어요.')
  }
  return Float32Array.from(data, value => value / norm)
}

async function encodeImage(blob, grayscale) {
  const { ort, transformers, session, preprocess } = await sessionFor('image')
  const pixels = await (async () => {
    try {
      let raw = await transformers.RawImage.read(blob)
      if (grayscale) raw = raw.grayscale().rgb()
      return (await preprocess(raw)).pixel_values
    } catch {
      throw Object.assign(new Error('참고 사진을 읽지 못했어요.'), { referenceStage: 'input' })
    }
  })()
  try {
    const values = await session.run({ pixel_values: new ort.Tensor('float32', pixels.data, pixels.dims) })
    return normalized(values.image_embeds.data)
  } catch {
    throw Object.assign(new Error('이 사진을 분석하지 못했어요.'), { referenceStage: 'inference' })
  }
}

async function encodeText(value) {
  const { ort, session, preprocess } = await sessionFor('text')
  const ids = preprocess(value, { return_tensor: true, truncation: true, max_length: 77 })
  const inputs = {
    input_ids: new ort.Tensor('int64', BigInt64Array.from(ids.input_ids.data, BigInt), ids.input_ids.dims),
    attention_mask: new ort.Tensor('int64', BigInt64Array.from(ids.attention_mask.data, BigInt), ids.attention_mask.dims),
  }
  return normalized((await session.run(inputs)).text_embeds.data)
}

self.addEventListener('message', async ({ data: { id, kind, value, grayscale } }) => {
  try {
    if (kind === 'ready') {
      await prepare()
      self.postMessage({ id })
      return
    }
    const vector = kind === 'image' ? await encodeImage(value, grayscale) : await encodeText(value)
    self.postMessage({ id, vector }, [vector.buffer])
  } catch (error) {
    self.postMessage({ id, error: error instanceof Error ? error.message : '브라우저에서 사진을 분석하지 못했어요.',
      referenceStage: error?.referenceStage })
  }
})
