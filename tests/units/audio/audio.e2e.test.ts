import { describe, expect, it } from 'vitest'
import {
  AUDIO_URL,
  MP3_BYTES,
  MP3_DATA_URL,
  createHarness,
} from './fakes'

describe('audio service unit e2e', () => {
  it('runs cache miss -> download/play -> cache hit -> stop', async () => {
    const { service, http, cache, players, doc } = createHarness()
    http.route(AUDIO_URL, {
      status: 200,
      bytes: MP3_BYTES,
      headers: { 'content-type': 'audio/mpeg' },
    })

    await service.play(AUDIO_URL, doc)

    expect(cache.getCalls).toEqual([AUDIO_URL])
    expect(http.requests).toHaveLength(1)
    expect(http.requests[0]).toMatchObject({
      method: 'GET',
      url: AUDIO_URL,
      options: {
        responseType: 'arraybuffer',
        maxResponseBytes: 1024 * 1024,
      },
    })
    expect(cache.putCalls).toHaveLength(1)
    expect(cache.putCalls[0]).toMatchObject({ url: AUDIO_URL, mime: 'audio/mpeg' })
    expect(Array.from(cache.putCalls[0]?.bytes ?? [])).toEqual(Array.from(MP3_BYTES))
    expect(players.count).toBe(1)
    expect(players.calls).toEqual([
      { type: 'play', player: 0, dataUrl: MP3_DATA_URL },
    ])

    await service.play(AUDIO_URL, doc)

    expect(http.requests).toHaveLength(1)
    expect(cache.getCalls).toEqual([AUDIO_URL, AUDIO_URL])
    expect(cache.putCalls).toHaveLength(1)
    expect(players.count).toBe(2)
    expect(players.calls.map(call => `${call.type}#${call.player}`)).toEqual([
      'play#0',
      'stop#0',
      'dispose#0',
      'play#1',
    ])
    expect(players.calls[3]?.dataUrl).toBe(MP3_DATA_URL)

    service.stop()

    expect(players.calls.map(call => `${call.type}#${call.player}`)).toEqual([
      'play#0',
      'stop#0',
      'dispose#0',
      'play#1',
      'stop#1',
      'dispose#1',
    ])
  })
})
