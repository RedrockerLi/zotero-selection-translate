import { describe, expect, it } from 'vitest'
import { TIME } from '../../../src/foundation/constants'
import { isCancelled } from '../../../src/foundation/errors'
import { CONFIG, flushMicrotasks, pluginErrorOf, response, sseChunk } from './fakes'
import { createHarness } from './harness'

describe('AiClient.testConnection', () => {
  it('sends a minimal streaming test request and reports time to first delta', async () => {
    const harness = createHarness()
    const pending = harness.client.testConnection({
      config: CONFIG,
      prompt: 'Translate "Hello"',
    })
    const handle = harness.transport.lastStream

    expect(harness.adapter.builds).toEqual([
      { config: CONFIG, prompt: 'Translate "Hello"', purpose: 'test', stream: true },
    ])
    expect(handle.spec.connectTimeoutMs).toBe(TIME.testConnectionTimeoutMs)
    expect(handle.spec.totalTimeoutMs).toBe(TIME.testConnectionTimeoutMs)

    harness.clock.advance(1_234)
    handle.push(sseChunk('delta:你好'))

    await expect(pending).resolves.toEqual({ elapsedMs: 1_234 })
    expect(handle.cancelCount).toBe(1)
    expect(harness.clock.pending()).toBe(0)
  })

  it('does not wait for the stream to finish after the first delta', async () => {
    const harness = createHarness()
    const pending = harness.client.testConnection({ config: CONFIG, prompt: 'hi' })
    const handle = harness.transport.lastStream

    handle.push(sseChunk('delta:H'))
    await expect(pending).resolves.toEqual({ elapsedMs: 0 })
    expect(handle.cancelCount).toBe(1)
    expect(harness.clock.pending()).toBe(0)
  })

  it('fails when no delta arrives within 20s', async () => {
    const harness = createHarness()
    const pending = harness.client.testConnection({ config: CONFIG, prompt: 'hi' })
    const handle = harness.transport.lastStream

    harness.clock.advance(TIME.testConnectionTimeoutMs - 1)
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
    expect(error.app.messageKey).toBe('error-ai-network')
    expect(handle.spec.signal?.aborted).toBe(true)
    expect(handle.cancelCount).toBe(1)
  })

  it('keeps the 20s deadline when bytes arrive but no delta does', async () => {
    const harness = createHarness()
    const pending = harness.client.testConnection({ config: CONFIG, prompt: 'hi' })
    const handle = harness.transport.lastStream

    handle.firstByte()
    harness.clock.advance(TIME.testConnectionTimeoutMs)

    const error = await pluginErrorOf(pending)
    expect(error.app.code).toBe('ai-network')
    expect(handle.cancelCount).toBe(1)
  })

  it('maps HTTP failures instead of reporting success', async () => {
    const harness = createHarness()
    harness.transport.requestImpl = async () => response(200, '{}')
    const pending = harness.client.testConnection({ config: CONFIG, prompt: 'hi' })
    harness.transport.lastStream.status(401)

    const error = await pluginErrorOf(pending)
    expect(error.app.code).toBe('ai-auth')
    expect(error.app.messageKey).toBe('error-ai-auth')
  })

  it('rejects a cancelled stream without exposing output', async () => {
    const harness = createHarness()
    const pending = harness.client.testConnection({ config: CONFIG, prompt: 'hi' })
    const handle = harness.transport.lastStream
    handle.fail(Object.assign(new Error('cancelled'), { name: 'CancelledException' }))

    const error = await pluginErrorOf(pending)
    expect(isCancelled(error)).toBe(true)
    expect(error.app.code).toBe('cancelled')
  })
})
