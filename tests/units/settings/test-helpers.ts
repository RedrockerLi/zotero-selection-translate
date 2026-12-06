import { LIMITS } from '../../../src/foundation/constants'
import type { PromptEngine } from '../../../src/foundation/interfaces'
import type { L10nKey } from '../../../src/foundation/l10n'
import type { Logger } from '../../../src/foundation/ports'
import type { FieldError, ValidationResult } from '../../../src/foundation/types'

export function okResult(): ValidationResult<void> {
  return { ok: true, value: undefined }
}

export function fieldError(
  field: string,
  code: string,
  messageKey: L10nKey,
  params?: Record<string, string | number>,
): FieldError {
  return params ? { field, code, messageKey, params } : { field, code, messageKey }
}

export type PromptValidation = (template: string) => ValidationResult<void>

export class FakePromptEngine
  implements Pick<PromptEngine, 'validateDictionaryPrompt' | 'validatePlainPrompt'> {
  wordValidator: PromptValidation = okResult
  sentenceValidator: PromptValidation = okResult
  readonly wordCalls: string[] = []
  readonly sentenceCalls: string[] = []

  validateDictionaryPrompt(template: string): ValidationResult<void> {
    this.wordCalls.push(template)
    return this.wordValidator(template)
  }

  validatePlainPrompt(template: string): ValidationResult<void> {
    this.sentenceCalls.push(template)
    return this.sentenceValidator(template)
  }
}

/**
 * 真实 PromptEngine 的简化替身，覆盖设置服务委托给引擎的校验规则；这样
 * 单元级 e2e 无需引入其他 unit 也能验证真实的拒绝路径。
 */
export function createVariableValidator(input: {
  required: readonly string[]
  allowed: readonly string[]
  field: string
}): PromptValidation {
  const required = input.required.map(name => `{{${name}}}`)
  const allowed = new Set(input.allowed.map(name => `{{${name}}}`))
  return (template) => {
    if (new TextEncoder().encode(template).length > LIMITS.maxPromptBytes) {
      return {
        ok: false,
        errors: [fieldError(
          input.field,
          'prompt-too-large',
          'prefs-error-prompt-too-large',
          { max: LIMITS.maxPromptBytes },
        )],
      }
    }
    const placeholders = [...template.matchAll(/\{\{([a-z_]+)\}\}/g)]
      .map(match => `{{${match[1]}}}`)
    for (const variable of required) {
      if (!placeholders.includes(variable)) {
        return {
          ok: false,
          errors: [fieldError(
            input.field,
            'prompt-missing-variable',
            'prefs-error-prompt-missing-variable',
            { variable },
          )],
        }
      }
    }
    for (const variable of placeholders) {
      if (!allowed.has(variable)) {
        return {
          ok: false,
          errors: [fieldError(
            input.field,
            'prompt-unknown-variable',
            'prefs-error-prompt-unknown-variable',
            { variable },
          )],
        }
      }
    }
    const leftover = template.replace(/\{\{[a-z_]+\}\}/g, '')
    const openBraces = (leftover.match(/\{/g) ?? []).length
    const closeBraces = (leftover.match(/\}/g) ?? []).length
    // 拒绝三连花括号，以及移除合法变量后仍不配对的剩余花括号。
    if (
      template.includes('{{{')
      || template.includes('}}}')
      || openBraces !== closeBraces
    ) {
      return {
        ok: false,
        errors: [fieldError(
          input.field,
          'prompt-unbalanced',
          'prefs-error-prompt-unbalanced',
        )],
      }
    }
    return okResult()
  }
}

export interface LoggedEvent {
  level: 'debug' | 'info' | 'warn' | 'error'
  event: string
  fields?: Record<string, unknown>
}

export class RecordingLogger implements Logger {
  readonly events: LoggedEvent[] = []

  debug(event: string, fields?: Record<string, unknown>): void {
    this.events.push({ level: 'debug', event, ...(fields ? { fields } : {}) })
  }

  info(event: string, fields?: Record<string, unknown>): void {
    this.events.push({ level: 'info', event, ...(fields ? { fields } : {}) })
  }

  warn(event: string, fields?: Record<string, unknown>): void {
    this.events.push({ level: 'warn', event, ...(fields ? { fields } : {}) })
  }

  error(event: string, fields?: Record<string, unknown>): void {
    this.events.push({ level: 'error', event, ...(fields ? { fields } : {}) })
  }

  has(level: LoggedEvent['level'], event: string): boolean {
    return this.events.some(entry => entry.level === level && entry.event === event)
  }
}
