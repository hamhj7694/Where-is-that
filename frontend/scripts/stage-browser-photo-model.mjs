import { createHash } from 'node:crypto'
import { copyFile, mkdir, readFile, rename } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const input = process.argv[2]
if (!input) throw new Error('Usage: node scripts/stage-browser-photo-model.mjs PATH_TO_VALIDATED_DATA002_EXP')
const frontend = fileURLToPath(new URL('../', import.meta.url))
const output = resolve(frontend, 'public/local-models/data002-c-v1')
const manifest = JSON.parse(await readFile(resolve(frontend, 'src/features/search/browser-model-assets.json'), 'utf8'))

for (const [destination, entry] of Object.entries(manifest)) {
  const source = resolve(input, entry.source)
  const bytes = await readFile(source)
  if (bytes.length !== entry.bytes || createHash('sha256').update(bytes).digest('hex') !== entry.sha256) {
    throw new Error('Artifact differs from the validated DATA-002 EXP files: ' + entry.source)
  }
}
for (const [destination, entry] of Object.entries(manifest)) {
  const actual = resolve(output, destination)
  await mkdir(dirname(actual), { recursive: true })
  const temporary = actual + '.staging-' + process.pid
  await copyFile(resolve(input, entry.source), temporary)
  await rename(temporary, actual)
}
console.log('Verified ' + Object.keys(manifest).length + ' public model and runtime files.')
