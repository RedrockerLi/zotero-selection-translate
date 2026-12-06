import { DICTIONARY } from '../../../src/foundation/constants'
import { PluginError } from '../../../src/foundation/errors'
import type {
  AudioService,
  CacheService,
  HttpTransport,
  MwTools,
} from '../../../src/foundation/interfaces'
import type {
  AudioPlayer,
  AudioPlayerFactory,
} from '../../../src/foundation/ports'
import type {
  CacheStats,
  DictionaryLookup,
  RequestSpec,
  StreamRequestSpec,
} from '../../../src/foundation/types'
import { createAudioService } from '../../../src/units/audio'
import { FakeHttp } from '../../helpers/fake-http'

export const MW_AUDIO_BASE = DICTIONARY.audioBase
export const AUDIO_URL = `${MW_AUDIO_BASE}/test/test001.mp3`
export const AUDIO_URL_ALT = `${MW_AUDIO_BASE}/test/test002.mp3`
export const MP3_BYTES = new Uint8Array([0x49, 0x44, 0x33, 0x04])
export const MP3_DATA_URL = 'data:audio/mpeg;base64,SUQzBA=='

/** 把 FakeHttp 适配成 HttpTransport，同时记录调用方传入的 RequestSpec。 */
export class FakeHttpTransport implements HttpTransport {
  readonly specs: RequestSpec[] = []

  constructor(private readonly http: FakeHttp) {}

  async request(spec: RequestSpec): Promise<{
    status: number
    headers: Record<string, string>
    text?: string
    bytes?: Uint8Array
  }> {
    this.specs.push({ ...spec })
    const signal = spec.signal
    let cancel: (() => void) | null = null
    const onAbort = (): void => {
      cancel?.()
    }
    if (signal) {
      if (signal.aborted) onAbort()
      else signal.addEventListener('abort', onAbort, { once: true })
    }
    try {
      const xhr = await this.http.request(spec.method, spec.url, {
        responseType: spec.responseType,
        timeout: spec.timeoutMs,
        maxResponseBytes: spec.maxResponseBytes,
        ...(spec.headers ? { headers: spec.headers } : {}),
        ...(signal
          ? {
              cancellerReceiver: (receiver: () => void) => {
                cancel = receiver
                if (signal.aborted) receiver()
              },
            }
          : {}),
      })
      const response: {
        status: number
        headers: Record<string, string>
        text?: string
        bytes?: Uint8Array
      } = {
        status: xhr.status,
        headers: parseHeaders(xhr.getAllResponseHeaders()),
      }
      if (xhr.response instanceof ArrayBuffer) {
        response.bytes = new Uint8Array(xhr.response)
      }
      if (xhr.responseText) response.text = xhr.responseText
      return response
    }
    finally {
      signal?.removeEventListener('abort', onAbort)
    }
  }

  stream(_spec: StreamRequestSpec): { cancel(): void; done: Promise<void> } {
    throw new Error('FakeHttpTransport.stream is not supported')
  }
}

function parseHeaders(raw: string): Record<string, string> {
  const headers: Record<string, string> = {}
  for (const line of raw.split('\r\n')) {
    const index = line.indexOf(':')
    if (index <= 0) continue
    headers[line.slice(0, index).trim().toLowerCase()] = line.slice(index + 1).trim()
  }
  return headers
}

/** 只实现音频部分的内存缓存；词典方法与统计返回空值。 */
export class FakeAudioCache implements CacheService {
  readonly audio = new Map<string, { mime: string; bytes: Uint8Array }>()
  readonly getCalls: string[] = []
  readonly putCalls: Array<{ url: string; mime: string; bytes: Uint8Array }> = []
  getError: Error | null = null
  putError: Error | null = null

  async ready(): Promise<void> {}

  async getLookup(_query: string): Promise<DictionaryLookup | null> {
    return null
  }

  async getStaleLookup(_query: string): Promise<DictionaryLookup | null> {
    return null
  }

