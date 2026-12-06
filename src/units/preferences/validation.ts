import { AI_PROTOCOLS, LIMITS, TARGET_LANGUAGES } from '../../foundation/constants'
import {
  DICTIONARY_PROMPT_VARIABLES,
  PLAIN_PROMPT_VARIABLES,
} from '../../foundation/defaults'
import type { L10nKey } from '../../foundation/l10n'
import type {
  AiProtocol,
  FieldError,
  TargetLanguage,
  ValidationResult,
} from '../../foundation/types'
import { utf8Bytes } from '../../foundation/util'

/**
 * Field names shared with SettingsSnapshot and SettingsService.ValidationResult.
 * Keeping them local avoids importing the concrete settings unit.
 */
export const PREFS_FIELD = {
  targetLanguage: 'targetLanguage',
  protocol: 'protocol',
  baseUrl: 'baseUrl',
  model: 'model',
  dictionaryPrompt: 'dictionaryPrompt',
  plainPrompt: 'plainPrompt',
  apiKey: 'apiKey',
  mwKey: 'mwKey',
} as const

export type PromptKind = 'dictionary' | 'plain'

export interface AiConnectionForm {
  protocol: string
  baseUrl: string
  model: string
}

export interface NormalizedAiConnection {
  protocol: AiProtocol
  baseUrl: string
  model: string
}

function fieldError(
  field: string,
  code: string,
  messageKey: L10nKey,
  params?: Record<string, string | number>,
): FieldError {
  return params ? { field, code, messageKey, params } : { field, code, messageKey }
}

function failure<T>(errors: FieldError[]): ValidationResult<T> {
  return { ok: false, errors }
}

export function isTargetLanguage(value: unknown): value is TargetLanguage {
  return typeof value === 'string'
    && (TARGET_LANGUAGES as readonly string[]).includes(value)
}

export function isAiProtocol(value: unknown): value is AiProtocol {
  return typeof value === 'string'
    && (AI_PROTOCOLS as readonly string[]).includes(value)
}

export function validateTargetLanguageValue(
  value: unknown,
): ValidationResult<TargetLanguage> {
  if (!isTargetLanguage(value)) {
    return failure([fieldError(
      PREFS_FIELD.targetLanguage,
      'invalid-target-language',
      'error-settings-invalid',
    )])
  }
  return { ok: true, value }
}

export function validateProtocolValue(
  value: unknown,
): ValidationResult<AiProtocol> {
  if (!isAiProtocol(value)) {
    return failure([fieldError(
      PREFS_FIELD.protocol,
      'invalid-protocol',
      'error-settings-invalid',
    )])
  }
  return { ok: true, value }
}

/**
 * Empty is allowed so an unconfigured pane can be saved in stages. A non-empty
 * value must be a plain http(s) URL without credentials, query, or fragment.
 * Trailing slashes are removed because endpoint paths are appended later.
 */
export function validateBaseUrlValue(value: unknown): ValidationResult<string> {
  if (typeof value !== 'string') {
    return failure([fieldError(
      PREFS_FIELD.baseUrl,
      'url-invalid',
      'prefs-error-invalid-url',
    )])
  }

  const trimmed = value.trim()
  if (trimmed === '') return { ok: true, value: '' }

  if (trimmed.includes('?') || trimmed.includes('#')) {
    return failure([fieldError(
      PREFS_FIELD.baseUrl,
      'url-query',
      'prefs-error-url-query',
    )])
  }

  if (trimmed.length > LIMITS.maxBaseUrlLength) {
    return failure([fieldError(
      PREFS_FIELD.baseUrl,
      'url-too-long',
      'prefs-error-base-url-too-long',
      { max: LIMITS.maxBaseUrlLength },
    )])
  }

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  }
  catch {
    return failure([fieldError(
      PREFS_FIELD.baseUrl,
      'url-invalid',
      'prefs-error-invalid-url',
    )])
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return failure([fieldError(
      PREFS_FIELD.baseUrl,
      'url-scheme',
      'prefs-error-url-scheme',
    )])
  }

  if (parsed.username !== '' || parsed.password !== '') {
    return failure([fieldError(
      PREFS_FIELD.baseUrl,
      'url-credentials',
      'prefs-error-url-credentials',
    )])
  }

  return { ok: true, value: trimmed.replace(/\/+$/, '') }
}

/** The model is required: an empty model cannot issue a request. */
export function validateModelValue(value: unknown): ValidationResult<string> {
  if (typeof value !== 'string') {
    return failure([fieldError(
      PREFS_FIELD.model,
      'model-required',
      'prefs-error-model-required',
    )])
  }

  const trimmed = value.trim()
  if (trimmed === '') {
    return failure([fieldError(
      PREFS_FIELD.model,
      'model-required',
      'prefs-error-model-required',
    )])
  }

  if (trimmed.length > LIMITS.maxModelLength) {
    return failure([fieldError(
      PREFS_FIELD.model,
      'model-too-long',
      'prefs-error-model-too-long',
      { max: LIMITS.maxModelLength },
    )])
  }

  return { ok: true, value: trimmed }
}

