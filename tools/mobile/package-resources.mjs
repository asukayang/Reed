// Packs the reader engine pages into the iOS module's resource bundle.
//   node tools/mobile/package-resources.mjs           rebuild the bundle and its manifest
//   node tools/mobile/package-resources.mjs --check   fail when the bundle differs from public/
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const moduleDir = join(root, 'modules', 'pure-reader-native')
const outputDir = join(moduleDir, 'resources')
const bundleDir = join(outputDir, 'PureReaderNativeResources.bundle')
const manifestPath = join(outputDir, 'manifest.json')
const checkOnly = process.argv.includes('--check')

/** Desktop path segment -> folder name inside the bundle. */
const sources = [['public/reader', 'reader'], ['public/pdf', 'pdf']]
/** Tests, type declarations, notes and editor backups are not needed by the running pages. */
const excluded = name => /\.(test|spec)\.mjs$/.test(name) || /\.d\.[cm]?ts$/.test(name)
  || /\.(bak|orig|rej|tmp|swp)$/.test(name) || name.endsWith('~') || name === 'IMPLEMENTATION.md' || name === '.DS_Store'

function list(dir, base = dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(dir, entry.name)
    if (excluded(entry.name)) continue
    if (entry.isDirectory()) list(path, base, out)
    else if (entry.isFile()) out.push(relative(base, path).split(sep).join('/'))
  }
  return out
}

const files = []
const content = new Map()
for (const [source, mount] of sources) {
  const dir = join(root, source)
  for (const name of list(dir)) {
    const bytes = readFileSync(join(dir, name))
    const path = `${mount}/${name}`
    content.set(path, bytes)
    files.push({ path, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') })
  }
}
const manifest = { bundle: 'PureReaderNativeResources.bundle', files }

if (checkOnly) {
  if (!existsSync(manifestPath)) fail('resources/manifest.json is missing; run the script without --check')
  const packed = JSON.parse(readFileSync(manifestPath, 'utf8'))
  const stale = []
  for (const file of manifest.files) {
    if (!existsSync(join(bundleDir, file.path))) stale.push(`missing ${file.path}`)
  }
  const packedList = new Map(packed.files.map(file => [file.path, file.sha256]))
  for (const file of manifest.files) {
    if (packedList.get(file.path) !== file.sha256) stale.push(`changed ${file.path}`)
  }
  for (const file of packed.files) {
    if (!manifest.files.some(current => current.path === file.path)) stale.push(`removed ${file.path}`)
  }
  if (stale.length) fail(`bundle out of date:\n  ${stale.join('\n  ')}`)
  console.log(`resources ok: ${manifest.files.length} files, ${sum(manifest.files)} bytes match public/`)
  process.exit(0)
}

// The output is a fixed, checked path: only this generated bundle is ever removed.
if (!outputDir.startsWith(moduleDir + sep) || !bundleDir.startsWith(outputDir + sep)) {
  throw new Error(`Unexpected output path: ${bundleDir}`)
}
rmSync(bundleDir, { recursive: true, force: true })
for (const [path, bytes] of content) {
  const target = join(bundleDir, path)
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, bytes)
}
writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8')
console.log(`packed ${files.length} files, ${sum(files)} bytes into ${relative(root, bundleDir).split(sep).join('/')}`)

function sum(files) {
  return files.reduce((total, file) => total + file.size, 0)
}

function fail(message) {
  console.error(message)
  process.exit(1)
}
