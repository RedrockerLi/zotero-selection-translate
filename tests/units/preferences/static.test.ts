import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { JSDOM } from 'jsdom'
import { describe, expect, it } from 'vitest'
import { L10N_KEYS, isL10nKey } from '../../../src/foundation/l10n'
import { PANE_XHTML } from './helpers'

const UNIT_DIR = fileURLToPath(new URL('../../../src/units/preferences', import.meta.url))
const CONTENT_DIR = fileURLToPath(new URL('../../../src/static/content', import.meta.url))

function localNameElements(root: Element, localName: string): Element[] {
  return Array.from(root.getElementsByTagName('*'))
    .filter(element => element.localName === localName)
}

function loadDocument(): Document {
  return new JSDOM(PANE_XHTML, {
    contentType: 'application/xhtml+xml',
    url: 'chrome://zotero/content/preferences.xhtml',
  }).window.document
}

describe('preferences.xhtml structure', () => {
  const document = loadDocument()
  const root = document.documentElement

  it('has the polling root and exactly six real sections', () => {
    expect(root.localName).toBe('vbox')
    expect(root.getAttribute('id')).toBe('ztr-prefs-root')
    expect(root.getAttribute('class')).toContain('main-section')

    const sections = localNameElements(root, 'groupbox')
    expect(sections.map(section => section.getAttribute('id'))).toEqual([
      'ztr-section-ai',
      'ztr-section-dictionary',
      'ztr-section-language',
      'ztr-section-prompts',
      'ztr-section-cache',
      'ztr-section-about',
    ])
  })

  it('links the plugin FTL for the preferences document', () => {
    const links = localNameElements(root, 'link')
    const localization = links.find(link => link.getAttribute('rel') === 'localization')
    expect(localization).toBeTruthy()
    expect(localization?.getAttribute('href')).toBe('zotero-selection-translate.ftl')
  })

  it('uses only foundation localization keys', () => {
    const elements = Array.from(root.querySelectorAll('[data-l10n-id]'))
    expect(elements.length).toBeGreaterThan(20)
    for (const element of elements) {
      const key = element.getAttribute('data-l10n-id') ?? ''
      expect(isL10nKey(key), `unknown data-l10n-id: ${key}`).toBe(true)
      expect(L10N_KEYS).toContain(key)
    }
  })

  it('contains every AI connection control and its test button', () => {
    for (const id of [
      'prefs-protocol',
      'prefs-base-url',
      'prefs-model',
      'prefs-api-key',
      'prefs-api-key-save',
      'prefs-api-key-clear',
      'prefs-test-ai',
      'ztr-test-ai-status',
    ]) {
      expect(document.getElementById(id), id).toBeTruthy()
    }
    const apiKey = document.getElementById('prefs-api-key') as HTMLInputElement
    expect(apiKey.getAttribute('type')).toBe('password')

    const protocolItems = localNameElements(document.getElementById('prefs-protocol')!, 'menuitem')
    expect(protocolItems.map(item => item.getAttribute('value'))).toEqual([
      'openai-chat',
      'openai-responses',
      'anthropic-messages',
      'gemini',
    ])
  })

  it('contains the Merriam-Webster dictionary controls and its test button', () => {
    for (const id of [
      'prefs-mw-key',
      'prefs-mw-key-save',
      'prefs-mw-key-clear',
      'prefs-mw-get-key',
      'prefs-test-dictionary',
      'ztr-test-dictionary-status',
    ]) {
      expect(document.getElementById(id), id).toBeTruthy()
    }
    const mwKey = document.getElementById('prefs-mw-key') as HTMLInputElement
    expect(mwKey.getAttribute('type')).toBe('password')

    const heading = document.querySelector(
      '#ztr-section-dictionary [data-l10n-id="prefs-section-dictionary"]',
    )
    expect(heading).toBeTruthy()
    expect(document.getElementById('ztr-section-test')).toBeNull()
    expect(document.getElementById('prefs-test-connection')).toBeNull()
    expect(document.getElementById('ztr-test-status')).toBeNull()
  })

  it('contains the target language, prompt, and read-only schema controls', () => {
    expect(document.getElementById('prefs-target-language')).toBeTruthy()
    const languageItems = localNameElements(
      document.getElementById('prefs-target-language')!,
      'menuitem',
    )
    expect(languageItems.map(item => item.getAttribute('value'))).toEqual([
      'zh-Hans',
      'zh-Hant',
      'en',
      'ja',
      'ko',
      'fr',
      'de',
      'es',
      'ru',
    ])
    expect(languageItems.map(item => item.getAttribute('label'))).toEqual([
      '简体中文',
      '繁體中文',
      'English',
      '日本語',
      '한국어',
      'Français',
      'Deutsch',
      'Español',
      'Русский',
    ])

    expect(document.getElementById('prefs-dictionary-prompt')?.localName).toBe('textarea')
    expect(document.getElementById('prefs-plain-prompt')?.localName).toBe('textarea')
    expect(document.getElementById('prefs-restore-default-dictionary')).toBeTruthy()
    expect(document.getElementById('prefs-restore-default-plain')).toBeTruthy()
    expect(document.getElementById('prefs-response-schema')).toBeNull()
    expect(document.querySelector('[data-l10n-id="prefs-base-url-hint"]')).toBeNull()
    expect(document.querySelector('[data-l10n-id="prefs-api-key-hint"]')).toBeNull()
  })

  it('contains cache statistics and clear buttons', () => {
    for (const id of [
      'prefs-cache-lookups',
      'prefs-cache-audio',
      'prefs-cache-refresh',
      'prefs-cache-clear-lookups',
      'prefs-cache-clear-audio',
    ]) {
      expect(document.getElementById(id), id).toBeTruthy()
    }
  })

  it('contains about/privacy/MW attribution and non-commercial information', () => {
    expect(document.getElementById('ztr-about-version')).toBeTruthy()
    const attribution = document.getElementById('ztr-mw-attribution-link')
    expect(attribution).toBeTruthy()
    expect(attribution?.getAttribute('href')).toBe('https://www.merriam-webster.com/')
    expect(attribution?.getAttribute('data-l10n-id')).toBe('card-attribution')

    const logoLink = document.getElementById('ztr-mw-logo-link')
    expect(logoLink?.getAttribute('href')).toBe('https://www.merriam-webster.com/')
    const logo = document.getElementById('ztr-mw-logo')
    expect(logo?.getAttribute('role')).toBe('img')
    expect(logo?.getAttribute('aria-label')).toBe('Merriam-Webster')

    const l10nIds = new Set(
      Array.from(root.querySelectorAll('[data-l10n-id]'))
        .map(element => element.getAttribute('data-l10n-id')),
    )
    for (const key of [
      'prefs-version',
      'prefs-license',
      'about-license-text',
      'prefs-privacy',
      'about-privacy-text',
      'about-attribution-text',
    ]) {
      expect(l10nIds.has(key), key).toBe(true)
    }
  })
})

