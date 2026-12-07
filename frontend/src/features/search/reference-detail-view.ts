import type { BrowserPhotoModel } from './browser-photo-model'

function pixelColor(r: number, g: number, b: number) {
  const max = Math.max(r, g, b), min = Math.min(r, g, b), chroma = max - min
  if (max < 76) return 'black'
  if (chroma < 25) return min > 192 ? 'white' : 'gray'
  const hue = ((max === r ? (g - b) / chroma : max === g ? 2 + (b - r) / chroma : 4 + (r - g) / chroma) * 60 + 360) % 360
  if (hue < 17 || hue > 343) return min > 90 ? 'pink' : 'red'
  if (hue < 65) return max < 155 ? 'brown' : 'yellow'
  if (hue < 174) return 'green'
  if (hue < 270) return 'blue'
  return 'other'
}

/** Five overlapping views, one selected by the object prompt. All pixels stay on the device. */
export async function referenceDetailView(file: Blob, target: Float32Array, model: BrowserPhotoModel, signal: AbortSignal) {
  const original = await createImageBitmap(file)
  try {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 224
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) throw new Error('참고 사진의 세부 영역을 읽지 못했어요.')
    const side = Math.max(1, Math.round(Math.min(original.width, original.height) * .68))
    let best: {score: number; vector: Float32Array; colors: Map<string, number>} | undefined
    for (const [a, b] of [[.5, .5], [0, 0], [1, 0], [0, 1], [1, 1]]) {
      signal.throwIfAborted()
      ctx.drawImage(original, a * (original.width - side), b * (original.height - side), side, side, 0, 0, 224, 224)
      const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(value => value ? resolve(value) : reject(new Error('사진 읽기 실패')), 'image/jpeg', .92))
      const vector = await model.image(blob, signal)
      const score = vector.reduce((dot, value, i) => dot + value * target[i], 0)
      if (best && score <= best.score) continue
      const pixels = ctx.getImageData(0, 0, 224, 224).data
      const colors = new Map<string, number>()
      for (let i = 0; i < pixels.length; i += 16) {
        const color = pixelColor(pixels[i], pixels[i+1], pixels[i+2])
        colors.set(color, (colors.get(color) ?? 0) + 16 / pixels.length)
      }
      best = { score, vector, colors }
    }
    return best!
  } finally { original.close() }
}
