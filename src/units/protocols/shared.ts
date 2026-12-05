import { LIMITS, MAX_TOKENS } from '../../foundation/constants'
import { isPluginError } from '../../foundation/errors'
import type { StreamDecoder, StreamSignal } from '../../foundation/interfaces'
import type { RequestSpec, SseEvent } from '../../foundation/types'
import { isRecord } from '../../foundation/util'
import { createAiError, providerError } from './errors'
import type { AiErrorKind, AiErrorStage } from './errors'

export type ProtocolPurpose = 'word' | 'sentence' | 'test'

/** max_tokens per request purpose (TECHNICAL 7.1). */
export function maxTokensFor(purpose: ProtocolPurpose): number {
  return MAX_TOKENS[purpose]
}

/** Join the saved base URL (trailing slash already stripped) with a suffix. */
export function endpointUrl(baseUrl: string, suffix: string): string {
  return `${baseUrl.replace(/\/+$/, '')}${suffix}`
}

/** JSON content type plus the SSE accept header for streaming requests. */
export function jsonHeaders(stream: boolean): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (stream) headers.Accept = 'text/event-stream'
  return headers
}

/** A POST JSON request with the protocol-level response size ceiling. */
export function jsonRequest(
  url: string,
  headers: Record<string, string>,
  body: unknown,
): RequestSpec {
  return {
    method: 'POST',
    url,
    headers,
    body: JSON.stringify(body),
    responseType: 'text',
    maxResponseBytes: LIMITS.maxResponseBytes,
  }
}

export function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

export function asArray(value: unknown): unknown[] | undefined {
  return Array.isArray(value) ? value : undefined
}

/**
 * Value is present in a protocol-relevant sense. Empty arrays/objects are
 * treated as absent, matching providers that serialize unused fields as `[]`
 * or `{}`.
 */
export function hasValue(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0
  if (isRecord(value)) return Object.keys(value).length > 0
  return value !== undefined && value !== null
}

export function requireRecord(
  value: unknown,
  detail: string,
  stage: AiErrorStage = 'ai',
): Record<string, unknown> {
  if (!isRecord(value)) throw createAiError('invalid-json', stage, detail)
  return value
}

export function requireArray(
  value: unknown,
  detail: string,
  stage: AiErrorStage = 'ai',
): unknown[] {
  const array = asArray(value)
  if (!array) throw createAiError('invalid-json', stage, detail)
  return array
}

/** Concatenate collected text and reject empty/whitespace-only output. */
export function requireText(
  parts: readonly string[],
  detail: string,
  stage: AiErrorStage = 'ai',
): string {
  const text = parts.join('')
  if (!text.trim()) throw createAiError('invalid-json', stage, detail)
  return text
}

/**
 * Shared SSE decoder skeleton. Protocol decoders interpret their own event
 * shapes and use the protected helpers to append text and emit terminal
 * signals. A finish marker missing on a normally closed stream is treated as
 * completion when text arrived; an empty stream is an error.
 */
export abstract class BaseStreamDecoder implements StreamDecoder {
  private readonly parts: string[] = []
  private terminal = false

  push(event: SseEvent): StreamSignal[] {
    if (this.terminal) return []
    const raw = typeof event.data === 'string' ? event.data : ''
    const data = raw.trim()
    if (!data) return []
    if (data === '[DONE]') return this.complete()

    let parsed: unknown
    try {
      parsed = JSON.parse(data)
    }
    catch {
      return this.fail('invalid-json', 'stream frame is not valid JSON')
    }

    try {
      return this.handle(parsed, event)
    }
    catch (error) {
      // Helpers may throw PluginError for structural failures; never let an
      // exception escape into the transport loop.
      if (isPluginError(error)) {
        this.terminal = true
        return [{ kind: 'error', error: error.app }]
      }
      return this.fail('invalid-json', 'stream frame could not be decoded')
    }
  }

  end(): StreamSignal[] {
    if (this.terminal) return []
    if (this.collectedText().trim()) {
      this.terminal = true
      return [{ kind: 'done' }]
    }
    return this.fail('invalid-json', 'stream ended without text')
  }

  /** Interpret one parsed JSON SSE payload. */
  protected abstract handle(parsed: unknown, event: SseEvent): StreamSignal[]

  protected appendText(text: string): StreamSignal[] {
    if (!text) return []
    this.parts.push(text)
    return [{ kind: 'delta', text }]
  }

  protected collectedText(): string {
    return this.parts.join('')
  }

  protected hasText(): boolean {
    return this.collectedText().trim().length > 0
  }

  protected complete(): StreamSignal[] {
    if (!this.hasText()) {
      return this.fail('invalid-json', 'stream completed without text')
    }
    this.terminal = true
    return [{ kind: 'done' }]
  }

  protected truncate(): StreamSignal[] {
    this.terminal = true
    return [{ kind: 'truncated' }]
  }

  protected refuse(): StreamSignal[] {
    this.terminal = true
    return [{ kind: 'refused' }]
  }

  protected fail(kind: AiErrorKind, detail?: string): StreamSignal[] {
    this.terminal = true
    return [
      {
        kind: 'error',
        error: createAiError(kind, 'stream', detail).app,
      },
    ]
  }

  protected failFromError(value: unknown): StreamSignal[] {
    this.terminal = true
    return [{ kind: 'error', error: providerError(value, 'stream').app }]
  }
}
