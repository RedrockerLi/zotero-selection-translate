import type {
  CacheService,
  CredentialsService,
  HttpTransport,
  MwTools,
} from '../../../src/foundation/interfaces'
import type {
  CacheStats,
  CredentialName,
  CredentialStatus,
  DictionaryLookup,
  RequestSpec,
} from '../../../src/foundation/types'
import { utf8Bytes } from '../../../src/foundation/util'
import { FakeHttp, FakeXhr } from '../../helpers/fake-http'

export interface FakeTransport extends HttpTransport {
  readonly specs: RequestSpec[]
}

/** 把 FakeHttp（Zotero.HTTP 形态）适配为 HttpTransport，并记录 RequestSpec。 */
export function createFakeTransport(http: FakeHttp): FakeTransport {
  const specs: RequestSpec[] = []
  return {
    specs,
    async request(spec: RequestSpec) {
      specs.push({ ...spec })
      const signal = spec.signal
      let cancelRequest: (() => void) | null = null
      const onAbort = (): void => cancelRequest?.()
      if (signal) {
        if (signal.aborted) onAbort()
        else signal.addEventListener('abort', onAbort, { once: true })
      }
      try {
        const xhr = await http.request(spec.method, spec.url, {
          responseType: spec.responseType,
          timeout: spec.timeoutMs,
          maxResponseBytes: spec.maxResponseBytes,
          cancellerReceiver: (cancel: () => void) => {
            cancelRequest = cancel
            if (signal?.aborted) cancel()
          },
        })
        const headers = parseHeaders(xhr)
        if (spec.responseType === 'arraybuffer') {
          const bytes = toBytes(xhr)
          if (spec.maxResponseBytes !== undefined && bytes.byteLength > spec.maxResponseBytes) {
            throw responseTooLargeError()
          }
          return { status: xhr.status, headers, bytes }
        }
        const text = xhr.responseText
        if (spec.maxResponseBytes !== undefined && utf8Bytes(text) > spec.maxResponseBytes) {
          throw responseTooLargeError()
        }
        return { status: xhr.status, headers, text }
      }
      finally {
        signal?.removeEventListener('abort', onAbort)
      }
    },
    stream() {
      throw new Error('stream is not used by the dictionary service')
    },
  }
}

export class FakeCache implements CacheService {
  readonly fresh = new Map<string, DictionaryLookup>()
  readonly stale = new Map<string, DictionaryLookup>()
  readonly puts: Array<{ query: string; lookup: DictionaryLookup; ttlMs: number | null }> = []
  readonly getLookupCalls: string[] = []
  readonly getStaleCalls: string[] = []
  failGetLookup = false
  failGetStale = false
  failPut = false

  async ready(): Promise<void> {}

  async getLookup(query: string): Promise<DictionaryLookup | null> {
    this.getLookupCalls.push(query)
    if (this.failGetLookup) throw new Error('lookup cache read failed')
    return this.fresh.get(query) ?? null
  }

  async getStaleLookup(query: string): Promise<DictionaryLookup | null> {
    this.getStaleCalls.push(query)
    if (this.failGetStale) throw new Error('stale cache read failed')
    return this.stale.get(query) ?? null
  }

  async putLookup(
    query: string,
    lookup: DictionaryLookup,
    ttlMs: number | null,
  ): Promise<void> {
    if (this.failPut) throw new Error('lookup cache write failed')
    this.puts.push({ query, lookup, ttlMs })
    this.stale.set(query, lookup)
    if (ttlMs === null || ttlMs > 0) this.fresh.set(query, lookup)
  }

  async getAudio(): Promise<{ mime: string; bytes: Uint8Array } | null> {
    return null
  }

  async putAudio(): Promise<void> {}

  async stats(): Promise<CacheStats> {
    return {
      lookups: { entries: this.fresh.size, bytes: 0 },
      audio: { entries: 0, bytes: 0 },
      available: true,
    }
  }

  async clearLookups(): Promise<void> {
    this.fresh.clear()
    this.stale.clear()
  }

  async clearAudio(): Promise<void> {}

  async close(): Promise<void> {}
}

export class FakeCredentials implements CredentialsService {
  mwKey: string | null
  failure: Error | null = null
  readonly getCalls: CredentialName[] = []

  constructor(mwKey: string | null = 'mw-test-key') {
    this.mwKey = mwKey
  }

  async get(name: CredentialName): Promise<string | null> {
    this.getCalls.push(name)
    if (this.failure) throw this.failure
    return name === 'mw' ? this.mwKey : null
  }

  async set(name: CredentialName, secret: string): Promise<CredentialStatus> {
    if (name === 'mw') this.mwKey = secret
    return this.status(name)
  }

  async clear(name: CredentialName): Promise<void> {
    if (name === 'mw') this.mwKey = null
  }

  async status(_name: CredentialName): Promise<CredentialStatus> {
    return {
      configured: this.mwKey !== null,
      backend: 'memory',
      sessionOnly: true,
    }
  }

  async clearAll(): Promise<void> {
    this.mwKey = null
  }

  dispose(): void {}
}

/** 词典服务只依赖 MwTools.normalize；其余方法为不会调用的占位。 */
export function createFakeMwTools(normalize: MwTools['normalize']): MwTools {
  return {
    normalize,
    buildReference: () => null,
    assemble: () => {
      throw new Error('assemble is not used by the dictionary service')
    },
    assemblePlain: () => {
      throw new Error('assemblePlain is not used by the dictionary service')
    },
    pronunciationUrl: () => undefined,
    isPronunciationUrl: () => false,
  }
}

export function sampleLookup(
  query: string,
  overrides: Partial<DictionaryLookup> = {},
): DictionaryLookup {
  return {
    query,
    candidates: [
      {
        entryId: 'go:1',
        lemma: 'go',
        partOfSpeech: 'verb',
        ipa: '/goʊ/',
        audio: 'go001',
        senses: [{ id: 'go:1#0', definition: 'to move or travel to a place' }],
      },
    ],
    fetchedAt: 777,
    ...overrides,
  }
}

export function timeoutError(): Error {
  const error = new Error('Request timed out')
  error.name = 'TimeoutError'
  return error
}

export function responseTooLargeError(): Error {
  const error = new Error('response exceeds maxResponseBytes')
  error.name = 'ResponseTooLargeError'
  return error
}

function parseHeaders(xhr: FakeXhr): Record<string, string> {
  const headers: Record<string, string> = {}
  for (const line of xhr.getAllResponseHeaders().split('\r\n')) {
    const index = line.indexOf(':')
    if (index <= 0) continue
    headers[line.slice(0, index).trim().toLowerCase()] = line.slice(index + 1).trim()
  }
  return headers
}

function toBytes(xhr: FakeXhr): Uint8Array {
  const response = xhr.response
  if (response instanceof ArrayBuffer) return new Uint8Array(response)
  if (response instanceof Uint8Array) return response
  return new TextEncoder().encode(xhr.responseText)
}
