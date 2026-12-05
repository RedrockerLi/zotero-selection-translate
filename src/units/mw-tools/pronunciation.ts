import { DICTIONARY } from '../../foundation/constants'

/** MW 发音文件名允许的字符集；文件名会直接进入 URL 路径。 */
const AUDIO_ID_PATTERN = /^[A-Za-z0-9_]+$/

/**
 * 只接受 MW Learner's 官方发音媒体目录下的 mp3 地址：
 * https、固定 host、固定路径前缀、白名单子目录、纯文件名，禁止 query/hash。
 */
const AUDIO_URL_PATTERN =
  /^https:\/\/media\.merriam-webster\.com\/audio\/prons\/en\/us\/mp3\/(?:bix|gg|number|[a-z])\/[A-Za-z0-9_]+\.mp3$/

/** 发音文件名是否合法；normalize 与 assemble 共用同一字符集。 */
export function isAudioId(value: string): boolean {
  return typeof value === 'string' && AUDIO_ID_PATTERN.test(value)
}

/**
 * 把 MW 发音文件名映射到官方媒体地址。
 * 子目录规则：bix* → bix，gg* → gg，字母开头 → 首字母小写，其余 → number。
 */
export function pronunciationUrl(id: string): string | undefined {
  if (!isAudioId(id)) return undefined
  let subdirectory = 'number'
  if (id.startsWith('bix')) subdirectory = 'bix'
  else if (id.startsWith('gg')) subdirectory = 'gg'
  else if (/^[A-Za-z]/.test(id)) subdirectory = id[0].toLowerCase()
  return `${DICTIONARY.audioBase}/${subdirectory}/${id}.mp3`
}

/**
 * 严格校验发音地址。除协议、host、路径外，也拒绝空白与任何额外字符，
 * 避免词条里的任意地址被后续音频请求使用（JS 的 `$` 会匹配末尾换行前的位置）。
 */
export function isPronunciationUrl(url: string): boolean {
  if (typeof url !== 'string') return false
  if (/\s/.test(url)) return false
  return AUDIO_URL_PATTERN.test(url)
}
