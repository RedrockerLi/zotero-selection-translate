import { describe, expect, it } from 'vitest'
import { LIMITS } from '../../../src/foundation/constants'
import {
  DEFAULT_SENTENCE_PROMPT,
  DEFAULT_WORD_PROMPT,
  SENTENCE_PROMPT_SUFFIX,
  WORD_PROMPT_SUFFIX,
} from '../../../src/foundation/defaults'
import type { TargetLanguage } from '../../../src/foundation/types'
import { utf8Bytes } from '../../../src/foundation/util'
import { createPromptEngine } from '../../../src/units/prompt'

const NO_SENTENCE = '(no surrounding sentence available)'
const engine = createPromptEngine()

const LANGUAGE_NAMES: Array<[TargetLanguage, string]> = [
  ['zh-Hans', 'Simplified Chinese'],
  ['zh-Hant', 'Traditional Chinese'],
  ['en', 'English'],
  ['ja', 'Japanese'],
  ['ko', 'Korean'],
  ['fr', 'French'],
  ['de', 'German'],
  ['es', 'Spanish'],
  ['ru', 'Russian'],
]

const WORD_VARIABLES = ['word', 'sentence', 'dictionary', 'target_language']
const SENTENCE_VARIABLES = ['text', 'target_language']

function fill(template: string, values: Record<string, string>): string {
  return template.replace(/\{\{([a-z_]+)\}\}/g, (_match, name: string) =>
    values[name] ?? '')
}

function wordTemplate(extra = ''): string {
  return DEFAULT_WORD_PROMPT + extra
}

function sentenceTemplate(extra = ''): string {
  return DEFAULT_SENTENCE_PROMPT + extra
}

function payload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    lemma: 'go',
    context_sense_id: 'go:1',
    part_of_speech: 'verb',
    meaning_in_context: '移动；去',
    english_definition: 'to move or travel',
    ...overrides,
  }
}

function payloadText(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify(payload(overrides))
}

function expectInvalidWithKey(
  result: ReturnType<typeof engine.validateWordPrompt>,
  messageKey: string,
): void {
  expect(result.ok).toBe(false)
  if (result.ok) return
  expect(result.errors.some(error => error.messageKey === messageKey)).toBe(true)
}

