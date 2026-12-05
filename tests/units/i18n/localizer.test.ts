import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LocalizationLike } from '../../../src/foundation/ports'
import type { TargetLanguage } from '../../../src/foundation/types'
import {
  createLocalizer,
  LANGUAGE_NAMES,
  SUPPORTED_LOCALES,
} from '../../../src/units/i18n'

afterEach(() => {
  vi.unstubAllGlobals()
})

const nullFactory = { create: () => null }

function fallbackLocalizer(locale: 'zh-CN' | 'en-US') {
  return createLocalizer({ localization: nullFactory, locale })
}

describe('createLocalizer fallbacks and interpolation', () => {
  it('uses the built-in Chinese and English tables when no FTL instance is available', () => {
    const zh = fallbackLocalizer('zh-CN')
    const en = fallbackLocalizer('en-US')
    expect(zh.locale).toBe('zh-CN')
    expect(en.locale).toBe('en-US')
    expect(zh.t('translate-button')).toBe('翻译')
    expect(en.t('translate-button')).toBe('Translate')
    expect(zh.t('same-language-message')).toBe('所选文本已是目标语言，无需翻译')
    expect(en.t('same-language-message')).toContain('already in the target language')
  })

  it('interpolates Fluent-style parameters in both languages', () => {
    const zh = fallbackLocalizer('zh-CN')
    const en = fallbackLocalizer('en-US')
    expect(zh.t('card-original-word', { word: 'went' })).toBe('原词：went')
    expect(en.t('card-original-word', { word: 'went' })).toBe('Original: went')
    expect(zh.t('prefs-key-tail', { tail: 'abcd' })).toBe('尾号 abcd')
    expect(en.t('prefs-key-tail', { tail: 'abcd' })).toBe('ending in abcd')
    expect(zh.t('prefs-api-key-status-saved', { tail: '尾号 abcd' })).toBe('已保存（尾号 abcd）')
    expect(zh.t('prefs-test-success', { elapsedMs: 1200 })).toContain('1200')
    expect(zh.t('cache-lookups-value', { entries: 2, bytes: 1024 })).toContain('2')
    expect(zh.t('cache-lookups-value', { entries: 2, bytes: 1024 })).toContain('1024')
    expect(zh.t('about-version', { version: '0.1.0' })).toContain('0.1.0')
    expect(zh.t('prefs-error-prompt-missing-variable', { variables: '{{word}}' })).toContain('{{word}}')
  })

  it('accepts the documented parameter aliases used by other units', () => {
    const zh = fallbackLocalizer('zh-CN')
    expect(zh.t('card-original-word', { originalWord: 'went' })).toBe('原词：went')
    expect(zh.t('prefs-test-success', { elapsed: 99 })).toContain('99')
    expect(zh.t('prefs-test-failure', { error: 'timeout' })).toContain('timeout')
    expect(zh.t('cache-audio-value', { count: 4, size: '2 KiB' })).toContain('4')
    expect(zh.t('cache-audio-value', { count: 4, size: '2 KiB' })).toContain('2 KiB')
  })

  it('replaces missing parameters with an empty string, including when params are omitted', () => {
    expect(fallbackLocalizer('en-US').t('card-original-word', {})).toBe('Original: ')
    expect(fallbackLocalizer('en-US').t('card-original-word')).toBe('Original: ')
    expect(fallbackLocalizer('zh-CN').t('card-original-word')).toBe('原词：')
  })

  it('returns the key itself for unknown keys without consulting FTL', () => {
    const factory = {
      create: () => ({
        formatValueSync: () => 'should-not-be-used',
      }),
    }
    const localizer = createLocalizer({ localization: factory, locale: 'en-US' })
    const tUnknown = localizer.t as (key: string, params?: Record<string, string | number>) => string
    expect(tUnknown('legacy-removed-key')).toBe('legacy-removed-key')
  })
})

