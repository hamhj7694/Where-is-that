import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { checkAuthApi } from './auth-api-check.mjs'

const port = '5178'
const apiPort = '8000'
const apiBase = 'http://127.0.0.1:' + apiPort
const devicePort = '5181'
const backendDir = fileURLToPath(new URL('../../backend', import.meta.url))
const venvPython = process.platform === 'win32'
  ? fileURLToPath(new URL('../../backend/.venv/Scripts/python.exe', import.meta.url))
  : fileURLToPath(new URL('../../backend/.venv/bin/python', import.meta.url))
const apiCommand = existsSync(venvPython) ? venvPython : 'python'

async function galleryRunning() {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/v1/status`, { headers: { Origin: 'http://127.0.0.1:5179' }, signal: AbortSignal.timeout(800) })
    const status = await response.json()
    return status.service === 'geugeo-eodi-local-gallery' && status.version === 1
  } catch { return false }
}

async function deviceRunning() {
  try {
    const response = await fetch('http://127.0.0.1:' + devicePort + '/v1/status', {
      headers: { Origin: 'http://127.0.0.1:5179', 'X-Dasichatda-Device': 'dasichatda-device-gallery-v1' },
      signal: AbortSignal.timeout(800),
    })
    return response.ok && (await response.json()).service === 'dasichatda-device-gallery-v1'
  } catch { return false }
}

let bridge
let api
let device

async function ensureAuthApi() {
  const status = await checkAuthApi(apiBase)
  if (status === 'compatible') return
  if (status === 'incompatible') {
    throw new Error('8000번에 호환되지 않는 백엔드가 실행 중입니다. 해당 서버를 종료한 뒤 이 프로젝트에서 npm.cmd run dev를 다시 실행해 주세요.')
  }
  if (status !== 'offline') {
    throw new Error('8000번의 백엔드 응답을 확인하지 못했습니다. 포트를 사용하는 서비스와 /api/health, /openapi.json 응답을 확인해 주세요.')
  }
  api = spawn(apiCommand, ['-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', apiPort], { cwd: backendDir, stdio: 'inherit', windowsHide: true })
  let startError
  api.once('error', error => { startError = error })
  const deadline = Date.now() + 15000
  while (!startError && api.exitCode === null && Date.now() < deadline) {
    if (await checkAuthApi(apiBase) === 'compatible' && api.exitCode === null && !startError) return
    await wait(250)
  }
  throw new Error('계정 백엔드가 시작되지 않았거나 필수 API를 제공하지 않습니다. 위의 백엔드 실행 로그를 확인해 주세요.')
}

let server
async function close() { await server?.close(); bridge?.kill(); api?.kill(); device?.kill(); process.exit(0) }
process.once('SIGINT', close); process.once('SIGTERM', close)
try {
  await ensureAuthApi()
  if (process.platform === 'win32' && !(await galleryRunning())) {
    bridge = spawn(process.execPath, [fileURLToPath(new URL('../local-gallery/bridge.mjs', import.meta.url))], { stdio: 'inherit', windowsHide: true, env: { ...process.env, LOCAL_GALLERY_PORT: port } })
  }
  if (!(await deviceRunning())) {
    device = spawn(apiCommand, ['-m', 'app.gallery_device'], { cwd: backendDir, stdio: 'inherit', windowsHide: true })
  }
  server = await createServer({ server: { host: '127.0.0.1' } })
  await server.listen()
  server.printUrls()
} catch (error) {
  await server?.close()
  bridge?.kill()
  api?.kill()
  device?.kill()
  console.error(error.message)
  process.exitCode = 1
}
