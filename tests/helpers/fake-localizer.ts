import type { Localizer } from '../../src/foundation/interfaces'
import type { L10nKey } from '../../src/foundation/l10n'
import type { TargetLanguage } from '../../src/foundation/types'

export function createFakeLocalizer(
  overrides: Partial<Record<L10nKey, string>> = {},
  locale = 'en-US',
): Localizer {
  return {
    locale,
    t(key: L10nKey, params?: Record<string, string | number>): string {
      const value = overrides[key] ?? key
      if (!params) return value
      return value.replace(/\{\s*\$([a-zA-Z0-9_-]+)\s*\}/g, (_match, name: string) =>
        Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : '')
    },
    languageName(code: TargetLanguage): string {
      return code
    },
  }
}

export const fakeLocalizer = createFakeLocalizer()
