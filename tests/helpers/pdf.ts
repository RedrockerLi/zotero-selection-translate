import type { PdfPageChar } from '../../src/foundation/types'

/**
 * Build a PDF page character table from visible text. Spaces and newlines are
 * stored as flags on the preceding character, matching Zotero's page data.
 */
export function pdfChars(text: string): PdfPageChar[] {
  const chars: PdfPageChar[] = []
  for (const char of text) {
    if (char === '\n') {
      const previous = chars[chars.length - 1]
      if (previous) {
        if (previous.lineBreakAfter) previous.paragraphBreakAfter = true
        else previous.lineBreakAfter = true
      }
      continue
    }
    if (/\s/.test(char)) {
      const previous = chars[chars.length - 1]
      if (previous) previous.spaceAfter = true
      continue
    }
    chars.push({ c: char })
  }
  return chars
}

/**
 * Join page character tables in reading order with the same single-space
 * separator the reader integration inserts between pages.
 */
export function joinPdfPages(
  ...pages: ReadonlyArray<readonly PdfPageChar[]>
): PdfPageChar[] {
  const chars: PdfPageChar[] = []
  for (const page of pages) {
    if (chars.length) chars.push({ c: ' ' })
    chars.push(...page)
  }
  return chars
}

/** Find the [start, end) character indices of the Nth whole-word occurrence. */
export function findWordRange(
  chars: readonly PdfPageChar[],
  word: string,
  occurrence = 0,
): { start: number; end: number } {
  const target = word.toLowerCase()
  let seen = 0
  for (let start = 0; start + target.length <= chars.length; start += 1) {
    let match = true
    for (let index = 0; index < target.length; index += 1) {
      if (chars[start + index]?.c.toLowerCase() !== target[index]) {
        match = false
        break
      }
    }
    if (!match) continue
    if (seen === occurrence) {
      return { start, end: start + target.length }
    }
    seen += 1
  }
  throw new Error(`word not found: ${word} (${occurrence})`)
}
