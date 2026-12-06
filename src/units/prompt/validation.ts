import { LIMITS } from '../../foundation/constants'
import {
  DICTIONARY_PROMPT_VARIABLES,
  PLAIN_PROMPT_VARIABLES,
} from '../../foundation/defaults'
import type { FieldError, ValidationResult } from '../../foundation/types'
import { utf8Bytes } from '../../foundation/util'

export type PromptKind = 'dictionary' | 'plain'

function variableNames(
  placeholders: readonly string[],
): string[] {
  return placeholders.map(placeholder => placeholder.slice(2, -2))
}

/** 变量名单与 foundation 的默认模板定义保持一致。 */
const REQUIRED_VARIABLES: Record<PromptKind, readonly string[]> = {
  dictionary: variableNames(DICTIONARY_PROMPT_VARIABLES),
  plain: variableNames(PLAIN_PROMPT_VARIABLES),
}

/** FieldError 中使用的字段名，与 SettingsSnapshot 的字段一致。 */
const FIELD_NAMES: Record<PromptKind, string> = {
  dictionary: 'dictionaryPrompt',
  plain: 'plainPrompt',
}

/**
 * 与 foundation replaceTemplateVariables 使用相同的占位符语法，
 * 保证校验通过的模板一定能被构造成请求。
 */
const VARIABLE_PATTERN = /\{\{([a-z_]+)\}\}/g

function fail(
  field: string,
  code: string,
  messageKey: FieldError['messageKey'],
  params?: Record<string, string | number>,
): ValidationResult<void> {
  return {
    ok: false,
    errors: [{ field, code, messageKey, ...(params ? { params } : {}) }],
  }
}

export function validatePrompt(
  kind: PromptKind,
  template: string,
): ValidationResult<void> {
  const field = FIELD_NAMES[kind]

  if (utf8Bytes(template) > LIMITS.maxPromptBytes) {
    return fail(field, 'prompt-too-large', 'prefs-error-prompt-too-large', {
      maxBytes: LIMITS.maxPromptBytes,
    })
  }

  // 移除语法完整的占位符后仍出现 {{ 或 }}，说明花括号不平衡。
  const names: string[] = []
  const residual = template.replace(VARIABLE_PATTERN, (_match, name: string) => {
    names.push(name)
    return ''
  })
  if (residual.includes('{{') || residual.includes('}}')) {
    return fail(field, 'prompt-unbalanced', 'prefs-error-prompt-unbalanced')
  }

  const required = REQUIRED_VARIABLES[kind]
  const present = new Set(names)
  const errors: FieldError[] = []

  for (const name of present) {
    if (required.includes(name)) continue
    errors.push({
      field,
      code: 'prompt-unknown-variable',
      messageKey: 'prefs-error-prompt-unknown-variable',
      params: { variable: name },
    })
  }

  for (const name of required) {
    if (present.has(name)) continue
    errors.push({
      field,
      code: 'prompt-missing-variable',
      messageKey: 'prefs-error-prompt-missing-variable',
      params: { variable: name },
    })
  }

  if (errors.length > 0) return { ok: false, errors }
  return { ok: true, value: undefined }
}
