import { describe, expect, it } from 'vitest'
import { L10N_KEYS } from '../../../src/foundation/l10n'
import {
  FALLBACK_STRINGS,
  LANGUAGE_NAMES,
  SUPPORTED_LOCALES,
} from '../../../src/units/i18n'
import {
  MENUITEM_LABEL_KEYS,
  PARAMETERIZED_KEYS,
  parseFtl,
  readFtl,
  SAMPLE_PARAMS,
} from './ftl-fixture'

describe('locale FTL files and built-in fallbacks', () => {
  for (const locale of SUPPORTED_LOCALES) {
    it(`parses ${locale} FTL and covers every localization key`, () => {
      const { messages, errors } = parseFtl(readFtl(locale), locale)
      expect(errors).toEqual([])
      expect(messages.size).toBe(L10N_KEYS.length)
      expect([...messages.keys()].sort()).toEqual([...L10N_KEYS].sort())
      for (const key of L10N_KEYS) {
        expect(messages.get(key), `${locale} has no value for ${key}`).toBeTruthy()
        expect(messages.get(key)?.trim(), `${locale} has an empty value for ${key}`).not.toBe('')
      }
    })

    it(`keeps the ${locale} fallback table identical to the FTL file`, () => {
      const { messages } = parseFtl(readFtl(locale), locale)
      expect(Object.keys(FALLBACK_STRINGS[locale]).sort()).toEqual([...L10N_KEYS].sort())
      for (const key of L10N_KEYS) {
        expect(messages.get(key), `${locale} FTL is missing ${key}`).toBe(FALLBACK_STRINGS[locale][key])
      }
    })
  }

  it('provides native names for all nine target languages in both locales', () => {
    const expected = {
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
    expect(LANGUAGE_NAMES).toEqual(expected)
    for (const locale of SUPPORTED_LOCALES) {
      for (const key of [
        'language-zh-Hans',
        'language-zh-Hant',
        'language-en',
        'language-ja',
        'language-ko',
        'language-fr',
        'language-de',
        'language-es',
        'language-ru',
      ] as const) {
        expect(FALLBACK_STRINGS[locale][key]).toBe(expected[key.slice('language-'.length) as keyof typeof expected])
      }
    }
  })

  it('uses placeholders only in parameterized messages and samples cover every variable', () => {
    const withPlaceholders = new Set<string>()
    for (const locale of SUPPORTED_LOCALES) {
      const { messages } = parseFtl(readFtl(locale), locale)
      for (const [key, value] of messages) {
        const names = [...value.matchAll(/\{\s*\$([A-Za-z][A-Za-z0-9_-]*)\s*\}/g)]
          .map(match => match[1])
        if (!names.length) continue
        withPlaceholders.add(key)
        for (const name of names) {
          expect(SAMPLE_PARAMS, `${locale}/${key} uses unsampled $${name}`).toHaveProperty(name)
        }
      }
    }
    expect([...withPlaceholders].sort()).toEqual([...PARAMETERIZED_KEYS].sort())
  })

  it('uses the protocol display names from the specification', () => {
    const expected = {
      'protocol-openai-chat': 'OpenAI Chat Completions',
      'protocol-openai-responses': 'OpenAI Responses',
      'protocol-anthropic-messages': 'Anthropic Messages',
      'protocol-gemini': 'Gemini',
    }
    for (const locale of SUPPORTED_LOCALES) {
      for (const [key, value] of Object.entries(expected)) {
        expect(FALLBACK_STRINGS[locale][key as keyof typeof expected]).toBe(value)
      }
    }
  })

  it('localizes menuitem labels through Fluent message attributes', () => {
    // XUL menulists render the selected menuitem's `label` attribute. A
    // value-only message makes Fluent remove that attribute and write
    // textContent instead, which leaves the dropdown blank.
    for (const locale of SUPPORTED_LOCALES) {
      const { attributes, errors } = parseFtl(readFtl(locale), locale)
      expect(errors).toEqual([])
      for (const key of MENUITEM_LABEL_KEYS) {
        expect(attributes.get(key)?.get('label'), `${locale}/${key}`).toBeTruthy()
        expect(attributes.get(key)?.get('label')).toBe(FALLBACK_STRINGS[locale][key])
      }
    }
  })
})
