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
