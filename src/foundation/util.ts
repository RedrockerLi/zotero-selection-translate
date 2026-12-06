import { LIMITS } from './constants'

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

interface AbortControllerWindow {
  AbortController?: AbortControllerCtor
}

function abortControllerFromWindow(candidate: unknown): AbortControllerCtor | undefined {
  if (!candidate || typeof candidate !== 'object') return undefined
  try {
    const ctor = (candidate as AbortControllerWindow).AbortController
    return typeof ctor === 'function' ? ctor : undefined
  }
  catch {
    // A window that is closing can deny property access.
    return undefined
  }
}

/**
 * Zotero's plugin sandbox does not expose AbortController, and Gecko 140 only
 * creates `Services.appShell.hiddenDOMWindow` on macOS. Resolve the constructor
 * from a live Zotero window instead, lazily, so startup before the main window
 * exists still works.
 */
function getAbortControllerCtor(): AbortControllerCtor | undefined {
  const scope = globalThis as unknown as {
    AbortController?: AbortControllerCtor
    Zotero?: {
      getMainWindow?: () => unknown
      getMainWindows?: () => unknown[]
    }
  }
  if (typeof scope.AbortController === 'function') return scope.AbortController

  const windows: unknown[] = []
  try {
    const zotero = scope.Zotero
    if (zotero && typeof zotero.getMainWindow === 'function') {
      windows.push(zotero.getMainWindow())
    }
    if (zotero && typeof zotero.getMainWindows === 'function') {
      const all = zotero.getMainWindows()
      if (Array.isArray(all)) windows.push(...all)
    }
  }
  catch {
    // No Zotero global, or no window available yet.
  }
  try {
    const services = typeof Services !== 'undefined' ? Services : undefined
    const wm = services?.wm as { getMostRecentWindow?: (type: string) => unknown } | undefined
    if (wm && typeof wm.getMostRecentWindow === 'function') {
      windows.push(wm.getMostRecentWindow('navigator:browser'))
    }
    // On non-macOS this getter throws; the candidate loop skips it.
    windows.push(services?.appShell?.hiddenDOMWindow)
  }
  catch {
    // No window service in this environment.
  }

  for (const window of windows) {
    const ctor = abortControllerFromWindow(window)
    if (ctor) return ctor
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
  if (typeof error === 'string') return error
  if (error && typeof error === 'object') {
    try {
      // Duck typing catches chrome-realm errors whose `instanceof Error` is
      // false across compartments and would otherwise serialize to `{}`.
      const record = error as { message?: unknown; name?: unknown }
      if (typeof record.message === 'string' && record.message.trim() !== '') {
        return record.message
      }
      if (typeof record.name === 'string' && record.name.trim() !== '') {
        return record.name
      }
    }
    catch {
      // Property access can be denied for a window object that is closing.
    }
  }
  try {
    const json = JSON.stringify(error)
    if (typeof json === 'string' && json !== '' && json !== '{}') return json
  }
  catch {
    // Circular or non-serializable values fall through to String().
  }
  try {
    return String(error)
  }
  catch {
    return 'unknown error'
  }
}

const SECRET_QUERY = /([?&](?:key|api[_-]?key)=)[^&\s]+/gi
const SECRET_HEADER = /(Bearer\s+)\S+/gi
const SECRET_JSON = /("(?:api[_-]?key|key)"\s*:\s*")[^"]+/gi

/** Single-line, truncated error text with common credential patterns redacted. */
export function describeError(error: unknown): string {
  const text = messageOf(error).replace(/\s+/g, ' ').trim()
  return truncate(
    text
      .replace(SECRET_QUERY, '$1***')
      .replace(SECRET_HEADER, '$1***')
      .replace(SECRET_JSON, '$1***'),
    LIMITS.maxDetailChars,
  )
}
