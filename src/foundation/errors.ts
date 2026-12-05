import type { L10nKey } from './l10n'
import type { ErrorShape, RetryScope, Stage } from './types'
import { ERROR_CODES, LIMITS } from './constants'
import { truncate } from './util'

export interface AppError extends ErrorShape {
  cause?: unknown
}

export interface AppErrorInput {
  stage: Stage
  code: string
  messageKey: L10nKey
  retryable?: boolean
  retryScope?: RetryScope
  detail?: string
  cancelled?: boolean
  cause?: unknown
}

export class PluginError extends Error {
  readonly app: AppError

  constructor(app: AppError) {
    super(app.messageKey)
    this.name = 'PluginError'
    this.app = app
  }
}

export function sanitizeDetail(value: string | undefined): string | undefined {
  if (!value) return undefined
  const normalized = value.replace(/\s+/g, ' ').trim()
  if (!normalized) return undefined
  return truncate(normalized, LIMITS.maxDetailChars)
}

export function createError(input: AppErrorInput): PluginError {
  return new PluginError({
    stage: input.stage,
    code: input.code,
    retryable: input.retryable ?? false,
    retryScope: input.retryScope ?? 'none',
    messageKey: input.messageKey,
    detail: sanitizeDetail(input.detail),
    ...(input.cancelled ? { cancelled: true } : {}),
    ...(input.cause !== undefined ? { cause: input.cause } : {}),
  })
}

export function cancelledError(stage: Stage = 'ai'): PluginError {
  return createError({
    stage,
    code: ERROR_CODES.cancelled,
    messageKey: 'error-cancelled',
    cancelled: true,
  })
}

export function isCancelled(value: unknown): boolean {
  if (value instanceof PluginError) {
    return value.app.cancelled === true || value.app.code === ERROR_CODES.cancelled
  }
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    if (record.cancelled === true) return true
    if (typeof record.name === 'string' && /AbortError|CancelledException/i.test(record.name)) {
      return true
    }
  }
  return false
}

export function isPluginError(value: unknown): value is PluginError {
  return value instanceof PluginError
}

export class StreamFailure extends PluginError {
  readonly partialText: string

  constructor(app: AppError, partialText: string) {
    super(app)
    this.name = 'StreamFailure'
    this.partialText = partialText
  }
}
