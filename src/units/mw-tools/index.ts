import type { MwTools } from '../../foundation/interfaces'
import { assembleDictionaryWordResult, assemblePlainWordResult } from './assemble'
import { normalizeLearnersResponse, normalizeMwResponse } from './normalize'
import { isPronunciationUrl, pronunciationUrl } from './pronunciation'
import { buildDictionaryReference } from './reference'

/** 创建 MW 响应规范化、词典引用与单词结果组装工具。 */
export function createMwTools(): MwTools {
  return {
    normalize: normalizeMwResponse,
    buildReference: buildDictionaryReference,
    assemble: assembleDictionaryWordResult,
    assemblePlain: assemblePlainWordResult,
    pronunciationUrl,
    isPronunciationUrl,
  }
}

export {
  assembleDictionaryWordResult,
  assemblePlainWordResult,
  buildDictionaryReference,
  normalizeLearnersResponse,
  normalizeMwResponse,
}
