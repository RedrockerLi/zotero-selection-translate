import { describe, expect, it } from 'vitest'
import { L10N_KEYS } from '../../../src/foundation/l10n'
import type { LocalizationFactory } from '../../../src/foundation/ports'
import {
  createLocalizer,
  FALLBACK_STRINGS,
  SUPPORTED_LOCALES,
} from '../../../src/units/i18n'
import {
  formatFtlValue,
  parseFtl,
  readFtl,
  SAMPLE_PARAMS,
} from './ftl-fixture'

const UNRESOLVED_PLACEHOLDER = /\{\s*\$[A-Za-z]/

function expectUsable(value: string, context: string): void {
  expect(value.trim(), `${context} must not be empty`).not.toBe('')
  expect(value, `${context} must not echo its key`).not.toBe(context.split('/').pop())
  expect(value, `${context} has an unresolved placeholder`).not.toMatch(UNRESOLVED_PLACEHOLDER)
}

describe('i18n unit end-to-end', () => {
  for (const locale of SUPPORTED_LOCALES) {
    it(`formats all ${locale} keys through a fake Localization backed by the FTL file`, () => {
      const { messages, errors } = parseFtl(readFtl(locale), locale)
      expect(errors).toEqual([])

      const requested: string[] = []
      const formatErrors: string[] = []
      const factory: LocalizationFactory = {
        create: () => ({
          formatValueSync(id: string, args?: Record<string, unknown>): string {
            requested.push(id)
            const template = messages.get(id)
            if (template === undefined) {
              formatErrors.push(`missing message: ${id}`)
              throw new Error(`missing message: ${id}`)
            }
            try {
              return formatFtlValue(template, args ?? {})
            }
            catch (error) {
              formatErrors.push(`${id}: ${String(error)}`)
              throw error
            }
          },
        }),
      }

      const localizer = createLocalizer({ localization: factory, locale })
      const thrown: string[] = []
      for (const key of L10N_KEYS) {
        const expected = formatFtlValue(FALLBACK_STRINGS[locale][key], SAMPLE_PARAMS)
        let value = ''
        try {
          value = localizer.t(key, SAMPLE_PARAMS)
        }
        catch (error) {
          thrown.push(`${locale}/${key}: ${String(error)}`)
          continue
        }
        expectUsable(value, `${locale}/${key}`)
        expect(value, `${locale}/${key} differs from the fallback/FTL value`).toBe(expected)
      }

      expect(thrown).toEqual([])
      expect(formatErrors).toEqual([])
      expect(requested).toHaveLength(L10N_KEYS.length)
      expect([...requested].sort()).toEqual([...L10N_KEYS].sort())
    })

    it(`formats all ${locale} keys through the built-in fallback table`, () => {
      const localizer = createLocalizer({
        localization: { create: () => null },
        locale,
      })
      const thrown: string[] = []
      for (const key of L10N_KEYS) {
        const expected = formatFtlValue(FALLBACK_STRINGS[locale][key], SAMPLE_PARAMS)
        let value = ''
        try {
          value = localizer.t(key, SAMPLE_PARAMS)
        }
        catch (error) {
          thrown.push(`${locale}/${key}: ${String(error)}`)
          continue
        }
        expectUsable(value, `${locale}/${key}`)
        expect(value, `${locale}/${key} differs from the fallback value`).toBe(expected)
      }
      expect(thrown).toEqual([])
    })
  }

  it('ships exactly the canonical key set in both FTL files and fallback tables', () => {
    const canonical = [...L10N_KEYS].sort()
    for (const locale of SUPPORTED_LOCALES) {
      const { messages } = parseFtl(readFtl(locale), locale)
      expect([...messages.keys()].sort(), `${locale} FTL keys`).toEqual(canonical)
      expect(Object.keys(FALLBACK_STRINGS[locale]).sort(), `${locale} fallback keys`).toEqual(canonical)
    }
  })
})
