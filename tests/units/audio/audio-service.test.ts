import { describe, expect, it } from 'vitest'
import { LIMITS, TIME } from '../../../src/foundation/constants'
import { waitFor } from '../../helpers/fake-http'
import {
  AUDIO_URL,
  AUDIO_URL_ALT,
  MP3_BYTES,
  MP3_DATA_URL,
  createHarness,
  expectPluginError,
} from './fakes'

const AUDIO_HEADERS = { 'content-type': 'audio/mpeg' }

describe('audio service', () => {
  it('rejects a non-MW pronunciation URL without requesting or caching', async () => {
    const { service, http, cache, players, mw, doc } = createHarness()

    const error = await expectPluginError(service.play('https://example.com/evil.mp3', doc))

    expect(error.app.messageKey).toBe('error-unknown')
    expect(error.app.code).toBe('audio-invalid-url')
    expect(mw.checked).toEqual(['https://example.com/evil.mp3'])
    expect(http.requests).toHaveLength(0)
    expect(cache.getCalls).toHaveLength(0)
    expect(players.calls).toHaveLength(0)
  })

  it('stops the active player before validating a new URL', async () => {
    const { service, cache, players, http, doc } = createHarness()
    cache.audio.set(AUDIO_URL, { mime: 'audio/mpeg', bytes: MP3_BYTES })

    await service.play(AUDIO_URL, doc)
    expect(players.typesFor(0)).toEqual(['play'])

    await expectPluginError(service.play('https://example.com/evil.mp3', doc))

    expect(players.typesFor(0)).toEqual(['play', 'stop', 'dispose'])
    expect(players.count).toBe(1)
    expect(http.requests).toHaveLength(0)
  })

  it('rejects a response whose content type is not audio', async () => {
    const { service, http, cache, players, doc } = createHarness()
    http.route(AUDIO_URL, {
      status: 200,
      bytes: MP3_BYTES,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    })

    const error = await expectPluginError(service.play(AUDIO_URL, doc))

    expect(error.app.code).toBe('audio-mime')
    expect(cache.putCalls).toHaveLength(0)
    expect(players.calls).toHaveLength(0)
  })

  it('rejects audio larger than the 1 MiB limit', async () => {
    const { service, http, cache, players, doc } = createHarness()
    http.route(AUDIO_URL, {
      status: 200,
      bytes: new Uint8Array(LIMITS.maxAudioBytes + 1),
      headers: AUDIO_HEADERS,
    })

    const error = await expectPluginError(service.play(AUDIO_URL, doc))

    expect(error.app.code).toBe('audio-size')
    expect(cache.putCalls).toHaveLength(0)
    expect(players.calls).toHaveLength(0)
  })

  it('rejects an empty audio body without caching', async () => {
    const { service, http, cache, players, doc } = createHarness()
    http.route(AUDIO_URL, {
      status: 200,
      bytes: new Uint8Array(0),
      headers: AUDIO_HEADERS,
    })

    const error = await expectPluginError(service.play(AUDIO_URL, doc))

    expect(error.app.code).toBe('audio-empty')
    expect(cache.putCalls).toHaveLength(0)
    expect(players.calls).toHaveLength(0)
  })

  it('ignores cached audio that violates the audio constraints', async () => {
    const invalidMime = createHarness()
    invalidMime.cache.audio.set(AUDIO_URL, { mime: 'text/html', bytes: MP3_BYTES })
    invalidMime.http.route(AUDIO_URL, {
      status: 200,
      bytes: MP3_BYTES,
      headers: AUDIO_HEADERS,
    })
    await invalidMime.service.play(AUDIO_URL, invalidMime.doc)
    expect(invalidMime.http.requests).toHaveLength(1)
    expect(invalidMime.cache.putCalls).toHaveLength(1)
    expect(invalidMime.cache.putCalls[0]?.mime).toBe('audio/mpeg')
    expect(invalidMime.players.calls[0]?.dataUrl).toBe(MP3_DATA_URL)

    const emptyBytes = createHarness()
    emptyBytes.cache.audio.set(AUDIO_URL, { mime: 'audio/mpeg', bytes: new Uint8Array(0) })
    emptyBytes.http.route(AUDIO_URL, {
      status: 200,
      bytes: MP3_BYTES,
      headers: AUDIO_HEADERS,
    })
    await emptyBytes.service.play(AUDIO_URL, emptyBytes.doc)
    expect(emptyBytes.http.requests).toHaveLength(1)
    expect(emptyBytes.players.calls[0]?.dataUrl).toBe(MP3_DATA_URL)
  })

  it('plays cached audio as a data URL without any network request', async () => {
    const { service, http, cache, players, doc } = createHarness()
    cache.audio.set(AUDIO_URL, { mime: 'audio/mpeg', bytes: MP3_BYTES })

    await service.play(AUDIO_URL, doc)

    expect(http.requests).toHaveLength(0)
    expect(cache.putCalls).toHaveLength(0)
    expect(players.count).toBe(1)
    expect(players.calls).toEqual([
      { type: 'play', player: 0, dataUrl: MP3_DATA_URL },
    ])
    expect(players.docs).toEqual([doc])
  })

  it('encodes payloads larger than one btoa chunk without corrupting bytes', async () => {
    const { service, cache, players, doc } = createHarness()
    const bytes = new Uint8Array(70_000)
    for (let index = 0; index < bytes.length; index += 1) {
      bytes[index] = index % 251
    }
    cache.audio.set(AUDIO_URL, { mime: 'audio/mpeg', bytes })

    await service.play(AUDIO_URL, doc)

    const dataUrl = players.calls[0]?.dataUrl ?? ''
    const prefix = 'data:audio/mpeg;base64,'
    expect(dataUrl.startsWith(prefix)).toBe(true)
    const decoded = Buffer.from(dataUrl.slice(prefix.length), 'base64')
    expect(decoded.equals(Buffer.from(bytes))).toBe(true)
  })

  it('stops the previous player when play is called again', async () => {
    const { service, cache, players, doc } = createHarness()
    const altBytes = new Uint8Array([0x01, 0x02, 0x03])
    cache.audio.set(AUDIO_URL, { mime: 'audio/mpeg', bytes: MP3_BYTES })
    cache.audio.set(AUDIO_URL_ALT, { mime: 'audio/mpeg', bytes: altBytes })

    await service.play(AUDIO_URL, doc)
    await service.play(AUDIO_URL_ALT, doc)

    expect(players.count).toBe(2)
    expect(players.typesFor(0)).toEqual(['play', 'stop', 'dispose'])
    expect(players.typesFor(1)).toEqual(['play'])
    expect(players.callsFor(1)[0]?.dataUrl).toBe('data:audio/mpeg;base64,AQID')
  })

  it('stop releases the player once and is idempotent', async () => {
    const { service, cache, players, doc } = createHarness()
    cache.audio.set(AUDIO_URL, { mime: 'audio/mpeg', bytes: MP3_BYTES })

    await service.play(AUDIO_URL, doc)
    service.stop()
    service.stop()

    expect(players.typesFor(0)).toEqual(['play', 'stop', 'dispose'])
    expect(players.count).toBe(1)
  })

  it('dispose releases the player and rejects later play calls', async () => {
    const { service, cache, players, doc } = createHarness()
    cache.audio.set(AUDIO_URL, { mime: 'audio/mpeg', bytes: MP3_BYTES })

    await service.play(AUDIO_URL, doc)
    service.dispose()
    service.dispose()

    expect(players.typesFor(0)).toEqual(['play', 'stop', 'dispose'])
    const error = await expectPluginError(service.play(AUDIO_URL, doc))
    expect(error.app.code).toBe('audio-disposed')
    expect(players.count).toBe(1)
  })

  it('does not cache or play when the download returns a non-2xx status', async () => {
    const { service, http, cache, players, doc } = createHarness()
    http.route(AUDIO_URL, { status: 503, body: 'unavailable' })

    const error = await expectPluginError(service.play(AUDIO_URL, doc))

    expect(error.app.code).toBe('audio-status')
    expect(cache.getCalls).toEqual([AUDIO_URL])
    expect(cache.putCalls).toHaveLength(0)
    expect(players.calls).toHaveLength(0)
  })

  it('passes the audio timeout and maps a transport timeout to PluginError', async () => {
    const { service, http, transport, cache, players, doc } = createHarness()
    http.route(AUDIO_URL, { networkError: new Error('Request timed out after 15000ms') })

    const error = await expectPluginError(service.play(AUDIO_URL, doc))

    expect(error.app.messageKey).toBe('error-unknown')
    expect(error.app.code).toBe('audio-download')
    expect(transport.specs).toHaveLength(1)
    expect(transport.specs[0]).toMatchObject({
      method: 'GET',
      url: AUDIO_URL,
      responseType: 'arraybuffer',
      timeoutMs: TIME.audioTimeoutMs,
      maxResponseBytes: LIMITS.maxAudioBytes,
    })
    expect(cache.putCalls).toHaveLength(0)
    expect(players.calls).toHaveLength(0)
  })

  it('releases the player when playback fails', async () => {
    const { service, cache, players, doc } = createHarness()
    cache.audio.set(AUDIO_URL, { mime: 'audio/mpeg', bytes: MP3_BYTES })
    players.playError = new Error('autoplay blocked')

    const error = await expectPluginError(service.play(AUDIO_URL, doc))

    expect(error.app.code).toBe('audio-playback')
    expect(players.typesFor(0)).toEqual(['play', 'stop', 'dispose'])
  })

  it('keeps playing when cache reads or writes fail', async () => {
    const readFailure = createHarness()
    readFailure.cache.getError = new Error('cache read failed')
    readFailure.http.route(AUDIO_URL, {
      status: 200,
      bytes: MP3_BYTES,
      headers: AUDIO_HEADERS,
    })
    await readFailure.service.play(AUDIO_URL, readFailure.doc)
    expect(readFailure.players.count).toBe(1)
    expect(readFailure.cache.putCalls).toHaveLength(1)

    const writeFailure = createHarness()
    writeFailure.cache.putError = new Error('disk full')
    writeFailure.http.route(AUDIO_URL, {
      status: 200,
      bytes: MP3_BYTES,
      headers: AUDIO_HEADERS,
    })
    await writeFailure.service.play(AUDIO_URL, writeFailure.doc)
    expect(writeFailure.players.count).toBe(1)
    expect(writeFailure.players.calls[0]?.dataUrl).toBe(MP3_DATA_URL)
  })

  it('aborts an in-flight download when stopped', async () => {
    const { service, http, transport, cache, players, doc } = createHarness()
    http.route(AUDIO_URL, { hang: true })

    const pending = service.play(AUDIO_URL, doc)
    await waitFor(() => http.requests.length === 1)
    service.stop()
    await pending

    expect(transport.specs[0]?.signal?.aborted).toBe(true)
    expect(cache.putCalls).toHaveLength(0)
    expect(players.calls).toHaveLength(0)
  })
})