describe('prompt validation', () => {
  it('accepts the default word and sentence templates', () => {
    expect(engine.validateWordPrompt(DEFAULT_WORD_PROMPT)).toEqual({
      ok: true,
      value: undefined,
    })
    expect(engine.validateSentencePrompt(DEFAULT_SENTENCE_PROMPT)).toEqual({
      ok: true,
      value: undefined,
    })
  })

  it('rejects each missing word variable', () => {
    for (const name of WORD_VARIABLES) {
      const template = DEFAULT_WORD_PROMPT.replace(`{{${name}}}`, '')
      const result = engine.validateWordPrompt(template)
      expectInvalidWithKey(result, 'prefs-error-prompt-missing-variable')
      if (result.ok) continue
      expect(result.errors[0]?.params?.variable).toBe(name)
    }
  })

  it('rejects each missing sentence variable', () => {
    for (const name of SENTENCE_VARIABLES) {
      const template = DEFAULT_SENTENCE_PROMPT.replace(`{{${name}}}`, '')
      const result = engine.validateSentencePrompt(template)
      expectInvalidWithKey(result, 'prefs-error-prompt-missing-variable')
      if (result.ok) continue
      expect(result.errors[0]?.params?.variable).toBe(name)
    }
  })

  it('rejects unknown variables in both branches', () => {
    expectInvalidWithKey(
      engine.validateWordPrompt(wordTemplate('\n{{extra}}')),
      'prefs-error-prompt-unknown-variable',
    )
    // 单词模板不接受句子分支的变量。
    expectInvalidWithKey(
      engine.validateWordPrompt(wordTemplate('\n{{text}}')),
      'prefs-error-prompt-unknown-variable',
    )
    expectInvalidWithKey(
      engine.validateSentencePrompt(sentenceTemplate('\n{{extra}}')),
      'prefs-error-prompt-unknown-variable',
    )
    expectInvalidWithKey(
      engine.validateSentencePrompt(sentenceTemplate('\n{{word}}')),
      'prefs-error-prompt-unknown-variable',
    )
  })

  it('rejects unbalanced braces after legal placeholders are removed', () => {
    const cases = [
      DEFAULT_WORD_PROMPT.replace('{{word}}', '{{word}'),
      DEFAULT_WORD_PROMPT.replace('{{word}}', 'word}}'),
      wordTemplate(' {{'),
      wordTemplate(' }}'),
      sentenceTemplate(' {{text'),
    ]
    for (const template of cases) {
      const validate = template.includes('{{text')
        ? engine.validateSentencePrompt.bind(engine)
        : engine.validateWordPrompt.bind(engine)
      const result = validate(template)
      expectInvalidWithKey(result, 'prefs-error-prompt-unbalanced')
    }
  })

  it('allows repeated placeholders', () => {
    const template = wordTemplate(
      '\nAgain: {{word}} {{sentence}} {{dictionary}} {{target_language}}',
    )
    expect(engine.validateWordPrompt(template).ok).toBe(true)

    const sentenceRepeated = sentenceTemplate('\nAgain: {{text}} {{target_language}}')
    expect(engine.validateSentencePrompt(sentenceRepeated).ok).toBe(true)
  })

  it('accepts a template exactly at the 32 KiB byte limit', () => {
    const padding = 'a'.repeat(LIMITS.maxPromptBytes - utf8Bytes(DEFAULT_WORD_PROMPT))
    const exact = DEFAULT_WORD_PROMPT + padding
    expect(utf8Bytes(exact)).toBe(LIMITS.maxPromptBytes)
    expect(engine.validateWordPrompt(exact).ok).toBe(true)
  })

  it('rejects templates one byte over the 32 KiB limit', () => {
    const padding = 'a'.repeat(LIMITS.maxPromptBytes - utf8Bytes(DEFAULT_WORD_PROMPT))
    const over = `${DEFAULT_WORD_PROMPT}${padding}a`
    expect(utf8Bytes(over)).toBe(LIMITS.maxPromptBytes + 1)
    expectInvalidWithKey(
      engine.validateWordPrompt(over),
      'prefs-error-prompt-too-large',
    )
  })

  it('measures the limit in UTF-8 bytes rather than characters', () => {
    const template = DEFAULT_WORD_PROMPT + '中'.repeat(11_000)
    expect(template.length).toBeLessThan(LIMITS.maxPromptBytes)
    expect(utf8Bytes(template)).toBeGreaterThan(LIMITS.maxPromptBytes)
    expectInvalidWithKey(
      engine.validateSentencePrompt(template),
      'prefs-error-prompt-too-large',
    )
  })
})

