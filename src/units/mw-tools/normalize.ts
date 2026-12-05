import { LIMITS } from '../../foundation/constants'
import type {
  DictionaryCandidate,
  DictionaryLookup,
  DictionarySense,
} from '../../foundation/types'
import { isRecord } from '../../foundation/util'
import { isAudioId } from './pronunciation'

interface ParsedEntry {
  entryId: string
  headword: string
  partOfSpeech?: string
  ipa?: string
  audio?: string
  stems: string[]
  senses: DictionarySense[]
}

/** 词性短标签；无法识别时由调用方保留 MW 原文。 */
const PART_OF_SPEECH_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\badverbs?\b/i, 'adverb'],
  [/\badjectives?\b/i, 'adjective'],
  [/\bverbs?\b/i, 'verb'],
  [/\bnouns?\b/i, 'noun'],
  [/\bprepositions?\b/i, 'preposition'],
  [/\bpronouns?\b/i, 'pronoun'],
  [/\bconjunctions?\b/i, 'conjunction'],
  [/\binterjections?\b/i, 'interjection'],
  [/\b(?:determiners?|articles?)\b/i, 'determiner'],
]

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function arrayValue(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

/**
 * 清理 MW 释义文本：`{bc}` 变冒号，其他 `{…}` 标记删除，空白归一，
 * 去掉标点前的空格与开头冒号。
 */
export function cleanDictionaryText(text: string): string {
  return text
    .replace(/\{bc\}/g, ': ')
    .replace(/\{[^}]*\}/g, '')
    .replace(/\s+/g, ' ')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/^\s*:\s*/, '')
    .trim()
}

