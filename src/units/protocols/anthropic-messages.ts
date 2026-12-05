import type { AiProtocolAdapter, StreamDecoder, StreamSignal } from '../../foundation/interfaces'
import type { AiConfig, RequestSpec, SseEvent } from '../../foundation/types'
import { isRecord } from '../../foundation/util'
import { createAiError, providerError } from './errors'
import {
  asString,
  BaseStreamDecoder,
  endpointUrl,
  jsonHeaders,
  jsonRequest,
  maxTokensFor,
  requireArray,
  requireRecord,
} from './shared'

type Purpose = 'word' | 'sentence' | 'test'

const PROTOCOL = 'anthropic-messages' as const
const ANTHROPIC_VERSION = '2023-06-01'

function stopReason(value: unknown): string | undefined {
  const stop = asString(value)
  return stop ? stop : undefined
}

function isTruncatingStop(stop: string): boolean {
  return stop === 'max_tokens' || stop === 'model_context_window_exceeded'
}

export class AnthropicMessagesAdapter implements AiProtocolAdapter {
  readonly protocol = PROTOCOL

  buildRequest(
    config: AiConfig,
    prompt: string,
    purpose: Purpose,
    stream: boolean,
  ): RequestSpec {
    const headers = jsonHeaders(stream)
    headers['x-api-key'] = config.apiKey
    headers['anthropic-version'] = ANTHROPIC_VERSION
    return jsonRequest(
      endpointUrl(config.baseUrl, '/messages'),
      headers,
      {
        model: config.model,
        max_tokens: maxTokensFor(purpose),
        messages: [{ role: 'user', content: prompt }],
        stream,
      },
    )
  }

  extractText(outer: unknown): { text: string; truncated: boolean } {
    const root = requireRecord(outer, 'anthropic response is not an object')
    if (root.type === 'error' || (root.error !== undefined && root.error !== null)) {
      throw providerError(root.error ?? root)
    }
    if (root.type !== undefined && root.type !== 'message') {
      throw createAiError('invalid-json', 'ai', `unexpected response type=${String(root.type)}`)
    }

    const stop = stopReason(root.stop_reason)
    if (stop === 'refusal') {
      throw createAiError('refused', 'ai', 'stop_reason=refusal')
    }

    const content = requireArray(root.content, 'anthropic response missing content')
    const texts: string[] = []
    let refusedPart = false
    for (const block of content) {
      if (!isRecord(block)) {
        throw createAiError('invalid-json', 'ai', 'anthropic content block is not an object')
      }
      if (block.type === 'text') {
        if (typeof block.text !== 'string') {
          throw createAiError('invalid-json', 'ai', 'text block is not a string')
        }
        texts.push(block.text)
        continue
      }
      if (block.type === 'refusal') {
        refusedPart = true
      }
      // thinking/redacted_thinking/tool_use 等非文本块忽略。
    }

    const text = texts.join('')
    if (stop !== undefined && isTruncatingStop(stop)) {
      return { text, truncated: true }
    }
    if (refusedPart) {
      throw createAiError('refused', 'ai', 'response contains a refusal')
    }
    if (stop !== undefined && stop !== 'end_turn') {
      throw createAiError('invalid-json', 'ai', `stop_reason=${stop}`)
    }
    if (!text.trim()) {
      throw createAiError('invalid-json', 'ai', 'anthropic response text is empty')
    }
    return { text, truncated: false }
  }

  createStreamDecoder(): StreamDecoder {
    return new AnthropicMessagesStreamDecoder()
  }
}

class AnthropicMessagesStreamDecoder extends BaseStreamDecoder {
  protected handle(parsed: unknown, event: SseEvent): StreamSignal[] {
    const root = requireRecord(parsed, 'anthropic stream frame is not an object', 'stream')
    const type = asString(root.type) ?? event.event

    if (type === 'error' || (root.error !== undefined && root.error !== null)) {
      return this.failFromError(root.error ?? root)
    }

    switch (type) {
      case 'content_block_delta': {
        if (!isRecord(root.delta)) {
          return this.fail('invalid-json', 'anthropic delta is not an object')
        }
        const deltaType = asString(root.delta.type)
        if (deltaType === 'text_delta') {
          if (typeof root.delta.text !== 'string') {
            return this.fail('invalid-json', 'text_delta is not text')
          }
          return this.appendText(root.delta.text)
        }
        if (deltaType === 'input_json_delta') {
          return this.fail('invalid-json', 'anthropic stream contains tool input')
        }
        // thinking_delta / signature_delta / citations_delta: ignored.
        return []
      }
      case 'content_block_start': {
        const block = isRecord(root.content_block) ? root.content_block : undefined
        if (block?.type === 'tool_use' || block?.type === 'server_tool_use') {
          return this.fail('invalid-json', 'anthropic stream contains a tool call')
        }
        return []
      }
      case 'message_delta': {
        if (!isRecord(root.delta)) {
          return this.fail('invalid-json', 'anthropic message_delta is not an object')
        }
        const stop = stopReason(root.delta.stop_reason)
        if (stop !== undefined && isTruncatingStop(stop)) return this.truncate()
        if (stop === 'refusal') return this.refuse()
        if (stop === 'tool_use' || stop === 'pause_turn') {
          return this.fail('invalid-json', `stop_reason=${stop}`)
        }
        // end_turn / stop_sequence wait for the explicit message_stop.
        return []
      }
      case 'message_stop':
        return this.complete()
      case 'message_start':
      case 'content_block_stop':
      case 'ping':
        return []
      default:
        return []
    }
  }
}
