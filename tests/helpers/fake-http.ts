import type { XhrLike } from '../../src/foundation/ports'

export class CancelledError extends Error {
  constructor(message = 'Request cancelled') {
    super(message)
    this.name = 'CancelledException'
  }
}

export class NetworkError extends Error {
  constructor(message = 'Network error') {
    super(message)
    this.name = 'NetworkError'
  }
}

export interface FakeRequestRecord {
  method: string
  url: string
  options: Record<string, unknown>
}

export interface FakeStreamReply {
  chunks?: string[]
  chunkDelayMs?: number
  status?: number
  headers?: Record<string, string>
  manual?: boolean
  failAfterChunks?: number
  failWith?: Error
}

export interface FakeReply {
  status?: number
  body?: string
  bytes?: Uint8Array
  headers?: Record<string, string>
  networkError?: Error
  delayMs?: number
  hang?: boolean
  stream?: FakeStreamReply
}

export type FakeMatcher = string | RegExp | ((url: string) => boolean)

export class FakeXhr implements XhrLike {
  status = 0
  responseText = ''
  response: unknown = null
  readyState = 0
  aborted = false
  onprogress: ((event: unknown) => void) | null = null
  onloadend: ((event: unknown) => void) | null = null
  private readonly headers: Record<string, string>

  constructor(headers: Record<string, string> = {}) {
    this.headers = Object.fromEntries(
      Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]),
    )
  }

  getResponseHeader(name: string): string | null {
    const value = this.headers[name.toLowerCase()]
    return value === undefined ? null : value
  }

  getAllResponseHeaders(): string {
    return Object.entries(this.headers)
      .map(([key, value]) => `${key}: ${value}`)
      .join('\r\n')
  }
}

export interface FakeStreamController {
  xhr: FakeXhr
  push(text: string): void
  finish(status?: number): void
  fail(error: Error): void
  cancel(): void
}

export class FakeHttp {
  readonly requests: FakeRequestRecord[] = []
  lastStream: FakeStreamController | null = null
  private readonly routes: Array<{ matcher: FakeMatcher; reply: FakeReply }> = []

  constructor(routes: Array<{ matcher: FakeMatcher; reply: FakeReply }> = []) {
    this.routes.push(...routes)
  }

  route(matcher: FakeMatcher, reply: FakeReply): this {
    this.routes.push({ matcher, reply })
    return this
  }

  reset(): void {
    this.requests.length = 0
    this.routes.length = 0
    this.lastStream = null
  }

  count(match: string | RegExp): number {
    return this.requests.filter(request => matches(match, request.url)).length
  }

  private find(url: string): FakeReply | undefined {
    for (let index = this.routes.length - 1; index >= 0; index -= 1) {
      const route = this.routes[index]
      if (route && matches(route.matcher, url)) return route.reply
    }
    return undefined
  }

  readonly request = async (
    method: string,
    url: string,
    options: Record<string, unknown> = {},
  ): Promise<FakeXhr> => {
    this.requests.push({ method, url, options })
    const reply = this.find(url) ?? { status: 404, body: 'not found' }
    if (reply.stream) return this.startStream(url, options, reply, reply.stream)
    await delay(reply.delayMs ?? 0)
    if (reply.networkError) throw reply.networkError
    if (reply.hang) {
      return new Promise<FakeXhr>((_resolve, reject) => {
        const receiver = options.cancellerReceiver
        if (typeof receiver === 'function') {
          receiver(() => reject(new CancelledError()))
        }
      })
    }
    const xhr = new FakeXhr(reply.headers)
    xhr.status = reply.status ?? 200
    xhr.responseText = reply.body ?? ''
    xhr.response = reply.bytes ? reply.bytes.buffer : xhr.responseText
    xhr.readyState = 4
    return xhr
  }

  private startStream(
    url: string,
    options: Record<string, unknown>,
    reply: FakeReply,
    stream: FakeStreamReply,
  ): Promise<FakeXhr> {
    const xhr = new FakeXhr({
      'content-type': 'text/event-stream',
      ...(stream.headers ?? {}),
      ...(reply.headers ?? {}),
    })
    xhr.status = stream.status ?? reply.status ?? 200
    xhr.readyState = 1
    const observer = options.requestObserver
    if (typeof observer === 'function') observer(xhr)

    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let resolveRequest!: (value: FakeXhr) => void
    let rejectRequest!: (reason?: unknown) => void
    const promise = new Promise<FakeXhr>((resolve, reject) => {
      resolveRequest = resolve
      rejectRequest = reject
    })

    const cleanup = () => {
      settled = true
      if (timer) clearTimeout(timer)
    }
    const controller: FakeStreamController = {
      xhr,
      push: (text) => {
        if (settled || xhr.aborted) return
        xhr.responseText += text
        xhr.onprogress?.({ loaded: xhr.responseText.length })
      },
      finish: (status) => {
        if (settled) return
        cleanup()
        if (status !== undefined) xhr.status = status
        xhr.readyState = 4
        xhr.onloadend?.({})
        resolveRequest(xhr)
      },
      fail: (error) => {
        if (settled) return
        cleanup()
        xhr.readyState = 4
        rejectRequest(error)
      },
      cancel: () => {
        if (settled) return
        cleanup()
        xhr.aborted = true
        xhr.readyState = 4
        rejectRequest(new CancelledError())
      },
    }
    this.lastStream = controller

    const receiver = options.cancellerReceiver
    if (typeof receiver === 'function') receiver(() => controller.cancel())

    if (!stream.manual) {
      const chunks = stream.chunks ?? []
      const delayMs = stream.chunkDelayMs ?? 0
      let index = 0
      const step = () => {
        if (settled || xhr.aborted) return
        if (stream.failAfterChunks !== undefined && index >= stream.failAfterChunks) {
          controller.fail(stream.failWith ?? new NetworkError())
          return
        }
        const chunk = chunks[index]
        if (chunk === undefined) {
          controller.finish()
          return
        }
        index += 1
        controller.push(chunk)
        timer = setTimeout(step, delayMs)
      }
      timer = setTimeout(step, delayMs)
    }

    return promise
  }
}

function matches(matcher: FakeMatcher, url: string): boolean {
  if (typeof matcher === 'string') return url.includes(matcher)
  if (matcher instanceof RegExp) return matcher.test(url)
  return matcher(url)
}

export function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

export async function waitFor(
  predicate: () => boolean,
  options: { timeoutMs?: number; intervalMs?: number } = {},
): Promise<void> {
  const timeoutMs = options.timeoutMs ?? 2000
  const intervalMs = options.intervalMs ?? 5
  const start = Date.now()
  for (;;) {
    if (predicate()) return
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timed out')
    await delay(intervalMs)
  }
}