/** 词条 headword 的小写规范化，并去掉 MW 的星号标记。 */
export function normalizeHeadword(text: string): string {
  return cleanDictionaryText(text)
    .replace(/\*/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

/** 查询词规范化：弯撇号转直撇号后按 headword 规则处理。 */
export function normalizeQueryWord(query: string): string {
  return normalizeHeadword(query.replace(/[‘’]/g, "'"))
}

/** 把 MW 的 fl 规范化为短词性标签；无法识别时保留原文。 */
export function normalizePartOfSpeech(value: string): string | undefined {
  const original = value.trim()
  if (!original) return undefined
  for (const [pattern, label] of PART_OF_SPEECH_PATTERNS) {
    if (pattern.test(original)) return label
  }
  return original
}

/**
 * 读取 dt 中的 text 节点并跳过 vis 例句；用显式栈避免深层数组递归。
 * 返回清理后的释义文本。
 */
function extractSenseText(dt: unknown): string {
  const texts: string[] = []
  const stack: unknown[] = [dt]
  while (stack.length > 0) {
    const node = stack.pop()
    if (!Array.isArray(node)) continue
    const type = node[0]
    if (type === 'vis') continue
    if (type === 'text' && typeof node[1] === 'string') {
      texts.push(node[1])
      continue
    }
    for (let index = node.length - 1; index >= 0; index -= 1) {
      stack.push(node[index])
    }
  }
  return cleanDictionaryText(texts.join(' '))
}

/**
 * 递归读取 def 中 type 为 sense/sen 的节点，按出现顺序生成稳定义项 ID。
 * 空释义的 sense 节点仍占用序号但不作为义项返回。
 */
function collectSenses(def: unknown, entryId: string): DictionarySense[] {
  const senses: DictionarySense[] = []
  let counter = 0
  const stack: unknown[] = [def]
  while (stack.length > 0) {
    const node = stack.pop()
    if (Array.isArray(node)) {
      if (
        (node[0] === 'sense' || node[0] === 'sen')
        && isRecord(node[1])
      ) {
        const definition = extractSenseText(node[1].dt)
        counter += 1
        if (definition) {
          senses.push({ id: `${entryId}#${counter - 1}`, definition })
        }
        // 继续遍历 sense 内部，兼容嵌套 sense 结构。
        stack.push(node[1])
        continue
      }
      for (let index = node.length - 1; index >= 0; index -= 1) {
        stack.push(node[index])
      }
      continue
    }
    if (isRecord(node)) {
      const values = Object.values(node)
      for (let index = values.length - 1; index >= 0; index -= 1) {
        stack.push(values[index])
      }
    }
  }
  return senses
}

/** def 中没有有效义项时回退到 shortdef。 */
function shortdefSenses(shortdef: unknown, entryId: string): DictionarySense[] {
  const senses: DictionarySense[] = []
  arrayValue(shortdef).forEach((item, index) => {
    if (typeof item !== 'string') return
    const definition = cleanDictionaryText(item)
    if (definition) senses.push({ id: `${entryId}#s${index}`, definition })
  })
  return senses
}

function firstIpa(prs: unknown[]): string | undefined {
  for (const item of prs) {
    if (!isRecord(item)) continue
    const ipa = stringValue(item.ipa)?.trim()
    if (ipa) return ipa
  }
  return undefined
}

/** 取第一个非空且字符集合法的音频文件名。 */
function firstAudioId(prs: unknown[]): string | undefined {
  for (const item of prs) {
    if (!isRecord(item) || !isRecord(item.sound)) continue
    const audio = stringValue(item.sound.audio)?.trim()
    if (audio && isAudioId(audio)) return audio
  }
  return undefined
}

function parseEntry(value: unknown, index: number): ParsedEntry | undefined {
  if (!isRecord(value)) return undefined
  const hwi = isRecord(value.hwi) ? value.hwi : {}
  const headword = normalizeHeadword(stringValue(hwi.hw) ?? '')
  if (!headword) return undefined

  const meta = isRecord(value.meta) ? value.meta : {}
  const entryId = stringValue(meta.id)?.trim() || `entry-${index}`
  const stems = arrayValue(meta.stems)
    .map(item => (typeof item === 'string' ? normalizeHeadword(item) : ''))
    .filter(Boolean)
  const prs = arrayValue(hwi.prs)
  const ipa = firstIpa(prs)
  const audio = firstAudioId(prs)

  let senses = collectSenses(value.def, entryId)
  if (!senses.length) senses = shortdefSenses(value.shortdef, entryId)

  const partOfSpeech = normalizePartOfSpeech(stringValue(value.fl) ?? '')

  return {
    entryId,
    headword,
    ...(partOfSpeech ? { partOfSpeech } : {}),
    ...(ipa ? { ipa } : {}),
    ...(audio ? { audio } : {}),
    stems,
    senses,
  }
}

/**
 * 候选选择：优先跟随 redirect stub；否则精确 headword（保留同形异义词）
 * 加至多一个不含空格的 stem fallback。精确匹配在前，fallback 在后。
 */
function selectCandidates(entries: ParsedEntry[], query: string): ParsedEntry[] {
  for (const stub of entries) {
    if (stub.senses.length > 0) continue
    for (const stem of stub.stems) {
      if (!stem || stem.includes(' ')) continue
      const target = entries.find(entry =>
        entry !== stub
        && entry.senses.length > 0
        && entry.headword === stem)
      if (target) return [target]
    }
  }

  const exact: ParsedEntry[] = []
  const fallback: ParsedEntry[] = []
  const seen = new Set<string>()
  for (const entry of entries) {
    if (!entry.senses.length) continue
    const isExact = entry.headword === query
    const isFallback = !isExact
      && !entry.headword.includes(' ')
      && entry.stems.includes(query)
    if (!isExact && !isFallback) continue
    if (seen.has(entry.entryId)) continue
    seen.add(entry.entryId)
    if (isExact) exact.push(entry)
    else if (!fallback.length) fallback.push(entry)
  }
  return [...exact, ...fallback].slice(0, LIMITS.maxWordCandidates)
}

/** 每个词条最多 6 个义项，全部候选合计最多 24 个，按原顺序截断。 */
function limitSenses(entries: ParsedEntry[]): ParsedEntry[] {
  let total = 0
  const limited: ParsedEntry[] = []
  for (const entry of entries) {
    const remaining = LIMITS.maxTotalSenses - total
    if (remaining <= 0) break
    const take = Math.min(LIMITS.maxSensesPerEntry, remaining, entry.senses.length)
    if (take <= 0) continue
    total += take
    limited.push({ ...entry, senses: entry.senses.slice(0, take) })
  }
  return limited
}

function toCandidate(entry: ParsedEntry): DictionaryCandidate {
  return {
    entryId: entry.entryId,
    lemma: entry.headword,
    ...(entry.partOfSpeech ? { partOfSpeech: entry.partOfSpeech } : {}),
    ...(entry.ipa ? { ipa: entry.ipa } : {}),
    ...(entry.audio ? { audio: entry.audio } : {}),
    senses: entry.senses.map(sense => ({ id: sense.id, definition: sense.definition })),
  }
}

/**
 * MW Learner's 响应规范化。字符串数组（拼写建议）、非数组与结构异常
 * 的词条都按无候选处理；有效词条按 SPEC 5.3 的字段与顺序输出。
 */
export function normalizeMwResponse(query: string, raw: unknown): DictionaryLookup {
  const queryWord = normalizeQueryWord(typeof query === 'string' ? query : '')
  const entries: ParsedEntry[] = []
  if (Array.isArray(raw)) {
    raw.forEach((value, index) => {
      const entry = parseEntry(value, index)
      if (entry) entries.push(entry)
    })
  }
  const candidates = limitSenses(selectCandidates(entries, queryWord)).map(toCandidate)
  return {
    query: queryWord,
    candidates,
    fetchedAt: Date.now(),
  }
}

/** Learner's 响应规范化的显式别名，便于按词典来源调用。 */
export const normalizeLearnersResponse = normalizeMwResponse
