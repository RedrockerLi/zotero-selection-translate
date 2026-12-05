import type { AiProtocolAdapter, StreamDecoder, StreamSignal } from '../../foundation/interfaces'
import type { AiConfig, RequestSpec, SseEvent } from '../../foundation/types'
import { isRecord } from '../../foundation/util'
import { createAiError, providerError } from './errors'
import {
  asArray,
  asString,
  BaseStreamDecoder,
  endpointUrl,
  jsonHeaders,
  jsonRequest,
  maxTokensFor,
  requireArray,
  requireRecord,
} from './shared'
import type { AiErrorStage } from './errors'

type Purpose = 'word' | 'sentence' | 'test'

const PROTOCOL = 'gemini' as const

const REFUSAL_REASONS = new Set([
  'SAFETY',
  'RECITATION',
  'BLOCKLIST',
  'PROHIBITED_CONTENT',
  'SPII',
  'MODEL_ARMOR',
  'IMAGE_SAFETY',
])

/** Gemini model names may carry an optional `models/` prefix. */
function modelName(model: string): string {
  return model.replace(/^models\//, '')
}

function finishReasonOf(value: unknown): string | undefined {
  const finish = asString(value)
  if (!finish || finish === 'FINISH_REASON_UNSPECIFIED') return undefined
  return finish
}

function promptBlockReason(root: Record<string, unknown>): string | undefined {
  if (!isRecord(root.promptFeedback)) return undefined
  const reason = asString(root.promptFeedback.blockReason)
  return reason ? reason : undefined
}

/** Collect `parts[].text`, skipping thought parts. */
function partsText(
  candidate: Record<string, unknown>,
  stage: AiErrorStage,
): string {
  if (candidate.content === undefined || candidate.content === null) return ''
  const content = requireRecord(candidate.content, 'gemini candidate content is not an object', stage)
  if (content.parts === undefined || content.parts === null) return ''
  const parts = requireArray(content.parts, 'gemini candidate parts are missing', stage)
  const texts: string[] = []
  for (const part of parts) {
    if (!isRecord(part)) {
      throw createAiError('invalid-json', stage, 'gemini content part is not an object')
    }
    if (part.thought === true) continue
    if (part.functionCall !== undefined || part.functionResponse !== undefined) {
      throw createAiError('invalid-json', stage, 'gemini response contains a function call')
    }
    if (typeof part.text === 'string') texts.push(part.text)
  }
  return texts.join('')
}

export class GeminiAdapter implements AiProtocolAdapter {
  readonly protocol = PROTOCOL

  buildRequest(
    config: AiConfig,
    prompt: string,
    purpose: Purpose,
    stream: boolean,
  ): RequestSpec {
    const headers = jsonHeaders(stream)
    headers['x-goog-api-key'] = config.apiKey
    const model = modelName(config.model)
    const suffix = stream
      ? `/models/${model}:streamGenerateContent?alt=sse`
      : `/models/${model}:generateContent`
    return jsonRequest(
      endpointUrl(config.baseUrl, suffix),
      headers,
      {
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { maxOutputTokens: maxTokensFor(purpose) },
      },
    )
  }

  extractText(outer: unknown): { text: string; truncated: boolean } {
    const root = requireRecord(outer, 'gemini response is not an object')
    if (root.error !== undefined && root.error !== null) {
      throw providerError(root.error)
    }
    if (promptBlockReason(root)) {
      throw createAiError('refused', 'ai', 'promptFeedback.blockReason')
    }

    const candidates = requireArray(root.candidates, 'gemini response missing candidates')
    if (!candidates.length) {
      throw createAiError('invalid-json', 'ai', 'gemini response has no candidates')
    }
    const candidate = requireRecord(candidates[0], 'gemini candidate is not an object')
    const text = partsText(candidate, 'ai')
    const finish = finishReasonOf(candidate.finishReason)

    if (finish === 'MAX_TOKENS') return { text, truncated: true }
    if (finish !== undefined && REFUSAL_REASONS.has(finish)) {
      throw createAiError('refused', 'ai', `finishReason=${finish}`)
    }
    if (finish !== undefined && finish !== 'STOP') {
      throw createAiError('invalid-json', 'ai', `finishReason=${finish}`)
    }
    if (!text.trim()) {
      throw createAiError('invalid-json', 'ai', 'gemini response text is empty')
    }
    return { text, truncated: false }
  }

  createStreamDecoder(): StreamDecoder {
    return new GeminiStreamDecoder()
  }
}

class GeminiStreamDecoder extends BaseStreamDecoder {
  protected handle(parsed: unknown, _event: SseEvent): StreamSignal[] {
    const root = requireRecord(parsed, 'gemini stream frame is not an object', 'stream')
    if (root.error !== undefined && root.error !== null) {
      return this.failFromError(root.error)
    }
    if (promptBlockReason(root)) return this.refuse()

    const candidates = asArray(root.candidates)
    // usageMetadata-only and other metadata frames have no candidates.
    if (!candidates || !candidates.length) return []
    if (!isRecord(candidates[0])) {
      return this.fail('invalid-json', 'gemini stream candidate is not an object')
    }

    const candidate = candidates[0]
    const signals: StreamSignal[] = []
    if (candidate.content !== undefined && candidate.content !== null) {
      if (!isRecord(candidate.content)) {
        return [...signals, ...this.fail('invalid-json', 'gemini stream content is not an object')]
      }
      const parts = candidate.content.parts
      if (parts !== undefined && parts !== null) {
        if (!Array.isArray(parts)) {
          return [...signals, ...this.fail('invalid-json', 'gemini stream parts are not an array')]
        }
        for (const part of parts) {
          if (!isRecord(part)) {
            return [...signals, ...this.fail('invalid-json', 'gemini stream part is not an object')]
          }
          if (part.thought === true) continue
          if (part.functionCall !== undefined || part.functionResponse !== undefined) {
            return [...signals, ...this.fail('invalid-json', 'gemini stream contains a function call')]
          }
          if (typeof part.text === 'string') {
            signals.push(...this.appendText(part.text))
          }
        }
      }
    }

    const finish = finishReasonOf(candidate.finishReason)
    if (finish === 'STOP') return [...signals, ...this.complete()]
    if (finish === 'MAX_TOKENS') return [...signals, ...this.truncate()]
    if (finish !== undefined && REFUSAL_REASONS.has(finish)) {
      return [...signals, ...this.refuse()]
    }
    if (finish !== undefined) {
      return [...signals, ...this.fail('invalid-json', `finishReason=${finish}`)]
    }
    return signals
  }
}
