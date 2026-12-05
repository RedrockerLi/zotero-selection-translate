import { describe, expect, it } from 'vitest'
import { LIMITS } from '../../../src/foundation/constants'
import type {
  DictionaryLookup,
  DictionaryResult,
  DictionaryStatus,
} from '../../../src/foundation/types'
import { utf8Bytes } from '../../../src/foundation/util'
import { createMwTools } from '../../../src/units/mw-tools'
import type { DictionaryReference } from '../../../src/units/mw-tools/reference'
import { mwWentResponse } from '../../helpers/fixtures'

function dictionaryResult(
  lookup: DictionaryLookup | null,
  overrides: Partial<DictionaryResult> = {},
): DictionaryResult {
  return {
    status: 'hit',
    available: lookup !== null,
    lookup,
    retryable: false,
    source: lookup ? 'network' : 'none',
    messageKey: 'card-attribution',
    ...overrides,
  }
}

describe('buildReference', () => {
  const tools = createMwTools()
  const lookup = tools.normalize('went', mwWentResponse)

  it('builds the SPEC 5.4 reference without pronunciation or examples', () => {
    const reference = tools.buildReference(dictionaryResult(lookup), 'went')

    expect(reference).toEqual({
      available: true,
      word: 'went',
      candidates: [{
        lemma: 'go',
        part_of_speech: 'verb',
        senses: [
          { id: 'go:1#0', definition: 'to move or travel to a place' },
          { id: 'go:1#1', definition: 'to leave a place' },
        ],
      }],
    })

    const serialized = JSON.stringify(reference)
    expect(serialized).not.toContain('/test/')
    expect(serialized).not.toContain('test001')
    expect(serialized).not.toContain('went home')
    expect(serialized).not.toContain('entryId')
    expect(serialized).not.toContain('ipa')
    expect(serialized).not.toContain('audio')
  })

  it('marks an unavailable dictionary with a stable reason code', () => {
    expect(tools.buildReference(dictionaryResult(null, { status: 'no-entry' }), 'went'))
      .toEqual({ available: false, word: 'went', reason: 'dictionary-no-entry' })

    const reasons: Array<[DictionaryStatus, string]> = [
      ['not-configured', 'dictionary-no-key'],
      ['auth', 'dictionary-auth-error'],
      ['rate-limit', 'dictionary-rate-limit'],
      ['timeout', 'dictionary-unavailable'],
      ['network', 'dictionary-unavailable'],
      ['cache-error', 'dictionary-unavailable'],
      ['invalid-response', 'dictionary-invalid-response'],
    ]
    for (const [status, reason] of reasons) {
      expect(tools.buildReference(dictionaryResult(null, { status }), 'went'))
        .toMatchObject({ available: false, reason })
    }
  })

  it('ignores lookup data when the dictionary result is unavailable', () => {
    const reference = tools.buildReference(
      dictionaryResult(lookup, {
        status: 'timeout',
        available: false,
        source: 'none',
      }),
      'went',
    )
    expect(reference).toMatchObject({ available: false, reason: 'dictionary-unavailable' })
  })

  it('treats an available lookup with no usable senses as no entry', () => {
    const emptyLookup: DictionaryLookup = {
      query: 'word',
      fetchedAt: 1,
      candidates: [{
        entryId: 'word:1',
        lemma: 'word',
        senses: [],
      }],
    }
    expect(tools.buildReference(dictionaryResult(emptyLookup), 'word'))
      .toEqual({ available: false, word: 'word', reason: 'dictionary-no-entry' })
  })

  it('caps each definition and the whole reference at the configured limits', () => {
    const candidates = Array.from({ length: 8 }, (_, candidateIndex) => ({
      entryId: `e:${candidateIndex}`,
      lemma: `word${candidateIndex}`,
      partOfSpeech: 'noun',
      ipa: '/test/',
      audio: 'test001',
      senses: Array.from({ length: 6 }, (_, senseIndex) => ({
        id: `e:${candidateIndex}#${senseIndex}`,
        definition: '汉'.repeat(400),
      })),
    }))
    const lookup: DictionaryLookup = { query: 'word', candidates, fetchedAt: 1 }
    const reference = tools.buildReference(dictionaryResult(lookup), 'word') as DictionaryReference

    expect(reference.available).toBe(true)
    expect(utf8Bytes(JSON.stringify(reference))).toBeLessThanOrEqual(
      LIMITS.maxDictionaryReferenceBytes,
    )
    if (!reference.available) return
    expect(reference.candidates.length).toBeGreaterThan(0)
    for (const candidate of reference.candidates) {
      for (const sense of candidate.senses) {
        expect(sense.definition.length).toBeLessThanOrEqual(LIMITS.maxDefinitionChars)
      }
    }
    expect(JSON.stringify(reference)).not.toContain('test001')
    expect(JSON.stringify(reference)).not.toContain('/test/')
  })

  it('keeps the word as supplied by the caller', () => {
    const reference = tools.buildReference(dictionaryResult(lookup), 'Went.')
    expect(reference).toMatchObject({ available: true, word: 'Went.' })
  })
})
