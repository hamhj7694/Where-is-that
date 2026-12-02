import type { WireValuable } from './content'

interface ApiErrorPayload {
  code?: string
  message?: string
}

export class ContentApiError extends Error {
  constructor(readonly code: string, message: string, readonly status: number) {
    super(message)
    this.name = 'ContentApiError'
  }
}

async function request<T>(path: string, userId: number, init?: RequestInit): Promise<T> {
  let response: Response
  try {
    response = await fetch('/api' + path, {
      ...init,
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', 'X-Geugeo-Account-Id': String(userId) },
    })
  } catch {
    throw new ContentApiError('network', '서버에 연결하지 못했어요.', 0)
  }
  const body: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    if (!body || typeof body !== 'object') {
      if (response.status >= 500) throw new ContentApiError('network', '서버에 연결하지 못했어요. 백엔드가 실행 중인지 확인해 주세요.', response.status)
      throw new ContentApiError('unknown', '요청을 처리하지 못했어요.', response.status)
    }
    const error = body as ApiErrorPayload
    throw new ContentApiError(error.code ?? 'unknown', error.message ?? '요청을 처리하지 못했어요.', response.status)
  }
  return body as T
}

export async function fetchValuables(userId: number, signal?: AbortSignal): Promise<WireValuable[]> {
  const deadline = AbortSignal.timeout(12000)
  const items = await request<WireValuable[]>('/me/valuables', userId, {
    cache: 'no-store',
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
  })
  if (!Array.isArray(items) || items.some(item => !item || typeof item.id !== 'string' ||
    typeof item.name !== 'string' || !Array.isArray(item.photos))) {
    throw new ContentApiError('invalid_response', '보관함 응답을 확인하지 못했어요.', 200)
  }
  return items
}

export function accountLoadMessage(reason: unknown): string {
  if (reason instanceof ContentApiError) {
    if (reason.status === 401) return '로그인이 유효한지 확인하지 못했어요. 다시 불러오거나 다시 로그인해 주세요.'
    if (reason.status === 403) return '이 계정의 보관함을 열 권한을 확인하지 못했어요.'
    if (reason.status === 404) return '현재 연결된 서버에서 보관함 조회를 지원하지 않아요.'
    if (reason.code === 'account_changed') return '로그인 상태가 바뀌었어요. 다시 불러와 주세요.'
    if (reason.code === 'valuables_storage_conflict') return '기존 보관함 형식을 읽지 못했어요. 저장된 항목을 수정하지 않았어요.'
    if (reason.code === 'invalid_response') return '보관함 응답을 확인하지 못했어요. 다시 불러와 주세요.'
    if (reason.status === 502 || reason.status === 503 || reason.status === 504) return '계정 서버에 연결하지 못했어요. 잠시 후 다시 시도해 주세요.'
    if (reason.status >= 500) return '계정 서버에서 오류가 발생했어요. 잠시 후 다시 시도해 주세요.'
    if (reason.status === 0) return '연결 상태를 확인하고 다시 시도해 주세요.'
  }
  return '잠시 후 다시 불러와 주세요.'
}

export async function putValuable(userId: number, item: WireValuable): Promise<void> {
  await request('/me/valuables/' + encodeURIComponent(item.id), userId, { method: 'PUT', body: JSON.stringify(item) })
}

export async function deleteValuable(userId: number, id: string): Promise<void> {
  await request('/me/valuables/' + encodeURIComponent(id), userId, { method: 'DELETE' })
}

export function viewValuable(userId: number, id: string): Promise<{ viewedAt: number }> {
  return request('/me/valuables/' + encodeURIComponent(id) + '/view', userId, { method: 'POST' })
}
