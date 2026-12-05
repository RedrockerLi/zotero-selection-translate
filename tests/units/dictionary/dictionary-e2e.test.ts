import { describe, expect, it, vi } from 'vitest'
import { createDictionaryService } from '../../../src/units/dictionary'
import { FakeClock } from '../../helpers/fake-clock'
import { FakeHttp } from '../../helpers/fake-http'
import { mwSuggestions, mwWentResponse } from '../../helpers/fixtures'
import {
  FakeCache,
  FakeCredentials,
  createFakeMwTools,
  createFakeTransport,
  sampleLookup,
} from './helpers'

describe('dictionary service e2e', () => {
  it('runs cold cache -> network -> positive cache -> stale fallback', async () => {
    const http = new FakeHttp([
      {
        matcher: 'dictionaryapi.com',
        reply: { status: 200, body: JSON.stringify(mwWentResponse) },
      },
    ])
    const transport = createFakeTransport(http)
    const cache = new FakeCache()
    const credentials = new FakeCredentials('mw-e2e-key')
    // 真实 mw-tools 属于其他 unit；这里用固定规范化结果替代。
    const normalize = vi.fn((query: string, raw: unknown) => {
      expect(raw).toEqual(mwWentResponse)
      return sampleLookup(query)
    })
    const mw = createFakeMwTools(normalize)
    const clock = new FakeClock()
    const service = createDictionaryService({
      http: transport,
      cache,
      credentials,
      mw,
      clock,
    })

    // 冷启动：查询网络并把正结果写入缓存。
    const first = await service.lookup('went', new AbortController().signal)
    expect(first).toMatchObject({
      status: 'hit',
      available: true,
      source: 'network',
    })
    expect(first.lookup?.candidates[0]?.lemma).toBe('go')
    expect(first.lookup?.candidates[0]?.ipa).toBe('/goʊ/')
    expect(normalize).toHaveBeenCalledTimes(1)
    expect(http.count('dictionaryapi.com')).toBe(1)
    expect(cache.puts).toHaveLength(1)
    expect(cache.puts[0]?.ttlMs).toBeNull()

    // 第二次查询命中缓存，不再请求 MW。
    const second = await service.lookup('went', new AbortController().signal)
    expect(second).toMatchObject({
      status: 'hit',
      available: true,
      source: 'cache',
    })
    expect(second.lookup?.candidates[0]?.lemma).toBe('go')
    expect(http.count('dictionaryapi.com')).toBe(1)

    // 模拟 MW 500：正缓存仍在 stale 表中，应标注使用缓存。
    http.route('dictionaryapi.com', { status: 500, body: '' })
    cache.fresh.delete('went')
    const third = await service.lookup('went', new AbortController().signal)
    expect(third).toMatchObject({
      status: 'stale-cache',
      available: true,
      retryable: false,
      source: 'stale-cache',
      messageKey: 'note-dictionary-stale',
    })
    expect(third.lookup?.candidates[0]?.lemma).toBe('go')
    expect(http.count('dictionaryapi.com')).toBe(2)
  })

  it('caches a spelling-suggestion response negatively and skips MW afterwards', async () => {
    const http = new FakeHttp([
      {
        matcher: 'dictionaryapi.com',
        reply: { status: 200, body: JSON.stringify(mwSuggestions) },
      },
    ])
    const clock = new FakeClock()
    const cache = new FakeCache()
    const service = createDictionaryService({
      http: createFakeTransport(http),
      cache,
      credentials: new FakeCredentials('mw-e2e-key'),
      mw: createFakeMwTools(query => sampleLookup(query)),
      clock,
    })

    const first = await service.lookup('gooo', new AbortController().signal)
    expect(first.status).toBe('no-entry')
    expect(first.source).toBe('network')

    const second = await service.lookup('gooo', new AbortController().signal)
    expect(second.status).toBe('no-entry')
    expect(second.source).toBe('cache')
    expect(http.count('dictionaryapi.com')).toBe(1)
    expect(cache.puts[0]?.ttlMs).toBe(24 * 60 * 60 * 1000)
  })
})
