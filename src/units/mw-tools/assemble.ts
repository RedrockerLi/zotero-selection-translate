import { ERROR_CODES, LIMITS } from '../../foundation/constants'
import { createError } from '../../foundation/errors'
import type { L10nKey } from '../../foundation/l10n'
import type {
  DictionaryAiPayload,
  DictionaryCandidate,
  DictionaryResult,
  DictionarySense,
  DictionaryStatus,
  WordResult,
} from '../../foundation/types'
import { isRecord, truncate } from '../../foundation/util'
import { cleanDictionaryText } from './normalize'
import { pronunciationUrl } from './pronunciation'

/** 词典可用但 AI 义项 ID 无法匹配任何候选时的内部诊断。 */
export const DIAGNOSTIC_SENSE_UNMATCHED = 'dictionary-sense-unmatched'

/** AI 返回的 lemma 与命中的词典候选不一致时的内部诊断。 */
export const DIAGNOSTIC_LEMMA_MISMATCH = 'dictionary-lemma-mismatch'

/** 组装后英文释义为空时的内部诊断；卡片隐藏英文行。 */
export const DIAGNOSTIC_DEFINITION_MISSING = 'english-definition-missing'

/** 词典状态到卡片注记键的映射；hit 不显示注记。 */
export const DICTIONARY_NOTE_BY_STATUS: Partial<Record<DictionaryStatus, L10nKey>> = {
  'stale-cache': 'note-dictionary-stale',
  'not-configured': 'note-dictionary-no-key',
  'no-entry': 'note-dictionary-no-entry',
  auth: 'note-dictionary-auth',
  'rate-limit': 'note-dictionary-rate',
  timeout: 'note-dictionary-timeout',
  network: 'note-dictionary-unavailable',
  'invalid-response': 'note-dictionary-invalid',
  'cache-error': 'note-dictionary-unavailable',
}

const PAYLOAD_FIELDS = [
  'lemma',
  'context_sense_id',
  'meaning_in_context',
] as const

interface SenseMatch {
  candidate: DictionaryCandidate
  sense: DictionarySense
}

/** 把弯撇号统一为直撇号，用于原词与 lemma 的比较。 */
function straightenApostrophes(value: string): string {
  return value.replace(/[‘’]/g, "'")
}

/**
 * 规范化选区词/词典 query：trim、去首尾非字母字符、折叠空白、转小写。
 * 单词语义已由选区分类器保证，这里只做展示与回退用的保守清理。
 */
export function normalizeSelectedWord(value: string): string {
  if (typeof value !== 'string') return ''
  return straightenApostrophes(value)
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/^[^A-Za-z]+/, '')
    .replace(/[^A-Za-z]+$/, '')
    .toLowerCase()
}

/** 截断语境义，避免切断代理对。 */
function truncateMeaning(value: string): string {
  const truncated = truncate(value, LIMITS.maxMeaningChars)
  if (!truncated) return truncated
  const last = truncated.charCodeAt(truncated.length - 1)
  if (last >= 0xd800 && last <= 0xdbff) return truncated.slice(0, -1)
  return truncated
}

/** AI 响应三字段必须均为字符串且 meaning_in_context 非空。 */
export function isDictionaryAiPayload(value: unknown): value is DictionaryAiPayload {
  if (!isRecord(value)) return false
  for (const field of PAYLOAD_FIELDS) {
    if (typeof value[field] !== 'string') return false
  }
  return (value.meaning_in_context as string).trim().length > 0
}

function invalidPayloadError(result: DictionaryResult) {
  return createError({
    stage: 'ai',
    code: ERROR_CODES.aiInvalidJson,
    messageKey: 'error-ai-invalid-json',
    retryable: true,
    retryScope: result.retryable ? 'dictionary+ai' : 'ai',
  })
}

/** 以 sense ID 建索引；重复 ID 保留先出现的候选。 */
function buildSenseIndex(candidates: DictionaryCandidate[]): Map<string, SenseMatch> {
  const index = new Map<string, SenseMatch>()
  for (const candidate of candidates) {
    if (!isRecord(candidate) || !Array.isArray(candidate.senses)) continue
    for (const sense of candidate.senses) {
      if (!isRecord(sense) || typeof sense.id !== 'string') continue
      if (index.has(sense.id)) continue
      index.set(sense.id, { candidate, sense })
    }
  }
  return index
}

function candidatePronunciation(candidate: DictionaryCandidate): {
  ipa?: string
  audioUrl?: string
} {
  const ipa = typeof candidate.ipa === 'string' ? candidate.ipa.trim() || undefined : undefined
  const audioUrl = typeof candidate.audio === 'string'
    ? pronunciationUrl(candidate.audio)
    : undefined
  return {
    ...(ipa ? { ipa } : {}),
    ...(audioUrl ? { audioUrl } : {}),
  }
}

