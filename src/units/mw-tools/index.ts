import type { MwTools } from '../../foundation/interfaces'
import { assembleWordResult } from './assemble'
import { normalizeLearnersResponse, normalizeMwResponse } from './normalize'
import { isPronunciationUrl, pronunciationUrl } from './pronunciation'
import { buildDictionaryReference } from './reference'

/** 创建 MW 响应规范化、词典引用与单词结果组装工具。 */
export function createMwTools(): MwTools {
  return {
    normalize: normalizeMwResponse,
    buildReference: buildDictionaryReference,
    assemble: assembleWordResult,
    pronunciationUrl,
    isPronunciationUrl,
  }
}

export {
  assembleWordResult,
  buildDictionaryReference,
  normalizeLearnersResponse,
  normalizeMwResponse,
}
