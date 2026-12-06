import { describe, expect, it } from 'vitest'
import {
  DEFAULT_DICTIONARY_PROMPT,
  DEFAULT_PLAIN_PROMPT,
  DICTIONARY_PROMPT_SUFFIX,
  PLAIN_PROMPT_SUFFIX,
} from '../../../src/foundation/defaults'
import { createPromptEngine } from '../../../src/units/prompt'

const engine = createPromptEngine()
const dictionaryReference = {
  available: true,
  word: 'went',
  candidates: [
    {
      lemma: 'go',
      part_of_speech: 'verb',
      senses: [{ id: 'go:1', definition: 'to move or travel to a place' }],
    },
  ],
}

describe('prompt engine end to end with default templates', () => {
  it('validates, builds, and parses a dictionary request and response', () => {
    expect(engine.validateDictionaryPrompt(DEFAULT_DICTIONARY_PROMPT).ok).toBe(true)

    const prompt = engine.buildDictionaryPrompt({
      template: DEFAULT_DICTIONARY_PROMPT,
      word: 'went',
      sentence: 'We went home after the lecture.',
      dictionary: dictionaryReference,
      targetLanguage: 'zh-Hans',
    })

    expect(prompt).toContain('Word: went')
    expect(prompt).toContain('Sentence: We went home after the lecture.')
    expect(prompt).toContain('Simplified Chinese')
    expect(prompt).toContain(JSON.stringify(dictionaryReference, null, 2))
    expect(prompt).not.toMatch(/\{\{|\}\}/)
    expect(prompt.endsWith(`\n\n${DICTIONARY_PROMPT_SUFFIX}`)).toBe(true)

    const response = engine.parseDictionaryResponse(JSON.stringify({
      lemma: 'go',
      context_sense_id: 'go:1',
      meaning_in_context: '去；移动',
      ignored: true,
    }))
    expect(response.ok).toBe(true)
    if (!response.ok) return
    expect(response.value).toEqual({
      lemma: 'go',
      context_sense_id: 'go:1',
      meaning_in_context: '去；移动',
    })
  })

  it('validates and builds a plain sentence request', () => {
    expect(engine.validatePlainPrompt(DEFAULT_PLAIN_PROMPT).ok).toBe(true)

    const prompt = engine.buildPlainPrompt({
      template: DEFAULT_PLAIN_PROMPT,
      selection: 'The results suggest a strong correlation.',
      context: '',
      targetLanguage: 'ja',
    })

    expect(prompt).toContain('Japanese')
    expect(prompt).toContain('The results suggest a strong correlation.')
    expect(prompt).not.toMatch(/\{\{|\}\}/)
    expect(prompt.endsWith(`\n\n${PLAIN_PROMPT_SUFFIX}`)).toBe(true)
  })

  it('rejects malformed AI output through the public API', () => {
    const valid = JSON.stringify({
      lemma: 'go',
      context_sense_id: 'go:1',
      meaning_in_context: '移动',
    })
    const cases = [
      '',
      `\`\`\`json\n${valid}\n\`\`\``,
      `Answer:\n${valid}`,
      valid.replace('"meaning_in_context":"移动"', '"meaning_in_context":"  "'),
      JSON.stringify({
        lemma: 'go',
        context_sense_id: 'go:1',
      }),
    ]
    for (const text of cases) {
      const result = engine.parseDictionaryResponse(text)
      expect(result.ok).toBe(false)
      if (result.ok) continue
      expect(result.errors[0]?.messageKey).toBe('error-ai-invalid-json')
    }
  })
})
