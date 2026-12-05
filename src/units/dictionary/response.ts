import { ERROR_CODES } from '../../foundation/constants'
import { isPluginError } from '../../foundation/errors'
import { isRecord, strictJsonParse } from '../../foundation/util'

export type HttpFailureKind = 'auth' | 'rate-limit' | 'network'

export interface DictionaryHttpResponse {
  status: number
  text?: string
  bytes?: Uint8Array
}

/**
 * HTTP 状态分类：401/403 为鉴权错误，429 为限流，其余非 2xx 视为网络不可用。
 * 3xx 从不跟随，也不解析其响应体；2xx 返回 null，由调用方继续解析。
 */
export function classifyHttpStatus(status: number): HttpFailureKind | null {
  if (status === 401 || status === 403) return 'auth'
  if (status === 429) return 'rate-limit'
  if (status >= 200 && status < 300) return null
  return 'network'
}

/** 读取抛出错误上携带的 HTTP 状态码（部分传输实现以异常形式报告非 2xx）。 */
export function errorStatus(error: unknown): number | undefined {
  if (!error || typeof error !== 'object') return undefined
  const record = error as { status?: unknown; statusCode?: unknown }
  for (const value of [record.status, record.statusCode]) {
    if (typeof value === 'number' && Number.isFinite(value)) return value
  }
  return undefined
}

const TIMEOUT_PATTERN = /timeout|timed\s*out|timedout|ETIMEDOUT/i
const TOO_LARGE_PATTERN = /too[-_ ]?large|max.?response|response.{0,20}(?:limit|size|bytes)/i

function stringField(record: Record<string, unknown>, field: string): string {
  const value = record[field]
  return typeof value === 'string' ? value : ''
}

/** 收集异常自身及 cause 链上的 name/code/message；层数有上限，避免环形 cause。 */
function errorTexts(error: unknown, depth = 0): string[] {
  if (!error || typeof error !== 'object' || depth > 3) return []
  const record = error as Record<string, unknown>
  const values = [
    stringField(record, 'name'),
    stringField(record, 'code'),
    stringField(record, 'message'),
  ]
  if (isPluginError(error)) {
    values.push(error.app.code, error.app.detail ?? '')
  }
  const cause = record.cause
  if (cause !== undefined && cause !== error) {
    values.push(...errorTexts(cause, depth + 1))
  }
  return values.filter(Boolean)
}

/** 超时错误：识别原始异常的 name/code/message 与传输层包装后的 PluginError。 */
export function isTimeoutFailure(error: unknown): boolean {
  return errorTexts(error).some(value => TIMEOUT_PATTERN.test(value))
}

/** 响应体超过 maxResponseBytes 时传输层抛出的错误。 */
export function isResponseTooLarge(error: unknown): boolean {
  if (isPluginError(error) && error.app.code === ERROR_CODES.aiResponseTooLarge) {
    return true
  }
  return errorTexts(error).some(value => TOO_LARGE_PATTERN.test(value))
}

/**
 * 严格 UTF-8 解码响应文本。
 * 优先使用传输层返回的原始字节（fatal 解码）；只有文本时由传输层负责解码。
 */
export function responseText(response: DictionaryHttpResponse): string | null {
  if (response.bytes instanceof Uint8Array) {
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(response.bytes)
    }
    catch {
      return null
    }
  }
  if (typeof response.text === 'string') return response.text
  return null
}

export type ParsedDictionaryPayload =
  | { kind: 'entries'; raw: unknown[] }
  | { kind: 'no-entry' }
  | { kind: 'invalid' }

/**
 * MW 响应体结构判定：
 * - 对象数组：正常词条，交给 MwTools.normalize；
 * - 空数组或字符串数组（拼写建议）：成功但无候选；
 * - 其他（非数组、null、混合数组等）：结构异常。
 */
export function parseDictionaryPayload(text: string): ParsedDictionaryPayload {
  let raw: unknown
  try {
    raw = strictJsonParse(text)
  }
  catch {
    return { kind: 'invalid' }
  }
  if (!Array.isArray(raw)) return { kind: 'invalid' }
  if (raw.length === 0) return { kind: 'no-entry' }
  if (raw.every(item => typeof item === 'string')) return { kind: 'no-entry' }
  if (!raw.every(item => isRecord(item))) return { kind: 'invalid' }
  return { kind: 'entries', raw }
}
