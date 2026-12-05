import { createError, type PluginError } from '../../foundation/errors'
import { LIMITS, TIME } from '../../foundation/constants'
import type {
  AudioService,
  CacheService,
  HttpTransport,
  MwTools,
} from '../../foundation/interfaces'
import type {
  AudioPlayer,
  AudioPlayerFactory,
  Clock,
  Logger,
} from '../../foundation/ports'
import { createAbortController, messageOf } from '../../foundation/util'

export interface AudioServiceDeps {
  http: HttpTransport
  cache: CacheService
  players: AudioPlayerFactory
  mw: MwTools
  /** 组合根统一注入；音频下载超时由 HttpTransport 按 timeoutMs 处理。 */
  clock?: Clock
  logger?: Logger
}

interface AudioPayload {
  mime: string
  bytes: Uint8Array
}

const AUDIO_ERROR_CODES = {
  disposed: 'audio-disposed',
  invalidUrl: 'audio-invalid-url',
  download: 'audio-download',
  status: 'audio-status',
  mime: 'audio-mime',
  empty: 'audio-empty',
  size: 'audio-size',
  encode: 'audio-encode',
  player: 'audio-player',
  playback: 'audio-playback',
} as const

/** 每个 btoa 分块长度为 3 的倍数，拼接后不会产生错误的填充。 */
const BASE64_CHUNK_BYTES = 3 * 4096

/**
 * 发音音频服务：校验 MW 音频 URL，读取缓存或通过 HttpTransport 下载，
 * 转为 data URL 后交由注入的 AudioPlayer 播放。
 * 所有失败统一抛出 PluginError，由 controller 捕获后静默处理。
 */