describe('preferences unit source hygiene', () => {
  const sources = readdirSync(UNIT_DIR)
    .filter(name => name.endsWith('.ts'))
    .map(name => ({
      name,
      source: readFileSync(path.join(UNIT_DIR, name), 'utf8'),
    }))

  it('never uses innerHTML or logs user data', () => {
    for (const { name, source } of sources) {
      expect(source, name).not.toContain('innerHTML')
      expect(source, name).not.toMatch(/\bconsole\./)
      expect(source, name).not.toMatch(/\bZotero\.(?:debug|warn|logError)\b/)
    }
  })

  it('imports only foundation modules and its own files', () => {
    for (const { name, source } of sources) {
      const specifiers = [...source.matchAll(/\bfrom\s+['"]([^'"]+)['"]/g)]
        .map(match => match[1] ?? '')
      for (const specifier of specifiers) {
        expect(specifier, `${name}: ${specifier}`).not.toMatch(/^node:/)
        if (specifier.startsWith('.')) {
          const allowed = specifier === './validation'
            || /^\.\.\/\.\.\/foundation\/[^/]+$/.test(specifier)
          expect(allowed, `${name}: ${specifier}`).toBe(true)
        }
      }
    }
  })

  it('loads only packaged logo images from CSS', () => {
    const css = readFileSync(path.join(CONTENT_DIR, 'preferences.css'), 'utf8')
    expect(css).not.toMatch(/@import/i)
    const urls = [...css.matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi)]
      .map(match => match[2])
    expect(urls.sort()).toEqual(['mw-logo-dark.png', 'mw-logo-light.png'])
  })
})