describe('buildWordPrompt', () => {
  it('replaces every variable literally and appends the fixed suffix', () => {
    const dictionary = {
      available: true,
      candidates: [{ entryId: 'go:1', lemma: 'go' }],
    }
    const template = DEFAULT_WORD_PROMPT
    const output = engine.buildWordPrompt({
      template,
      word: 'went',
      sentence: 'We went home.',
      dictionary,
      targetLanguage: 'zh-Hans',
    })
    const expected = fill(template, {
      word: 'went',
      sentence: 'We went home.',
      dictionary: JSON.stringify(dictionary, null, 2),
      target_language: 'Simplified Chinese',
    }) + `\n\n${WORD_PROMPT_SUFFIX}`

    expect(output).toBe(expected)
    expect(output.endsWith(`\n\n${WORD_PROMPT_SUFFIX}`)).toBe(true)
    expect(output).not.toMatch(/\{\{|\}\}/)
    // 原模板不被修改。
    expect(template).toBe(DEFAULT_WORD_PROMPT)
  })

  it('uses the null-sentence placeholder only for null', () => {
    const template = 'S:{{sentence}}'
    const withNull = engine.buildWordPrompt({
      template,
      word: 'w',
      sentence: null,
      dictionary: {},
      targetLanguage: 'en',
    })
    expect(withNull.startsWith(`S:${NO_SENTENCE}\n\n`)).toBe(true)

    const withEmpty = engine.buildWordPrompt({
      template,
      word: 'w',
      sentence: '',
      dictionary: {},
      targetLanguage: 'en',
    })
    expect(withEmpty.startsWith('S:\n\n')).toBe(true)
  })

  it('serializes the dictionary reference with JSON.stringify(ref, null, 2)', () => {
    const dictionary = {
      available: true,
      lookup: { query: 'went', candidates: [{ lemma: 'go', senses: [{ id: 'go:1' }] }] },
    }
    const output = engine.buildWordPrompt({
      template: 'D:{{dictionary}}',
      word: 'went',
      sentence: null,
      dictionary,
      targetLanguage: 'en',
    })
    expect(output.startsWith(`D:${JSON.stringify(dictionary, null, 2)}`)).toBe(true)
  })

  it('maps every target language to its English name', () => {
    for (const [language, name] of LANGUAGE_NAMES) {
      const output = engine.buildWordPrompt({
        template: 'L:{{target_language}}',
        word: 'w',
        sentence: null,
        dictionary: {},
        targetLanguage: language,
      })
      expect(output).toBe(`L:${name}\n\n${WORD_PROMPT_SUFFIX}`)
    }
  })

  it('keeps $& sequences in replacement values literal', () => {
    const dangerous = 'A$&B$`C$\'D'
    const dictionary = { note: '$&', nested: { price: '$1' } }
    const output = engine.buildWordPrompt({
      template: 'W={{word}}|S={{sentence}}|D={{dictionary}}|L={{target_language}}',
      word: dangerous,
      sentence: dangerous,
      dictionary,
      targetLanguage: 'zh-Hans',
    })
    expect(output).toBe(
      `W=${dangerous}|S=${dangerous}|D=${JSON.stringify(dictionary, null, 2)}`
      + `|L=Simplified Chinese\n\n${WORD_PROMPT_SUFFIX}`,
    )
  })

  it('replaces repeated placeholders on every occurrence', () => {
    const output = engine.buildWordPrompt({
      template: '{{word}}/{{word}}',
      word: '$&',
      sentence: null,
      dictionary: {},
      targetLanguage: 'en',
    })
    expect(output).toBe(`$&/$&\n\n${WORD_PROMPT_SUFFIX}`)
  })
})

describe('buildSentencePrompt', () => {
  it('replaces text and target language, then appends the fixed suffix', () => {
    const output = engine.buildSentencePrompt({
      template: DEFAULT_SENTENCE_PROMPT,
      text: 'Hello world.',
      targetLanguage: 'ja',
    })
    const expected = fill(DEFAULT_SENTENCE_PROMPT, {
      text: 'Hello world.',
      target_language: 'Japanese',
    }) + `\n\n${SENTENCE_PROMPT_SUFFIX}`
    expect(output).toBe(expected)
    expect(output.endsWith(`\n\n${SENTENCE_PROMPT_SUFFIX}`)).toBe(true)
    expect(output).not.toMatch(/\{\{|\}\}/)
  })

  it('does not recursively expand placeholders inside the text value', () => {
    const text = 'Keep {{word}} and {{text}} literally'
    const output = engine.buildSentencePrompt({
      template: DEFAULT_SENTENCE_PROMPT,
      text,
      targetLanguage: 'fr',
    })
    expect(output).toContain(text)
    expect(output.match(/\{\{word\}\}/g)).toHaveLength(1)
    expect(output).not.toContain('{{target_language}}')
  })

  it('keeps $& sequences in the text literal', () => {
    const text = 'Price $& and $1'
    const output = engine.buildSentencePrompt({
      template: 'T:{{text}}',
      text,
      targetLanguage: 'de',
    })
    expect(output).toBe(`T:${text}\n\n${SENTENCE_PROMPT_SUFFIX}`)
  })

  it('maps every target language to its English name', () => {
    for (const [language, name] of LANGUAGE_NAMES) {
      const output = engine.buildSentencePrompt({
        template: '{{target_language}}',
        text: 'Hello',
        targetLanguage: language,
      })
      expect(output).toBe(`${name}\n\n${SENTENCE_PROMPT_SUFFIX}`)
    }
  })
})

