import type { AiSearchPlan } from './ai-search-api'
import type { PublicPeriodCursor, PublicSearchCoverage } from './lostfound-api'

export const PUBLIC_AUTO_ROUNDS = 12
export const PUBLIC_BATCH_TIMEOUT = 120_000
export const PUBLIC_LIST_TIMEOUT = 70_000

export function searchSignal(signal: AbortSignal | undefined, duration: number) {
  const deadline = AbortSignal.timeout(duration)
  return signal ? AbortSignal.any([signal, deadline]) : deadline
}

export function publicSearchPosition(cursor: PublicPeriodCursor | null | undefined) {
  return cursor && JSON.stringify([cursor.scope, Object.entries(cursor.pages).sort(), cursor.nameScope,
    cursor.namePage, Object.entries(cursor.namePages ?? {}).sort(), cursor.dateScope, cursor.dateWindow, cursor.dateAdvance, cursor.referenceCategory])
}

export function publicDatePriority(date: string | null | undefined, scope: PublicSearchCoverage | undefined) {
  if (!scope?.priorityFrom || !scope.priorityTo) return 0
  return date && date >= scope.priorityFrom && date <= scope.priorityTo ? 0 : 1
}

const visualLanguage = /모양|그림|무늬|문양|로고|프린트|캐릭터|접이식|접히|뚜껑|손잡이|장식|투명|형태|가죽|금속|긁히|긁힌|찢어|깨진|구겨|printed|pattern|logo|shaped|folding|transparent/i

export function publicPhotoNeeded(query: string, plan?: AiSearchPlan, features: readonly string[] = []) {
  if (visualLanguage.test(query) || features.some(feature => feature.trim())) return true
  return plan?.intent?.requiresPublicPhoto === true
}

// Use the current, filtered public photo list even while an older batch is running.
// A retry moves a failure back to in-flight without losing its retry history.
export function publicPhotoCounts<T extends { id: string }>(
  photos: readonly T[], scored: ReadonlySet<string>, failures: ReadonlyMap<string, unknown>,
  inFlight?: ReadonlySet<string>,
) {
  let active = 0
  let failed = 0
  const unknown = photos.filter(({ id }) => {
    if (scored.has(id)) return false
    if (inFlight?.has(id)) active++
    else if (failures.has(id)) failed++
    return true
  })
  return {
    unknown, total: photos.length, completed: photos.length - unknown.length,
    active, failed, unfinished: unknown.length - failed,
  }
}

// Keep at most two thumbnail batches in flight. A slow download must not idle
// the other lane. take() synchronously reserves IDs from the latest candidate list.
export async function runBrowserPhotoBatches<T>(
  take: (size: number) => T[], compare: (batch: T[]) => Promise<void>, size: number, preview: boolean,
) {
  async function lane(firstSize: number) {
    let batch = take(firstSize)
    while (batch.length) {
      await compare(batch)
      batch = take(size)
    }
  }
  await Promise.all([lane(preview ? 1 : size), lane(preview ? size - 1 : size)])
}
