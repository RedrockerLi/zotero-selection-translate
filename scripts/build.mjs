import { build } from 'esbuild'
import { zipSync } from 'fflate'
import { existsSync } from 'node:fs'
import { cp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const dist = path.join(root, 'dist')
const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'))
const skipXpi = process.argv.includes('--no-xpi')

const fail = (message) => {
  console.error(`build: ${message}`)
  process.exit(1)
}

const entries = [
  {
    entry: 'src/bootstrap/index.ts',
    outfile: 'dist/bootstrap.js',
    globalName: 'ZTRBootstrap',
  },
  {
    entry: 'src/main/index.ts',
    outfile: 'dist/main.js',
    globalName: 'ZTRMain',
  },
  {
    entry: 'src/units/preferences/preferences.ts',
    outfile: 'dist/content/preferences.js',
    globalName: 'ZTRPreferences',
  },
]

await rm(dist, { recursive: true, force: true })
await mkdir(path.join(dist, 'content'), { recursive: true })
await mkdir(path.join(dist, 'icons'), { recursive: true })
await mkdir(path.join(dist, 'locale'), { recursive: true })

await cp(path.join(root, 'src/static/icons'), path.join(dist, 'icons'), { recursive: true })
await cp(path.join(root, 'src/static/content'), path.join(dist, 'content'), { recursive: true })
await cp(path.join(root, 'locale'), path.join(dist, 'locale'), { recursive: true })
await cp(path.join(root, 'src/static/prefs.js'), path.join(dist, 'prefs.js'))

const manifest = JSON.parse(await readFile(path.join(root, 'src/static/manifest.json'), 'utf8'))
manifest.version = pkg.version
await writeFile(path.join(dist, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)

for (const entry of entries) {
  const absolute = path.join(root, entry.entry)
  if (!existsSync(absolute)) fail(`missing entry ${entry.entry}`)
  await build({
    entryPoints: [absolute],
    outfile: path.join(root, entry.outfile),
    bundle: true,
    format: 'iife',
    globalName: entry.globalName,
    platform: 'browser',
    target: 'es2022',
    sourcemap: false,
    minify: false,
    logLevel: 'warning',
    legalComments: 'none',
  })
}

const required = [
  'manifest.json',
  'bootstrap.js',
  'prefs.js',
  'main.js',
  'content/preferences.xhtml',
  'content/preferences.js',
  'content/preferences.css',
  'content/icon.svg',
  'content/mw-logo-light.png',
  'content/mw-logo-dark.png',
  'icons/icon-48.png',
  'icons/icon-96.png',
  'locale/zh-CN/zotero-selection-translate.ftl',
  'locale/en-US/zotero-selection-translate.ftl',
]
for (const relative of required) {
  const info = await stat(path.join(dist, relative)).catch(() => null)
  if (!info || !info.isFile()) fail(`missing output ${relative}`)
}

if (manifest.manifest_version !== 2) fail('manifest_version must be 2')
const app = manifest.applications?.zotero
if (!app?.id || !app.strict_min_version || app.strict_max_version !== '*') {
  fail('manifest applications.zotero fields are invalid')
}
if (typeof app.update_url !== 'string' || !app.update_url.startsWith('https://')) {
  fail('manifest applications.zotero.update_url must be an https URL')
}
if (!manifest.icons?.['48'] || !manifest.icons?.['96']) fail('manifest icons are required')

async function collect(directory, prefix = '') {
  const result = new Map()
  for (const name of await readdir(directory)) {
    const full = path.join(directory, name)
    const relative = prefix ? `${prefix}/${name}` : name
    const info = await stat(full)
    if (info.isDirectory()) {
      for (const [key, value] of await collect(full, relative)) result.set(key, value)
    }
    else if (!relative.endsWith('.xpi')) {
      result.set(relative, new Uint8Array(await readFile(full)))
    }
  }
  return result
}

const files = await collect(dist)
if (!skipXpi) {
  const xpi = `zotero-selection-translate-${pkg.version}.xpi`
  const zipped = zipSync(Object.fromEntries(files), { level: 9 })
  await writeFile(path.join(dist, xpi), zipped)
  console.log(`build: wrote dist/${xpi}`)
}

console.log(`build: ${files.size} files in dist (version ${pkg.version})`)
