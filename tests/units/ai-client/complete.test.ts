import { describe, expect, it } from 'vitest'
import { createError, isCancelled } from '../../../src/foundation/errors'
import type { L10nKey } from '../../../src/foundation/l10n'
import { CONFIG, FakeAdapter, flushMicrotasks, pluginErrorOf, response } from './fakes'
import { createHarness } from './harness'

const ONE_MIB = 1024 * 1024

describe('AiClient.complete', () => {
  it('builds a non-stream request and returns extracted text', async () => {
    const adapter = new FakeAdapter()
    adapter.extract = outer => {
      expect(outer).toEqual({ ok: true })
      return { text: '译文', truncated: false }
    }
    const harness = createHarness(adapter)
    harness.transport.requestImpl = async () => response(200, '{"ok":true}')

    const result = await harness.client.complete({
      config: CONFIG,
      prompt: 'hello',
      purpose: 'word',
    })

    expect(result).toEqual({ text: '译文', truncated: false })
    expect(adapter.builds).toEqual([
      { config: CONFIG, prompt: 'hello', purpose: 'word', stream: false },
    ])
    const spec = harness.transport.requests[0]!
    expect(spec.timeoutMs).toBe(60_000)
    expect(spec.signal).toBeInstanceOf(AbortSignal)
    expect(spec.signal?.aborted).toBe(false)
    expect(harness.clock.pending()).toBe(0)
  })

  it('uses the 20s timeout for the test purpose', async () => {
    const harness = createHarness()
    harness.transport.requestImpl = async () => response(200, '{}')
    await harness.client.complete({ config: CONFIG, prompt: 'hi', purpose: 'test' })
    expect(harness.transport.requests[0]!.timeoutMs).toBe(20_000)
  })

  const statusCases: Array<[number, string, L10nKey]> = [
    [401, 'ai-auth', 'error-ai-auth'],
    [403, 'ai-auth', 'error-ai-auth'],
    [429, 'ai-rate-limit', 'error-ai-rate-limit'],
    [500, 'ai-server', 'error-ai-server'],
    [503, 'ai-server', 'error-ai-server'],
    [404, 'ai-server', 'error-ai-server'],
    [302, 'ai-server', 'error-ai-server'],
  ]

  it.each(statusCases)('maps HTTP %i to %s', async (status, code, messageKey) => {
    const harness = createHarness()
    harness.transport.requestImpl = async () => response(status, 'ignored body')
    const error = await pluginErrorOf(harness.client.complete({
      config: CONFIG,
      prompt: 'hi',
      purpose: 'word',
    }))
    expect(error.app.code).toBe(code)
    expect(error.app.messageKey).toBe(messageKey)
    expect(error.app.retryable).toBe(true)
    expect(error.app.detail).toBe(`HTTP ${status}`)
    expect(error.app.detail).not.toContain('ignored body')
  })

  it('maps a status carried on a thrown transport error', async () => {
    const harness = createHarness()
    harness.transport.requestImpl = async () => {
      throw Object.assign(new Error('provider rejected'), { status: 403 })
    }
    const error = await pluginErrorOf(harness.client.complete({
      config: CONFIG,
      prompt: 'hi',
      purpose: 'word',
    }))
    expect(error.app.code).toBe('ai-auth')
    expect(error.app.messageKey).toBe('error-ai-auth')
  })

  it('maps transport failures to ai-network without leaking the message', async () => {
    const harness = createHarness()
    harness.transport.requestImpl = async () => {
      throw new Error('socket failed while sending TOP SECRET PROMPT')
    }
    const error = await pluginErrorOf(harness.client.complete({
      config: CONFIG,
      prompt: 'TOP SECRET PROMPT',
      purpose: 'word',
    }))
    expect(error.app.code).toBe('ai-network')
    expect(error.app.messageKey).toBe('error-ai-network')
    expect(error.app.detail).toBe('transport failure')
    expect(error.app.detail).not.toContain('TOP SECRET')
  })

  it('rejects non-JSON response bodies as ai-invalid-json', async () => {
    const harness = createHarness()
    harness.transport.requestImpl = async () => response(200, '<html>oops</html>')
    const error = await pluginErrorOf(harness.client.complete({
      config: CONFIG,
      prompt: 'hi',
      purpose: 'word',
    }))
    expect(error.app.code).toBe('ai-invalid-json')
    expect(error.app.messageKey).toBe('error-ai-invalid-json')
  })

  it('rejects a 2xx response without a text body', async () => {
    const harness = createHarness()
    harness.transport.requestImpl = async () => ({ status: 200, headers: {} })
    const error = await pluginErrorOf(harness.client.complete({
      config: CONFIG,
      prompt: 'hi',
      purpose: 'word',
    }))
    expect(error.app.code).toBe('ai-invalid-json')
  })

  it('preserves a PluginError thrown by the protocol adapter', async () => {
    const adapter = new FakeAdapter()
    const refused = createError({
      stage: 'ai',
      code: 'ai-refused',
      messageKey: 'error-ai-refused',
      retryable: true,
    })
    adapter.extractError = refused
    const harness = createHarness(adapter)
    harness.transport.requestImpl = async () => response(200, '{}')

    const error = await pluginErrorOf(harness.client.complete({
      config: CONFIG,
      prompt: 'hi',
      purpose: 'word',
    }))
    expect(error).toBe(refused)
    expect(error.app.code).toBe('ai-refused')
  })

  it('maps non-Plugin adapter failures to ai-invalid-json', async () => {
    const adapter = new FakeAdapter()
    adapter.extract = () => {
      throw new Error('unexpected shape')
    }
    const harness = createHarness(adapter)
    harness.transport.requestImpl = async () => response(200, '{}')

    const error = await pluginErrorOf(harness.client.complete({
      config: CONFIG,
      prompt: 'hi',
      purpose: 'word',
    }))
    expect(error.app.code).toBe('ai-invalid-json')
  })

  it('passes the adapter truncated flag through', async () => {
    const adapter = new FakeAdapter()
    adapter.extract = () => ({ text: 'partial', truncated: true })
    const harness = createHarness(adapter)
    harness.transport.requestImpl = async () => response(200, '{}')
    await expect(harness.client.complete({
      config: CONFIG,
      prompt: 'hi',
      purpose: 'word',
    })).resolves.toEqual({ text: 'partial', truncated: true })
  })

  it('rejects an oversized prompt without building or sending a request', async () => {
    const harness = createHarness()
    const prompt = '中'.repeat(Math.ceil(ONE_MIB / 3) + 1)
    const error = await pluginErrorOf(harness.client.complete({
      config: CONFIG,
      prompt,
      purpose: 'word',
    }))
    expect(error.app.code).toBe('request-too-large')
    expect(error.app.messageKey).toBe('error-request-too-large')
    expect(error.app.retryable).toBe(false)
    expect(harness.adapter.builds).toHaveLength(0)
    expect(harness.transport.requests).toHaveLength(0)
  })

  it('rejects an oversized serialized request body before transport', async () => {
    const adapter = new FakeAdapter()
    adapter.request = { ...adapter.request, body: 'x'.repeat(ONE_MIB + 1) }
    const harness = createHarness(adapter)
    const error = await pluginErrorOf(harness.client.complete({
      config: CONFIG,
      prompt: 'small',
      purpose: 'word',
    }))
    expect(error.app.code).toBe('request-too-large')
    expect(harness.adapter.builds).toHaveLength(1)
    expect(harness.transport.requests).toHaveLength(0)
  })

  it('rejects a response body larger than 1 MiB', async () => {
    const harness = createHarness()
    harness.transport.requestImpl = async () => response(200, 'x'.repeat(ONE_MIB + 1))
    const error = await pluginErrorOf(harness.client.complete({
      config: CONFIG,
      prompt: 'hi',
      purpose: 'word',
    }))
    expect(error.app.code).toBe('ai-response-too-large')
    expect(error.app.messageKey).toBe('error-ai-response-too-large')
  })

  it('times out a word request after 60s and aborts the transport signal', async () => {
    const harness = createHarness()
    harness.transport.requestImpl = () => new Promise(() => {})
    const pending = harness.client.complete({
      config: CONFIG,
      prompt: 'hi',
      purpose: 'word',
    })
    await flushMicrotasks()
    const spec = harness.transport.requests[0]!

    let settled = false
    void pending.then(
      () => { settled = true },
      () => { settled = true },
    )
    harness.clock.advance(59_999)
    await flushMicrotasks()
    expect(settled).toBe(false)

    harness.clock.advance(1)
    const error = await pluginErrorOf(pending)
    expect(error.app.code).toBe('ai-network')
    expect(error.app.detail).toBe('request timeout')
    expect(spec.signal?.aborted).toBe(true)
    expect(harness.clock.pending()).toBe(0)
  })

  it('times out a test-purpose request after 20s', async () => {
    const harness = createHarness()
    harness.transport.requestImpl = () => new Promise(() => {})
    const pending = harness.client.complete({
      config: CONFIG,
      prompt: 'hi',
      purpose: 'test',
    })
    await flushMicrotasks()

    harness.clock.advance(19_999)
    let settled = false
    void pending.then(
      () => { settled = true },
      () => { settled = true },
    )
    await flushMicrotasks()
    expect(settled).toBe(false)

    harness.clock.advance(1)
    const error = await pluginErrorOf(pending)
    expect(error.app.code).toBe('ai-network')
  })

  it('rejects an already-aborted signal without touching the adapter or transport', async () => {
    const harness = createHarness()
    const controller = new AbortController()
    controller.abort()
    const error = await pluginErrorOf(harness.client.complete({
      config: CONFIG,
      prompt: 'hi',
      purpose: 'word',
      signal: controller.signal,
    }))
    expect(isCancelled(error)).toBe(true)
    expect(error.app.code).toBe('cancelled')
    expect(harness.adapter.builds).toHaveLength(0)
    expect(harness.transport.requests).toHaveLength(0)
  })

  it('cancels an in-flight request when the signal aborts', async () => {
    const harness = createHarness()
    harness.transport.requestImpl = () => new Promise(() => {})
    const controller = new AbortController()
    const pending = harness.client.complete({
      config: CONFIG,
      prompt: 'hi',
      purpose: 'word',
      signal: controller.signal,
    })
    await flushMicrotasks()
    const spec = harness.transport.requests[0]!

    controller.abort()
    const error = await pluginErrorOf(pending)
    expect(isCancelled(error)).toBe(true)
    expect(spec.signal?.aborted).toBe(true)
    expect(harness.clock.pending()).toBe(0)
  })

  it('never logs prompts, keys, or model output', async () => {
    const adapter = new FakeAdapter()
    adapter.extract = () => ({ text: 'classified-output', truncated: false })
    const harness = createHarness(adapter)
    harness.transport.requestImpl = async () => response(200, '{}')

    await harness.client.complete({
      config: CONFIG,
      prompt: 'TOPSECRET-PROMPT',
      purpose: 'word',
    })

    const logged = harness.logger.text()
    expect(logged).not.toContain('TOPSECRET-PROMPT')
    expect(logged).not.toContain('classified-output')
    expect(logged).not.toContain(CONFIG.apiKey)
    expect(logged).not.toContain(CONFIG.baseUrl)
  })
})
