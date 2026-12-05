import { describe, expect, it } from 'vitest'
import type { DictionaryResult } from '../../../src/foundation/types'
import {
  createHarness,
  eventTypes,
  makeCandidate,
  makeInput,
  makeWordResult,
  pickEvent,
} from './test-helpers'

describe('word pipeline end to end', () => {
  it('renders dictionary data, calls AI, and assembles a complete result', async () => {
    const dictionaryResult: DictionaryResult = {
      status: 'hit',
      available: true,
      lookup: {
        query: 'went',
        candidates: [
          makeCandidate({
            entryId: 'go:1',
            lemma: 'go',
            partOfSpeech: 'verb',
            ipa: '/ˈɡoʊ/',
            audio: 'go001',
            senses: [
              { id: 'go:1#0', definition: 'to move or travel to a place' },
              { id: 'go:1#1', definition: 'to leave a place' },
            ],
          }),
        ],
        fetchedAt: 1700000000000,
      },
      retryable: false,
      source: 'network',
      messageKey: 'card-attribution',
    }
    const reference = {
      available: true,
      word: 'went',
      candidates: [
        {
          lemma: 'go',
          part_of_speech: 'verb',
          senses: [
            {
              id: 'go:1#0',
              definition: 'to move or travel to a place',
            },
          ],
        },
      ],
    }
    const payloadText = JSON.stringify({
      lemma: 'go',
      context_sense_id: 'go:1#0',
      part_of_speech: 'verb',
      meaning_in_context: '去；前往',
      english_definition: 'to move or travel to a place',
    })
    const assembled = makeWordResult({
      word: 'went',
      displayWord: 'went',
      lemma: 'go',
      partOfSpeech: 'verb',
      ipa: '/ˈɡoʊ/',
      audioUrl: 'go001',
      meaningInContext: '去；前往',
      englishDefinition: 'to move or travel to a place',
      dictionaryStatus: 'hit',
      usedDictionary: true,
      diagnostics: [],
    })

    const harness = createHarness({
      dictionary: async word => {
        expect(word).toBe('went')
        return dictionaryResult
      },
      ai: async input => {
        expect(input.purpose).toBe('word')
        expect(input.prompt).toBe('PROMPT:went')
        return { text: payloadText, truncated: false }
      },
      mw: {
        reference,
        assemble: (payload, result, originalWord) => {
          expect(payload).toEqual(JSON.parse(payloadText))
          expect(result).toBe(dictionaryResult)
          expect(originalWord).toBe('went')
          return assembled
        },
      },
    })

    await harness.pipeline.run(
      makeInput(),
      harness.emitter,
      new AbortController().signal,
    )

    expect(eventTypes(harness.events)).toEqual([
      'word-dict-loading',
      'word-dict-ready',
      'word-ai-pending',
      'word-complete',
    ])

    const ready = pickEvent(harness.events, 'word-dict-ready')
    expect(ready.dictionaryResult).toBe(dictionaryResult)
    expect(ready.retryable).toBe(false)
    expect(ready.retryScope).toBe('none')
    expect(ready.result).toEqual({
      word: 'went',
      displayWord: 'went',
      lemma: 'go',
      partOfSpeech: 'verb',
      ipa: '/ˈɡoʊ/',
      audioUrl: 'go001',
      meaningInContext: '',
      englishDefinition: 'to move or travel to a place',
      dictionaryStatus: 'hit',
      usedDictionary: true,
      diagnostics: [],
    })

    expect(pickEvent(harness.events, 'word-ai-pending').result).toBe(ready.result)
    expect(pickEvent(harness.events, 'word-complete').result).toBe(assembled)
    expect(harness.prompt.buildInputs[0]).toEqual({
      template: expect.any(String),
      word: 'went',
      sentence: 'We went home after the lecture.',
      dictionary: reference,
      targetLanguage: 'zh-Hans',
    })
    expect(harness.prompt.parseTexts).toEqual([payloadText])
    expect(harness.mw.assembleCalls).toHaveLength(1)
  })
})
