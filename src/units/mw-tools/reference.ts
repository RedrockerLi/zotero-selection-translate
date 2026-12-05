import { LIMITS } from '../../foundation/constants'
import type {
  DictionaryCandidate,
  DictionaryResult,
  DictionarySense,
} from '../../foundation/types'
import { utf8Bytes } from '../../foundation/util'
import { cleanDictionaryText } from './normalize'

export interface ReferenceSense {
  id: string
  definition: string
}

export interface ReferenceCandidate {
  lemma: string
  part_of_speech?: string
  senses: ReferenceSense[]
}

export type DictionaryReference =
  | { available: true; word: string; candidates: ReferenceCandidate[] }
  | { available: false; word: string; reason: string }

interface MutableReference {
  available: true
  word: string
  candidates: ReferenceCandidate[]
}

/** 不可用引用使用的稳定原因码；示例见 SPEC 5.4。 */
export function referenceReason(result: DictionaryResult): string {
  switch (result.status) {
    case 'no-entry':
      return 'dictionary-no-entry'
    case 'not-configured':
      return 'dictionary-no-key'
    case 'auth':
      return 'dictionary-auth-error'
    case 'rate-limit':
      return 'dictionary-rate-limit'
    case 'invalid-response':
      return 'dictionary-invalid-response'
    case 'timeout':
    case 'network':
    case 'cache-error':
      return 'dictionary-unavailable'
    case 'stale-cache':
      return result.available ? 'dictionary-no-entry' : 'dictionary-unavailable'
    case 'hit':
    default:
      return 'dictionary-no-entry'
  }
}

/** 按 UTF-16 截断，同时避免留下孤立的高位代理。 */
function truncateText(value: string, max: number): string {
  if (value.length <= max) return value
  let end = max
  const last = value.charCodeAt(end - 1)
  if (last >= 0xd800 && last <= 0xdbff) end -= 1
  return value.slice(0, end)
}

function toReferenceSense(sense: DictionarySense): ReferenceSense | undefined {
  if (typeof sense.id !== 'string' || typeof sense.definition !== 'string') return undefined
  const definition = truncateText(
    cleanDictionaryText(sense.definition).trim(),
    LIMITS.maxDefinitionChars,
  )
  if (!definition) return undefined
  return { id: sense.id, definition }
}

function toReferenceCandidate(candidate: DictionaryCandidate): ReferenceCandidate | undefined {
  if (!Array.isArray(candidate.senses) || typeof candidate.lemma !== 'string') return undefined
  const senses: ReferenceSense[] = []
  for (const sense of candidate.senses) {
    const referenceSense = toReferenceSense(sense)
    if (referenceSense) senses.push(referenceSense)
  }
  if (!senses.length) return undefined
  const partOfSpeech = typeof candidate.partOfSpeech === 'string'
    ? candidate.partOfSpeech.trim()
    : ''
  return {
    lemma: candidate.lemma,
    ...(partOfSpeech ? { part_of_speech: partOfSpeech } : {}),
    senses,
  }
}

function referenceBytes(reference: MutableReference): number {
  return utf8Bytes(JSON.stringify(reference))
}

/**
 * 单一候选仅剩一个义项仍超限时，二分查找可放下的定义前缀。
 * 返回是否至少保留了 1 个字符。
 */
function shrinkDefinition(reference: MutableReference, sense: ReferenceSense): boolean {
  const characters = Array.from(sense.definition)
  let low = 0
  let high = characters.length
  let best = 0
  while (low <= high) {
    const middle = Math.floor((low + high) / 2)
    sense.definition = characters.slice(0, middle).join('')
    if (referenceBytes(reference) <= LIMITS.maxDictionaryReferenceBytes) {
      best = middle
      low = middle + 1
    }
    else {
      high = middle - 1
    }
  }
  sense.definition = characters.slice(0, best).join('')
  return best > 0
}

/** 从尾部删除义项/候选，最后才缩短单个定义，保证引用不超过 32 KiB。 */
function trimReference(reference: MutableReference): void {
  while (referenceBytes(reference) > LIMITS.maxDictionaryReferenceBytes) {
    const last = reference.candidates[reference.candidates.length - 1]
    if (!last) return
    if (last.senses.length > 1) {
      last.senses.pop()
      continue
    }
    if (reference.candidates.length > 1) {
      reference.candidates.pop()
      continue
    }
    const sense = last.senses[0]
    if (!sense) {
      reference.candidates.pop()
      continue
    }
    if (!shrinkDefinition(reference, sense)) {
      reference.candidates.pop()
    }
  }
}

/**
 * 极端情况下仅 word 字段本身就可能超过上限；按 UTF-16 二分截断，
 * 保证最终返回的引用（含不可用形态）也不超过 32 KiB。
 */
function fitReferenceWord<T extends { word: string }>(reference: T): T {
  if (utf8Bytes(JSON.stringify(reference)) <= LIMITS.maxDictionaryReferenceBytes) {
    return reference
  }
  const characters = Array.from(reference.word)
  let low = 0
  let high = characters.length
  let best = 0
  while (low <= high) {
    const middle = Math.floor((low + high) / 2)
    reference.word = characters.slice(0, middle).join('')
    if (utf8Bytes(JSON.stringify(reference)) <= LIMITS.maxDictionaryReferenceBytes) {
      best = middle
      low = middle + 1
    }
    else {
      high = middle - 1
    }
  }
  reference.word = characters.slice(0, best).join('')
  return reference
}

/**
 * 构造发送给 AI 的词典引用 JSON。只包含 lemma、词性与义项 ID/释义，
 * 不含 IPA、音频 URL、例句或原始 MW 标记，并截断到 32 KiB。
 */
export function buildDictionaryReference(
  result: DictionaryResult,
  word: string,
): DictionaryReference {
  const sourceCandidates = result.available
    && result.lookup
    && Array.isArray(result.lookup.candidates)
    ? result.lookup.candidates
    : []
  const candidates: ReferenceCandidate[] = []
  for (const candidate of sourceCandidates) {
    const referenceCandidate = toReferenceCandidate(candidate)
    if (referenceCandidate) candidates.push(referenceCandidate)
  }

  if (!candidates.length) {
    return fitReferenceWord({ available: false, word, reason: referenceReason(result) })
  }

  const reference: MutableReference = { available: true, word, candidates }
  trimReference(reference)
  if (!reference.candidates.length) {
    return fitReferenceWord({
      available: false,
      word,
      reason: 'dictionary-reference-too-large',
    })
  }
  return fitReferenceWord(reference)
}
