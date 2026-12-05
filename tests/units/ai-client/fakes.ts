import { PluginError } from '../../../src/foundation/errors'
import type {
  AiProtocolAdapter,
  AiProtocolRegistry,
  HttpTransport,
  SseParser,
  StreamDecoder,
  StreamSignal,
} from '../../../src/foundation/interfaces'
import type { Logger } from '../../../src/foundation/ports'
import type {
  AiConfig,
  AiProtocol,
  ErrorShape,
  RequestSpec,
  SseEvent,
  StreamRequestSpec,
} from '../../../src/foundation/types'

export const CONFIG: AiConfig = {
  protocol: 'openai-chat',
  baseUrl: 'https://api.test/v1',
  model: 'test-model',
  apiKey: 'secret-api-key',
}

export interface StreamHandlers {
  onChunk(text: string): void
  onFirstByte?(): void
  onStatus?(status: number): void
}

export interface FakeResponse {
  status: number
  headers: Record<string, string>
  text?: string
  bytes?: Uint8Array
}

export function response(status = 200, text = '{}'): FakeResponse {
  return { status, headers: {}, text }
}

/** One SSE frame carrying a single data line. */
export function sseChunk(data: string): string {
  return `data: ${data}\n\n`
}

export class FakeStreamHandle {
  readonly done: Promise<void>
  cancelCount = 0
  cancelled = false
  private resolveDone!: () => void
  private rejectDone!: (error: unknown) => void

  constructor(
    readonly spec: StreamRequestSpec,
    readonly handlers: StreamHandlers,
  ) {
    this.done = new Promise<void>((resolve, reject) => {
      this.resolveDone = resolve
      this.rejectDone = reject
    })
    // The client always observes `done`; this keeps abandoned handles quiet.
    this.done.catch(() => {})
  }

  push(text: string): void {
    this.handlers.onChunk(text)
  }

  firstByte(): void {
    this.handlers.onFirstByte?.()
  }

  status(code: number): void {
    this.handlers.onStatus?.(code)
  }

  finish(): void {
    this.resolveDone()
  }

  fail(error: unknown): void {
    this.rejectDone(error)
  }

  cancel(): void {
    this.cancelCount += 1
    this.cancelled = true
    this.rejectDone(new Error('transport cancelled'))
  }
}

export class FakeTransport implements HttpTransport {
  readonly requests: RequestSpec[] = []
  readonly streams: FakeStreamHandle[] = []
  requestImpl: ((spec: RequestSpec) => Promise<FakeResponse>) | null = null
  streamImpl: ((spec: StreamRequestSpec, handlers: StreamHandlers) => FakeStreamHandle) | null = null

  async request(spec: RequestSpec): Promise<FakeResponse> {
    this.requests.push(spec)
    if (this.requestImpl) return this.requestImpl(spec)
    return response()
  }

  stream(
    spec: StreamRequestSpec,
    handlers: StreamHandlers,
  ): { cancel(): void; done: Promise<void> } {
    const handle = this.streamImpl
      ? this.streamImpl(spec, handlers)
      : new FakeStreamHandle(spec, handlers)
    this.streams.push(handle)
    return handle
  }

  get lastStream(): FakeStreamHandle {
    const handle = this.streams[this.streams.length - 1]
    if (!handle) throw new Error('no stream was started')
    return handle
  }
}

export interface BuildCall {
  config: AiConfig
  prompt: string
  purpose: 'word' | 'sentence' | 'test'
  stream: boolean
}

export class FakeAdapter implements AiProtocolAdapter {
  readonly protocol: AiProtocol = 'openai-chat'
  readonly builds: BuildCall[] = []
  request: RequestSpec = {
    method: 'POST',
    url: 'https://api.test/v1/chat/completions',
    headers: { 'Content-Type': 'application/json' },
    body: '{"model":"test-model"}',
    responseType: 'text',
  }
  extract: (outer: unknown) => { text: string; truncated: boolean } = () => ({
    text: 'answer',
    truncated: false,
  })
  extractError: unknown = null
  decoder: StreamDecoder = new FakeDecoder()

