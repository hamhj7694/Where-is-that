// On a protected preview, Vercel authenticates even requests for public data.
// The app's own session cookies are scoped to /api/auth and /api/me there.
export const publicRequestCredentials: RequestCredentials =
  import.meta.env.VITE_PROTECTED_VERCEL_PREVIEW === '1' ? 'same-origin' : 'omit'
