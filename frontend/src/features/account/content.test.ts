import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Valuable } from '../workspace/data'
import { dataUrlToFile, deserializeValuable, serializeValuable, type WireValuable } from './content'

const PNG = 'data:image/png;base64,iVBORw0KGgo='
const wire: WireValuable = {
  id: 'test-object', name: '합성 물건', notes: '', category: '기타', status: 'kept', updatedAt: 1,
  photos: [{ id: 'test-picture', name: 'fixture.png', dataUrl: PNG, sampleUrl: null, kind: 'photo' }],
}

afterEach(() => vi.unstubAllGlobals())

describe('보관함 목적별 데이터', () => {
  it('선택한 사진 외에 로컬 경로, 조회 시각이나 임의 필드를 쓰지 않는다', async () => {
    vi.stubGlobal('FileReader', class {
      result = PNG
      onload: (() => void) | null = null
      readAsDataURL() { this.onload?.() }
    })
    const item = deserializeValuable(wire)
    const input: Valuable = { ...item, photos: [{ ...item.photos[0], path: 'C:/synthetic/private.png' }], viewedAt: 99 }
    const payload = await serializeValuable(input)
    expect(payload.photos[0]).toMatchObject({ id: 'test-picture', dataUrl: PNG })
    expect(payload.photos[0]).not.toHaveProperty('path')
    expect(payload).not.toHaveProperty('viewedAt')
    expect(payload).not.toHaveProperty('records')
  })

  it('저장한 사진을 복원하고 깨진 사진은 다른 항목과 분리한다', () => {
    expect(deserializeValuable(wire).photos[0].file).toBeInstanceOf(File)
    expect(deserializeValuable(wire).photos[0].file?.type).toBe('image/png')
    expect(deserializeValuable({ ...wire, photos: [{ ...wire.photos[0], dataUrl: 'invalid' }] }).photos).toEqual([])
  })

  it('일반 URL과 깨진 Base64를 파일로 복원하지 않는다', () => {
    expect(() => dataUrlToFile('javascript:alert(1)', 'x.png')).toThrow()
    expect(() => dataUrlToFile('data:image/png;base64,%%%', 'x.png')).toThrow()
  })
})
