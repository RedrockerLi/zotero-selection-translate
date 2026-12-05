export function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

export function truncate(value: string, max: number): string {
  return value.length > max ? value.slice(0, max) : value
}

export function utf8Bytes(value: string): number {
  return new TextEncoder().encode(value).length
}

export function clamp(value: number, min: number, max: number): number {
  if (max < min) return min
  return Math.min(Math.max(value, min), max)
}

export function strictJsonParse(text: string): unknown {
  return JSON.parse(text)
}

export interface Deferred<T> {
  promise: Promise<T>
  resolve(value: T | PromiseLike<T>): void
  reject(reason?: unknown): void
}

export function deferred<T>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

type AbortControllerCtor = new () => AbortController

function getAbortControllerCtor(): AbortControllerCtor | undefined {
  const globalCtor = (globalThis as unknown as { AbortController?: AbortControllerCtor }).AbortController
  if (globalCtor) return globalCtor
  try {
    const services = typeof Services !== 'undefined' ? Services : undefined
    const hidden = services?.appShell?.hiddenDOMWindow
    if (hidden?.AbortController) return hidden.AbortController as AbortControllerCtor
  }
  catch {
    // ignore unavailable hidden window
  }
  return undefined
}

export function createAbortController(): AbortController {
  const ctor = getAbortControllerCtor()
  if (!ctor) throw new Error('AbortController is unavailable')
  return new ctor()
}

export function anySignal(signals: Array<AbortSignal | undefined | null>): AbortSignal {
  const active = signals.filter((signal): signal is AbortSignal => !!signal)
  if (!active.length) return createAbortController().signal
  if (active.length === 1) return active[0]
  const abortSignal = (globalThis as unknown as { AbortSignal?: typeof AbortSignal }).AbortSignal
    ?? (typeof AbortSignal !== 'undefined' ? AbortSignal : undefined)
  if (abortSignal && typeof (abortSignal as unknown as { any?: unknown }).any === 'function') {
    return (abortSignal as unknown as { any: (s: AbortSignal[]) => AbortSignal }).any(active)
  }
  const controller = createAbortController()
  const listeners: Array<{ signal: AbortSignal; listener: () => void }> = []
  const cleanup = () => {
    for (const { signal, listener } of listeners) signal.removeEventListener('abort', listener)
    listeners.length = 0
  }
  const abort = () => {
    cleanup()
    controller.abort(active.find(signal => signal.aborted)?.reason)
  }
  if (active.some(signal => signal.aborted)) {
    abort()
    return controller.signal
  }
  for (const signal of active) {
    const listener = () => abort()
    signal.addEventListener('abort', listener, { once: true })
    listeners.push({ signal, listener })
  }
  return controller.signal
}

/** Single-pass literal substitution; replacement values are never re-expanded. */
export function replaceTemplateVariables(
  template: string,
  variables: Record<string, string>,
): string {
  return template.replace(/\{\{([a-z_]+)\}\}/g, (_match, name: string) =>
    Object.prototype.hasOwnProperty.call(variables, name) ? variables[name] ?? '' : '')
}

export function isAborted(signal: AbortSignal | undefined | null): boolean {
  return !!signal?.aborted
}

let tokenCounter = 0

export function createToken(prefix = 'ztr'): string {
  tokenCounter += 1
  const cryptoObject = (globalThis as unknown as { crypto?: { randomUUID?: () => string } }).crypto
  const random = typeof cryptoObject?.randomUUID === 'function'
    ? cryptoObject.randomUUID()
    : Math.random().toString(36).slice(2)
  return `${prefix}-${tokenCounter}-${random}`
}

export function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  try {
    return JSON.stringify(error)
  }
  catch {
    return String(error)
  }
}
