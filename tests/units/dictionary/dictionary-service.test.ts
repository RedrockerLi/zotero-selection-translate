import { describe, expect, it, vi } from 'vitest'
import { DICTIONARY, ERROR_CODES, LIMITS, TIME } from '../../../src/foundation/constants'
import { createError, isCancelled, isPluginError } from '../../../src/foundation/errors'
import type { HttpTransport, MwTools } from '../../../src/foundation/interfaces'
import type { Clock, Logger } from '../../../src/foundation/ports'
import type { DictionaryLookup, RequestSpec } from '../../../src/foundation/types'
import { createDictionaryService } from '../../../src/units/dictionary'
import { FakeClock } from '../../helpers/fake-clock'
import {
  FakeHttp,
  NetworkError,
  waitFor,
  type FakeMatcher,
  type FakeReply,
} from '../../helpers/fake-http'
import { mwSuggestions, mwWentResponse } from '../../helpers/fixtures'
import {
  FakeCache,
  FakeCredentials,
  createFakeMwTools,
  createFakeTransport,
  sampleLookup,
  timeoutError,
} from './helpers'

const OK_BODY = JSON.stringify(mwWentResponse)

interface SetupOptions {
  key?: string | null
  normalize?: MwTools['normalize']
  cache?: FakeCache
  credentials?: FakeCredentials
  clock?: Clock
  logger?: Logger
  transport?: HttpTransport
  routes?: Array<{ matcher: FakeMatcher; reply: FakeReply }>
}

function setup(options: SetupOptions = {}) {
  const http = new FakeHttp(options.routes)
  const transport = options.transport ?? createFakeTransport(http)
  const cache = options.cache ?? new FakeCache()
  const credentials = options.credentials
    ?? new FakeCredentials(options.key === undefined ? 'mw-test-key' : options.key)
  const normalize = options.normalize ?? ((query: string) => sampleLookup(query))
  const mw = createFakeMwTools(normalize)
  const clock = options.clock ?? new FakeClock()
  const service = createDictionaryService({
    http: transport,
    cache,
    credentials,
    mw,
    clock,
    ...(options.logger ? { logger: options.logger } : {}),
  })
  return { http, transport, cache, credentials, mw, clock, service }
}

function signal(): AbortSignal {
  return new AbortController().signal
}

function okRoute(body: string = OK_BODY): { matcher: FakeMatcher; reply: FakeReply } {
  return { matcher: 'dictionaryapi.com', reply: { status: 200, body } }
}

describe('dictionary service: gating and cache', () => {
  it.each([null, '', '   '])('returns not-configured for MW key %j', async (key) => {
    const { http, cache, service } = setup({ key })
    const result = await service.lookup('went', signal())
    expect(result).toEqual({
      status: 'not-configured',
      available: false,
      lookup: null,
      retryable: false,
      source: 'none',
      messageKey: 'note-dictionary-no-key',
    })
    expect(http.requests).toHaveLength(0)
    expect(cache.getLookupCalls).toHaveLength(0)
    expect(cache.puts).toHaveLength(0)
  })

  it('treats a credential store failure as not-configured', async () => {
    const credentials = new FakeCredentials('mw-test-key')
    credentials.failure = new Error('credential store unavailable')
    const { http, service } = setup({ credentials })
    const result = await service.lookup('went', signal())
    expect(result.status).toBe('not-configured')
    expect(result.retryable).toBe(false)
    expect(http.requests).toHaveLength(0)
  })

  it('returns an empty query as no-entry without a network request', async () => {
    const { http, cache, service } = setup()
    const result = await service.lookup('   ', signal())
    expect(result).toMatchObject({
      status: 'no-entry',
      available: false,
      retryable: false,
      source: 'none',
      lookup: null,
      messageKey: 'note-dictionary-no-entry',
    })
    expect(http.requests).toHaveLength(0)
    expect(cache.puts).toHaveLength(0)
  })

  it('returns a cached positive lookup without touching the network', async () => {
    const cache = new FakeCache()
    cache.fresh.set('went', sampleLookup('went', { fetchedAt: 123 }))
    const { http, service } = setup({ cache })
    const result = await service.lookup('  WENT  ', signal())
    expect(result).toMatchObject({
      status: 'hit',
      available: true,
      source: 'cache',
      retryable: false,
      messageKey: 'card-attribution',
    })
    expect(result.lookup?.query).toBe('went')
    expect(result.lookup?.fetchedAt).toBe(123)
    expect(result.lookup?.candidates[0]?.lemma).toBe('go')
    expect(http.requests).toHaveLength(0)
    expect(cache.puts).toHaveLength(0)
  })

  it('returns a cached negative lookup as no-entry without the network', async () => {
    const cache = new FakeCache()
    cache.fresh.set('went', { query: 'went', candidates: [], fetchedAt: 5 })
    const { http, service } = setup({ cache })
    const result = await service.lookup('went', signal())
    expect(result).toMatchObject({
      status: 'no-entry',
      available: false,
      retryable: false,
      source: 'cache',
      lookup: null,
      messageKey: 'note-dictionary-no-entry',
    })
    expect(http.requests).toHaveLength(0)
  })

  it('ignores a malformed cache entry and falls back to the network', async () => {
    const cache = new FakeCache()
    cache.fresh.set('went', { query: 'went', fetchedAt: 1 } as DictionaryLookup)
    const { http, service } = setup({ cache, routes: [okRoute()] })
    const result = await service.lookup('went', signal())
    expect(result.status).toBe('hit')
    expect(result.source).toBe('network')
    expect(http.requests).toHaveLength(1)
  })
})

