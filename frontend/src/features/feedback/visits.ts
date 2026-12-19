const idKey = 'dasichatda.visitor.v1'
const activityKey = 'dasichatda.visit-activity.v1'
const excludeKey = 'dasichatda.exclude-visits.v1'
const idleMs = 30 * 60 * 1000
const offset = 9 * 3_600_000

export function visitDay(at: number) {
  return new Date(at + offset).toISOString().slice(0, 10)
}

export function visitPreference(): boolean | null {
  try { return localStorage.getItem(excludeKey) === '1' }
  catch { return null }
}

export function excludeBrowser(excluded: boolean): boolean | null {
  try {
    if (excluded) localStorage.setItem(excludeKey, '1')
    else localStorage.removeItem(excludeKey)
    return visitPreference()
  } catch { return null }
}

function visibleVisitor() {
  return document.visibilityState === 'visible' && !navigator.webdriver && navigator.doNotTrack !== '1' &&
    !('globalPrivacyControl' in navigator && navigator.globalPrivacyControl === true)
}

export function startVisitCounter() {
  let stopped = false
  let pending = false
  let retry = false
  let lastInput = -Infinity

  async function record() {
    // Recheck after obtaining the browser-wide lock. No identity or event data
    // is attached to a member account. Activity timestamps stay in this browser.
    if (stopped || !visibleVisitor() || visitPreference() !== false) return
    const now = Date.now()
    const last = Number(localStorage.getItem(activityKey))
    const saved = localStorage.getItem(idKey)
    const id = saved && /^[0-9a-f]{32}$/.test(saved) ? saved : crypto.randomUUID().replaceAll('-', '')
    if (id !== saved) localStorage.setItem(idKey, id)
    if (id !== saved || !(last > 0 && now >= last && now - last < idleMs && visitDay(last) === visitDay(now))) {
      // Keep the same random ID if a response is lost. Only acknowledge success.
      retry = true
      const response = await fetch('/api/traffic/visit', {
        method: 'POST', credentials: 'omit', referrerPolicy: 'no-referrer', keepalive: true,
        headers: { 'X-Visit-Id': id },
      })
      // Tracking is disabled in this environment. Do not retry on every interaction.
      if (response.status === 404) {
        stop()
        if (id !== saved && localStorage.getItem(idKey) === id) localStorage.removeItem(idKey)
        return
      }
      if (response.status !== 204 || visitPreference() !== false) return
    }
    retry = false
    localStorage.setItem(activityKey, String(now))
  }

  function check() {
    if (stopped || pending || !visibleVisitor()) return
    pending = true
    const run = async () => {
      if (navigator.locks) await navigator.locks.request(idKey, record)
      else await record()
    }
    void run().catch(() => undefined).finally(() => { pending = false })
  }

  // Use the occurrence of input only. Do not read keys, targets, URLs or text.
  function onInput() {
    const now = Date.now()
    if (now - lastInput < (retry ? 30_000 : 1000) && now >= lastInput && visitDay(now) === visitDay(lastInput)) return
    lastInput = now
    check()
  }
  function reconnect() { if (retry) check() }

  const signals = ['pointerdown', 'keydown', 'scroll'] as const
  for (const name of signals) document.addEventListener(name, onInput, { capture: true, passive: true })
  document.addEventListener('visibilitychange', check)
  window.addEventListener('online', reconnect)
  window.addEventListener('pageshow', check)
  check()
  return stop

  function stop() {
    stopped = true
    for (const name of signals) document.removeEventListener(name, onInput, true)
    document.removeEventListener('visibilitychange', check)
    window.removeEventListener('online', reconnect)
    window.removeEventListener('pageshow', check)
  }
}
