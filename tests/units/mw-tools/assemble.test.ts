import { describe, expect, it } from 'vitest'
import { DICTIONARY } from '../../../src/foundation/constants'
import type {
  DictionaryLookup,
  DictionaryResult,
  DictionaryStatus,
  WordAiPayload,
} from '../../../src/foundation/types'
import { createMwTools } from '../../../src/units/mw-tools'
import { mwWentResponse, wordPayload } from '../../helpers/fixtures'

const audioBase = DICTIONARY.audioBase
const wentAudio = `${audioBase}/t/test001.mp3`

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

function captureThrow(callback: () => unknown): unknown {
  try {
    callback()
  }
  catch (error) {
    return error
  }
  throw new Error('expected callback to throw')
}

describe('assemble', () => {
  const tools = createMwTools()
  const wentLookup = tools.normalize('went', mwWentResponse)
  const wentResult = dictionaryResult(wentLookup)
  const emptyResult = dictionaryResult(null, {
    status: 'no-entry',
    available: false,
    lookup: null,
    source: 'none',
  })

  it('uses every field of a valid context sense', () => {
    const result = tools.assemble(
      wordPayload({
        lemma: 'went',
        context_sense_id: 'go:1#1',
        part_of_speech: 'noun',
        meaning_in_context: '离开',
        english_definition: 'AI fallback definition',
      }),
      wentResult,
      'went',
    )

    expect(result).toMatchObject({
      word: 'went',
      displayWord: 'went',
      lemma: 'go',
      partOfSpeech: 'verb',
      ipa: '/test/',
      audioUrl: wentAudio,
      meaningInContext: '离开',
      englishDefinition: 'to leave a place',
      dictionaryStatus: 'hit',
      usedDictionary: true,
      diagnostics: [],
    })
    expect(result.dictionaryNote).toBeUndefined()
  })

  it('keeps the AI part of speech when the matched candidate has none', () => {
    const lookup: DictionaryLookup = {
      query: 'went',
      fetchedAt: 0,
      candidates: [{
        entryId: 'go:1',
        lemma: 'go',
        ipa: '/go/',
        audio: 'gg001',
        senses: [{ id: 'go:1#0', definition: 'to move' }],
      }],
    }
    const result = tools.assemble(
      wordPayload({ lemma: 'go', context_sense_id: 'go:1#0' }),
      dictionaryResult(lookup),
      'went',
    )

    expect(result.partOfSpeech).toBe('verb')
    expect(result.ipa).toBe('/go/')
    expect(result.audioUrl).toBe(`${audioBase}/gg/gg001.mp3`)
  })

  it('keeps AI fields and borrows pronunciation for an invalid sense with a matching lemma', () => {
    const result = tools.assemble(
      wordPayload({
        lemma: 'go',
        context_sense_id: 'missing',
        part_of_speech: 'verb',
        meaning_in_context: '去',
        english_definition: 'AI definition',
      }),
      wentResult,
      'went',
    )

    expect(result).toMatchObject({
      lemma: 'go',
      partOfSpeech: 'verb',
      englishDefinition: 'AI definition',
      ipa: '/test/',
      audioUrl: wentAudio,
      usedDictionary: true,
    })
    expect(result.diagnostics).toContain('dictionary-sense-mismatch')
  })

  it('does not borrow pronunciation when the invalid-sense lemma is not a candidate', () => {
    const result = tools.assemble(
      wordPayload({
        lemma: 'journey',
        context_sense_id: 'missing',
        part_of_speech: 'noun',
        english_definition: 'AI definition',
      }),
      wentResult,
      'went',
    )

    expect(result.lemma).toBe('journey')
    expect(result.englishDefinition).toBe('AI definition')
    expect(result.ipa).toBeUndefined()
    expect(result.audioUrl).toBeUndefined()
    expect(result.usedDictionary).toBe(false)
    expect(result.diagnostics).toContain('dictionary-sense-mismatch')
  })

  it('matches the AI lemma case-insensitively and does not flag an empty sense id', () => {
    const result = tools.assemble(
      wordPayload({
        lemma: 'GO',
        context_sense_id: '',
        english_definition: 'AI definition',
      }),
      wentResult,
      'went',
    )

    expect(result.lemma).toBe('GO')
    expect(result.ipa).toBe('/test/')
    expect(result.audioUrl).toBe(wentAudio)
    expect(result.usedDictionary).toBe(true)
    expect(result.diagnostics).toEqual([])
  })

  it('uses AI fields without a dictionary result', () => {
    const result = tools.assemble(
      wordPayload({
        lemma: 'go',
        meaning_in_context: '去',
        english_definition: 'AI definition',
      }),
      emptyResult,
      'Went',
    )

    expect(result).toMatchObject({
      word: 'went',
      displayWord: 'Went',
      lemma: 'go',
      partOfSpeech: 'verb',
      meaningInContext: '去',
      englishDefinition: 'AI definition',
      dictionaryStatus: 'no-entry',
      dictionaryNote: 'note-dictionary-no-entry',
      usedDictionary: false,
      diagnostics: [],
    })
    expect(result.ipa).toBeUndefined()
    expect(result.audioUrl).toBeUndefined()
  })

  it('falls back to the normalized original word when the AI lemma is empty', () => {
    const result = tools.assemble(
      wordPayload({
        lemma: '  ',
        part_of_speech: '',
        context_sense_id: '',
        english_definition: 'AI definition',
      }),
      emptyResult,
      '  “Don’t”  ',
    )

    expect(result.word).toBe("don't")
    expect(result.displayWord).toBe('“Don’t”')
    expect(result.lemma).toBe("don't")
    expect(result.partOfSpeech).toBeUndefined()
  })

  it('hides an empty dictionary definition and records a diagnostic', () => {
    const lookup: DictionaryLookup = {
      query: 'word',
      fetchedAt: 0,
      candidates: [{
        entryId: 'word:1',
        lemma: 'word',
        senses: [{ id: 'word:1#0', definition: '' }],
      }],
    }
    const result = tools.assemble(
      wordPayload({
        lemma: 'word',
        context_sense_id: 'word:1#0',
        meaning_in_context: '词',
        english_definition: 'AI fallback',
      }),
      dictionaryResult(lookup),
      'word',
    )

    expect(result.englishDefinition).toBeUndefined()
    expect(result.diagnostics).toEqual(['english-definition-missing'])
    expect(result.usedDictionary).toBe(true)
  })

  it('records both diagnostics for an invalid sense with empty AI English', () => {
    const result = tools.assemble(
      wordPayload({
        lemma: 'journey',
        context_sense_id: 'missing',
        english_definition: '   ',
      }),
      wentResult,
      'went',
    )

    expect(result.englishDefinition).toBeUndefined()
    expect(result.diagnostics).toContain('dictionary-sense-mismatch')
    expect(result.diagnostics).toContain('english-definition-missing')
  })

  it('truncates meaning_in_context to 2000 characters without splitting a surrogate pair', () => {
    const result = tools.assemble(
      wordPayload({ meaning_in_context: 'x'.repeat(2500) }),
      wentResult,
      'went',
    )
    expect(result.meaningInContext).toHaveLength(2000)
    expect(result.meaningInContext).toBe('x'.repeat(2000))

    const emoji = tools.assemble(
      wordPayload({ meaning_in_context: `a${'😀'.repeat(1000)}` }),
      wentResult,
      'went',
    )
    expect(emoji.meaningInContext.length).toBeLessThanOrEqual(2000)
    const lastCode = emoji.meaningInContext.charCodeAt(emoji.meaningInContext.length - 1)
    expect(lastCode >= 0xd800 && lastCode <= 0xdbff).toBe(false)
  })

  it('ignores lookup candidates when the dictionary result is unavailable', () => {
    const result = tools.assemble(
      wordPayload({ context_sense_id: 'go:1#0' }),
      dictionaryResult(wentLookup, {
        status: 'timeout',
        available: false,
        source: 'none',
      }),
      'went',
    )

    expect(result.ipa).toBeUndefined()
    expect(result.audioUrl).toBeUndefined()
    expect(result.usedDictionary).toBe(false)
    expect(result.dictionaryNote).toBe('note-dictionary-timeout')
  })

  it.each([
    ['not-configured', 'note-dictionary-no-key'],
    ['no-entry', 'note-dictionary-no-entry'],
    ['timeout', 'note-dictionary-timeout'],
    ['network', 'note-dictionary-unavailable'],
    ['auth', 'note-dictionary-auth'],
    ['rate-limit', 'note-dictionary-rate'],
    ['invalid-response', 'note-dictionary-invalid'],
    ['cache-error', 'note-dictionary-unavailable'],
    ['stale-cache', 'note-dictionary-stale'],
  ] as const)('maps dictionary status %s to note %s', (status, note) => {
    const available = status === 'stale-cache'
    const result = tools.assemble(
      wordPayload(),
      dictionaryResult(available ? wentLookup : null, {
        status: status as DictionaryStatus,
        available,
        lookup: available ? wentLookup : null,
        source: available ? 'stale-cache' : 'none',
        messageKey: 'note-dictionary-stale',
      }),
      'went',
    )
    expect(result.dictionaryStatus).toBe(status)
    expect(result.dictionaryNote).toBe(note)
    expect(result.usedDictionary).toBe(available)
  })

  it('uses the stored lookup query as the normalized word', () => {
    const result = tools.assemble(
      wordPayload({ context_sense_id: 'go:1#0' }),
      wentResult,
      'Went.',
    )
    expect(result.word).toBe('went')
    expect(result.displayWord).toBe('Went.')
    expect(result.lemma).toBe('go')
  })

  it('rejects payloads that violate the AI response contract', () => {
    const invalidPayloads: unknown[] = [
      null,
      {},
      { ...wordPayload(), lemma: undefined },
      { ...wordPayload(), context_sense_id: 1 },
      { ...wordPayload(), part_of_speech: null },
      { ...wordPayload(), meaning_in_context: '   ' },
      { ...wordPayload(), english_definition: false },
    ]
    for (const invalid of invalidPayloads) {
      const error = captureThrow(() =>
        tools.assemble(invalid as WordAiPayload, wentResult, 'went'))
      expect(error).toMatchObject({
        name: 'PluginError',
        app: {
          stage: 'ai',
          code: 'ai-invalid-json',
          messageKey: 'error-ai-invalid-json',
          retryable: true,
          retryScope: 'ai',
        },
      })
    }
  })

  it('uses the dictionary retry scope for contract violations on a retryable dictionary result', () => {
    const error = captureThrow(() =>
      tools.assemble({} as WordAiPayload, dictionaryResult(null, {
        status: 'timeout',
        retryable: true,
      }), 'went'))
    expect(error).toMatchObject({
      app: { code: 'ai-invalid-json', retryScope: 'dictionary+ai' },
    })
  })
})