describe('dictionary service: network success', () => {
  it('fetches, normalizes, caches positively and returns a network hit', async () => {
    const normalize = vi.fn((query: string) => sampleLookup(query))
    const { http, transport, cache, service } = setup({ normalize, routes: [okRoute()] })
    const result = await service.lookup('  Went ', signal())
    expect(result).toMatchObject({
      status: 'hit',
      available: true,
      source: 'network',
      retryable: false,
      messageKey: 'card-attribution',
    })
    expect(result.lookup?.query).toBe('went')
    expect(result.lookup?.fetchedAt).toBe(777)
    expect(normalize).toHaveBeenCalledWith('went', mwWentResponse)
    expect(http.count('dictionaryapi.com')).toBe(1)

    const spec = (transport as ReturnType<typeof createFakeTransport>).specs[0]
    expect(spec?.method).toBe('GET')
    expect(spec?.headers).toBeUndefined()
    expect(spec?.timeoutMs).toBe(TIME.dictionaryTimeoutMs)
    expect(spec?.maxResponseBytes).toBe(LIMITS.maxResponseBytes)
    expect(spec?.responseType).toBe('arraybuffer')
    expect(spec?.url).toBe(`${DICTIONARY.endpoint}/went?key=mw-test-key`)

    expect(cache.puts).toHaveLength(1)
    expect(cache.puts[0]?.query).toBe('went')
    expect(cache.puts[0]?.ttlMs).toBeNull()
    expect(cache.puts[0]?.lookup.candidates).toHaveLength(1)
  })

  it('encodes the word and key in the query URL', async () => {
    const { transport, service } = setup({ key: 'k&y=1', routes: [okRoute()] })
    await service.lookup('  Café  ', signal())
    expect((transport as ReturnType<typeof createFakeTransport>).specs[0]?.url)
      .toBe(`${DICTIONARY.endpoint}/caf%C3%A9?key=k%26y%3D1`)
  })

  it.each([
    ['DON’T', "don't"],
    ['don‘t', "don't"],
    ['Hawaiʼi', "hawai'i"],
  ])('normalizes %j to %j and uses it in the URL', async (input, query) => {
    const normalize = vi.fn((value: string) => sampleLookup(value))
    const { transport, service } = setup({ normalize, routes: [okRoute()] })
    await service.lookup(input, signal())
    expect(normalize).toHaveBeenCalledWith(query, mwWentResponse)
    expect((transport as ReturnType<typeof createFakeTransport>).specs[0]?.url)
      .toBe(`${DICTIONARY.endpoint}/${encodeURIComponent(query)}?key=mw-test-key`)
  })

  it('accepts a transport response that only provides decoded text', async () => {
    const specs: RequestSpec[] = []
    const transport: HttpTransport = {
      async request(spec) {
        specs.push(spec)
        return { status: 200, headers: {}, text: OK_BODY }
      },
      stream() {
        throw new Error('unused')
      },
    }
    const { service, cache } = setup({ transport })
    const result = await service.lookup('went', signal())
    expect(result.status).toBe('hit')
    expect(result.source).toBe('network')
    expect(cache.puts).toHaveLength(1)
  })
})

