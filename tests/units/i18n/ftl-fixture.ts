import { readFileSync } from 'node:fs'
import path from 'node:path'
import type { SupportedLocale } from '../../../src/units/i18n'
import type { L10nKey } from '../../../src/foundation/l10n'

export const FTL_FILE_NAME = 'zotero-selection-translate.ftl'

const repositoryRoot = path.resolve(__dirname, '../../..')

const PLACEHOLDER_PATTERN = /\{\s*\$([A-Za-z][A-Za-z0-9_-]*)\s*\}/g

export interface ParsedFtl {
  messages: Map<string, string>
  errors: string[]
}

/**
 * 最小 Fluent 行解析器：插件 FTL 只允许单行、无属性、无 term 的简单消息，
 * 用它可以发现格式错误、重复键和不受支持的占位符。
 */
export function parseFtl(source: string, filename = 'ftl'): ParsedFtl {
  const messages = new Map<string, string>()
  const errors: string[] = []
  const lines = source.split(/\r?\n/)
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    if (/^\s/.test(line)) {
      errors.push(`${filename}:${index + 1}: indented continuations are not supported`)
      continue
    }
    const separator = line.indexOf('=')
    if (separator <= 0) {
      errors.push(`${filename}:${index + 1}: expected "id = value"`)
      continue
    }
    const id = line.slice(0, separator).trim()
    const value = line.slice(separator + 1).trim()
    if (!/^[A-Za-z][A-Za-z0-9-]*$/.test(id)) {
      errors.push(`${filename}:${index + 1}: invalid message id "${id}"`)
    }
    if (!value) {
      errors.push(`${filename}:${index + 1}: message "${id}" has no value`)
    }
    if (messages.has(id)) {
      errors.push(`${filename}:${index + 1}: duplicate message id "${id}"`)
    }
    const withoutPlaceholders = value.replace(PLACEHOLDER_PATTERN, '')
    if (/[{}]/.test(withoutPlaceholders)) {
      errors.push(`${filename}:${index + 1}: unsupported placeholder in "${id}"`)
    }
    messages.set(id, value)
  }
  return { messages, errors }
}

export function ftlPath(locale: SupportedLocale): string {
  return path.join(repositoryRoot, 'locale', locale, FTL_FILE_NAME)
}

export function readFtl(locale: SupportedLocale): string {
  return readFileSync(ftlPath(locale), 'utf8')
}

/** 按 Fluent 变量语法插值；缺少变量时抛错，以便测试发现未提供的参数。 */
export function formatFtlValue(
  template: string,
  params: Record<string, unknown>,
): string {
  return template.replace(PLACEHOLDER_PATTERN, (_match, name: string) => {
    if (!Object.prototype.hasOwnProperty.call(params, name)) {
      throw new Error(`missing FTL variable $${name}`)
    }
    return String(params[name])
  })
}

/** 覆盖当前所有带参数消息的示例值；额外参数会被 FTL 忽略。 */
export const SAMPLE_PARAMS: Record<string, string | number> = {
  word: 'went',
  tail: 'abcd',
  elapsedMs: 42,
  message: 'network error',
  variables: '{{word}}',
  entries: 3,
  bytes: 2048,
  version: '0.1.0',
}

export const PARAMETERIZED_KEYS: readonly L10nKey[] = [
  'card-original-word',
  'prefs-key-tail',
  'prefs-api-key-status-saved',
  'prefs-test-success',
  'prefs-test-failure',
  'prefs-error-prompt-missing-variable',
  'prefs-error-prompt-unknown-variable',
  'cache-lookups-value',
  'cache-audio-value',
  'about-version',
]
