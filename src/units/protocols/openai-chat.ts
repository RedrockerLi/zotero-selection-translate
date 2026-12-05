import type { AiProtocolAdapter, StreamDecoder, StreamSignal } from '../../foundation/interfaces'
import type { AiConfig, RequestSpec, SseEvent } from '../../foundation/types'
import { isRecord } from '../../foundation/util'
import { createAiError, providerError } from './errors'
import {
  asArray,
  asString,
  BaseStreamDecoder,
  endpointUrl,
  hasValue,
  jsonHeaders,
  jsonRequest,
  maxTokensFor,
  requireArray,
  requireRecord,
} from './shared'

type Purpose = 'word' | 'sentence' | 'test'

const PROTOCOL = 'openai-chat' as const

function finishOf(value: unknown): string | undefined {
  const finish = asString(value)
  return finish ? finish : undefined
}

/** Extract assistant text from a non-streaming chat message. */
function messageText(message: Record<string, unknown>): string {
  if (typeof message.refusal === 'string' && message.refusal.trim()) {
    throw createAiError('refused', 'ai', 'message.refusal')
  }
  if (hasValue(message.tool_calls) || hasValue(message.function_call)) {
    throw createAiError('invalid-json', 'ai', 'message contains tool calls')
  }

  const content = message.content
  if (typeof content === 'string') return content
  if (content === undefined || content === null) return ''
  if (!Array.isArray(content)) {
    throw createAiError('invalid-json', 'ai', 'message.content is not text')
  }

  const parts: string[] = []
  for (const part of content) {
    if (!isRecord(part)) {
      throw createAiError('invalid-json', 'ai', 'chat content part is not an object')
    }
    if (part.type === 'refusal') {
      throw createAiError('refused', 'ai', 'message refusal part')
    }
    if (part.type === 'text') {
      if (typeof part.text !== 'string') {
        throw createAiError('invalid-json', 'ai', 'text content part is not a string')
      }
      parts.push(part.text)
    }
  }
  return parts.join('')
}

export class OpenAiChatAdapter implements AiProtocolAdapter {
  readonly protocol = PROTOCOL

  buildRequest(
    config: AiConfig,
    prompt: string,
    purpose: Purpose,
    stream: boolean,
  ): RequestSpec {
    const headers = jsonHeaders(stream)
    headers.Authorization = `Bearer ${config.apiKey}`
    return jsonRequest(
      endpointUrl(config.baseUrl, '/chat/completions'),
      headers,
      {
        model: config.model,
        messages: [{ role: 'user', content: prompt }],
        max_tokens: maxTokensFor(purpose),
        stream,
      },
    )
  }

  extractText(outer: unknown): { text: string; truncated: boolean } {
    const root = requireRecord(outer, 'chat response is not an object')
    if (root.error !== undefined && root.error !== null) {
      throw providerError(root.error)
    }

    const choices = requireArray(root.choices, 'chat response missing choices')
    if (!choices.length) {
      throw createAiError('invalid-json', 'ai', 'chat response has no choices')
    }
    const choice = requireRecord(choices[0], 'chat response choice is not an object')
    const finish = finishOf(choice.finish_reason)

    if (finish === 'content_filter') {
      throw createAiError('refused', 'ai', 'finish_reason=content_filter')
    }

    const message = isRecord(choice.message)
      ? choice.message
      : undefined
    const text = message ? messageText(message) : ''

    if (finish === 'length') {
      return { text, truncated: true }
    }
    if (finish !== undefined && finish !== 'stop') {
      throw createAiError('invalid-json', 'ai', `finish_reason=${finish}`)
    }
    if (!message) {
      throw createAiError('invalid-json', 'ai', 'chat response missing message')
    }
    if (!text.trim()) {
      throw createAiError('invalid-json', 'ai', 'chat response text is empty')
    }
    return { text, truncated: false }
  }

  createStreamDecoder(): StreamDecoder {
    return new OpenAiChatStreamDecoder()
  }
}

class OpenAiChatStreamDecoder extends BaseStreamDecoder {
  protected handle(parsed: unknown, _event: SseEvent): StreamSignal[] {
    const root = requireRecord(parsed, 'chat stream frame is not an object', 'stream')
    if (root.error !== undefined && root.error !== null) {
      return this.failFromError(root.error)
    }

    const choices = asArray(root.choices)
    if (!choices) {
      return this.fail('invalid-json', 'chat stream frame missing choices')
    }
    // Usage-only frames carry an empty choices array.
    if (!choices.length) return []
    if (!isRecord(choices[0])) {
      return this.fail('invalid-json', 'chat stream choice is not an object')
    }

    const choice = choices[0]
    const signals: StreamSignal[] = []
    const delta = choice.delta
    if (delta !== undefined && delta !== null) {
      if (!isRecord(delta)) {
        return [...signals, ...this.fail('invalid-json', 'chat stream delta is not an object')]
      }
      if (typeof delta.refusal === 'string' && delta.refusal.trim()) {
        return [...signals, ...this.refuse()]
      }
      if (hasValue(delta.tool_calls) || hasValue(delta.function_call)) {
        return [...signals, ...this.fail('invalid-json', 'chat stream contains tool calls')]
      }
      const content = delta.content
      if (typeof content === 'string') {
        signals.push(...this.appendText(content))
      }
      else if (content !== undefined && content !== null) {
        return [...signals, ...this.fail('invalid-json', 'chat stream content is not text')]
      }
      // reasoning_content / reasoning deltas are deliberately ignored.
    }

    const finish = finishOf(choice.finish_reason)
    if (finish === 'length') return [...signals, ...this.truncate()]
    if (finish === 'content_filter') return [...signals, ...this.refuse()]
    if (finish === 'stop') return [...signals, ...this.complete()]
    if (finish !== undefined) {
      return [...signals, ...this.fail('invalid-json', `finish_reason=${finish}`)]
    }
    return signals
  }
}
