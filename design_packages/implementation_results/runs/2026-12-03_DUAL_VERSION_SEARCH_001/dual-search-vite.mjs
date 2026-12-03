import { pathToFileURL } from 'node:url'
import { join } from 'node:path'

const [root, webPort, apiPort] = process.argv.slice(2)
const { createServer } = await import(pathToFileURL(join(root, 'node_modules/vite/dist/node/index.js')).href)
const server = await createServer({
  root,
  configFile: join(root, 'vite.config.ts'),
  server: {
    host: '127.0.0.1', port: Number(webPort), strictPort: true,
    proxy: { '/api': { target: 'http://127.0.0.1:' + apiPort, changeOrigin: true } },
  },
})
await server.listen()
server.printUrls()
