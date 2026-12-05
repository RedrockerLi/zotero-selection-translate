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
import type { AiErrorStage } from './errors'

type Purpose = 'word' | 'sentence' | 'test'

const PROTOCOL = 'openai-responses' as const

interface OutputExtraction {
  text: string
  refused: boolean
}

/**
 * Read completed output items. Only message content parts of type
 * `output_text` are answer text; reasoning and other item types are ignored.
 */
function extractOutput(value: unknown, stage: AiErrorStage): OutputExtraction {
  const output = requireArray(value, 'responses output is missing', stage)
  const texts: string[] = []
  let refused = false

  for (const item of output) {
    if (!isRecord(item)) {
      throw createAiError('invalid-json', stage, 'responses output item is not an object')
    }
    if (item.type !== 'message') continue
    const content = requireArray(item.content, 'responses message content is missing', stage)
    for (const part of content) {
      if (!isRecord(part)) {
        throw createAiError('invalid-json', stage, 'responses content part is not an object')
      }
      if (part.type === 'refusal') {
        refused = true
        continue
      }
      if (part.type !== 'output_text') continue
      if (typeof part.text !== 'string') {
        throw createAiError('invalid-json', stage, 'output_text is not a string')
      }
      texts.push(part.text)
    }
  }

  return { text: texts.join(''), refused }
}

function statusOf(root: Record<string, unknown>): string | undefined {
  const status = asString(root.status)
  return status ? status : undefined
}

function incompleteReason(value: Record<string, unknown>): string | undefined {
  if (isRecord(value.incomplete_details)) {
    const reason = asString(value.incomplete_details.reason)
    if (reason) return reason
  }
  if (isRecord(value.response) && isRecord(value.response.incomplete_details)) {
    const reason = asString(value.response.incomplete_details.reason)
    if (reason) return reason
  }
  return undefined
}

export class OpenAiResponsesAdapter implements AiProtocolAdapter {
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
      endpointUrl(config.baseUrl, '/responses'),
      headers,
      {
        model: config.model,
        input: prompt,
        max_output_tokens: maxTokensFor(purpose),
        stream,
      },
    )
  }

  extractText(outer: unknown): { text: string; truncated: boolean } {
    const root = requireRecord(outer, 'responses response is not an object')
    const status = statusOf(root)

    if (status === 'failed') {
      const response = isRecord(root.response) ? root.response : undefined
      throw providerError(root.error ?? response?.error ?? root)
    }
    if (root.type === 'error' || (root.error !== undefined && root.error !== null)) {
      throw providerError(root.error ?? root)
    }

    if (status === 'incomplete') {
      const extraction = root.output === undefined || root.output === null
        ? { text: '', refused: false }
        : extractOutput(root.output, 'ai')
      if (extraction.refused) {
        throw createAiError('refused', 'ai', 'response incomplete with refusal')
      }
      if (incompleteReason(root) === 'content_filter') {
        throw createAiError('refused', 'ai', 'response incomplete: content_filter')
      }
      return { text: extraction.text, truncated: true }
    }

    if (status !== undefined && status !== 'completed') {
      throw createAiError('invalid-json', 'ai', `response status=${status}`)
    }

    const extraction = extractOutput(root.output, 'ai')
    if (extraction.refused) {
      throw createAiError('refused', 'ai', 'response contains a refusal')
    }
    if (!extraction.text.trim()) {
      throw createAiError('invalid-json', 'ai', 'response text is empty')
    }
    return { text: extraction.text, truncated: false }
  }

  createStreamDecoder(): StreamDecoder {
    return new OpenAiResponsesStreamDecoder()
  }
}

class OpenAiResponsesStreamDecoder extends BaseStreamDecoder {
  protected handle(parsed: unknown, event: SseEvent): StreamSignal[] {
    const root = requireRecord(parsed, 'responses stream frame is not an object', 'stream')
    const type = asString(root.type) ?? event.event

    if (type === 'error' || (root.error !== undefined && root.error !== null)) {
      return this.failFromError(root.error ?? root)
    }

    switch (type) {
      case 'response.output_text.delta': {
        if (typeof root.delta !== 'string') {
          return this.fail('invalid-json', 'output_text.delta is not text')
        }
        return this.appendText(root.delta)
      }
      case 'response.refusal.delta':
      case 'response.refusal.done':
        return this.refuse()
      case 'response.output_text.done':
        // The full text has already arrived through delta events.
        return []
      case 'response.completed':
        return this.complete()
      case 'response.incomplete': {
        if (incompleteReason(root) === 'content_filter') return this.refuse()
        return this.truncate()
      }
      case 'response.failed': {
        const response = isRecord(root.response) ? root.response : undefined
        return this.failFromError(root.error ?? response?.error ?? root)
      }
      case 'response.output_item.added':
      case 'response.output_item.done': {
        const item = isRecord(root.item) ? root.item : undefined
        if (
          item?.type === 'function_call'
          || item?.type === 'computer_call'
          || item?.type === 'local_shell_call'
          || item?.type === 'web_search_call'
        ) {
          return this.fail('invalid-json', 'responses stream contains a tool call')
        }
        return []
      }
      case 'response.content_part.added':
      case 'response.content_part.done': {
        const part = isRecord(root.part) ? root.part : undefined
        if (part?.type === 'refusal') return this.refuse()
        return []
      }
      default:
        // reasoning/summary, created/in_progress, annotations: intentionally
        // ignored so only answer text reaches the card.
        return []
    }
  }
}
