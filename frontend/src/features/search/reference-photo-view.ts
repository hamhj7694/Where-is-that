const paletteSize = 96
const frameSize = 224

/** Preserve the whole object and measure small, contrasting color accents on-device. */
export async function referencePhotoView(photo: Blob) {
  const image = await createImageBitmap(photo)
  try {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = paletteSize
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) throw new Error('사진을 읽지 못했어요.')
    ctx.drawImage(image, 0, 0, paletteSize, paletteSize)
    const palette = Array<number>(12).fill(0)
    const pixels = ctx.getImageData(0, 0, paletteSize, paletteSize).data
    for (let i = 0; i < pixels.length; i += 4) {
      const [r, g, b] = [pixels[i], pixels[i + 1], pixels[i + 2]]
      const high = Math.max(r, g, b), low = Math.min(r, g, b), chroma = high - low
      if (high <= 71 || chroma <= 60 || chroma / high <= .5) continue
      const hue = high === r ? (g - b) / chroma : high === g ? (b - r) / chroma + 2 : (r - g) / chroma + 4
      palette[(Math.round(hue * 2) + 12) % 12] += 100 / (paletteSize * paletteSize)
    }
    canvas.width = canvas.height = frameSize
    const scale = frameSize / Math.max(image.width, image.height)
    const width = image.width * scale, height = image.height * scale
    ctx.fillStyle = '#808080'
    ctx.fillRect(0, 0, frameSize, frameSize)
    ctx.drawImage(image, (frameSize - width) / 2, (frameSize - height) / 2, width, height)
    const fitted = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('사진을 읽지 못했어요.')), 'image/jpeg', .9)
    })
    return { fitted, palette }
  } finally {
    image.close()
  }
}

export function hasSharedPhotoPattern(a: readonly number[], b: readonly number[]) {
  const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0)
  // Large, solid backgrounds are poor evidence. Require several small hues
  // in both frames, including hues from different parts of the spectrum.
  if (sum(a) > 25 || sum(b) > 25) return false
  const common = a.flatMap((value, i) => Math.min(value, b[i]) >= .15 ? [i] : [])
  if (common.length < 3 || !common.some(i => common.some(j => Math.min(Math.abs(i - j), 12 - Math.abs(i - j)) >= 3))) return false
  const norm = Math.sqrt(sum(a.map(x => x * x)) * sum(b.map(x => x * x)))
  return norm > 0 && sum(a.map((x, i) => x * b[i])) / norm >= .72
}
