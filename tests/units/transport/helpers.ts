import { expect } from 'vitest'
import { PluginError } from '../../../src/foundation/errors'
import type { Logger } from '../../../src/foundation/ports'
import type { StreamRequestSpec } from '../../../src/foundation/types'

export interface LoggedEvent {
  level: string
  event: string
  fields?: Record<string, unknown>
}

export function appOf(error: unknown): PluginError['app'] {
  expect(error).toBeInstanceOf(PluginError)
  return (error as PluginError).app
}

export function captureLogger(): { logger: Logger; events: LoggedEvent[] } {
  const events: LoggedEvent[] = []
  const record = (level: string) => (event: string, fields?: Record<string, unknown>) => {
    events.push({ level, event, fields })
  }
  const logger: Logger = {
    debug: record('debug'),
    info: record('info'),
    warn: record('warn'),
    error: record('error'),
  }
  return { logger, events }
}

export function streamSpec(
  url: string,
  extra: Partial<StreamRequestSpec> = {},
): StreamRequestSpec {
  return {
    method: 'POST',
    url,
    headers: { 'Content-Type': 'application/json' },
    body: '{"stream":true}',
    connectTimeoutMs: 20_000,
    idleTimeoutMs: 30_000,
    totalTimeoutMs: 300_000,
    ...extra,
  }
}

export function streamBody(chunks: Uint8Array[]): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk)
      controller.close()
    },
  })
}

export function fetchResponse(
  chunks: Uint8Array[],
  status = 200,
  headers: Record<string, string> = { 'content-type': 'text/event-stream' },
): Response {
  return new Response(streamBody(chunks), { status, headers })
}
