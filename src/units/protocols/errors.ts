import { ERROR_CODES } from '../../foundation/constants'
import { createError, PluginError } from '../../foundation/errors'
import type { L10nKey } from '../../foundation/l10n'
import type { RetryScope } from '../../foundation/types'
import { isRecord } from '../../foundation/util'

/**
 * Protocol-facing error categories. The mapping follows TECHNICAL 7.3 and
 * keeps the retry marker on the ErrorShape so the card can decide whether to
 * offer "retry".
 */
export type AiErrorKind =
  | 'auth'
  | 'rate-limit'
  | 'server'
  | 'network'
  | 'invalid-json'
  | 'truncated'
  | 'refused'
  | 'stream-unavailable'

export type AiErrorStage = 'ai' | 'stream'

interface AiErrorDefinition {
  code: string
  messageKey: L10nKey
  retryable: boolean
  retryScope: RetryScope
}

const DEFINITIONS: Record<AiErrorKind, AiErrorDefinition> = {
  auth: {
    code: ERROR_CODES.aiAuth,
    messageKey: 'error-ai-auth',
    retryable: true,
    retryScope: 'ai',
  },
  'rate-limit': {
    code: ERROR_CODES.aiRateLimit,
    messageKey: 'error-ai-rate-limit',
    retryable: true,
    retryScope: 'ai',
  },
  server: {
    code: ERROR_CODES.aiServer,
    messageKey: 'error-ai-server',
    retryable: true,
    retryScope: 'ai',
  },
  network: {
    code: ERROR_CODES.aiNetwork,
    messageKey: 'error-ai-network',
    retryable: true,
    retryScope: 'ai',
  },
  'invalid-json': {
    code: ERROR_CODES.aiInvalidJson,
    messageKey: 'error-ai-invalid-json',
    retryable: true,
    retryScope: 'ai',
  },
  truncated: {
    code: ERROR_CODES.aiTruncated,
    messageKey: 'error-ai-truncated',
    retryable: true,
    retryScope: 'ai',
  },
  refused: {
    code: ERROR_CODES.aiRefused,
    messageKey: 'error-ai-refused',
    retryable: true,
    retryScope: 'ai',
  },
  'stream-unavailable': {
    code: ERROR_CODES.aiStreamUnavailable,
    messageKey: 'error-ai-stream-unavailable',
    retryable: false,
    retryScope: 'none',
  },
}

/**
 * Build the canonical PluginError for an AI failure. `detail` is sanitized by
 * createError (<=200 chars, whitespace collapsed); callers must never pass a
 * request body, API key, prompt, or model output.
 */
export function createAiError(
  kind: AiErrorKind,
  stage: AiErrorStage = 'ai',
  detail?: string,
): PluginError {
  const definition = DEFINITIONS[kind]
  return createError({
    stage,
    code: definition.code,
    messageKey: definition.messageKey,
    retryable: definition.retryable,
    retryScope: definition.retryScope,
    detail,
  })
}

/**
 * HTTP status mapping from TECHNICAL 7.3: 401/403 -> auth, 429 -> rate limit,
 * 5xx -> server, 3xx -> rejected redirect, other non-2xx -> server. A missing
 * status (0/NaN) is a transport failure. Returns null for 2xx.
 */
export function mapHttpStatus(
  status: number,
  stage: AiErrorStage = 'ai',
): PluginError | null {
  if (!Number.isFinite(status) || status <= 0) {
    return createAiError('network', stage, 'no HTTP status')
  }
  if (status >= 200 && status < 300) return null
  if (status === 401 || status === 403) {
    return createAiError('auth', stage, `HTTP ${status}`)
  }
  if (status === 429) {
    return createAiError('rate-limit', stage, `HTTP ${status}`)
  }
  if (status >= 300 && status < 400) {
    return createAiError('server', stage, `HTTP ${status} redirect rejected`)
  }
  return createAiError('server', stage, `HTTP ${status}`)
}

export interface ProviderErrorInfo {
  kind: AiErrorKind
  detail?: string
}

function numericStatus(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && /^\d{3}$/.test(value.trim())) {
    return Number(value.trim())
  }
  return undefined
}

function kindForStatus(status: number): AiErrorKind {
  if (status === 401 || status === 403) return 'auth'
  if (status === 429) return 'rate-limit'
  if (status >= 500) return 'server'
  if (status >= 400) return 'invalid-json'
  return 'server'
}

function kindForText(text: string): AiErrorKind | undefined {
  const normalized = text.toLowerCase()
  // 认证判断先于 invalid_request_error 一类的泛化错误类型。
  if (/auth|unauthor|forbidden|permission|api.?key|invalid.?key/.test(normalized)) {
    return 'auth'
  }
  if (/rate.?limit|quota|resource.?exhausted|too.?many.?requests/.test(normalized)) {
    return 'rate-limit'
  }
  if (/overload|internal|unavailable|server|timeout|temporar/.test(normalized)) {
    return 'server'
  }
  if (/invalid|bad.?request|malformed|not.?found|unsupported/.test(normalized)) {
    return 'invalid-json'
  }
  return undefined
}

/**
 * Classify a provider error envelope (the object inside `error` or a failed
 * event). Uses only status/code/type, never the untrusted `message` text.
 */
export function classifyProviderError(value: unknown): ProviderErrorInfo {
  if (!isRecord(value)) return { kind: 'server' }

  const labels: string[] = []
  for (const key of ['code', 'type', 'status']) {
    const raw = value[key]
    if (typeof raw === 'string' && raw.trim()) labels.push(raw.trim())
  }

  for (const key of ['status', 'code']) {
    const status = numericStatus(value[key])
    if (status !== undefined) {
      return { kind: kindForStatus(status), detail: `status ${status}` }
    }
  }

  for (const label of labels) {
    const kind = kindForText(label)
    if (kind) return { kind, detail: label }
  }

  return {
    kind: 'server',
    ...(labels.length ? { detail: labels[0] } : {}),
  }
}

/** Canonical PluginError for a provider error envelope. */
export function providerError(
  value: unknown,
  stage: AiErrorStage = 'ai',
): PluginError {
  const info = classifyProviderError(value)
  return createAiError(info.kind, stage, info.detail)
}
