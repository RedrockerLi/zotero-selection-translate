import { readFileSync } from 'node:fs'
import path from 'node:path'
import type { SupportedLocale } from '../../../src/units/i18n'
import type { L10nKey } from '../../../src/foundation/l10n'

export const FTL_FILE_NAME = 'zotero-selection-translate.ftl'

const repositoryRoot = path.resolve(__dirname, '../../..')

const PLACEHOLDER_PATTERN = /\{\s*\$([A-Za-z][A-Za-z0-9_-]*)\s*\}/g
const MESSAGE_ID_PATTERN = /^[A-Za-z][A-Za-z0-9-]*$/
const ATTRIBUTE_PATTERN = /^\.([A-Za-z][A-Za-z0-9-]*)\s*=\s*(.*)$/

export interface ParsedFtl {
  /** Message value, or the `.label` attribute for attribute-only messages. */
  messages: Map<string, string>
  /** Explicit message attributes such as `.label`. */
  attributes: Map<string, Map<string, string>>
  errors: string[]
}

interface PendingMessage {
  id: string
  value: string
  attributes: Map<string, string>
  line: number
}

/**
 * 最小 Fluent 行解析器：插件 FTL 只允许单行值、可选的 `.label` 属性、无 term，
 * 用它可以发现格式错误、重复键和不受支持的占位符。
 */
export function parseFtl(source: string, filename = 'ftl'): ParsedFtl {
  const messages = new Map<string, string>()
  const attributes = new Map<string, Map<string, string>>()
  const errors: string[] = []
  const seen = new Set<string>()
  const lines = source.split(/\r?\n/)
  let current: PendingMessage | null = null

  const checkPlaceholders = (id: string, value: string, line: number): void => {
    const withoutPlaceholders = value.replace(PLACEHOLDER_PATTERN, '')
    if (/[{}]/.test(withoutPlaceholders)) {
      errors.push(`${filename}:${line}: unsupported placeholder in "${id}"`)
    }
  }

  const flush = (): void => {
    if (!current) return
    const display = current.value || current.attributes.get('label') || ''
    if (!display) {
      errors.push(
        `${filename}:${current.line}: message "${current.id}" has no value or .label`,
      )
    }
    else {
      messages.set(current.id, display)
    }
    if (current.attributes.size > 0) attributes.set(current.id, current.attributes)
    current = null
  }

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue

    if (/^\s/.test(line)) {
      const match = ATTRIBUTE_PATTERN.exec(trimmed)
      if (!match) {
        errors.push(`${filename}:${index + 1}: expected ".attribute = value"`)
        continue
      }
      const [, attribute, attributeValue] = match
      if (!current) {
        errors.push(`${filename}:${index + 1}: attribute without a message`)
        continue
      }
      if (attribute !== 'label') {
        errors.push(`${filename}:${index + 1}: unsupported attribute ".${attribute}"`)
        continue
      }
      const value = (attributeValue ?? '').trim()
      if (!value) {
        errors.push(`${filename}:${index + 1}: attribute ".${attribute}" has no value`)
        continue
      }
      if (current.attributes.has(attribute)) {
        errors.push(`${filename}:${index + 1}: duplicate attribute ".${attribute}"`)
        continue
      }
      checkPlaceholders(current.id, value, index + 1)
      current.attributes.set(attribute, value)
      continue
    }

    flush()
    const separator = line.indexOf('=')
    if (separator <= 0) {
      errors.push(`${filename}:${index + 1}: expected "id = value"`)
      continue
    }
    const id = line.slice(0, separator).trim()
    const value = line.slice(separator + 1).trim()
    if (!MESSAGE_ID_PATTERN.test(id)) {
      errors.push(`${filename}:${index + 1}: invalid message id "${id}"`)
    }
    if (seen.has(id)) {
      errors.push(`${filename}:${index + 1}: duplicate message id "${id}"`)
    }
    seen.add(id)
    if (value) checkPlaceholders(id, value, index + 1)
    current = { id, value, attributes: new Map(), line: index + 1 }
  }
  flush()

  return { messages, attributes, errors }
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
  detail: 'connection refused',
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
  'prefs-test-failure-detail',
  'prefs-error-prompt-missing-variable',
  'prefs-error-prompt-unknown-variable',
  'cache-lookups-value',
  'cache-audio-value',
  'about-version',
]

/** XUL menuitem 只显示 label 属性；这些消息必须使用 Fluent 的 `.label`。 */
export const MENUITEM_LABEL_KEYS: readonly L10nKey[] = [
  'protocol-openai-chat',
  'protocol-openai-responses',
  'protocol-anthropic-messages',
  'protocol-gemini',
  'language-zh-Hans',
  'language-zh-Hant',
  'language-en',
  'language-ja',
  'language-ko',
  'language-fr',
  'language-de',
  'language-es',
  'language-ru',
]
