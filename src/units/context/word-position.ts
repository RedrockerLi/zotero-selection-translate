/**
 * 在拼接后的 block 文本中定位选区对应的目标词。
 *
 * 选区的起止 offset 来自 Range 边界映射；目标词按选区范围内优先、
 * 选区后小窗口兜底的顺序搜索。搜索不依赖 DOM 结构，因此跨文本节点
 * 的单词也能命中。
 */

export interface WordLocation {
  /** 目标词在 block 文本中的起始 offset。 */
  start: number
  /** 目标词在 block 文本中的长度（UTF-16 code units）。 */
  length: number
}

const MAX_SELECTION_SCAN = 4096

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

function equalsIgnoringCase(a: string, b: string): boolean {
  return a.length === b.length && a.toLowerCase() === b.toLowerCase()
}

function findExact(
  text: string,
  variant: string,
  from: number,
  to: number,
): number {
  let fallback = -1
  let index = text.indexOf(variant, from)
  while (index !== -1 && index + variant.length <= to) {
    if (isBoundaryMatch(text, index, variant.length)) return index
    if (fallback < 0) fallback = index
    index = text.indexOf(variant, index + 1)
  }
  return fallback
}

function findIgnoringCase(
  text: string,
  variant: string,
  from: number,
  to: number,
): number {
  let pattern: RegExp
  try {
    pattern = new RegExp(escapeRegExp(variant), 'gi')
  }
  catch {
    return -1
  }
  pattern.lastIndex = from
  let fallback = -1
  for (;;) {
    const match = pattern.exec(text)
    if (!match) break
    if (match.index + variant.length > to) break
    if (isBoundaryMatch(text, match.index, variant.length)) return match.index
    if (fallback < 0) fallback = match.index
    pattern.lastIndex = match.index + 1
  }
  return fallback
}

function trimSelection(
  text: string,
  start: number,
  end: number,
): { start: number; end: number } {
  let from = start
  let to = end
  while (from < to && /\s/.test(text[from])) from += 1
  while (to > from && /\s/.test(text[to - 1])) to -= 1
  return { start: from, end: to }
}

/**
 * 定位目标词。
 *
 * @param text 拼接后的 block 文本
 * @param word 目标词（选区原词或规范化词）
 * @param selectionStart Range 起点映射后的 block offset
 * @param selectionEnd Range 终点映射后的 block offset；未知时传 null
 */
export function locateWordInBlock(
  text: string,
  word: string,
  selectionStart: number,
  selectionEnd: number | null,
): WordLocation | null {
  if (!word || !word.trim()) return null
  if (!Number.isInteger(selectionStart) || selectionStart < 0) return null
  if (selectionStart > text.length) return null

  const maxScan = Math.max(MAX_SELECTION_SCAN, word.length + 64)
  let end = selectionEnd !== null && Number.isInteger(selectionEnd)
    ? selectionEnd
    : selectionStart + maxScan
  end = Math.min(text.length, Math.max(selectionStart, end))
  end = Math.min(end, selectionStart + maxScan)

  const selection = trimSelection(text, selectionStart, end)
  const selected = text.slice(selection.start, selection.end)
  const variants = wordVariants(word)

  // 选区（去掉首尾空白）恰好就是目标词时直接采用，避免边界规则误判。
  for (const variant of variants) {
    if (selected === variant) {
      return { start: selection.start, length: selected.length }
    }
    if (equalsIgnoringCase(selected, variant)) {
      return { start: selection.start, length: selected.length }
    }
  }

  const searchTo = selection.end > selection.start
    ? selection.end
    : Math.min(text.length, selectionStart + Math.min(maxScan, Math.max(64, word.length * 4)))

  for (const variant of variants) {
    const index = findExact(text, variant, selection.start, searchTo)
    if (index >= 0) return { start: index, length: variant.length }
  }
  for (const variant of variants) {
    const index = findIgnoringCase(text, variant, selection.start, searchTo)
    if (index >= 0) return { start: index, length: variant.length }
  }

  return null
}