describe('dictionary service: HTTP failures', () => {
  it.each([
    [401, 'auth', 'note-dictionary-auth'],
    [403, 'auth', 'note-dictionary-auth'],
    [429, 'rate-limit', 'note-dictionary-rate'],
  ] as const)('maps HTTP %i to %s', async (status, expectedStatus, messageKey) => {
    const cache = new FakeCache()
    const normalize = vi.fn((query: string) => sampleLookup(query))
    const { service } = setup({
      cache,
      normalize,
      routes: [{ matcher: 'dictionaryapi.com', reply: { status, body: '' } }],
    })
    const result = await service.lookup('went', signal())
    expect(result).toMatchObject({
      status: expectedStatus,
      available: false,
      lookup: null,
      retryable: true,
      source: 'none',
      messageKey,
    })
    expect(normalize).not.toHaveBeenCalled()
    expect(cache.getStaleCalls).toHaveLength(0)
    expect(cache.puts).toHaveLength(0)
  })

  it.each([500, 503])('maps HTTP %i to network failure without stale data', async (status) => {
    const cache = new FakeCache()
    const { service } = setup({
      cache,
      routes: [{ matcher: 'dictionaryapi.com', reply: { status, body: '' } }],
    })
    const result = await service.lookup('went', signal())
    expect(result).toMatchObject({
      status: 'network',
      available: false,
      lookup: null,
      retryable: true,
      source: 'none',
      messageKey: 'note-dictionary-unavailable',
    })
    expect(cache.getStaleCalls).toEqual(['went'])
    expect(cache.puts).toHaveLength(0)
  })

  it('uses stale positive data when MW returns 5xx', async () => {
    const cache = new FakeCache()
    cache.stale.set('went', sampleLookup('went', { fetchedAt: 42 }))
    const { service } = setup({
      cache,
      routes: [{ matcher: 'dictionaryapi.com', reply: { status: 500, body: '' } }],
    })
    const result = await service.lookup('went', signal())
    expect(result).toMatchObject({
      status: 'stale-cache',
      available: true,
      retryable: false,
      source: 'stale-cache',
      messageKey: 'note-dictionary-stale',
    })
    expect(result.lookup?.fetchedAt).toBe(42)
    expect(result.lookup?.candidates[0]?.lemma).toBe('go')
    expect(cache.puts).toHaveLength(0)
  })

  it('does not use stale data with no candidates', async () => {
    const cache = new FakeCache()
    cache.stale.set('went', { query: 'went', candidates: [], fetchedAt: 42 })
    const { service } = setup({
      cache,
      routes: [{ matcher: 'dictionaryapi.com', reply: { status: 500, body: '' } }],
    })
    const result = await service.lookup('went', signal())
    expect(result.status).toBe('network')
    expect(result.source).toBe('none')
  })

  it('rejects redirects without following or parsing the body', async () => {
    const cache = new FakeCache()
    const normalize = vi.fn((query: string) => sampleLookup(query))
    const { http, service } = setup({
      cache,
      normalize,
      routes: [{
        matcher: 'dictionaryapi.com',
        reply: { status: 302, body: OK_BODY, headers: { location: 'https://elsewhere.test' } },
      }],
    })
    const result = await service.lookup('went', signal())
    expect(result).toMatchObject({
      status: 'network',
      available: false,
      source: 'none',
      messageKey: 'note-dictionary-unavailable',
    })
    expect(http.requests).toHaveLength(1)
    expect(normalize).not.toHaveBeenCalled()
    expect(cache.puts).toHaveLength(0)
  })

  it('classifies an HTTP status carried by a thrown error', async () => {
    const transport: HttpTransport = {
      async request() {
        throw Object.assign(new Error('request failed'), { status: 401 })
      },
      stream() {
        throw new Error('unused')
      },
    }
    const { service } = setup({ transport })
    const result = await service.lookup('went', signal())
    expect(result.status).toBe('auth')
  })
})

