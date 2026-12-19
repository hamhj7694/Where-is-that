const idKey = 'dasichatda.visitor.v1'
const dayKey = 'dasichatda.visited.v1'
const dayMs = 86_400_000
const offset = 9 * 3_600_000

export function visitDay(at: number) {
  return new Date(at + offset).toISOString().slice(0, 10)
}

async function countToday() {
  const day = visitDay(Date.now())
  if (localStorage.getItem(dayKey) === day) return
  const saved = localStorage.getItem(idKey)
  const id = saved && /^[0-9a-f]{32}$/.test(saved) ? saved : crypto.randomUUID().replaceAll('-', '')
  const response = await fetch('/api/traffic/visit', {
    method: 'POST', credentials: 'omit', referrerPolicy: 'no-referrer', keepalive: true,
    headers: { 'X-Visit-Id': id },
  })
  if (response.status === 204) {
    localStorage.setItem(idKey, id)
    localStorage.setItem(dayKey, day)
  }
}

export function startVisitCounter() {
  let timer: number
  let pending = false
  const check = () => {
    window.clearTimeout(timer)
    if (document.visibilityState !== 'visible' || navigator.doNotTrack === '1' ||
      ('globalPrivacyControl' in navigator && navigator.globalPrivacyControl === true)) return
    // Serialize first visits from multiple tabs. A denied storage permission must never block search.
    if (!pending) {
      pending = true
      const track = async () => {
        if (navigator.locks) await navigator.locks.request(idKey, countToday)
        else await countToday()
      }
      void track().catch(() => undefined).finally(() => { pending = false })
    }
    timer = window.setTimeout(check, dayMs - ((Date.now() + offset) % dayMs) + 1000)
  }
  document.addEventListener('visibilitychange', check)
  window.addEventListener('online', check)
  window.addEventListener('pageshow', check)
  check()
  return () => {
    window.clearTimeout(timer)
    document.removeEventListener('visibilitychange', check)
    window.removeEventListener('online', check)
    window.removeEventListener('pageshow', check)
  }
}
