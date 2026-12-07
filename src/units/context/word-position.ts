/**
 * 在拼接后的 block 文本中定位选区对应的目标词。
 *
 * 选区 offset 只作为位置提示：DOM Range 的边界可能落在词中间，甚至整段
 * 错位。目标词以选区文本（normalize 后）为准，优先取与选区重叠的完整词，
 * 其次取离选区中心最近的完整词。搜索不依赖 DOM 结构，因此跨文本节点的
 * 单词也能命中。
 *
 * PDF 源数据路径传入 requireOverlap，因为字符表 offset 是权威位置，不存在
 * 需要向两侧找回目标词的情况。
 */

export interface WordLocation {
  /** 目标词在 block 文本中的起始 offset。 */
  start: number
  /** 目标词在 block 文本中的长度（UTF-16 code units）。 */
  length: number
}

interface Candidate {
  start: number
  length: number
  /** 前后都不是字母/数字，说明是独立单词而不是更长单词的一部分。 */
  boundary: boolean
  /** 文本中的大小写与目标词完全一致。 */
  exactCase: boolean
}

function isWordCharacter(char: string | undefined): boolean {
  return !!char && /[\p{L}\p{N}]/u.test(char)
}

function isBoundaryMatch(text: string, index: number, length: number): boolean {
  return (
    !isWordCharacter(index > 0 ? text[index - 1] : undefined)
    && !isWordCharacter(index + length < text.length ? text[index + length] : undefined)
  )
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** 目标词的等价写法：直/弯撇号可互换，并保留 trim 后的形式。 */
function wordVariants(word: string): string[] {
  const variants: string[] = []
  const add = (value: string): void => {
    if (value && !variants.includes(value)) variants.push(value)
  }

  add(word)
  const trimmed = word.trim()
  if (trimmed !== word) add(trimmed)

  const sources = [...variants]
  for (const value of sources) {
    if (value.includes("'")) {
      add(value.replace(/'/g, '’'))
      add(value.replace(/'/g, '‘'))
    }
    if (value.includes('’')) add(value.replace(/’/g, "'"))
    if (value.includes('‘')) add(value.replace(/‘/g, "'"))
  }
  return variants
}

function collectCandidates(text: string, variant: string): Candidate[] {
  const candidates: Candidate[] = []
  const seen = new Set<string>()
  const add = (start: number): void => {
    const key = `${start}:${variant.length}`
    if (seen.has(key)) return
    seen.add(key)
    candidates.push({
      start,
      length: variant.length,
      boundary: isBoundaryMatch(text, start, variant.length),
      exactCase: text.startsWith(variant, start),
    })
  }

  let index = text.indexOf(variant)
  while (index !== -1) {
    add(index)
    index = text.indexOf(variant, index + 1)
  }

  let pattern: RegExp
  try {
    pattern = new RegExp(escapeRegExp(variant), 'gi')
  }
  catch {
    return candidates
  }
  for (;;) {
    const match = pattern.exec(text)
    if (!match) break
    add(match.index)
    pattern.lastIndex = match.index + 1
  }
  return candidates
}

/** 与选区重叠优先，其次离选区中心更近，最后大小写完全一致优先。 */
function scoreCandidate(
  candidate: Candidate,
  selectionStart: number,
  selectionEnd: number,
): number[] {
  const candidateEnd = candidate.start + candidate.length
  const selectionEndClamped = Math.max(selectionStart, selectionEnd)
  const overlap = Math.max(
    0,
    Math.min(candidateEnd, selectionEndClamped) - Math.max(candidate.start, selectionStart),
  )
  const candidateCenter = (candidate.start + candidateEnd) / 2
  const selectionCenter = (selectionStart + selectionEndClamped) / 2
  return [
    overlap > 0 ? 1 : 0,
    overlap,
    -Math.abs(candidateCenter - selectionCenter),
    candidate.exactCase ? 1 : 0,
  ]
}

function isBetterScore(candidate: number[], current: number[]): boolean {
  for (let index = 0; index < candidate.length; index += 1) {
    if (candidate[index] !== current[index]) return candidate[index] > current[index]
  }
  return false
}

export interface LocateOptions {
  /**
   * 只接受与选区区间重叠的出现位置。PDF 的字符表 offset 是权威位置；
   * 若目标词不在选区处，说明源数据与选区不一致，应显式失败而不是
   * 退到同一页中别的出现位置。
   */
  requireOverlap?: boolean
}

/**
 * 定位目标词。
 *
 * @param text 拼接后的 block 文本
 * @param word 目标词（选区原词或规范化词）
 * @param selectionStart Range 起点映射后的 block offset
 * @param selectionEnd Range 终点映射后的 block offset；未知时传 null
 * @param options 定位约束
 */
export function locateWordInBlock(
  text: string,
  word: string,
  selectionStart: number,
  selectionEnd: number | null,
  options: LocateOptions = {},
): WordLocation | null {
  if (!word || !word.trim()) return null
  if (!Number.isInteger(selectionStart) || selectionStart < 0) return null
  if (selectionStart > text.length) return null

  const selectionStop = selectionEnd !== null
    && Number.isInteger(selectionEnd)
    && selectionEnd >= selectionStart
    ? Math.min(text.length, selectionEnd)
    : selectionStart

  const candidates = wordVariants(word)
    .flatMap(variant => collectCandidates(text, variant))
  if (!candidates.length) return null

  // 完整单词优先于更长单词内部的片段；只有找不到完整单词时才退到片段。
  const boundary = candidates.filter(candidate => candidate.boundary)
  const pool = boundary.length ? boundary : candidates

  let best: Candidate | null = null
  let bestScore: number[] | null = null
  for (const candidate of pool) {
    const score = scoreCandidate(candidate, selectionStart, selectionStop)
    if (options.requireOverlap && score[0] === 0) continue
    if (!bestScore || isBetterScore(score, bestScore)) {
      best = candidate
      bestScore = score
    }
  }

  return best ? { start: best.start, length: best.length } : null
}