describe('dictionary service: transport failures', () => {
  it('maps network errors to network failure', async () => {
    const cache = new FakeCache()
    const { service } = setup({
      cache,
      routes: [{ matcher: 'dictionaryapi.com', reply: { networkError: new NetworkError('offline') } }],
    })
    const result = await service.lookup('went', signal())
    expect(result).toMatchObject({
      status: 'network',
      available: false,
      retryable: true,
      source: 'none',
      messageKey: 'note-dictionary-unavailable',
    })
    expect(cache.getStaleCalls).toEqual(['went'])
    expect(cache.puts).toHaveLength(0)
  })

  it('uses stale positive data after a network error', async () => {
    const cache = new FakeCache()
    cache.stale.set('went', sampleLookup('went'))
    const { service } = setup({
      cache,
      routes: [{ matcher: 'dictionaryapi.com', reply: { networkError: new NetworkError('offline') } }],
    })
    const result = await service.lookup('went', signal())
    expect(result).toMatchObject({
      status: 'stale-cache',
      available: true,
      source: 'stale-cache',
      messageKey: 'note-dictionary-stale',
    })
    expect(result.lookup?.candidates).toHaveLength(1)
  })

  it('maps timeout errors to timeout failure', async () => {
    const cache = new FakeCache()
    const { service } = setup({
      cache,
      routes: [{ matcher: 'dictionaryapi.com', reply: { networkError: timeoutError() } }],
    })
    const result = await service.lookup('went', signal())
    expect(result).toMatchObject({
      status: 'timeout',
      available: false,
      retryable: true,
      source: 'none',
      messageKey: 'note-dictionary-timeout',
    })
    expect(cache.getStaleCalls).toEqual(['went'])
    expect(cache.puts).toHaveLength(0)
  })

  it('uses stale positive data after a timeout', async () => {
    const cache = new FakeCache()
    cache.stale.set('went', sampleLookup('went'))
    const { service } = setup({
      cache,
      routes: [{ matcher: 'dictionaryapi.com', reply: { networkError: timeoutError() } }],
    })
    const result = await service.lookup('went', signal())
    expect(result.status).toBe('stale-cache')
    expect(result.available).toBe(true)
  })

  it('falls back to network when the stale cache read fails', async () => {
    const cache = new FakeCache()
    cache.failGetStale = true
    const { service } = setup({
      cache,
      routes: [{ matcher: 'dictionaryapi.com', reply: { networkError: new NetworkError('offline') } }],
    })
    const result = await service.lookup('went', signal())
    expect(result.status).toBe('network')
  })

  it('aborts the request through the injected clock at the dictionary timeout', async () => {
    const clock = new FakeClock()
    const cache = new FakeCache()
    const { transport, service } = setup({
      clock,
      cache,
      routes: [{ matcher: 'dictionaryapi.com', reply: { hang: true } }],
    })
    const pending = service.lookup('went', signal())
    await waitFor(() => (transport as ReturnType<typeof createFakeTransport>).specs.length === 1)
    clock.advance(TIME.dictionaryTimeoutMs)
    const result = await pending
    expect(result.status).toBe('timeout')
  })

  it('uses stale data when the clock timeout fires', async () => {
    const clock = new FakeClock()
    const cache = new FakeCache()
    cache.stale.set('went', sampleLookup('went'))
    const { transport, service } = setup({
      clock,
      cache,
      routes: [{ matcher: 'dictionaryapi.com', reply: { hang: true } }],
    })
    const pending = service.lookup('went', signal())
    await waitFor(() => (transport as ReturnType<typeof createFakeTransport>).specs.length === 1)
    clock.advance(TIME.dictionaryTimeoutMs)
    const result = await pending
    expect(result.status).toBe('stale-cache')
    expect(result.available).toBe(true)
  })

  it('maps an oversized transport error to invalid-response without a negative cache write', async () => {
    const cache = new FakeCache()
    const { service } = setup({
      cache,
      routes: [{ matcher: 'dictionaryapi.com', reply: { status: 200, body: 'x'.repeat(64) } }],
      transport: {
        async request() {
          const error = new Error('response exceeds maxResponseBytes')
          error.name = 'ResponseTooLargeError'
          throw error
        },
        stream() {
          throw new Error('unused')
        },
      },
    })
    const result = await service.lookup('went', signal())
    expect(result.status).toBe('invalid-response')
    expect(cache.puts).toHaveLength(0)
  })
})

describe('dictionary service: response validation', () => {
  it.each([
    ['empty body', ''],
    ['plain text', 'not json'],
    ['object', '{"meta":{}}'],
    ['null', 'null'],
    ['numbers', '[1,2]'],
    ['mixed array', '[{"meta":{}}, "go"]'],
  ])('maps %s to invalid-response', async (_name, body) => {
    const cache = new FakeCache()
    const { service } = setup({
      cache,
      routes: [{ matcher: 'dictionaryapi.com', reply: { status: 200, body } }],
    })
    const result = await service.lookup('went', signal())
    expect(result).toMatchObject({
      status: 'invalid-response',
      available: false,
      lookup: null,
      retryable: true,
      source: 'none',
      messageKey: 'note-dictionary-invalid',
    })
    expect(cache.getStaleCalls).toHaveLength(0)
    expect(cache.puts).toHaveLength(0)
  })

  it('maps a normalizer exception to invalid-response', async () => {
    const cache = new FakeCache()
    const normalize = vi.fn(() => {
      throw new Error('malformed entry')
    })
    const { service } = setup({ cache, normalize, routes: [okRoute()] })
    const result = await service.lookup('went', signal())
    expect(result.status).toBe('invalid-response')
    expect(cache.puts).toHaveLength(0)
  })

  it('rejects responses larger than 1 MiB', async () => {
    const cache = new FakeCache()
    const body = 'x'.repeat(LIMITS.maxResponseBytes + 1)
    const { http, service } = setup({
      cache,
      routes: [{ matcher: 'dictionaryapi.com', reply: { status: 200, body } }],
    })
    const result = await service.lookup('went', signal())
    expect(result.status).toBe('invalid-response')
    expect(result.messageKey).toBe('note-dictionary-invalid')
    expect(http.requests).toHaveLength(1)
    expect(cache.puts).toHaveLength(0)
  })

  it('rejects response bytes that are not valid UTF-8', async () => {
    const cache = new FakeCache()
    // ["\xC3("]：0xC3 后接 0x28 是非法 UTF-8 序列。
    const bytes = new Uint8Array([0x5b, 0x22, 0xc3, 0x28, 0x22, 0x5d])
    const { service } = setup({
      cache,
      routes: [{ matcher: 'dictionaryapi.com', reply: { status: 200, bytes } }],
    })
    const result = await service.lookup('went', signal())
    expect(result.status).toBe('invalid-response')
    expect(cache.puts).toHaveLength(0)
  })
})

