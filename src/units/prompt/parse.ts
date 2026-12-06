import { ERROR_CODES, LIMITS } from '../../foundation/constants'
import { RESPONSE_FIELDS } from '../../foundation/defaults'
import type { DictionaryAiPayload, ValidationResult } from '../../foundation/types'
import { isRecord, strictJsonParse, truncate } from '../../foundation/util'

/** AI 响应异常统一使用固定错误键，不做任何修复。 */
function invalidResponse(): ValidationResult<DictionaryAiPayload> {
  return {
    ok: false,
    errors: [
      {
        field: 'response',
        code: ERROR_CODES.aiInvalidJson,
        messageKey: 'error-ai-invalid-json',
      },
    ],
  }
}

/** 截断时避免留下孤立的高位代理，防止显示为替换字符。 */
function truncateMeaning(value: string): string {
  const truncated = truncate(value, LIMITS.maxMeaningChars)
  if (truncated.length === 0) return truncated
  const last = truncated.charCodeAt(truncated.length - 1)
  const isHighSurrogate = last >= 0xD800 && last <= 0xDBFF
  return isHighSurrogate ? truncated.slice(0, -1) : truncated
}

/**
 * 严格解析有词典 AI 响应：不允许 Markdown 围栏、前后解释或多个 JSON。
 * 三个字段必须存在且为字符串，meaning_in_context 去空白后不得为空；
 * lemma 与 context_sense_id 可以为空，由组装阶段判断义项是否匹配。
 */
export function parseDictionaryResponseText(
  text: string,
): ValidationResult<DictionaryAiPayload> {
  let parsed: unknown
  try {
    parsed = strictJsonParse(text)
  }
  catch {
    return invalidResponse()
  }

  if (!isRecord(parsed)) return invalidResponse()

  for (const field of RESPONSE_FIELDS) {
    if (typeof parsed[field] !== 'string') return invalidResponse()
  }

  const meaning = parsed.meaning_in_context as string
  if (!meaning.trim()) return invalidResponse()

  return {
    ok: true,
    value: {
      lemma: parsed.lemma as string,
      context_sense_id: parsed.context_sense_id as string,
      meaning_in_context: truncateMeaning(meaning),
    },
  }
}