function wordIdentity(
  result: DictionaryResult,
  originalWord: string,
): { word: string; displayWord: string } {
  const displayWord = typeof originalWord === 'string' ? originalWord.trim() : ''
  const lookupQuery = result.lookup?.query
  const storedQuery = typeof lookupQuery === 'string'
    ? normalizeSelectedWord(lookupQuery)
    : ''
  return {
    word: storedQuery || normalizeSelectedWord(displayWord),
    displayWord,
  }
}

/**
 * 组装有词典结果：
 * - 有效 sense 使用候选 lemma/词性/英文释义/IPA/音频，语境义始终来自 AI；
 * - 空或无效 sense 统一回退为只保留选区词和 AI 语境义，
 *   不借用候选字段，也不设置卡片注记。
 */
export function assembleDictionaryWordResult(
  payload: DictionaryAiPayload,
  result: DictionaryResult,
  originalWord: string,
): WordResult {
  if (!isDictionaryAiPayload(payload)) throw invalidPayloadError(result)

  const { word, displayWord } = wordIdentity(result, originalWord)
  const candidates = result.available
    && result.lookup
    && Array.isArray(result.lookup.candidates)
    ? result.lookup.candidates
    : []
  const senseIndex = buildSenseIndex(candidates)

  const contextSenseId = payload.context_sense_id.trim()
  const contextMatch = contextSenseId ? senseIndex.get(contextSenseId) : undefined
  const diagnostics: string[] = []

  let lemma = displayWord || word
  let partOfSpeech: string | undefined
  let englishDefinition: string | undefined
  let ipa: string | undefined
  let audioUrl: string | undefined
  let usedDictionary = false
  let dictionaryNote: L10nKey | undefined

  if (contextMatch) {
    const candidate = contextMatch.candidate
    const candidateLemma = typeof candidate.lemma === 'string' ? candidate.lemma.trim() : ''
    if (candidateLemma) lemma = candidateLemma
    const aiLemma = payload.lemma.trim()
    if (
      candidateLemma
      && aiLemma
      && normalizeSelectedWord(aiLemma) !== normalizeSelectedWord(candidateLemma)
    ) {
      diagnostics.push(DIAGNOSTIC_LEMMA_MISMATCH)
    }
    if (typeof candidate.partOfSpeech === 'string') {
      partOfSpeech = candidate.partOfSpeech.trim() || undefined
    }
    const senseDefinition = typeof contextMatch.sense.definition === 'string'
      ? contextMatch.sense.definition
      : ''
    englishDefinition = cleanDictionaryText(senseDefinition).trim() || undefined
    const pronunciation = candidatePronunciation(candidate)
    ipa = pronunciation.ipa
    audioUrl = pronunciation.audioUrl
    usedDictionary = true
    dictionaryNote = DICTIONARY_NOTE_BY_STATUS[result.status]
    if (!englishDefinition) diagnostics.push(DIAGNOSTIC_DEFINITION_MISSING)
  }
  else {
    diagnostics.push(DIAGNOSTIC_SENSE_UNMATCHED)
  }

  return {
    word,
    displayWord: displayWord || word,
    lemma,
    ...(partOfSpeech ? { partOfSpeech } : {}),
    ...(ipa ? { ipa } : {}),
    ...(audioUrl ? { audioUrl } : {}),
    meaningInContext: truncateMeaning(payload.meaning_in_context),
    ...(englishDefinition ? { englishDefinition } : {}),
    dictionaryStatus: result.status,
    ...(dictionaryNote ? { dictionaryNote } : {}),
    usedDictionary,
    diagnostics,
  }
}

/**
 * 组装无词典结果：只有选区词与 AI 语境义；不保留词性、英文释义、
 * IPA 或音频，避免把无来源内容伪装成词典内容。
 */
export function assemblePlainWordResult(
  meaning: string,
  result: DictionaryResult,
  originalWord: string,
): WordResult {
  const trimmed = typeof meaning === 'string' ? meaning.trim() : ''
  if (!trimmed) throw invalidPayloadError(result)

  const { word, displayWord } = wordIdentity(result, originalWord)
  const dictionaryNote = DICTIONARY_NOTE_BY_STATUS[result.status]

  return {
    word,
    displayWord: displayWord || word,
    lemma: displayWord || word,
    meaningInContext: truncateMeaning(trimmed),
    dictionaryStatus: result.status,
    ...(dictionaryNote ? { dictionaryNote } : {}),
    usedDictionary: false,
    diagnostics: [],
  }
}
