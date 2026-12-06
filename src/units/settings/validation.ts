import {
  AI_PROTOCOLS,
  LIMITS,
  TARGET_LANGUAGES,
} from '../../foundation/constants'
import type { L10nKey } from '../../foundation/l10n'
import type {
  AiProtocol,
  FieldError,
  TargetLanguage,
  ValidationResult,
} from '../../foundation/types'

/** 校验错误与设置面板表单共用的字段名。 */
export const SETTINGS_FIELD = {
  targetLanguage: 'targetLanguage',
  protocol: 'protocol',
  baseUrl: 'baseUrl',
  model: 'model',
  dictionaryPrompt: 'dictionaryPrompt',
  plainPrompt: 'plainPrompt',
} as const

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

export function isTargetLanguage(value: unknown): value is TargetLanguage {
  return typeof value === 'string'
    && (TARGET_LANGUAGES as readonly string[]).includes(value)
}

export function isAiProtocol(value: unknown): value is AiProtocol {
  return typeof value === 'string'
    && (AI_PROTOCOLS as readonly string[]).includes(value)
}

export function validateTargetLanguage(value: unknown): ValidationResult<TargetLanguage> {
  if (!isTargetLanguage(value)) {
    return {
      ok: false,
      errors: [fieldError(
        SETTINGS_FIELD.targetLanguage,
        'invalid-target-language',
        'error-settings-invalid',
      )],
    }
  }
  return { ok: true, value }
}

function validateProtocol(value: unknown): ValidationResult<AiProtocol> {
  if (!isAiProtocol(value)) {
    return {
      ok: false,
      errors: [fieldError(
        SETTINGS_FIELD.protocol,
        'invalid-protocol',
        'error-settings-invalid',
      )],
    }
  }
  return { ok: true, value }
}

/**
 * 空字符串表示尚未配置。非空的 Base URL 必须是纯 http(s) 地址，不含凭据、
 * query 或 fragment；返回值会去掉首尾空白和末尾斜杠，保证端点拼接安全。
 */
export function validateBaseUrl(value: unknown): ValidationResult<string> {
  if (typeof value !== 'string') {
    return {
      ok: false,
      errors: [fieldError(
        SETTINGS_FIELD.baseUrl,
        'url-invalid',
        'prefs-error-invalid-url',
      )],
    }
  }
  const trimmed = value.trim()
  if (trimmed === '') return { ok: true, value: '' }
  // 只有 '?' 或 '#' 时 URL.search/hash 为空，但拼接端点仍会出错，因此直接
  // 拒绝这两个分隔符本身。
  if (trimmed.includes('?')) {
    return {
      ok: false,
      errors: [fieldError(
        SETTINGS_FIELD.baseUrl,
        'url-query',
        'prefs-error-url-query',
      )],
    }
  }
  if (trimmed.includes('#')) {
    return {
      ok: false,
      errors: [fieldError(
        SETTINGS_FIELD.baseUrl,
        'url-fragment',
        'prefs-error-invalid-url',
      )],
    }
  }
  if (trimmed.length > LIMITS.maxBaseUrlLength) {
    return {
      ok: false,
      errors: [fieldError(
        SETTINGS_FIELD.baseUrl,
        'url-too-long',
        'prefs-error-base-url-too-long',
        { max: LIMITS.maxBaseUrlLength },
      )],
    }
  }

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  }
  catch {
    return {
      ok: false,
      errors: [fieldError(
        SETTINGS_FIELD.baseUrl,
        'url-invalid',
        'prefs-error-invalid-url',
      )],
    }
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      ok: false,
      errors: [fieldError(
        SETTINGS_FIELD.baseUrl,
        'url-scheme',
        'prefs-error-url-scheme',
      )],
    }
  }
  if (parsed.username !== '' || parsed.password !== '') {
    return {
      ok: false,
      errors: [fieldError(
        SETTINGS_FIELD.baseUrl,
        'url-credentials',
        'prefs-error-url-credentials',
      )],
    }
  }

  return { ok: true, value: trimmed.replace(/\/+$/, '') }
}

/** 允许为空，便于分步配置 AI；非空时只做 trim 和长度校验。 */
export function validateModel(value: unknown): ValidationResult<string> {
  if (typeof value !== 'string') {
    return {
      ok: false,
      errors: [fieldError(
        SETTINGS_FIELD.model,
        'invalid-model',
        'error-settings-invalid',
      )],
    }
  }
  const trimmed = value.trim()
  if (trimmed.length > LIMITS.maxModelLength) {
    return {
      ok: false,
      errors: [fieldError(
        SETTINGS_FIELD.model,
        'model-too-long',
        'prefs-error-model-too-long',
        { max: LIMITS.maxModelLength },
      )],
    }
  }
  return { ok: true, value: trimmed }
}

export function validateAiConnection(
  value: unknown,
): ValidationResult<NormalizedAiConnection> {
  if (typeof value !== 'object' || value === null) {
    return {
      ok: false,
      errors: [fieldError(
        SETTINGS_FIELD.protocol,
        'invalid-protocol',
        'error-settings-invalid',
      )],
    }
  }

  const input = value as Record<string, unknown>
  const protocol = validateProtocol(input.protocol)
  const baseUrl = validateBaseUrl(input.baseUrl)
  const model = validateModel(input.model)

  if (!protocol.ok || !baseUrl.ok || !model.ok) {
    return {
      ok: false,
      errors: [
        ...(!protocol.ok ? protocol.errors : []),
        ...(!baseUrl.ok ? baseUrl.errors : []),
        ...(!model.ok ? model.errors : []),
      ],
    }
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
