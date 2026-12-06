import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const root = path.resolve(__dirname, '../..')

async function json<T>(relative: string): Promise<T> {
  return JSON.parse(await readFile(path.join(root, relative), 'utf8')) as T
}

describe('build configuration', () => {
  it('has the expected scripts and no runtime dependencies', async () => {
    const pkg = await json<{
      type: string
      scripts: Record<string, string>
      dependencies?: Record<string, string>
      devDependencies: Record<string, string>
    }>('package.json')
    expect(pkg.type).toBe('module')
    expect(pkg.dependencies).toBeUndefined()
    for (const script of ['typecheck', 'test', 'test:e2e', 'build', 'verify']) {
      expect(pkg.scripts[script]).toBeTruthy()
    }
    for (const dependency of ['esbuild', 'typescript', 'vitest', 'jsdom', 'fflate']) {
      expect(pkg.devDependencies[dependency]).toBeTruthy()
    }
  })

  it('compiles runtime sources without Node globals', async () => {
    const tsconfig = await json<{ compilerOptions: Record<string, unknown> }>('tsconfig.json')
    expect(tsconfig.compilerOptions.strict).toBe(true)
    expect(tsconfig.compilerOptions.types).toEqual([])
    expect(tsconfig.compilerOptions.lib).toContain('DOM')
  })

  it('declares the manifest fields Zotero requires for installation', async () => {
    const manifest = await json<Record<string, unknown>>('src/static/manifest.json')
    expect(manifest.manifest_version).toBe(2)
    expect(manifest.name).toBeTruthy()
    const applications = manifest.applications as {
      zotero: {
        id: string
        update_url: string
        strict_min_version: string
        strict_max_version: string
      }
    }
    // Zotero 10's Extension.sys.mjs rejects manifests missing any of these.
    expect(applications.zotero.id).toBe('zotero-selection-translate@example.com')
    expect(applications.zotero.update_url).toBe(
      'https://raw.githubusercontent.com/RedrockerLi/zotero-translate/main/update.json',
    )
    expect(applications.zotero.strict_min_version).toBe('10.0')
    expect(applications.zotero.strict_max_version).toBe('*')
    const icons = manifest.icons as Record<string, string>
    expect(icons['48']).toBe('icons/icon-48.png')
    expect(icons['96']).toBe('icons/icon-96.png')
  })

  it('ships an empty update manifest for the plugin ID', async () => {
    const update = await json<{
      addons: Record<string, { updates: unknown[] }>
    }>('update.json')
    expect(update.addons['zotero-selection-translate@example.com'].updates).toEqual([])
  })

  it('ships every required static asset', async () => {
    for (const relative of [
      'src/static/prefs.js',
      'src/static/icons/icon-48.png',
      'src/static/icons/icon-96.png',
      'src/static/content/preferences.xhtml',
      'src/static/content/preferences.css',
      'src/static/content/icon.svg',
      'src/static/content/mw-logo-light.png',
      'src/static/content/mw-logo-dark.png',
      'locale/zh-CN/zotero-selection-translate.ftl',
      'locale/en-US/zotero-selection-translate.ftl',
    ]) {
      const info = await stat(path.join(root, relative)).catch(() => null)
      expect(info?.isFile(), relative).toBe(true)
    }
  })

  it('bundles bootstrap, main, and preferences entries and zips the XPI', async () => {
    const source = await readFile(path.join(root, 'scripts/build.mjs'), 'utf8')
    expect(source).toContain('src/bootstrap/index.ts')
    expect(source).toContain('src/main/index.ts')
    expect(source).toContain('src/units/preferences/preferences.ts')
    expect(source).toContain('zipSync')
    expect(source).toContain('zotero-selection-translate-')
    expect(source).toContain('content/mw-logo-light.png')
    expect(source).toContain('content/mw-logo-dark.png')
  })
})
