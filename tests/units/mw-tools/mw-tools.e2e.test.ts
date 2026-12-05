import { describe, expect, it } from 'vitest'
import type { DictionaryResult } from '../../../src/foundation/types'
import { createMwTools } from '../../../src/units/mw-tools'
import { mwWentResponse, wordPayload } from '../../helpers/fixtures'

describe('MW tools end to end', () => {
  it('normalizes MW data, builds a reference, and assembles an aligned result', () => {
    const tools = createMwTools()
    const lookup = tools.normalize('Went', mwWentResponse)
    const dictionaryResult: DictionaryResult = {
      status: 'hit',
      available: true,
      lookup,
      retryable: false,
      source: 'network',
      messageKey: 'card-attribution',
    }

    const reference = tools.buildReference(dictionaryResult, 'Went')
    expect(reference).toMatchObject({
      available: true,
      word: 'Went',
      candidates: [{
        lemma: 'go',
        part_of_speech: 'verb',
        senses: [
          { id: 'go:1#0', definition: 'to move or travel to a place' },
          { id: 'go:1#1', definition: 'to leave a place' },
        ],
      }],
    })

    const senseId = lookup.candidates[0].senses[0].id
    const result = tools.assemble(
      wordPayload({ lemma: 'go', context_sense_id: senseId }),
      dictionaryResult,
      'Went',
    )

    expect(result).toMatchObject({
      word: 'went',
      displayWord: 'Went',
      lemma: 'go',
      partOfSpeech: 'verb',
      ipa: '/test/',
      meaningInContext: '去；前往',
      englishDefinition: 'to move or travel to a place',
      dictionaryStatus: 'hit',
      usedDictionary: true,
      diagnostics: [],
    })
    expect(result.audioUrl).toBeDefined()
    expect(tools.isPronunciationUrl(result.audioUrl!)).toBe(true)
  })

  it('assembles AI-only results when the dictionary is unavailable', () => {
    const tools = createMwTools()
    const result = tools.assemble(
      wordPayload({ lemma: 'go', context_sense_id: '', english_definition: 'AI definition' }),
      {
        status: 'no-entry',
        available: false,
        lookup: null,
        retryable: false,
        source: 'none',
        messageKey: 'note-dictionary-no-entry',
      },
      'went',
    )

    expect(result).toMatchObject({
      word: 'went',
      displayWord: 'went',
      lemma: 'go',
      englishDefinition: 'AI definition',
      dictionaryStatus: 'no-entry',
      dictionaryNote: 'note-dictionary-no-entry',
      usedDictionary: false,
    })
    expect(result.ipa).toBeUndefined()
    expect(result.audioUrl).toBeUndefined()
    expect(tools.buildReference({
      status: 'no-entry',
      available: false,
      lookup: null,
      retryable: false,
      source: 'none',
      messageKey: 'note-dictionary-no-entry',
    }, 'went')).toEqual({
      available: false,
      word: 'went',
      reason: 'dictionary-no-entry',
    })
  })
})
