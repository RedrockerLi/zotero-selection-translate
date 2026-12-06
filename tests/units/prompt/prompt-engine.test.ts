import { describe, expect, it } from 'vitest'
import { LIMITS } from '../../../src/foundation/constants'
import {
  DEFAULT_DICTIONARY_PROMPT,
  DEFAULT_PLAIN_PROMPT,
  DICTIONARY_PROMPT_SUFFIX,
  PLAIN_PROMPT_SUFFIX,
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

const DICTIONARY_VARIABLES = ['word', 'sentence', 'dictionary', 'target_language']
const PLAIN_VARIABLES = ['selection', 'context', 'target_language']

function fill(template: string, values: Record<string, string>): string {
  return template.replace(/\{\{([a-z_]+)\}\}/g, (_match, name: string) =>
    values[name] ?? '')
}

function dictionaryTemplate(extra = ''): string {
  return DEFAULT_DICTIONARY_PROMPT + extra
}

function plainTemplate(extra = ''): string {
  return DEFAULT_PLAIN_PROMPT + extra
}

function payload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    lemma: 'go',
    context_sense_id: 'go:1',
    meaning_in_context: '移动；去',
    ...overrides,
  }
}

function payloadText(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify(payload(overrides))
}

function expectInvalidWithKey(
  result: ReturnType<typeof engine.validateDictionaryPrompt>,
  messageKey: string,
): void {
  expect(result.ok).toBe(false)
  if (result.ok) return
  expect(result.errors.some(error => error.messageKey === messageKey)).toBe(true)
}

describe('prompt validation', () => {
  it('accepts the default dictionary and plain templates', () => {
    expect(engine.validateDictionaryPrompt(DEFAULT_DICTIONARY_PROMPT)).toEqual({
      ok: true,
      value: undefined,
    })
    expect(engine.validatePlainPrompt(DEFAULT_PLAIN_PROMPT)).toEqual({
      ok: true,
      value: undefined,
    })
  })

  it.each(DICTIONARY_VARIABLES)('rejects a dictionary template missing {{%s}}', (name) => {
    const template = DEFAULT_DICTIONARY_PROMPT.replace(`{{${name}}}`, '')
    const result = engine.validateDictionaryPrompt(template)
    expectInvalidWithKey(result, 'prefs-error-prompt-missing-variable')
  })

  it.each(PLAIN_VARIABLES)('rejects a plain template missing {{%s}}', (name) => {
    const template = DEFAULT_PLAIN_PROMPT.replace(`{{${name}}}`, '')
    const result = engine.validatePlainPrompt(template)
    expectInvalidWithKey(result, 'prefs-error-prompt-missing-variable')
  })

  it('rejects unknown variables in the dictionary template', () => {
    const result = engine.validateDictionaryPrompt(dictionaryTemplate('\n{{text}}'))
    expectInvalidWithKey(result, 'prefs-error-prompt-unknown-variable')
  })

  it('rejects unknown variables in the plain template', () => {
    const result = engine.validatePlainPrompt(plainTemplate('\n{{word}}'))
    expectInvalidWithKey(result, 'prefs-error-prompt-unknown-variable')
  })

  it('rejects unbalanced braces', () => {
    const dictionary = engine.validateDictionaryPrompt(
      DEFAULT_DICTIONARY_PROMPT.replace('{{word}}', '{{word}'),
    )
    expectInvalidWithKey(dictionary, 'prefs-error-prompt-unbalanced')

    const plain = engine.validatePlainPrompt(
      DEFAULT_PLAIN_PROMPT.replace('{{selection}}', 'selection}}'),
    )
    expectInvalidWithKey(plain, 'prefs-error-prompt-unbalanced')
  })

  it('accepts repeated variables and a missing variable only once per bucket', () => {
    const dictionary = engine.validateDictionaryPrompt(
      `${DEFAULT_DICTIONARY_PROMPT}\nAgain: {{word}} {{word}}`,
    )
    expect(dictionary.ok).toBe(true)

    const plain = engine.validatePlainPrompt(
      `${DEFAULT_PLAIN_PROMPT}\nAgain: {{selection}} {{selection}}`,
    )
    expect(plain.ok).toBe(true)
  })

  it('enforces the UTF-8 prompt size limit', () => {
    const padding = 'a'.repeat(LIMITS.maxPromptBytes - utf8Bytes(DEFAULT_DICTIONARY_PROMPT))
    const exact = DEFAULT_DICTIONARY_PROMPT + padding
    expect(utf8Bytes(exact)).toBe(LIMITS.maxPromptBytes)
    expect(engine.validateDictionaryPrompt(exact).ok).toBe(true)

    const over = `${DEFAULT_DICTIONARY_PROMPT}${padding}a`
    expect(engine.validateDictionaryPrompt(over).ok).toBe(false)
    expectInvalidWithKey(
      engine.validateDictionaryPrompt(over),
      'prefs-error-prompt-too-large',
    )
  })

  it('measures the limit in bytes, not UTF-16 units', () => {
    const template = DEFAULT_DICTIONARY_PROMPT + '中'.repeat(11_000)
    const result = engine.validateDictionaryPrompt(template)
    expectInvalidWithKey(result, 'prefs-error-prompt-too-large')
  })
})