  buildRequest(
    config: AiConfig,
    prompt: string,
    purpose: 'word' | 'sentence' | 'test',
    stream: boolean,
  ): RequestSpec {
    this.builds.push({ config, prompt, purpose, stream })
    return { ...this.request }
  }

  extractText(outer: unknown): { text: string; truncated: boolean } {
    if (this.extractError) throw this.extractError
    return this.extract(outer)
  }

  createStreamDecoder(): StreamDecoder {
    return this.decoder
  }
}

export function sampleErrorShape(
  code = 'ai-server',
  messageKey: ErrorShape['messageKey'] = 'error-ai-server',
): ErrorShape {
  return {
    stage: 'stream',
    code,
    retryable: true,
    retryScope: 'ai',
    messageKey,
  }
}

/** Interprets `data:` payloads as a tiny script: delta:<text>, done, ... */
export class FakeDecoder implements StreamDecoder {
  readonly events: SseEvent[] = []
  endSignals: StreamSignal[] = []
  pushImpl: ((event: SseEvent) => StreamSignal[]) | null = null
  endCount = 0

  push(event: SseEvent): StreamSignal[] {
    this.events.push(event)
    if (this.pushImpl) return this.pushImpl(event)
    const data = event.data
    if (data.startsWith('delta:')) return [{ kind: 'delta', text: data.slice(6) }]
    switch (data) {
      case 'done':
        return [{ kind: 'done' }]
      case 'truncated':
        return [{ kind: 'truncated' }]
      case 'refused':
        return [{ kind: 'refused' }]
      case 'error':
        return [{ kind: 'error', error: sampleErrorShape() }]
      default:
        return []
    }
  }

  end(): StreamSignal[] {
    this.endCount += 1
    return this.endSignals
  }
}

/** Minimal SSE frame parser: blank-line separated `data:` lines. */
export class SimpleSseParser implements SseParser {
  private buffer = ''

  feed(chunk: string): SseEvent[] {
    this.buffer += chunk
    const events: SseEvent[] = []
    let boundary = this.buffer.indexOf('\n\n')
    while (boundary >= 0) {
      const frame = this.buffer.slice(0, boundary)
      this.buffer = this.buffer.slice(boundary + 2)
      const data = dataOf(frame)
      if (data !== null) events.push({ data })
      boundary = this.buffer.indexOf('\n\n')
    }
    return events
  }

  end(): SseEvent[] {
    const frame = this.buffer
    this.buffer = ''
    if (!frame.trim()) return []
    const data = dataOf(frame)
    return data === null ? [] : [{ data }]
  }
}

function dataOf(frame: string): string | null {
  const lines = frame
    .split('\n')
    .filter(line => line.startsWith('data:'))
    .map(line => line.slice(5).replace(/^ /, ''))
  return lines.length ? lines.join('\n') : null
}

export class SseFactory {
  readonly parsers: SseParser[] = []
  readonly make = (): SseParser => {
    const parser = new SimpleSseParser()
    this.parsers.push(parser)
    return parser
  }
}

export class FakeLogger implements Logger {
  readonly entries: Array<{ level: string; event: string; fields?: Record<string, unknown> }> = []

  debug(event: string, fields?: Record<string, unknown>): void {
    this.entries.push({ level: 'debug', event, fields })
  }

  info(event: string, fields?: Record<string, unknown>): void {
    this.entries.push({ level: 'info', event, fields })
  }

  warn(event: string, fields?: Record<string, unknown>): void {
    this.entries.push({ level: 'warn', event, fields })
  }

  error(event: string, fields?: Record<string, unknown>): void {
    this.entries.push({ level: 'error', event, fields })
  }

  text(): string {
    return JSON.stringify(this.entries)
  }
}

export function registryOf(adapter: AiProtocolAdapter): AiProtocolRegistry {
  return { get: () => adapter }
}

export async function pluginErrorOf(promise: Promise<unknown>): Promise<PluginError> {
  try {
    await promise
  }
  catch (error) {
    if (!(error instanceof PluginError)) throw error
    return error
  }
  throw new Error('Expected the promise to reject')
}

/** Let pending promise callbacks run without advancing fake time. */
export async function flushMicrotasks(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
}
