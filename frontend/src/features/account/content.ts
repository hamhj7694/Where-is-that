import type { ReferencePhotoView } from '../search/model'
import type { AppPhoto, Valuable } from '../workspace/data'

export const ACCOUNT_DELETE_CONFIRMATION = '계정을 탈퇴합니다'

interface WirePhoto {
  id: string
  name: string
  dataUrl: string | null
  sampleUrl: string | null
  kind: 'photo' | 'screenshot'
  photoView?: ReferencePhotoView | null
  updatedAt?: number | null
}

export interface WireValuable {
  id: string
  name: string
  notes: string
  category: string
  status: Valuable['status']
  photos: WirePhoto[]
  createdAt?: number | null
  viewedAt?: number | null
  updatedAt: number
}

export function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error('파일을 읽지 못했어요.'))
    reader.readAsDataURL(file)
  })
}

export function dataUrlToFile(dataUrl: string, name: string): File {
  const separator = dataUrl.indexOf(',')
  if (separator < 0 || !dataUrl.startsWith('data:')) throw new Error('이미지 정보가 올바르지 않아요.')
  const mime = /^data:([^;]+);base64$/.exec(dataUrl.slice(0, separator))?.[1] ?? 'application/octet-stream'
  let bytes: Uint8Array<ArrayBuffer>
  try {
    const binary = atob(dataUrl.slice(separator + 1))
    bytes = new Uint8Array(new ArrayBuffer(binary.length))
    for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
  } catch {
    throw new Error('이미지 정보가 올바르지 않아요.')
  }
  return new File([bytes], name || 'photo.jpg', { type: mime })
}

export async function serializeValuable(item: Valuable): Promise<WireValuable> {
  const photos = await Promise.all(item.photos.map(async photo => ({
    id: photo.id,
    name: photo.name,
    kind: photo.kind,
    photoView: photo.photoView,
    updatedAt: photo.updatedAt,
    dataUrl: photo.file ? await fileToDataUrl(photo.file) : null,
    sampleUrl: photo.file ? null : photo.sampleUrl,
  })))
  return {
    id: item.id, name: item.name, notes: item.notes, category: item.category,
    status: item.status, createdAt: item.createdAt, updatedAt: item.updatedAt, photos,
  }
}

export function deserializeValuable(wire: WireValuable): Valuable {
  const photos: AppPhoto[] = (wire.photos ?? []).flatMap(photo => {
    let file: File | null
    try { file = photo.dataUrl ? dataUrlToFile(photo.dataUrl, photo.name) : null } catch { return [] }
    return [{
      id: photo.id, name: photo.name, kind: photo.kind, file,
      sampleUrl: photo.sampleUrl, photoView: photo.photoView ?? undefined,
      updatedAt: photo.updatedAt ?? undefined,
    }]
  })
  return {
    id: wire.id, name: wire.name, notes: wire.notes, category: wire.category,
    status: wire.status, createdAt: wire.createdAt ?? undefined,
    viewedAt: wire.viewedAt ?? undefined, updatedAt: wire.updatedAt, photos,
  }
}