describe('buildDictionaryPrompt', () => {
  it('replaces all dictionary variables and appends the fixed suffix', () => {
    const template = DEFAULT_DICTIONARY_PROMPT
    const dictionary = { available: true, word: 'went' }
    const output = engine.buildDictionaryPrompt({
      template,
      word: 'went',
      sentence: 'She [went] home.',
      dictionary,
      targetLanguage: 'zh-Hans',
    })
    const expected = fill(template, {
      word: 'went',
      sentence: 'She [went] home.',
      dictionary: JSON.stringify(dictionary, null, 2),
      target_language: 'Simplified Chinese',
    }) + `\n\n${DICTIONARY_PROMPT_SUFFIX}`

    expect(output).toBe(expected)
    expect(output.endsWith(`\n\n${DICTIONARY_PROMPT_SUFFIX}`)).toBe(true)
    expect(template).toBe(DEFAULT_DICTIONARY_PROMPT)
  })

  it('uses the no-sentence placeholder for null and preserves an empty sentence', () => {
    const withNull = engine.buildDictionaryPrompt({
      template: 'S:{{sentence}}',
      word: 'went',
      sentence: null,
      dictionary: { available: false },
      targetLanguage: 'zh-Hans',
    })
    expect(withNull).toBe(`S:${NO_SENTENCE}\n\n${DICTIONARY_PROMPT_SUFFIX}`)

    const withEmpty = engine.buildDictionaryPrompt({
      template: 'S:{{sentence}}',
      word: 'went',
      sentence: '',
      dictionary: { available: false },
      targetLanguage: 'zh-Hans',
    })
    expect(withEmpty).toBe(`S:\n\n${DICTIONARY_PROMPT_SUFFIX}`)
  })

  it('renders the dictionary reference as pretty JSON', () => {
    const dictionary = { available: true, word: 'went', candidates: [{ lemma: 'go' }] }
    const output = engine.buildDictionaryPrompt({
      template: 'D:{{dictionary}}',
      word: 'went',
      sentence: null,
      dictionary,
      targetLanguage: 'zh-Hans',
    })
    expect(output).toContain(JSON.stringify(dictionary, null, 2))
  })

  it.each(LANGUAGE_NAMES)('renders the target language %s as %s', (code, name) => {
    const output = engine.buildDictionaryPrompt({
      template: 'L:{{target_language}}',
      word: 'went',
      sentence: null,
      dictionary: { available: false },
      targetLanguage: code,
    })
    expect(output).toBe(`L:${name}\n\n${DICTIONARY_PROMPT_SUFFIX}`)
  })

  it('performs a single literal replacement pass', () => {
    const output = engine.buildDictionaryPrompt({
      template: '$&/{{word}}/{{sentence}}/{{dictionary}}/{{target_language}}',
      word: '$&',
      sentence: '$&',
      dictionary: { available: false },
      targetLanguage: 'zh-Hans',
    })
    const dictionary = JSON.stringify({ available: false }, null, 2)
    expect(output).toBe(`$&/$&/$&/${dictionary}/Simplified Chinese\n\n${DICTIONARY_PROMPT_SUFFIX}`)
  })
})

describe('buildPlainPrompt', () => {
  it('replaces all plain variables and appends the fixed suffix', () => {
    const template = DEFAULT_PLAIN_PROMPT
    const output = engine.buildPlainPrompt({
      template,
      selection: 'She went home.',
      context: '',
      targetLanguage: 'ko',
    })
    const expected = fill(template, {
      selection: 'She went home.',
      context: '',
      target_language: 'Korean',
    }) + `\n\n${PLAIN_PROMPT_SUFFIX}`

    expect(output).toBe(expected)
    expect(output.endsWith(`\n\n${PLAIN_PROMPT_SUFFIX}`)).toBe(true)
  })

  it('uses the no-sentence placeholder for null and preserves an empty context', () => {
    const withNull = engine.buildPlainPrompt({
      template: 'C:{{context}}',
      selection: 'went',
      context: null,
      targetLanguage: 'zh-Hans',
    })
    expect(withNull).toBe(`C:${NO_SENTENCE}\n\n${PLAIN_PROMPT_SUFFIX}`)

    const withEmpty = engine.buildPlainPrompt({
      template: 'C:{{context}}',
      selection: 'She went home.',
      context: '',
      targetLanguage: 'zh-Hans',
    })
    expect(withEmpty).toBe(`C:\n\n${PLAIN_PROMPT_SUFFIX}`)
  })

  it.each(LANGUAGE_NAMES)('renders the target language %s as %s', (code, name) => {
    const output = engine.buildPlainPrompt({
      template: 'L:{{target_language}}',
      selection: 'Hello',
      context: '',
      targetLanguage: code,
    })
    expect(output).toBe(`L:${name}\n\n${PLAIN_PROMPT_SUFFIX}`)
  })

  it('performs a single literal replacement pass', () => {
    const output = engine.buildPlainPrompt({
      template: '$&/{{selection}}/{{context}}/{{target_language}}',
      selection: '$&',
      context: '$&',
      targetLanguage: 'zh-Hans',
    })
    expect(output).toBe(`$&/$&/$&/Simplified Chinese\n\n${PLAIN_PROMPT_SUFFIX}`)
  })
})