describe('createLocalizer FTL precedence and failure handling', () => {
  it('prefers formatValueSync and forwards the key and parameters', () => {
    const calls: Array<{ id: string; args?: Record<string, unknown> }> = []
    const factory = {
      create: () => ({
        formatValueSync(id: string, args?: Record<string, unknown>): string {
          calls.push({ id, args })
          return `FTL:${id}`
        },
      }),
    }
    const localizer = createLocalizer({ localization: factory, locale: 'zh-CN' })
    expect(localizer.t('translate-button')).toBe('FTL:translate-button')
    expect(localizer.t('card-original-word', { word: 'went' })).toBe('FTL:card-original-word')
    expect(calls).toEqual([
      { id: 'translate-button', args: undefined },
      { id: 'card-original-word', args: { word: 'went' } },
    ])
  })

  it('falls back when formatValueSync throws', () => {
    const factory = {
      create: () => ({
        formatValueSync(): string {
          throw new Error('FTL unavailable')
        },
      }),
    }
    expect(createLocalizer({ localization: factory, locale: 'zh-CN' }).t('translate-button')).toBe('翻译')
    expect(createLocalizer({ localization: factory, locale: 'en-US' }).t('translate-button')).toBe('Translate')
  })

  it('falls back for empty, blank, or echoed message values', () => {
    for (const value of ['', '   ', 'translate-button']) {
      const factory = {
        create: () => ({
          formatValueSync(): string {
            return value
          },
        }),
      }
      expect(createLocalizer({ localization: factory, locale: 'en-US' }).t('translate-button')).toBe('Translate')
    }
  })

  it('rejects FTL values that still contain unresolved placeholders', () => {
    const factory = {
      create: () => ({
        formatValueSync: () => 'Original: { $word }',
      }),
    }
    const localizer = createLocalizer({ localization: factory, locale: 'en-US' })
    expect(localizer.t('card-original-word', { word: 'went' })).toBe('Original: went')
    expect(localizer.t('card-original-word')).toBe('Original: ')
  })

  it('falls back when the FTL instance is malformed or the factory throws', () => {
    const malformed = {
      create: () => ({} as LocalizationLike),
    }
    expect(createLocalizer({ localization: malformed, locale: 'en-US' }).t('translate-button')).toBe('Translate')
    const throwing = {
      create: (): LocalizationLike => {
        throw new Error('cannot create')
      },
    }
    expect(createLocalizer({ localization: throwing, locale: 'zh-CN' }).t('translate-button')).toBe('翻译')
  })
})

describe('locale resolution', () => {
  it('supports zh-CN and en-US and normalizes other tags to a bundled locale', () => {
    expect(createLocalizer({ localization: nullFactory, locale: 'zh-CN' }).locale).toBe('zh-CN')
    expect(createLocalizer({ localization: nullFactory, locale: 'zh_CN' }).locale).toBe('zh-CN')
    expect(createLocalizer({ localization: nullFactory, locale: 'zh-Hans' }).locale).toBe('zh-CN')
    expect(createLocalizer({ localization: nullFactory, locale: 'zh-TW' }).locale).toBe('zh-CN')
    expect(createLocalizer({ localization: nullFactory, locale: 'en-US' }).locale).toBe('en-US')
    expect(createLocalizer({ localization: nullFactory, locale: 'en-GB' }).locale).toBe('en-US')
    expect(createLocalizer({ localization: nullFactory, locale: 'de-DE' }).locale).toBe('en-US')
    expect(createLocalizer({ localization: nullFactory, locale: 'fr-FR' }).t('translate-button')).toBe('Translate')
  })

  it('switches all fallback messages with the locale', () => {
    for (const locale of SUPPORTED_LOCALES) {
      const localizer = createLocalizer({ localization: nullFactory, locale })
      for (const key of ['translate-button', 'card-close', 'error-unknown'] as const) {
        const value = localizer.t(key)
        expect(value).toBeTruthy()
        expect(value).not.toBe(key)
      }
    }
    expect(fallbackLocalizer('zh-CN').t('card-close')).toBe('关闭')
    expect(fallbackLocalizer('en-US').t('card-close')).toBe('Close')
  })

  it('reads the Zotero locale through a safe guard', () => {
    vi.stubGlobal('Zotero', { locale: 'zh-CN' })
    expect(createLocalizer({ localization: nullFactory }).locale).toBe('zh-CN')

    vi.stubGlobal('Zotero', { locale: 'en-US' })
    expect(createLocalizer({ localization: nullFactory }).locale).toBe('en-US')

    const hostile = {}
    Object.defineProperty(hostile, 'locale', {
      get() {
        throw new Error('locale unavailable')
      },
    })
    vi.stubGlobal('Zotero', hostile)
    expect(() => createLocalizer({ localization: nullFactory })).not.toThrow()
    expect(createLocalizer({ localization: nullFactory }).locale).toBe('en-US')
  })

  it('lets an explicit deps.locale win over the Zotero locale', () => {
    vi.stubGlobal('Zotero', { locale: 'en-US' })
    expect(createLocalizer({ localization: nullFactory, locale: 'zh-CN' }).locale).toBe('zh-CN')
    vi.stubGlobal('Zotero', { locale: 'zh-CN' })
    expect(createLocalizer({ localization: nullFactory, locale: 'en-US' }).locale).toBe('en-US')
  })
})