describe('dictionary service: negative cache', () => {
  it('writes suggestions to the negative cache for 24 hours', async () => {
    const clock = new FakeClock()
    clock.advance(4321)
    const cache = new FakeCache()
    const { service } = setup({
      clock,
      cache,
      routes: [okRoute(JSON.stringify(mwSuggestions))],
    })
    const result = await service.lookup('goo', signal())
    expect(result).toMatchObject({
      status: 'no-entry',
      available: false,
      retryable: false,
      source: 'network',
      lookup: null,
      messageKey: 'note-dictionary-no-entry',
    })
    expect(cache.puts).toHaveLength(1)
    expect(cache.puts[0]?.query).toBe('goo')
    expect(cache.puts[0]?.ttlMs).toBe(24 * 60 * 60 * 1000)
    expect(cache.puts[0]?.lookup.candidates).toEqual([])
    expect(cache.puts[0]?.lookup.fetchedAt).toBe(4321)
  })

  it('writes an empty array response to the negative cache', async () => {
    const cache = new FakeCache()
    const { service } = setup({ cache, routes: [okRoute('[]')] })
    const result = await service.lookup('goo', signal())
    expect(result.status).toBe('no-entry')
    expect(cache.puts[0]?.ttlMs).toBe(24 * 60 * 60 * 1000)
  })

  it('writes a normalizer result with no candidates to the negative cache', async () => {
    const cache = new FakeCache()
    const normalize = (query: string) => sampleLookup(query, { candidates: [] })
    const { service } = setup({ cache, normalize, routes: [okRoute()] })
    const result = await service.lookup('goo', signal())
    expect(result.status).toBe('no-entry')
    expect(cache.puts[0]?.ttlMs).toBe(24 * 60 * 60 * 1000)
  })

  it('does not request MW again within the negative cache window', async () => {
    const cache = new FakeCache()
    const { http, service } = setup({
      cache,
      routes: [okRoute(JSON.stringify(mwSuggestions))],
    })
    const first = await service.lookup('goo', signal())
    expect(first.status).toBe('no-entry')
    const second = await service.lookup('goo', signal())
    expect(second.status).toBe('no-entry')
    expect(second.source).toBe('cache')
    expect(http.count('dictionaryapi.com')).toBe(1)
  })

  it('does not write negative entries for auth, rate-limit or invalid responses', async () => {
    for (const reply of [
      { status: 401, body: '' },
      { status: 403, body: '' },
      { status: 429, body: '' },
      { status: 200, body: 'not json' },
      { status: 500, body: '' },
    ] as FakeReply[]) {
      const cache = new FakeCache()
      const { service } = setup({
        cache,
        routes: [{ matcher: 'dictionaryapi.com', reply }],
      })
      await service.lookup('went', signal())
      expect(cache.puts).toHaveLength(0)
    }
  })
})

describe('dictionary service: cache degradation', () => {
  it('continues with the network when the cache read fails', async () => {
    const cache = new FakeCache()
    cache.failGetLookup = true
    const { http, service } = setup({ cache, routes: [okRoute()] })
    const result = await service.lookup('went', signal())
    expect(result.status).toBe('hit')
    expect(result.source).toBe('network')
    expect(http.requests).toHaveLength(1)
  })

  it('returns the network hit even when the cache write fails', async () => {
    const cache = new FakeCache()
    cache.failPut = true
    const { service } = setup({ cache, routes: [okRoute()] })
    const result = await service.lookup('went', signal())
    expect(result).toMatchObject({
      status: 'hit',
      available: true,
      source: 'network',
    })
    expect(result.lookup?.candidates).toHaveLength(1)
  })

  it('returns no-entry even when the negative cache write fails', async () => {
    const cache = new FakeCache()
    cache.failPut = true
    const { service } = setup({
      cache,
      routes: [okRoute(JSON.stringify(mwSuggestions))],
    })
    const result = await service.lookup('goo', signal())
    expect(result.status).toBe('no-entry')
  })
})