describe('renderTestPrompt', () => {
  it('fills dictionary variables without appending a suffix', () => {
    const output = engine.renderTestPrompt(DEFAULT_DICTIONARY_PROMPT, 'zh-Hans')
    const expected = fill(DEFAULT_DICTIONARY_PROMPT, {
      word: 'hello',
      sentence: NO_SENTENCE,
      dictionary: '{"available":false}',
      target_language: 'Simplified Chinese',
    })
    expect(output).toBe(expected)
    expect(output).not.toContain(DICTIONARY_PROMPT_SUFFIX)
  })

  it('fills plain variables without appending a suffix', () => {
    const output = engine.renderTestPrompt(DEFAULT_PLAIN_PROMPT, 'ko')
    const expected = fill(DEFAULT_PLAIN_PROMPT, {
      selection: 'Hello',
      context: '',
      target_language: 'Korean',
    })
    expect(output).toBe(expected)
    expect(output).not.toContain(PLAIN_PROMPT_SUFFIX)
  })
})

describe('parseDictionaryResponse', () => {
  it('parses the three required string fields', () => {
    const result = engine.parseDictionaryResponse(payloadText())
    expect(result).toEqual({
      ok: true,
      value: {
        lemma: 'go',
        context_sense_id: 'go:1',
        meaning_in_context: '移动；去',
      },
    })
  })

  it('allows empty lemma and context_sense_id but requires a non-empty meaning', () => {
    const result = engine.parseDictionaryResponse(
      payloadText({ lemma: '', context_sense_id: '' }),
    )
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.value.lemma).toBe('')
      expect(result.value.context_sense_id).toBe('')
    }

    expect(engine.parseDictionaryResponse(payloadText({ meaning_in_context: '   ' })).ok)
      .toBe(false)
  })

  it('ignores extra fields', () => {
    const result = engine.parseDictionaryResponse(
      payloadText({ extra: 'ignored', part_of_speech: 'verb' }),
    )
    expect(result.ok).toBe(true)
  })

  it.each([
    ['missing lemma', { lemma: undefined }],
    ['missing sense id', { context_sense_id: undefined }],
    ['missing meaning', { meaning_in_context: undefined }],
    ['numeric lemma', { lemma: 1 }],
    ['numeric sense id', { context_sense_id: 1 }],
    ['numeric meaning', { meaning_in_context: 1 }],
  ])('rejects %s', (_label, overrides) => {
    expect(engine.parseDictionaryResponse(payloadText(overrides)).ok).toBe(false)
  })

  it('rejects a non-object root', () => {
    expect(engine.parseDictionaryResponse('[]').ok).toBe(false)
    expect(engine.parseDictionaryResponse('"text"').ok).toBe(false)
    expect(engine.parseDictionaryResponse('null').ok).toBe(false)
  })

  it('rejects markdown fences, surrounding text, and multiple JSON values', () => {
    const valid = payloadText()
    for (const text of [
      `\`\`\`json\n${valid}\n\`\`\``,
      `Result: ${valid}`,
      `${valid}\n${valid}`,
    ]) {
      expect(engine.parseDictionaryResponse(text).ok).toBe(false)
    }
  })

  it('truncates meaning_in_context to 2000 characters', () => {
    const result = engine.parseDictionaryResponse(
      payloadText({ meaning_in_context: 'x'.repeat(2500) }),
    )
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.value.meaning_in_context).toHaveLength(2000)
  })

  it('does not leave a trailing high surrogate', () => {
    const result = engine.parseDictionaryResponse(
      payloadText({ meaning_in_context: `a${'😀'.repeat(1000)}` }),
    )
    expect(result.ok).toBe(true)
    if (result.ok) {
      const last = result.value.meaning_in_context.charCodeAt(
        result.value.meaning_in_context.length - 1,
      )
      expect(last >= 0xd800 && last <= 0xdbff).toBe(false)
    }
  })
})
