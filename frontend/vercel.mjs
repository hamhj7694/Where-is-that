// The browser uses the same /api origin for search and HttpOnly session cookies.
const originSetting = process.env.DASICHATDA_API_ORIGIN
const apiOrigin = originSetting ? new URL(originSetting) : null
if (apiOrigin && (apiOrigin.protocol !== 'https:' || apiOrigin.username || apiOrigin.password ||
    apiOrigin.pathname !== '/' || apiOrigin.search || apiOrigin.hash ||
    ['localhost', '127.0.0.1', '[::1]'].includes(apiOrigin.hostname))) {
  throw new Error('DASICHATDA_API_ORIGIN must be a public HTTPS origin without a path or credentials.')
}
if (!apiOrigin && process.env.VERCEL_ENV === 'production') {
  throw new Error('Set DASICHATDA_API_ORIGIN before deploying to production.')
}

export const config = {
  framework: 'vite',
  buildCommand: 'npm run build:release',
  outputDirectory: 'dist-release',
  routes: [
    apiOrigin
      ? { src: '/api(/.*)?$', dest: apiOrigin.origin + '/api$1' }
      : { src: '/api(/.*)?$', status: 503 },
    { handle: 'filesystem' },
    { src: '/(assets|local-models|fonts|images|brand)(/.*)?$', status: 404 },
    { src: '/.*', methods: ['GET', 'HEAD'], dest: '/index.html' },
  ],
}
