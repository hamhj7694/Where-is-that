import { useEffect, useRef, useState } from 'react'
import { scoreDescriptions, type DescriptionDocument } from '../search/description-rerank'

const noScores = new Map<string, number>()

/** Compare the first eligible shortlist once per results view, independently of listing and photo work. */
export function useDescriptionRerank(scope: string, query: string, enabled: boolean, stopped: boolean,
  candidates: DescriptionDocument[]) {
  const [outcome, setOutcome] = useState<{ scope: string; scores: Map<string, number>; texts: Map<string, string> }>()
  const attempted = useRef(false)
  const lifetime = useRef<AbortController | null>(null)
  useEffect(() => {
    attempted.current = false
    const controller = new AbortController()
    lifetime.current = controller
    return () => controller.abort()
  }, [scope, enabled, stopped])

  useEffect(() => {
    const signal = lifetime.current?.signal
    if (!enabled || stopped || !query || !signal || attempted.current || outcome?.scope === scope || candidates.length < 2) return
    attempted.current = true
    // Allow cleanup (including Strict Mode's initial remount) before sending work.
    void Promise.resolve().then(async () => {
      if (signal.aborted) return
      const scores = await scoreDescriptions(query, candidates, signal)
      if (!signal.aborted) setOutcome({ scope, scores, texts: new Map(candidates.map(item => [item.id, item.text])) })
    }).catch(() => { /* Keep the baseline on timeout, cancellation or model failure. */ })
  }, [scope, query, enabled, stopped, candidates, outcome])
  if (!enabled || outcome?.scope !== scope) return noScores
  // A later listing or detail response may revise a public description under the same ID.
  const current = new Map<string, number>()
  for (const item of candidates) {
    const score = outcome.scores.get(item.id)
    if (score !== undefined && outcome.texts.get(item.id) === item.text) current.set(item.id, score)
  }
  return current
}