describe('dictionary service: cancellation', () => {
  it('rejects a pre-aborted signal without side effects', async () => {
    const { http, cache, credentials, service } = setup({ routes: [okRoute()] })
    const controller = new AbortController()
    controller.abort()
    const error = await service.lookup('went', controller.signal).then(
      () => null,
      reason => reason,
    )
    expect(isCancelled(error)).toBe(true)
    expect(http.requests).toHaveLength(0)
    expect(credentials.getCalls).toHaveLength(0)
    expect(cache.puts).toHaveLength(0)
  })

  it('rejects when the caller aborts an in-flight request without writing cache', async () => {
    const cache = new FakeCache()
    const { http, service } = setup({
      cache,
      routes: [{ matcher: 'dictionaryapi.com', reply: { hang: true } }],
    })
    const controller = new AbortController()
    const pending = service.lookup('went', controller.signal)
    await waitFor(() => http.requests.length === 1)
    controller.abort()
    const error = await pending.then(() => null, reason => reason)
    expect(isCancelled(error)).toBe(true)
    expect(cache.puts).toHaveLength(0)
  })

  it('does not return stale data when cancellation happens during stale recovery', async () => {
    const controller = new AbortController()
    class AbortingStaleCache extends FakeCache {
      override async getStaleLookup(query: string): Promise<DictionaryLookup | null> {
        const value = await super.getStaleLookup(query)
        controller.abort()
        return value
      }
    }
    const cache = new AbortingStaleCache()
    cache.stale.set('went', sampleLookup('went'))
    const { service } = setup({
      cache,
      routes: [{ matcher: 'dictionaryapi.com', reply: { networkError: new NetworkError('offline') } }],
    })
    const error = await service.lookup('went', controller.signal).then(
      () => null,
      reason => reason,
    )
    expect(isCancelled(error)).toBe(true)
  })

  it('does not write the positive cache when cancellation happens before the write', async () => {
    const controller = new AbortController()
    const cache = new FakeCache()
    const normalize = vi.fn((query: string) => {
      controller.abort()
      return sampleLookup(query)
    })
    const { service } = setup({ cache, normalize, routes: [okRoute()] })
    const error = await service.lookup('went', controller.signal).then(
      () => null,
      reason => reason,
    )
    expect(isCancelled(error)).toBe(true)
    expect(cache.puts).toHaveLength(0)
  })
})

describe('dictionary service: privacy', () => {
  it('never logs the MW key, query word or response body', async () => {
    const calls: Array<{ event: string; fields?: Record<string, unknown> }> = []
    const logger: Logger = {
      debug: (event, fields) => calls.push({ event, fields }),
      info: (event, fields) => calls.push({ event, fields }),
      warn: (event, fields) => calls.push({ event, fields }),
      error: (event, fields) => calls.push({ event, fields }),
    }
    const credentials = new FakeCredentials('super-secret-key')
    const cache = new FakeCache()
    cache.failGetLookup = true
    cache.failGetStale = true
    cache.failPut = true
    const { http, service } = setup({
      cache,
      credentials,
      logger,
      routes: [{ matcher: 'dictionaryapi.com', reply: { networkError: new NetworkError('offline') } }],
    })

    // 凭据读取失败：只记录事件，不记录异常详情或 Key。
    credentials.failure = new Error('vault exploded super-secret-key')
    await service.lookup('ConfidentialWord', signal())
    expect(http.requests).toHaveLength(0)

    // 缓存读写失败 + 网络失败：日志同样不包含查询词或响应体。
    credentials.failure = null
    await service.lookup('ConfidentialWord', signal())

    // 成功响应但缓存写入失败。
    http.route('dictionaryapi.com', { status: 200, body: OK_BODY })
    await service.lookup('ConfidentialWord', signal())

    const serialized = JSON.stringify(calls)
    expect(calls.length).toBeGreaterThan(0)
    expect(serialized).not.toContain('super-secret-key')
    expect(serialized).not.toContain('ConfidentialWord')
    expect(serialized).not.toContain('confidentialword')
    expect(serialized).not.toContain('MWEntry')
  })
})