describe('renderTestPrompt', () => {
  it('fills every word variable with the minimal test values', () => {
    const output = engine.renderTestPrompt(DEFAULT_WORD_PROMPT, 'zh-Hans')
    const expected = fill(DEFAULT_WORD_PROMPT, {
      word: 'hello',
      sentence: NO_SENTENCE,
      dictionary: '{"available":false}',
      target_language: 'Simplified Chinese',
    })
    expect(output).toBe(expected)
    expect(output).not.toMatch(/\{\{|\}\}/)
    expect(output).not.toContain(WORD_PROMPT_SUFFIX)
  })

  it('fills sentence variables and sends Hello as the test text', () => {
    const output = engine.renderTestPrompt(DEFAULT_SENTENCE_PROMPT, 'ko')
    const expected = fill(DEFAULT_SENTENCE_PROMPT, {
      text: 'Hello',
      target_language: 'Korean',
    })
    expect(output).toBe(expected)
    expect(output).toContain('Translate the following text into Korean.')
  })
})

describe('parseWordResponse', () => {
  it('parses a valid payload and ignores additional fields', () => {
    const text = payloadText({ extra: 'ignored', nested: { value: 1 } })
    const result = engine.parseWordResponse(text)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value).toEqual(payload())
  })

  it('accepts empty optional strings and surrounding JSON whitespace', () => {
    const text = `\n ${payloadText({
      lemma: '',
      context_sense_id: '',
      part_of_speech: '',
      english_definition: '',
    })}\n`
    const result = engine.parseWordResponse(text)
    expect(result.ok).toBe(true)
  })

  it('rejects each missing required field', () => {
    for (const field of [
      'lemma',
      'context_sense_id',
      'part_of_speech',
      'meaning_in_context',
      'english_definition',
    ]) {
      const value = payload()
      delete value[field]
      const result = engine.parseWordResponse(JSON.stringify(value))
      expect(result.ok).toBe(false)
      if (result.ok) continue
      expect(result.errors[0]?.messageKey).toBe('error-ai-invalid-json')
    }
  })

  it('rejects non-string field types', () => {
    const badValues: unknown[] = [42, null, true, [], { value: 'x' }]
    for (const field of [
      'lemma',
      'context_sense_id',
      'part_of_speech',
      'meaning_in_context',
      'english_definition',
    ]) {
      for (const bad of badValues) {
        const result = engine.parseWordResponse(payloadText({ [field]: bad }))
        expect(result.ok).toBe(false)
      }
    }
  })

  it('rejects an empty or whitespace-only meaning_in_context', () => {
    for (const meaning of ['', '   ', '\n\t ']) {
      const result = engine.parseWordResponse(
        payloadText({ meaning_in_context: meaning }),
      )
      expect(result.ok).toBe(false)
      if (result.ok) continue
      expect(result.errors[0]?.messageKey).toBe('error-ai-invalid-json')
    }
  })

  it('rejects non-object JSON values', () => {
    for (const text of ['[]', 'null', '"text"', '42', 'true']) {
      expect(engine.parseWordResponse(text).ok).toBe(false)
    }
  })

  it('rejects markdown fences, explanations, and multiple JSON objects', () => {
    const json = payloadText()
    const cases = [
      `\`\`\`json\n${json}\n\`\`\``,
      `Here is the result:\n${json}`,
      `${json}\nDone.`,
      `${json}\n${json}`,
      `\uFEFF${json}`,
    ]
    for (const text of cases) {
      const result = engine.parseWordResponse(text)
      expect(result.ok).toBe(false)
      if (result.ok) continue
      expect(result.errors[0]?.messageKey).toBe('error-ai-invalid-json')
    }
  })

  it('truncates meaning_in_context to 2000 characters', () => {
    const meaning = 'a'.repeat(2500)
    const result = engine.parseWordResponse(
      payloadText({ meaning_in_context: meaning }),
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.meaning_in_context).toHaveLength(2000)
    expect(result.value.meaning_in_context).toBe(meaning.slice(0, 2000))
  })

  it('keeps a meaning_in_context of exactly 2000 characters', () => {
    const meaning = 'a'.repeat(2000)
    const result = engine.parseWordResponse(
      payloadText({ meaning_in_context: meaning }),
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.meaning_in_context).toBe(meaning)
  })

  it('does not leave a lone surrogate when truncation splits an emoji', () => {
    const meaning = `${'a'.repeat(1999)}😀tail`
    const result = engine.parseWordResponse(
      payloadText({ meaning_in_context: meaning }),
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const value = result.value.meaning_in_context
    expect(value.length).toBeLessThanOrEqual(2000)
    const last = value.charCodeAt(value.length - 1)
    expect(last >= 0xD800 && last <= 0xDBFF).toBe(false)
  })
})