describe('default chrome Localization', () => {
  it('constructs Localization with the plugin FTL and uses it', () => {
    const calls: Array<{ files: unknown; sync: unknown }> = []
    class FakeLocalization {
      constructor(files: unknown, sync: unknown) {
        calls.push({ files, sync })
      }

      formatValueSync(id: string): string {
        return `chrome:${id}`
      }
    }
    vi.stubGlobal('Zotero', { locale: 'en-US' })
    vi.stubGlobal('Localization', FakeLocalization)
    const localizer = createLocalizer()
    expect(localizer.locale).toBe('en-US')
    expect(localizer.t('translate-button')).toBe('chrome:translate-button')
    expect(calls).toEqual([{ files: ['zotero-selection-translate.ftl'], sync: true }])
  })

  it('falls back when the Localization constructor throws or is absent', () => {
    vi.stubGlobal('Zotero', { locale: 'zh-CN' })
    vi.stubGlobal('Localization', class {
      constructor() {
        throw new Error('not in chrome')
      }
    })
    expect(createLocalizer().t('translate-button')).toBe('翻译')

    vi.stubGlobal('Zotero', { locale: 'en-US' })
    vi.stubGlobal('Localization', undefined)
    expect(createLocalizer().t('translate-button')).toBe('Translate')
  })

  it('does not mix an explicit locale with the Zotero-localized FTL', () => {
    vi.stubGlobal('Zotero', { locale: 'en-US' })
    vi.stubGlobal('Localization', class {
      formatValueSync(): string {
        return 'Zotero FTL text'
      }
    })
    const localizer = createLocalizer({ locale: 'zh-CN' })
    expect(localizer.locale).toBe('zh-CN')
    expect(localizer.t('translate-button')).toBe('翻译')
  })
})

describe('languageName', () => {
  it('returns native names for all target languages', () => {
    const expected: Record<TargetLanguage, string> = {
      'zh-Hans': '简体中文',
      'zh-Hant': '繁體中文',
      en: 'English',
      ja: '日本語',
      ko: '한국어',
      fr: 'Français',
      de: 'Deutsch',
      es: 'Español',
      ru: 'Русский',
    }
    for (const locale of SUPPORTED_LOCALES) {
      const localizer = createLocalizer({ localization: nullFactory, locale })
      for (const [code, name] of Object.entries(expected)) {
        expect(localizer.languageName(code as TargetLanguage)).toBe(name)
      }
    }
    expect(Object.keys(LANGUAGE_NAMES)).toHaveLength(9)
  })

  it('falls back to the code for an unknown runtime value', () => {
    const localizer = fallbackLocalizer('en-US')
    const languageName = localizer.languageName as (code: string) => string
    expect(languageName('xx')).toBe('xx')
    expect(languageName('constructor')).toBe('constructor')
    expect(languageName('__proto__')).toBe('__proto__')
    expect(languageName('toString')).toBe('toString')
  })
})