describe('dictionary service: connection test', () => {
  async function capture(promise: Promise<unknown>): Promise<unknown> {
    try {
      await promise
      return null
    }
    catch (error) {
      return error
    }
  }

  function okTransport(
    clock?: FakeClock,
    assertSpec?: (spec: RequestSpec) => void,
  ): HttpTransport {
    return {
      async request(spec) {
        assertSpec?.(spec)
        clock?.advance(25)
        return {
          status: 200,
          headers: {},
          bytes: new TextEncoder().encode(OK_BODY),
        }
      },
      stream() {
        throw new Error('stream is not used by the dictionary service')
      },
    }
  }

  it('probes MW with the unsaved key, bypasses the cache and returns elapsed time', async () => {
    const clock = new FakeClock()
    const normalize = vi.fn((query: string) => sampleLookup(query))
    const { credentials, cache, mw, service } = setup({
      clock,
      normalize,
      transport: okTransport(clock, spec => {
        expect(spec.method).toBe('GET')
        expect(spec.url).toBe(`${DICTIONARY.endpoint}/hello?key=unsaved-key`)
        expect(spec.timeoutMs).toBe(TIME.dictionaryTimeoutMs)
        expect(spec.maxResponseBytes).toBe(LIMITS.maxResponseBytes)
        expect(spec.responseType).toBe('arraybuffer')
      }),
    })

    const result = await service.testConnection({ apiKey: '  unsaved-key  ' })
    expect(result).toEqual({ elapsedMs: 25 })
    expect(credentials.getCalls).toHaveLength(0)
    expect(cache.getLookupCalls).toHaveLength(0)
    expect(cache.getStaleCalls).toHaveLength(0)
    expect(cache.puts).toHaveLength(0)
    expect(mw.normalize).toBe(normalize)
    expect(normalize).not.toHaveBeenCalled()
  })

  it('falls back to the saved MW key when the input is empty', async () => {
    const credentials = new FakeCredentials('  saved-key  ')
    const specs: RequestSpec[] = []
    const transport: HttpTransport = {
      async request(spec) {
        specs.push(spec)
        return { status: 200, headers: {}, text: OK_BODY }
      },
      stream() {
        throw new Error('unused')
      },
    }
    const { service } = setup({ credentials, transport })
    await service.testConnection({ apiKey: '   ' })
    expect(credentials.getCalls).toEqual(['mw'])
    expect(specs[0]?.url).toBe(`${DICTIONARY.endpoint}/hello?key=saved-key`)
  })

  it('treats spelling suggestions as a successful connection', async () => {
    const { service } = setup({
      routes: [{
        matcher: 'dictionaryapi.com',
        reply: { status: 200, body: JSON.stringify(mwSuggestions) },
      }],
    })
    const result = await service.testConnection({})
    expect(result.elapsedMs).toBeGreaterThanOrEqual(0)
  })

  it('rejects without a request when neither the input nor the saved key exists', async () => {
    const { http, service } = setup({ key: null })
    const error = await capture(service.testConnection({}))
    expect(isPluginError(error)).toBe(true)
    if (isPluginError(error)) {
      expect(error.app.messageKey).toBe('note-dictionary-no-key')
      expect(error.app.stage).toBe('settings')
    }
    expect(http.requests).toHaveLength(0)
  })

  it('treats a credential read failure as a missing key', async () => {
    const credentials = new FakeCredentials('mw-test-key')
    credentials.failure = new Error('vault down')
    const { http, service } = setup({ credentials })
    const error = await capture(service.testConnection({}))
    expect(isPluginError(error)).toBe(true)
    if (isPluginError(error)) {
      expect(error.app.messageKey).toBe('note-dictionary-no-key')
    }
    expect(http.requests).toHaveLength(0)
  })

  it.each([
    [401, 'note-dictionary-auth'],
    [403, 'note-dictionary-auth'],
    [429, 'note-dictionary-rate'],
    [500, 'note-dictionary-unavailable'],
    [503, 'note-dictionary-unavailable'],
    [302, 'note-dictionary-unavailable'],
  ])('maps HTTP %i to %s', async (status, messageKey) => {
    const { service } = setup({
      routes: [{ matcher: 'dictionaryapi.com', reply: { status, body: '' } }],
    })
    const error = await capture(service.testConnection({}))
    expect(isPluginError(error)).toBe(true)
    if (isPluginError(error)) {
      expect(error.app.messageKey).toBe(messageKey)
      expect(error.app.detail).toBe(`HTTP ${status}`)
    }
  })

  it.each([
    [ERROR_CODES.aiAuth, 'note-dictionary-auth'],
    [ERROR_CODES.aiRateLimit, 'note-dictionary-rate'],
    [ERROR_CODES.aiServer, 'note-dictionary-unavailable'],
    [ERROR_CODES.aiNetwork, 'note-dictionary-unavailable'],
  ])('maps transport PluginError %s to %s', async (code, messageKey) => {
    const transport: HttpTransport = {
      async request() {
        throw createError({
          stage: 'transport',
          code,
          messageKey: 'error-ai-auth',
        })
      },
      stream() {
        throw new Error('unused')
      },
    }
    const { service } = setup({ transport })
    const error = await capture(service.testConnection({}))
    expect(isPluginError(error)).toBe(true)
    if (isPluginError(error)) expect(error.app.messageKey).toBe(messageKey)
  })

  it('maps a transport timeout PluginError to note-dictionary-timeout', async () => {
    const transport: HttpTransport = {
      async request() {
        throw createError({
          stage: 'transport',
          code: ERROR_CODES.aiNetwork,
          messageKey: 'error-ai-network',
          detail: 'request timeout',
        })
      },
      stream() {
        throw new Error('unused')
      },
    }
    const { service } = setup({ transport })
    const error = await capture(service.testConnection({}))
    expect(isPluginError(error)).toBe(true)
    if (isPluginError(error)) {
      expect(error.app.messageKey).toBe('note-dictionary-timeout')
    }
  })

  it('maps a transport oversized-response PluginError to note-dictionary-invalid', async () => {
    const transport: HttpTransport = {
      async request() {
        throw createError({
          stage: 'transport',
          code: ERROR_CODES.aiResponseTooLarge,
          messageKey: 'error-ai-response-too-large',
        })
      },
      stream() {
        throw new Error('unused')
      },
    }
    const { service } = setup({ transport })
    const error = await capture(service.testConnection({}))
    expect(isPluginError(error)).toBe(true)
    if (isPluginError(error)) {
      expect(error.app.messageKey).toBe('note-dictionary-invalid')
    }
  })

  it('maps the 8s timeout to note-dictionary-timeout', async () => {
    const clock = new FakeClock()
    const transport = createFakeTransport(new FakeHttp([{
      matcher: 'dictionaryapi.com',
      reply: { hang: true },
    }]))
    const { service } = setup({ clock, transport })
    const pending = service.testConnection({})
    await waitFor(() => transport.specs.length === 1)
    clock.advance(TIME.dictionaryTimeoutMs)
    const error = await capture(pending)
    expect(isPluginError(error)).toBe(true)
    if (isPluginError(error)) {
      expect(error.app.messageKey).toBe('note-dictionary-timeout')
    }
  })

  it.each([
    ['empty body', ''],
    ['plain text', 'not json'],
    ['object', '{"meta":{}}'],
    ['mixed array', '[{"meta":{}}, "go"]'],
  ])('maps %s to note-dictionary-invalid', async (_name, body) => {
    const { service } = setup({
      routes: [{
        matcher: 'dictionaryapi.com',
        reply: { status: 200, body },
      }],
    })
    const error = await capture(service.testConnection({}))
    expect(isPluginError(error)).toBe(true)
    if (isPluginError(error)) {
      expect(error.app.messageKey).toBe('note-dictionary-invalid')
    }
  })

  it('maps invalid UTF-8 bytes to note-dictionary-invalid', async () => {
    const { service } = setup({
      routes: [{
        matcher: 'dictionaryapi.com',
        reply: { status: 200, bytes: new Uint8Array([0xff]) },
      }],
    })
    const error = await capture(service.testConnection({}))
    expect(isPluginError(error)).toBe(true)
    if (isPluginError(error)) {
      expect(error.app.messageKey).toBe('note-dictionary-invalid')
    }
  })

  it('maps an oversized response to note-dictionary-invalid', async () => {
    const { service } = setup({
      routes: [{
        matcher: 'dictionaryapi.com',
        reply: {
          status: 200,
          bytes: new Uint8Array(LIMITS.maxResponseBytes + 1),
        },
      }],
    })
    const error = await capture(service.testConnection({}))
    expect(isPluginError(error)).toBe(true)
    if (isPluginError(error)) {
      expect(error.app.messageKey).toBe('note-dictionary-invalid')
    }
  })

  it('never logs the MW key while testing', async () => {
    const calls: Array<{ event: string; fields?: Record<string, unknown> }> = []
    const logger: Logger = {
      debug: (event, fields) => calls.push({ event, fields }),
      info: (event, fields) => calls.push({ event, fields }),
      warn: (event, fields) => calls.push({ event, fields }),
      error: (event, fields) => calls.push({ event, fields }),
    }
    const { service } = setup({
      logger,
      credentials: new FakeCredentials('super-secret-key'),
      routes: [okRoute()],
    })
    await service.testConnection({})
    expect(JSON.stringify(calls)).not.toContain('super-secret-key')
  })
})