  async putLookup(_query: string, _lookup: DictionaryLookup, _ttlMs: number | null): Promise<void> {}

  async getAudio(url: string): Promise<{ mime: string; bytes: Uint8Array } | null> {
    this.getCalls.push(url)
    if (this.getError) throw this.getError
    return this.audio.get(url) ?? null
  }

  async putAudio(url: string, mime: string, bytes: Uint8Array): Promise<void> {
    this.putCalls.push({ url, mime, bytes })
    if (this.putError) throw this.putError
    this.audio.set(url, { mime, bytes })
  }

  async stats(): Promise<CacheStats> {
    return {
      lookups: { entries: 0, bytes: 0 },
      audio: { entries: this.audio.size, bytes: 0 },
      available: true,
    }
  }

  async clearLookups(): Promise<void> {}

  async clearAudio(): Promise<void> {
    this.audio.clear()
  }

  async close(): Promise<void> {}
}

/** 默认只接受 media.merriam-webster.com 前缀，与真实 MW 工具语义一致。 */
export class FakeMwTools implements MwTools {
  readonly checked: string[] = []

  isPronunciationUrl(url: string): boolean {
    this.checked.push(url)
    return url.startsWith(MW_AUDIO_BASE)
  }

  normalize(): never {
    throw new Error('FakeMwTools.normalize is not used')
  }

  buildReference(): never {
    throw new Error('FakeMwTools.buildReference is not used')
  }

  assemble(): never {
    throw new Error('FakeMwTools.assemble is not used')
  }

  assemblePlain(): never {
    throw new Error('FakeMwTools.assemblePlain is not used')
  }

  pronunciationUrl(): undefined {
    return undefined
  }
}

export interface FakePlayerCall {
  type: 'play' | 'stop' | 'dispose'
  player: number
  dataUrl?: string
}

export class FakePlayerFactory implements AudioPlayerFactory {
  readonly calls: FakePlayerCall[] = []
  readonly docs: Document[] = []
  playError: Error | null = null
  private created = 0

  get count(): number {
    return this.created
  }

  create(doc: Document): AudioPlayer {
    this.docs.push(doc)
    const playerIndex = this.created
    this.created += 1
    const record = (type: FakePlayerCall['type'], dataUrl?: string): void => {
      this.calls.push({
        type,
        player: playerIndex,
        ...(dataUrl === undefined ? {} : { dataUrl }),
      })
    }
    return {
      play: async (dataUrl: string) => {
        record('play', dataUrl)
        if (this.playError) throw this.playError
      },
      stop: () => {
        record('stop')
      },
      dispose: () => {
        record('dispose')
      },
    }
  }

  callsFor(player: number): FakePlayerCall[] {
    return this.calls.filter(call => call.player === player)
  }

  typesFor(player: number): string[] {
    return this.callsFor(player).map(call => call.type)
  }
}

export interface AudioHarness {
  http: FakeHttp
  transport: FakeHttpTransport
  cache: FakeAudioCache
  players: FakePlayerFactory
  mw: FakeMwTools
  service: AudioService
  doc: Document
}

/** 组装 audio 单元的测试依赖；每个测试使用独立实例。 */
export function createHarness(options: {
  http?: FakeHttp
  cache?: FakeAudioCache
  players?: FakePlayerFactory
  mw?: FakeMwTools
} = {}): AudioHarness {
  const http = options.http ?? new FakeHttp()
  const cache = options.cache ?? new FakeAudioCache()
  const players = options.players ?? new FakePlayerFactory()
  const mw = options.mw ?? new FakeMwTools()
  const transport = new FakeHttpTransport(http)
  const service = createAudioService({ http: transport, cache, players, mw })
  return {
    http,
    transport,
    cache,
    players,
    mw,
    service,
    doc: {} as Document,
  }
}

export async function expectPluginError(promise: Promise<void>): Promise<PluginError> {
  try {
    await promise
  }
  catch (error) {
    if (!(error instanceof PluginError)) throw error
    return error
  }
  throw new Error('expected promise to reject with PluginError')
}