export function createAudioService(deps: AudioServiceDeps): AudioService {
  let activePlayer: AudioPlayer | null = null
  let activeUrl: string | null = null
  let activeController: AbortController | null = null
  let generation = 0
  let disposed = false

  function audioError(
    stage: 'transport' | 'ui' | 'lifecycle',
    code: string,
    detail: string,
    cause?: unknown,
  ): PluginError {
    return createError({
      stage,
      code,
      messageKey: 'error-unknown',
      detail,
      cause,
    })
  }

  function releasePlayer(player: AudioPlayer): void {
    try {
      player.stop()
    }
    catch (error) {
      deps.logger?.warn('audio.player.stop-failed', { detail: messageOf(error) })
    }
    try {
      player.dispose()
    }
    catch (error) {
      deps.logger?.warn('audio.player.dispose-failed', { detail: messageOf(error) })
    }
  }

  function releaseIfActive(player: AudioPlayer): void {
    if (activePlayer !== player) return
    activePlayer = null
    activeUrl = null
    releasePlayer(player)
  }

  function releaseActive(): void {
    const player = activePlayer
    const url = activeUrl
    activePlayer = null
    activeUrl = null
    if (!player) return
    releasePlayer(player)
    if (url) deps.logger?.debug('audio.player.released', { url })
  }

  function abortActiveRequest(): void {
    const controller = activeController
    activeController = null
    if (!controller) return
    try {
      controller.abort()
    }
    catch (error) {
      deps.logger?.warn('audio.abort-failed', { detail: messageOf(error) })
    }
  }

  function stopInternal(): void {
    generation += 1
    abortActiveRequest()
    releaseActive()
  }

  function isPronunciationUrl(url: string): boolean {
    try {
      return deps.mw.isPronunciationUrl(url)
    }
    catch (error) {
      throw audioError('transport', AUDIO_ERROR_CODES.invalidUrl, 'pronunciation URL check failed', error)
    }
  }

  async function readCachedAudio(url: string): Promise<AudioPayload | null> {
    try {
      const cached = await deps.cache.getAudio(url)
      if (!cached) return null
      const payload = validateAudioPayload(cached.mime, cached.bytes)
      if (!payload) {
        deps.logger?.warn('audio.cache.invalid', { url })
        return null
      }
      return payload
    }
    catch (error) {
      deps.logger?.warn('audio.cache.read-failed', { detail: messageOf(error) })
      return null
    }
  }

  async function writeCachedAudio(url: string, payload: AudioPayload): Promise<void> {
    try {
      await deps.cache.putAudio(url, payload.mime, payload.bytes)
    }
    catch (error) {
      deps.logger?.warn('audio.cache.write-failed', { detail: messageOf(error) })
    }
  }

  async function downloadAudio(url: string, signal: AbortSignal): Promise<AudioPayload> {
    let response: Awaited<ReturnType<HttpTransport['request']>>
    try {
      response = await deps.http.request({
        method: 'GET',
        url,
        maxResponseBytes: LIMITS.maxAudioBytes,
        timeoutMs: TIME.audioTimeoutMs,
        responseType: 'arraybuffer',
        signal,
      })
    }
    catch (error) {
      throw audioError('transport', AUDIO_ERROR_CODES.download, 'audio download failed', error)
    }

    if (response.status < 200 || response.status >= 300) {
      throw audioError('transport', AUDIO_ERROR_CODES.status, `audio request returned status ${response.status}`)
    }

    const rawType = headerValue(response.headers, 'content-type')
    const mime = normalizeMime(rawType)
    if (!mime.startsWith('audio/')) {
      throw audioError('transport', AUDIO_ERROR_CODES.mime, `unexpected audio content type: ${rawType ?? 'missing'}`)
    }

    const bytes = response.bytes
    if (!(bytes instanceof Uint8Array)) {
      throw audioError('transport', AUDIO_ERROR_CODES.download, 'audio response has no bytes')
    }
    if (bytes.length === 0) {
      throw audioError('transport', AUDIO_ERROR_CODES.empty, 'audio response is empty')
    }
    if (bytes.length > LIMITS.maxAudioBytes) {
      throw audioError('transport', AUDIO_ERROR_CODES.size, `audio exceeds ${LIMITS.maxAudioBytes} bytes`)
    }

    return { mime, bytes }
  }

  async function loadPayload(url: string, signal: AbortSignal): Promise<AudioPayload> {
    const cached = await readCachedAudio(url)
    if (cached) {
      deps.logger?.debug('audio.cache.hit', { url })
      return cached
    }
    deps.logger?.debug('audio.cache.miss', { url })
    const downloaded = await downloadAudio(url, signal)
    if (!signal.aborted) {
      // 缓存只用于性能：写入不阻塞本次播放，失败已在 writeCachedAudio 内降级。
      void writeCachedAudio(url, downloaded)
    }
    return downloaded
  }

  async function play(url: string, doc: Document): Promise<void> {
    if (disposed) {
      throw audioError('lifecycle', AUDIO_ERROR_CODES.disposed, 'audio service is disposed')
    }

    stopInternal()
    const token = generation

    let controller: AbortController
    try {
      controller = createAbortController()
    }
    catch (error) {
      throw audioError('lifecycle', AUDIO_ERROR_CODES.download, 'AbortController is unavailable', error)
    }
    activeController = controller

    let player: AudioPlayer | null = null
    try {
      if (!isPronunciationUrl(url)) {
        throw audioError('transport', AUDIO_ERROR_CODES.invalidUrl, 'URL is not a Merriam-Webster pronunciation')
      }

      const payload = await loadPayload(url, controller.signal)
      if (token !== generation) return

      let dataUrl: string
      try {
        dataUrl = `data:${payload.mime};base64,${toBase64(payload.bytes)}`
      }
      catch (error) {
        throw audioError('ui', AUDIO_ERROR_CODES.encode, 'audio encoding failed', error)
      }

      try {
        player = deps.players.create(doc)
      }
      catch (error) {
        throw audioError('ui', AUDIO_ERROR_CODES.player, 'audio player creation failed', error)
      }

      activePlayer = player
      activeUrl = url

      try {
        await player.play(dataUrl)
      }
      catch (error) {
        if (token !== generation) return
        releaseIfActive(player)
        throw audioError('ui', AUDIO_ERROR_CODES.playback, 'audio playback failed', error)
      }

      if (token !== generation) releaseIfActive(player)
    }
    catch (error) {
      if (token !== generation) return
      throw error
    }
    finally {
      if (activeController === controller) activeController = null
    }
  }

  function stop(): void {
    stopInternal()
  }

  function dispose(): void {
    if (disposed) return
    disposed = true
    stopInternal()
  }

  return { play, stop, dispose }
}

function normalizeMime(raw: string | undefined): string {
  return raw?.split(';')[0]?.trim().toLowerCase() ?? ''
}

/** 网络与缓存数据共用同一套音频约束：audio/*、非空、≤1 MiB。 */
function validateAudioPayload(mime: string, bytes: Uint8Array): AudioPayload | null {
  const normalized = normalizeMime(mime)
  if (!normalized.startsWith('audio/')) return null
  if (!(bytes instanceof Uint8Array)) return null
  if (bytes.length === 0 || bytes.length > LIMITS.maxAudioBytes) return null
  return { mime: normalized, bytes }
}

function headerValue(headers: Record<string, string>, name: string): string | undefined {
  const target = name.toLowerCase()
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === target) return value
  }
  return undefined
}

/** 分块 btoa，避免一次编入整段二进制字符串造成调用栈溢出。 */
function toBase64(bytes: Uint8Array): string {
  let result = ''
  for (let offset = 0; offset < bytes.length; offset += BASE64_CHUNK_BYTES) {
    const end = Math.min(offset + BASE64_CHUNK_BYTES, bytes.length)
    let binary = ''
    for (let index = offset; index < end; index += 1) {
      binary += String.fromCharCode(bytes[index])
    }
    result += btoa(binary)
  }
  return result
}