const PROMPT_VARIABLES: Record<PromptKind, readonly string[]> = {
  dictionary: DICTIONARY_PROMPT_VARIABLES.map(placeholder => placeholder.slice(2, -2)),
  plain: PLAIN_PROMPT_VARIABLES.map(placeholder => placeholder.slice(2, -2)),
}

const PROMPT_FIELD: Record<PromptKind, string> = {
  dictionary: PREFS_FIELD.dictionaryPrompt,
  plain: PREFS_FIELD.plainPrompt,
}

/** Same placeholder grammar as foundation replaceTemplateVariables. */
const VARIABLE_PATTERN = /\{\{([a-z_]+)\}\}/g

/**
 * Mirrors the prompt engine contract without importing that unit: required
 * variables, unknown variables, balanced braces, and the 32 KiB limit.
 */
export function validatePromptValue(
  kind: PromptKind,
  template: unknown,
): ValidationResult<void> {
  const field = PROMPT_FIELD[kind]
  if (typeof template !== 'string') {
    return failure([fieldError(field, 'invalid-prompt', 'error-settings-invalid')])
  }

  if (utf8Bytes(template) > LIMITS.maxPromptBytes) {
    return failure([fieldError(
      field,
      'prompt-too-large',
      'prefs-error-prompt-too-large',
      { maxBytes: LIMITS.maxPromptBytes },
    )])
  }

  const names: string[] = []
  const residual = template.replace(VARIABLE_PATTERN, (_match, name: string) => {
    names.push(name)
    return ''
  })
  if (residual.includes('{{') || residual.includes('}}')) {
    return failure([fieldError(
      field,
      'prompt-unbalanced',
      'prefs-error-prompt-unbalanced',
    )])
  }

  const required = PROMPT_VARIABLES[kind]
  const present = new Set(names)
  const unknown = [...present].filter(name => !required.includes(name))
  const missing = required.filter(name => !present.has(name))
  const errors: FieldError[] = []

  if (unknown.length > 0) {
    errors.push(fieldError(
      field,
      'prompt-unknown-variable',
      'prefs-error-prompt-unknown-variable',
      { variables: unknown.join(', ') },
    ))
  }
  if (missing.length > 0) {
    errors.push(fieldError(
      field,
      'prompt-missing-variable',
      'prefs-error-prompt-missing-variable',
      { variables: missing.join(', ') },
    ))
  }

  return errors.length > 0 ? failure(errors) : { ok: true, value: undefined }
}

/** AI keys are required; the optional MW key may be blank. */
export function validateApiKeyValue(
  value: unknown,
  required: boolean,
  field: string = PREFS_FIELD.apiKey,
): ValidationResult<string> {
  if (typeof value !== 'string') {
    return required
      ? failure([fieldError(field, 'key-required', 'prefs-error-key-required')])
      : { ok: true, value: '' }
  }

  const trimmed = value.trim()
  if (trimmed === '') {
    return required
      ? failure([fieldError(field, 'key-required', 'prefs-error-key-required')])
      : { ok: true, value: '' }
  }

  if (trimmed.length > LIMITS.maxKeyLength) {
    return failure([fieldError(field, 'key-too-long', 'prefs-error-key-too-long', {
      max: LIMITS.maxKeyLength,
    })])
  }

  return { ok: true, value: trimmed }
}

export function validateAiConnectionForm(
  form: AiConnectionForm,
): ValidationResult<NormalizedAiConnection> {
  const protocol = validateProtocolValue(form.protocol)
  const baseUrl = validateBaseUrlValue(form.baseUrl)
  const model = validateModelValue(form.model)

  if (!protocol.ok || !baseUrl.ok || !model.ok) {
    return failure([
      ...(!protocol.ok ? protocol.errors : []),
      ...(!baseUrl.ok ? baseUrl.errors : []),
      ...(!model.ok ? model.errors : []),
    ])
  }

  return {
    ok: true,
    value: {
      protocol: protocol.value,
      baseUrl: baseUrl.value,
      model: model.value,
    },
  }
}

/**
 * Test connection needs a complete address as well as a model; a partial AI
 * configuration can still be saved, but it cannot be probed.
 */
export function validateTestConnectionForm(
  form: AiConnectionForm,
): ValidationResult<NormalizedAiConnection> {
  const connection = validateAiConnectionForm(form)
  if (!connection.ok) return connection

  if (connection.value.baseUrl === '') {
    return failure([fieldError(
      PREFS_FIELD.baseUrl,
      'required',
      'prefs-error-required',
    )])
  }

  return connection
}
