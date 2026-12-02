const requirements = [
  ['/api/auth/me', 'get'],
  ['/api/auth/logout', 'post'],
  ['/api/me/valuables', 'get'],
]

export async function checkAuthApi(base) {
  const options = { signal: AbortSignal.timeout(1200), redirect: 'error' }
  let health
  try {
    health = await fetch(base + '/api/health', options)
  } catch (error) {
    return error.cause?.code === 'ECONNREFUSED' ? 'offline' : 'unavailable'
  }
  if (health.status >= 500) return 'unavailable'
  const identity = await health.json().catch(() => null)
  if (!health.ok || identity?.service !== 'geugeo-eodi-auth') return 'unexpected'
  if (identity.version !== 1) return 'incompatible'

  try {
    const response = await fetch(base + '/openapi.json', options)
    if (!response.ok) return 'unavailable'
    const { paths } = await response.json()
    if (!paths || typeof paths !== 'object' || Array.isArray(paths)) return 'unavailable'
    return requirements.every(([path, method]) => paths[path]?.[method]) ? 'compatible' : 'incompatible'
  } catch {
    return 'unavailable'
  }
}
