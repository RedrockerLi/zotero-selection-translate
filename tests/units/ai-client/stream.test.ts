import { describe, expect, it } from 'vitest'
import { TIME } from '../../../src/foundation/constants'
import { createError, isCancelled, StreamFailure } from '../../../src/foundation/errors'
import type { SseEvent } from '../../../src/foundation/types'
import type { SseParser } from '../../../src/foundation/interfaces'
import {
  CONFIG,
  FakeAdapter,
  flushMicrotasks,
  pluginErrorOf,
  sseChunk,
} from './fakes'
import { createHarness } from './harness'

const ONE_MIB = 1024 * 1024

class ThrowingParser implements SseParser {
  feeds = 0

  feed(_chunk: string): SseEvent[] {
    this.feeds += 1
    if (this.feeds >= 2) {
      throw createError({
        stage: 'stream',
        code: 'ai-response-too-large',
        messageKey: 'error-ai-response-too-large',
        retryable: false,
      })
    }
    return []
  }

  end(): SseEvent[] {
    return []
  }
}

describe('AiClient.stream', () => {
  it('streams deltas through the SSE parser and decoder until done', async () => {
    const adapter = new FakeAdapter()
    const harness = createHarness(adapter)
    const order: string[] = []
    const pending = harness.client.stream(
      { config: CONFIG, prompt: 'translate me' },
      {
        onFirstDelta: () => order.push('first'),
        onDelta: text => order.push(`delta:${text}`),
      },
    )
    const handle = harness.transport.lastStream

    expect(adapter.builds).toEqual([
      { config: CONFIG, prompt: 'translate me', purpose: 'sentence', stream: true },
    ])
    expect(handle.spec.connectTimeoutMs).toBe(TIME.sentenceConnectTimeoutMs)
    expect(handle.spec.idleTimeoutMs).toBe(TIME.sentenceIdleTimeoutMs)
    expect(handle.spec.totalTimeoutMs).toBe(TIME.sentenceTotalTimeoutMs)
    expect(handle.spec.signal).toBeInstanceOf(AbortSignal)

    handle.push(sseChunk('delta:Hel'))
    handle.push(sseChunk('delta:lo'))
    handle.push(sseChunk('done'))
    handle.finish()

    await expect(pending).resolves.toEqual({ text: 'Hello', truncated: false })
    expect(order).toEqual(['first', 'delta:Hel', 'delta:lo'])
    expect(handle.cancelCount).toBe(1)
    expect(harness.clock.pending()).toBe(0)
    expect(harness.sse.parsers).toHaveLength(1)
  })

  it('treats a clean close carrying text as completion', async () => {
    const harness = createHarness()
    const deltas: string[] = []
    const pending = harness.client.stream(
      { config: CONFIG, prompt: 'hi' },
      { onDelta: text => deltas.push(text) },
    )
    const handle = harness.transport.lastStream

    handle.push(sseChunk('delta:tail'))
    handle.finish()

    await expect(pending).resolves.toEqual({ text: 'tail', truncated: false })
    expect(deltas).toEqual(['tail'])
    expect(handle.cancelCount).toBe(1)
  })

  it('flushes a trailing SSE frame without a blank-line terminator', async () => {
    const harness = createHarness()
    const pending = harness.client.stream(
      { config: CONFIG, prompt: 'hi' },
      { onDelta: () => {} },
    )
    const handle = harness.transport.lastStream

    handle.push('data: delta:tail')
    handle.finish()

    await expect(pending).resolves.toEqual({ text: 'tail', truncated: false })
  })

  it('resolves truncated output with the aggregated text', async () => {
    const harness = createHarness()
    const pending = harness.client.stream(
      { config: CONFIG, prompt: 'hi' },
      { onDelta: () => {} },
    )
    const handle = harness.transport.lastStream

    handle.push(sseChunk('delta:partial'))
    handle.push(sseChunk('truncated'))

    await expect(pending).resolves.toEqual({ text: 'partial', truncated: true })
    expect(handle.cancelCount).toBe(1)
  })

  it('maps a refused signal to a StreamFailure preserving partial text', async () => {
    const harness = createHarness()
    const pending = harness.client.stream(
      { config: CONFIG, prompt: 'hi' },
      { onDelta: () => {} },
    )
    const handle = harness.transport.lastStream

    handle.push(sseChunk('delta:before'))
    handle.push(sseChunk('refused'))

    const error = await pluginErrorOf(pending)
    expect(error).toBeInstanceOf(StreamFailure)
    expect((error as StreamFailure).partialText).toBe('before')
    expect(error.app.code).toBe('ai-refused')
    expect(error.app.messageKey).toBe('error-ai-refused')
    expect(handle.cancelCount).toBe(1)
  })

  it('maps decoder error signals to StreamFailure with partial text', async () => {
    const harness = createHarness()
    const pending = harness.client.stream(
      { config: CONFIG, prompt: 'hi' },
      { onDelta: () => {} },
    )
    const handle = harness.transport.lastStream

    handle.push(sseChunk('delta:before'))
    handle.push(sseChunk('error'))

    const error = await pluginErrorOf(pending)
    expect(error).toBeInstanceOf(StreamFailure)
    expect((error as StreamFailure).partialText).toBe('before')
    expect(error.app.code).toBe('ai-server')
    expect(error.app.messageKey).toBe('error-ai-server')
  })

  it('preserves a PluginError thrown by the decoder', async () => {
    const adapter = new FakeAdapter()
    const decoder = adapter.decoder as import('./fakes').FakeDecoder
    decoder.pushImpl = event => {
      if (event.data === 'boom') {
        throw createError({
          stage: 'stream',
          code: 'ai-response-too-large',
          messageKey: 'error-ai-response-too-large',
          retryable: false,
        })
      }
      return []
    }
    const harness = createHarness(adapter)
    const pending = harness.client.stream(
      { config: CONFIG, prompt: 'hi' },
      { onDelta: () => {} },
    )
    const handle = harness.transport.lastStream
    handle.push(sseChunk('boom'))

    const error = await pluginErrorOf(pending)
    expect(error).toBeInstanceOf(StreamFailure)
    expect(error.app.code).toBe('ai-response-too-large')
    expect(handle.cancelCount).toBe(1)
  })

  it('maps a throwing SSE parser to StreamFailure', async () => {
    const parser = new ThrowingParser()
    const harness = createHarness(new FakeAdapter(), { sseFactory: () => parser })
    const pending = harness.client.stream(
      { config: CONFIG, prompt: 'hi' },
      { onDelta: () => {} },
    )
    const handle = harness.transport.lastStream
    handle.push('first')
    handle.push('second')

    const error = await pluginErrorOf(pending)
    expect(error).toBeInstanceOf(StreamFailure)
    expect(error.app.code).toBe('ai-response-too-large')
    expect(handle.cancelCount).toBe(1)
  })

  it('creates a fresh parser for every stream', async () => {
    const harness = createHarness()
    const first = harness.client.stream(
      { config: CONFIG, prompt: 'one' },
      { onDelta: () => {} },
    )
    const second = harness.client.stream(
      { config: CONFIG, prompt: 'two' },
      { onDelta: () => {} },
    )
    expect(harness.sse.parsers).toHaveLength(2)

    harness.transport.streams[0]!.push(sseChunk('delta:a'))
    harness.transport.streams[0]!.push(sseChunk('done'))
    harness.transport.streams[1]!.push(sseChunk('delta:b'))
    harness.transport.streams[1]!.push(sseChunk('done'))

    await expect(first).resolves.toEqual({ text: 'a', truncated: false })
    await expect(second).resolves.toEqual({ text: 'b', truncated: false })
  })

  it('times out when the first byte never arrives within the connect timeout', async () => {
    const harness = createHarness()
    const deltas: string[] = []
    const pending = harness.client.stream(
      { config: CONFIG, prompt: 'hi' },
      { onDelta: text => deltas.push(text) },
    )
    const handle = harness.transport.lastStream

    harness.clock.advance(TIME.sentenceConnectTimeoutMs - 1)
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
    expect(error.app.detail).toBe('stream connect timeout')
    expect(handle.spec.signal?.aborted).toBe(true)
    expect(handle.cancelCount).toBe(1)
    expect(harness.clock.pending()).toBe(0)

    // A late chunk must not reach the handler after cancellation.
    handle.push(sseChunk('delta:late'))
    expect(deltas).toEqual([])
  })

  it('keeps the connect deadline cleared once the first byte arrives', async () => {
    const harness = createHarness()
    const pending = harness.client.stream(
      { config: CONFIG, prompt: 'hi' },
      { onDelta: () => {} },
    )
    const handle = harness.transport.lastStream

    handle.firstByte()
    harness.clock.advance(TIME.sentenceConnectTimeoutMs + 5_000)
    handle.push(sseChunk('delta:ok'))
    handle.push(sseChunk('done'))

    await expect(pending).resolves.toEqual({ text: 'ok', truncated: false })
  })

  it('times out after the chunk idle timeout', async () => {
    const harness = createHarness()
    const pending = harness.client.stream(
      { config: CONFIG, prompt: 'hi' },
      { onDelta: () => {} },
    )
    const handle = harness.transport.lastStream
    handle.push(sseChunk('delta:a'))

    harness.clock.advance(TIME.sentenceIdleTimeoutMs - 1)
    let settled = false
    void pending.then(
      () => { settled = true },
      () => { settled = true },
    )
    await flushMicrotasks()
    expect(settled).toBe(false)

    harness.clock.advance(1)
    const error = await pluginErrorOf(pending)
    expect(error).toBeInstanceOf(StreamFailure)
    expect((error as StreamFailure).partialText).toBe('a')
    expect(error.app.code).toBe('ai-network')
    expect(error.app.detail).toBe('stream idle timeout')
    expect(handle.cancelCount).toBe(1)
  })

  it('resets the idle timer on every chunk', async () => {
    const harness = createHarness()
    const pending = harness.client.stream(
      { config: CONFIG, prompt: 'hi' },
      { onDelta: () => {} },
    )
    const handle = harness.transport.lastStream

    handle.push(sseChunk('delta:a'))
    harness.clock.advance(TIME.sentenceIdleTimeoutMs - 10_000)
    handle.push(sseChunk('delta:b'))
    harness.clock.advance(TIME.sentenceIdleTimeoutMs - 10_000)
    handle.push(sseChunk('done'))

    await expect(pending).resolves.toEqual({ text: 'ab', truncated: false })
  })

  it('enforces the five-minute total timeout even with steady chunks', async () => {
    const harness = createHarness()
    const pending = harness.client.stream(
      { config: CONFIG, prompt: 'hi' },
      { onDelta: () => {} },
    )
    const handle = harness.transport.lastStream

    for (let elapsed = 0; elapsed < TIME.sentenceTotalTimeoutMs; elapsed += 20_000) {
      handle.push(sseChunk('delta:x'))
      harness.clock.advance(20_000)
    }

    const error = await pluginErrorOf(pending)
    expect(error).toBeInstanceOf(StreamFailure)
    expect((error as StreamFailure).partialText.length).toBeGreaterThan(0)
    expect(error.app.code).toBe('ai-network')
    expect(error.app.detail).toBe('stream total timeout')
    expect(handle.cancelCount).toBe(1)
  })

  it('cancels on an external abort and stops forwarding deltas', async () => {
    const harness = createHarness()
    const controller = new AbortController()
    const deltas: string[] = []
    const pending = harness.client.stream(
      { config: CONFIG, prompt: 'hi', signal: controller.signal },
      { onDelta: text => deltas.push(text) },
    )
    const handle = harness.transport.lastStream
    handle.push(sseChunk('delta:before'))

    controller.abort()
    const error = await pluginErrorOf(pending)
    expect(isCancelled(error)).toBe(true)
    expect(error.app.code).toBe('cancelled')
    expect(handle.spec.signal?.aborted).toBe(true)
    expect(handle.cancelCount).toBe(1)
    expect(harness.clock.pending()).toBe(0)

    handle.push(sseChunk('delta:after'))
    expect(deltas).toEqual(['before'])
  })

  it('rejects an already-aborted signal without starting a stream', async () => {
    const harness = createHarness()
    const controller = new AbortController()
    controller.abort()
    const error = await pluginErrorOf(harness.client.stream(
      { config: CONFIG, prompt: 'hi', signal: controller.signal },
      { onDelta: () => {} },
    ))
    expect(isCancelled(error)).toBe(true)
    expect(harness.adapter.builds).toHaveLength(0)
    expect(harness.transport.streams).toHaveLength(0)
  })

  it('maps a non-2xx stream status and cancels the transport', async () => {
    const harness = createHarness()
    const pending = harness.client.stream(
      { config: CONFIG, prompt: 'hi' },
      { onDelta: () => {} },
    )
    const handle = harness.transport.lastStream
    handle.status(429)

    const error = await pluginErrorOf(pending)
    expect(error).toBeInstanceOf(StreamFailure)
    expect(error.app.code).toBe('ai-rate-limit')
    expect(error.app.messageKey).toBe('error-ai-rate-limit')
    expect(handle.cancelCount).toBe(1)
  })

  it('fails a clean close without any text', async () => {
    const harness = createHarness()
    const pending = harness.client.stream(
      { config: CONFIG, prompt: 'hi' },
      { onDelta: () => {} },
    )
    harness.transport.lastStream.finish()

    const error = await pluginErrorOf(pending)
    expect(error).toBeInstanceOf(StreamFailure)
    expect(error.app.code).toBe('ai-invalid-json')
    expect(error.app.messageKey).toBe('error-ai-invalid-json')
  })

  it('maps transport failures to ai-network while preserving partial text', async () => {
    const harness = createHarness()
    const pending = harness.client.stream(
      { config: CONFIG, prompt: 'hi' },
      { onDelta: () => {} },
    )
    const handle = harness.transport.lastStream
    handle.push(sseChunk('delta:before'))
    handle.fail(new Error('socket exploded with AI OUTPUT'))

    const error = await pluginErrorOf(pending)
    expect(error).toBeInstanceOf(StreamFailure)
    expect((error as StreamFailure).partialText).toBe('before')
    expect(error.app.code).toBe('ai-network')
    expect(error.app.detail).toBe('transport failure')
    expect(error.app.detail).not.toContain('AI OUTPUT')
  })

  it('settles only once when done and transport completion both arrive', async () => {
    const harness = createHarness()
    const deltas: string[] = []
    const pending = harness.client.stream(
      { config: CONFIG, prompt: 'hi' },
      { onDelta: text => deltas.push(text) },
    )
    const handle = harness.transport.lastStream

    handle.push(sseChunk('delta:a'))
    handle.push(sseChunk('done'))
    handle.finish()
    handle.finish()

    await expect(pending).resolves.toEqual({ text: 'a', truncated: false })
    expect(deltas).toEqual(['a'])
    expect(handle.cancelCount).toBe(1)
  })

  it('rejects a stream whose cumulative bytes exceed 1 MiB', async () => {
    const harness = createHarness()
    const pending = harness.client.stream(
      { config: CONFIG, prompt: 'hi' },
      { onDelta: () => {} },
    )
    const handle = harness.transport.lastStream

    const first = sseChunk(`delta:${'x'.repeat(600_000)}`)
    handle.push(first)
    handle.push('y'.repeat(600_000))

    const error = await pluginErrorOf(pending)
    expect(error).toBeInstanceOf(StreamFailure)
    expect((error as StreamFailure).partialText).toHaveLength(600_000)
    expect(error.app.code).toBe('ai-response-too-large')
    expect(error.app.messageKey).toBe('error-ai-response-too-large')
    expect(handle.cancelCount).toBe(1)
  })

  it('rejects an oversized prompt before building or starting a stream', async () => {
    const harness = createHarness()
    const prompt = '中'.repeat(Math.ceil(ONE_MIB / 3) + 1)
    const error = await pluginErrorOf(harness.client.stream(
      { config: CONFIG, prompt },
      { onDelta: () => {} },
    ))
    expect(error.app.code).toBe('request-too-large')
    expect(harness.adapter.builds).toHaveLength(0)
    expect(harness.transport.streams).toHaveLength(0)
  })

  it('never logs prompts, keys, or streamed text', async () => {
    const harness = createHarness()
    const pending = harness.client.stream(
      { config: CONFIG, prompt: 'TOPSECRET-PROMPT' },
      { onDelta: () => {} },
    )
    const handle = harness.transport.lastStream
    handle.push(sseChunk('delta:classified-output'))
    handle.push(sseChunk('done'))
    await pending

    const logged = harness.logger.text()
    expect(logged).not.toContain('TOPSECRET-PROMPT')
    expect(logged).not.toContain('classified-output')
    expect(logged).not.toContain(CONFIG.apiKey)
    expect(logged).not.toContain(CONFIG.baseUrl)
  })
})
