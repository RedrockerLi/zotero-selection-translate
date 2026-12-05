import { readdir, readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { L10N_KEYS } from '../../src/foundation/l10n'
import { AI_PROTOCOLS, TARGET_LANGUAGES } from '../../src/foundation/constants'

const root = path.resolve(__dirname, '../..')
const srcRoot = path.join(root, 'src')

async function walk(directory: string): Promise<string[]> {
  const files: string[] = []
  for (const name of await readdir(directory)) {
    const full = path.join(directory, name)
    const info = await stat(full)
    if (info.isDirectory()) files.push(...await walk(full))
    else if (name.endsWith('.ts')) files.push(full)
  }
  return files
}

function importsOf(source: string): string[] {
  const specifiers = new Set<string>()
  const patterns = [
    /\bfrom\s+['"]([^'"]+)['"]/g,
    /\bimport\s+['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ]
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) {
      if (match[1]) specifiers.add(match[1])
    }
  }
  return [...specifiers]
}

function relativePath(file: string): string {
  return path.relative(srcRoot, file).split(path.sep).join('/')
}

function resolveRelative(file: string, specifier: string): string | null {
  if (!specifier.startsWith('.')) return null
  const normalized = path.posix.normalize(
    path.posix.join(path.posix.dirname(relativePath(file)), specifier),
  )
  return normalized
}

describe('architecture boundaries', () => {
  it('keeps localization keys and language/protocol lists unique', () => {
    expect(new Set(L10N_KEYS).size).toBe(L10N_KEYS.length)
    expect(new Set(TARGET_LANGUAGES).size).toBe(TARGET_LANGUAGES.length)
    expect(new Set(AI_PROTOCOLS).size).toBe(AI_PROTOCOLS.length)
    expect(TARGET_LANGUAGES).toHaveLength(9)
    expect(AI_PROTOCOLS).toHaveLength(4)
  })

  it('forbids runtime Node imports and cross-unit concrete imports', async () => {
    const files = await walk(srcRoot)
    expect(files.length).toBeGreaterThan(0)
    const violations: string[] = []
    for (const file of files) {
      const relative = relativePath(file)
      const source = await readFile(file, 'utf8')
      for (const specifier of importsOf(source)) {
        if (specifier.startsWith('node:')) {
          violations.push(`${relative}: runtime node import ${specifier}`)
          continue
        }
        const resolved = resolveRelative(file, specifier)
        if (!resolved) continue
        const unitMatch = /^units\/([^/]+)\//.exec(relative)
        if (unitMatch) {
          const own = unitMatch[1]
          const target = /^units\/([^/]+)\//.exec(resolved)
          if (target && target[1] !== own) {
            violations.push(`${relative}: unit ${own} imports unit ${target[1]}`)
          }
          if (/^(main|bootstrap)\//.test(resolved)) {
            violations.push(`${relative}: unit imports ${resolved}`)
          }
        }
        if (relative.startsWith('foundation/')) {
          if (/^(units|main|bootstrap)\//.test(resolved)) {
            violations.push(`${relative}: foundation imports ${resolved}`)
          }
        }
      }
    }
    expect(violations).toEqual([])
  })
})
