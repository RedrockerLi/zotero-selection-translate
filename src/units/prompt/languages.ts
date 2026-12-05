import type { TargetLanguage } from '../../foundation/types'

/** 目标语言在提示词中使用的英文名称。 */
const LANGUAGE_NAMES: Record<TargetLanguage, string> = {
  'zh-Hans': 'Simplified Chinese',
  'zh-Hant': 'Traditional Chinese',
  en: 'English',
  ja: 'Japanese',
  ko: 'Korean',
  fr: 'French',
  de: 'German',
  es: 'Spanish',
  ru: 'Russian',
}

export function targetLanguageName(language: TargetLanguage): string {
  return LANGUAGE_NAMES[language]
}
