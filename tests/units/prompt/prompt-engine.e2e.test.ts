import { describe, expect, it } from 'vitest'
import {
  DEFAULT_SENTENCE_PROMPT,
  DEFAULT_WORD_PROMPT,
  SENTENCE_PROMPT_SUFFIX,
  WORD_PROMPT_SUFFIX,
} from '../../../src/foundation/defaults'
import { createPromptEngine } from '../../../src/units/prompt'

const engine = createPromptEngine()
const dictionaryReference = {
  available: true,
  lookup: {
    query: 'went',
    candidates: [
      {
        entryId: 'go:1',
        lemma: 'go',
        partOfSpeech: 'verb',
        senses: [{ id: 'go:1', definition: '{bc}to move or travel to a place' }],
      },
    ],
  },
}

describe('prompt engine end to end with default templates', () => {
  it('validates, builds, and parses a word request and response', () => {
    expect(engine.validateWordPrompt(DEFAULT_WORD_PROMPT).ok).toBe(true)

    const prompt = engine.buildWordPrompt({
      template: DEFAULT_WORD_PROMPT,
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
    expect(prompt.endsWith(`\n\n${WORD_PROMPT_SUFFIX}`)).toBe(true)

    const response = engine.parseWordResponse(JSON.stringify({
      lemma: 'go',
      context_sense_id: 'go:1',
      part_of_speech: 'verb',
      meaning_in_context: '去；移动',
      english_definition: 'to move or travel to a place',
      ignored: true,
    }))
    expect(response.ok).toBe(true)
    if (!response.ok) return
    expect(response.value).toEqual({
      lemma: 'go',
      context_sense_id: 'go:1',
      part_of_speech: 'verb',
      meaning_in_context: '去；移动',
      english_definition: 'to move or travel to a place',
    })
  })

  it('validates, builds, and round-trips a sentence request', () => {
    expect(engine.validateSentencePrompt(DEFAULT_SENTENCE_PROMPT).ok).toBe(true)

    const prompt = engine.buildSentencePrompt({
      template: DEFAULT_SENTENCE_PROMPT,
      text: 'The results suggest a strong correlation.',
      targetLanguage: 'ja',
    })

    expect(prompt).toContain('Japanese')
    expect(prompt).toContain('The results suggest a strong correlation.')
    expect(prompt).not.toMatch(/\{\{|\}\}/)
    expect(prompt.endsWith(`\n\n${SENTENCE_PROMPT_SUFFIX}`)).toBe(true)
  })

  it('rejects malformed AI output through the public API', () => {
    const valid = JSON.stringify({
      lemma: 'go',
      context_sense_id: 'go:1',
      part_of_speech: 'verb',
      meaning_in_context: '移动',
      english_definition: 'to move',
    })
    const cases = [
      '',
      `\`\`\`json\n${valid}\n\`\`\``,
      `Answer:\n${valid}`,
      valid.replace('"meaning_in_context":"移动"', '"meaning_in_context":"  "'),
      JSON.stringify({
        lemma: 'go',
        context_sense_id: 'go:1',
        part_of_speech: 'verb',
        english_definition: 'to move',
      }),
    ]
    for (const text of cases) {
      const result = engine.parseWordResponse(text)
      expect(result.ok).toBe(false)
      if (result.ok) continue
      expect(result.errors[0]?.messageKey).toBe('error-ai-invalid-json')
    }
  })
})
