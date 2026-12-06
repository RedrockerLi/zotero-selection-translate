import { describe, expect, it } from 'vitest'
import { DICTIONARY } from '../../../src/foundation/constants'
import type {
  DictionaryAiPayload,
  DictionaryLookup,
  DictionaryResult,
  DictionaryStatus,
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

  it('uses dictionary fields for a valid context sense and keeps the AI meaning', () => {
    const result = tools.assemble(
      wordPayload({
        lemma: 'go',
        context_sense_id: 'go:1#1',
        meaning_in_context: '离开',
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

  it('records a lemma mismatch without changing the dictionary lemma', () => {
    const result = tools.assemble(
      wordPayload({
        lemma: 'went',
        context_sense_id: 'go:1#1',
        meaning_in_context: '离开',
      }),
      wentResult,
      'went',
    )

    expect(result.lemma).toBe('go')
    expect(result.usedDictionary).toBe(true)
    expect(result.diagnostics).toContain('dictionary-lemma-mismatch')
  })

  it('does not invent a part of speech when the matched candidate has none', () => {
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

    expect(result.partOfSpeech).toBeUndefined()
    expect(result.ipa).toBe('/go/')
    expect(result.audioUrl).toBe(`${audioBase}/gg/gg001.mp3`)
  })

  it('falls back to the selected word and AI meaning for an invalid sense', () => {
    const result = tools.assemble(
      wordPayload({
        lemma: 'go',
        context_sense_id: 'missing',
        meaning_in_context: '去',
      }),
      wentResult,
      'went',
    )

    expect(result).toMatchObject({
      lemma: 'went',
      meaningInContext: '去',
      usedDictionary: false,
      diagnostics: ['dictionary-sense-unmatched'],
    })
    expect(result.partOfSpeech).toBeUndefined()
    expect(result.englishDefinition).toBeUndefined()
    expect(result.ipa).toBeUndefined()
    expect(result.audioUrl).toBeUndefined()
    expect(result.dictionaryNote).toBeUndefined()
  })

  it('does not borrow a candidate when the AI lemma matches but the sense is invalid', () => {
    const result = tools.assemble(
      wordPayload({ lemma: 'go', context_sense_id: 'missing' }),
      wentResult,
      'went',
    )

    expect(result.lemma).toBe('went')
    expect(result.ipa).toBeUndefined()
    expect(result.audioUrl).toBeUndefined()
    expect(result.usedDictionary).toBe(false)
    expect(result.diagnostics).toEqual(['dictionary-sense-unmatched'])
  })

  it('treats an empty sense id as unmatched', () => {
    const result = tools.assemble(
      wordPayload({ lemma: 'GO', context_sense_id: '' }),
      wentResult,
      'went',
    )

    expect(result.lemma).toBe('went')
    expect(result.usedDictionary).toBe(false)
    expect(result.diagnostics).toEqual(['dictionary-sense-unmatched'])
  })

  it('uses the plain result when there is no dictionary candidate', () => {
    const result = tools.assemblePlain('去', emptyResult, 'Went')

    expect(result).toMatchObject({
      word: 'went',
      displayWord: 'Went',
      lemma: 'Went',
      meaningInContext: '去',
      dictionaryStatus: 'no-entry',
      dictionaryNote: 'note-dictionary-no-entry',
      usedDictionary: false,
      diagnostics: [],
    })
    expect(result.partOfSpeech).toBeUndefined()
    expect(result.englishDefinition).toBeUndefined()
    expect(result.ipa).toBeUndefined()
    expect(result.audioUrl).toBeUndefined()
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
      }),
      dictionaryResult(lookup),
      'word',
    )

    expect(result.englishDefinition).toBeUndefined()
    expect(result.diagnostics).toEqual(['english-definition-missing'])
    expect(result.usedDictionary).toBe(true)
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

  it.each([
    ['not-configured', 'note-dictionary-no-key'],
    ['no-entry', 'note-dictionary-no-entry'],
    ['timeout', 'note-dictionary-timeout'],
    ['network', 'note-dictionary-unavailable'],
    ['auth', 'note-dictionary-auth'],
    ['rate-limit', 'note-dictionary-rate'],
    ['invalid-response', 'note-dictionary-invalid'],
    ['cache-error', 'note-dictionary-unavailable'],
  ] as const)('maps plain status %s to note %s', (status, note) => {
    const result = tools.assemblePlain(
      '去',
      dictionaryResult(null, {
        status: status as DictionaryStatus,
        available: false,
        lookup: null,
        source: 'none',
        messageKey: 'note-dictionary-no-entry',
      }),
      'went',
    )
    expect(result.dictionaryStatus).toBe(status)
    expect(result.dictionaryNote).toBe(note)
    expect(result.usedDictionary).toBe(false)
  })

  it('maps stale cache to the stale note when a sense matches', () => {
    const result = tools.assemble(
      wordPayload(),
      dictionaryResult(wentLookup, {
        status: 'stale-cache',
        source: 'stale-cache',
      }),
      'went',
    )
    expect(result.dictionaryNote).toBe('note-dictionary-stale')
    expect(result.usedDictionary).toBe(true)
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

  it('rejects payloads that violate the three-field contract', () => {
    const invalidPayloads: unknown[] = [
      null,
      {},
      { ...wordPayload(), lemma: undefined },
      { ...wordPayload(), context_sense_id: 1 },
      { ...wordPayload(), meaning_in_context: '   ' },
    ]
    for (const invalid of invalidPayloads) {
      const error = captureThrow(() =>
        tools.assemble(invalid as DictionaryAiPayload, wentResult, 'went'))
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
      tools.assemble({} as DictionaryAiPayload, dictionaryResult(null, {
        status: 'timeout',
        retryable: true,
      }), 'went'))
    expect(error).toMatchObject({
      app: { code: 'ai-invalid-json', retryScope: 'dictionary+ai' },
    })
  })
})
