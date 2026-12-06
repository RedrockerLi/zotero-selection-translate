import { describe, expect, it } from 'vitest'
import { ERROR_CODES } from '../../../src/foundation/constants'
import { createError } from '../../../src/foundation/errors'
import type { L10nKey } from '../../../src/foundation/l10n'
import type {
  DictionaryResult,
  DictionaryStatus,
} from '../../../src/foundation/types'
import {
  createHarness,
  defaultPayload,
  defaultSettings,
  eventTypes,
  hitLookup,
  makeCandidate,
  makeDictionaryResult,
  makeInput,
  makeWordResult,
  pickEvent,
} from './test-helpers'

const availableReference = {
  available: true,
  word: 'went',
  candidates: [],
}

describe('word pipeline', () => {
  it('short-circuits same-language selections without dictionary or AI', async () => {
    const harness = createHarness({ sameLanguage: true })

    await harness.pipeline.run(
      makeInput(),
      harness.emitter,
      new AbortController().signal,
    )

    expect(eventTypes(harness.events)).toEqual(['same-language'])
    expect(harness.language.calls).toEqual([
      { text: 'went', branch: 'word', target: 'zh-Hans' },
    ])
    expect(harness.dictionary.calls).toHaveLength(0)
    expect(harness.ai.calls).toHaveLength(0)
  })

  it('runs dictionary, AI and assembly in order', async () => {
    const dictionaryResult = makeDictionaryResult()
    const assembled = makeWordResult()
    const harness = createHarness({
      dictionary: async () => dictionaryResult,
      mw: { reference: availableReference, assemble: () => assembled },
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
    expect(pickEvent(harness.events, 'word-dict-loading')).toEqual({
      type: 'word-dict-loading',
      word: 'went',
      displayWord: 'went',
    })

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

    expect(harness.dictionary.calls[0]?.word).toBe('went')
    expect(harness.prompt.buildInputs).toEqual([
      {
        template: defaultSettings.dictionaryPrompt,
        word: 'went',
        sentence: 'We went home after the lecture.',
        dictionary: harness.mw.referenceCalls[0]?.reference,
        targetLanguage: 'zh-Hans',
      },
    ])
    expect(harness.mw.referenceCalls[0]?.result).toBe(dictionaryResult)
    expect(harness.mw.referenceCalls[0]?.word).toBe('went')
    expect(harness.ai.calls[0]?.purpose).toBe('word')
    expect(harness.ai.calls[0]?.config).toEqual(makeInput().aiConfig)
    expect(harness.ai.calls[0]?.prompt).toBe('PROMPT:went')
    expect(harness.prompt.parseTexts).toEqual([JSON.stringify(defaultPayload)])
    expect(harness.mw.assembleCalls).toEqual([
      {
        payload: defaultPayload,
        result: dictionaryResult,
        originalWord: 'went',
      },
    ])
  })

  it('continues to AI when the MW key is not configured', async () => {
    const notConfigured: DictionaryResult = {
      status: 'not-configured',
      available: false,
      lookup: null,
      retryable: false,
      source: 'none',
      messageKey: 'note-dictionary-no-key',
    }
    const harness = createHarness({
      dictionary: async () => notConfigured,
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
    expect(ready.dictionaryResult).toBe(notConfigured)
    expect(ready.retryable).toBe(false)
    expect(ready.retryScope).toBe('none')
    expect(ready.result).toEqual({
      word: 'went',
      displayWord: 'went',
      lemma: 'went',
      meaningInContext: '',
      dictionaryStatus: 'not-configured',
      dictionaryNote: 'note-dictionary-no-key',
      usedDictionary: false,
      diagnostics: [],
    })
    expect(harness.ai.calls).toHaveLength(1)
  })

  it('reuses an injected dictionary result without looking up again', async () => {
    const dictionaryResult = makeDictionaryResult()
    const harness = createHarness({
      dictionary: async () => {
        throw new Error('dictionary must not be queried')
      },
    })

    await harness.pipeline.run(
      makeInput({ dictionaryResult }),
      harness.emitter,
      new AbortController().signal,
    )

    expect(eventTypes(harness.events)).toEqual([
      'word-dict-ready',
      'word-ai-pending',
      'word-complete',
    ])
    expect(harness.dictionary.calls).toHaveLength(0)
    expect(pickEvent(harness.events, 'word-dict-ready').dictionaryResult)
      .toBe(dictionaryResult)
  })

  it('treats a thrown dictionary error as unavailable and still calls AI', async () => {
    const harness = createHarness({
      dictionary: async () => {
        throw new Error('dictionary exploded')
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
    expect(ready.dictionaryResult).toEqual({
      status: 'network',
      available: false,
      lookup: null,
      retryable: true,
      source: 'none',
      messageKey: 'note-dictionary-unavailable',
    })
    expect(ready.retryable).toBe(true)
    expect(ready.retryScope).toBe('dictionary+ai')
    expect(ready.result).toMatchObject({
      word: 'went',
      displayWord: 'went',
      lemma: 'went',
      meaningInContext: '',
      dictionaryStatus: 'network',
      dictionaryNote: 'note-dictionary-unavailable',
      usedDictionary: false,
      diagnostics: [],
    })
    expect(ready.result.ipa).toBeUndefined()
    expect(ready.result.audioUrl).toBeUndefined()
    expect(ready.result.englishDefinition).toBeUndefined()
    expect(harness.ai.calls).toHaveLength(1)
    expect(harness.logger.entries.some(
      entry => entry.event === 'word-dictionary-unavailable',
    )).toBe(true)
  })

  it('keeps dictionary fields and retries AI only when the dictionary succeeded', async () => {
    const dictionaryResult = makeDictionaryResult()
    const harness = createHarness({
      dictionary: async () => dictionaryResult,
      ai: async () => {
        throw createError({
          stage: 'ai',
          code: ERROR_CODES.aiNetwork,
          messageKey: 'error-ai-network',
          retryable: true,
        })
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
      'word-error',
    ])
    const errorEvent = pickEvent(harness.events, 'word-error')
    expect(errorEvent.dictionaryResult).toBe(dictionaryResult)
    expect(errorEvent.result).toMatchObject({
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
    })
    expect(errorEvent.error).toEqual({
      stage: 'ai',
      code: 'ai-network',
      messageKey: 'error-ai-network',
      retryable: true,
      retryScope: 'ai',
    })
    expect(harness.events.some(event => event.type === 'word-complete')).toBe(false)
  })

  it('uses dictionary+ai retry scope when a retryable dictionary failure precedes AI failure', async () => {
    const timeout: DictionaryResult = {
      status: 'timeout',
      available: false,
      lookup: null,
      retryable: true,
      source: 'none',
      messageKey: 'note-dictionary-timeout',
    }
    const harness = createHarness({
      dictionary: async () => timeout,
      ai: async () => {
        throw new Error('network down')
      },
    })

    await harness.pipeline.run(
      makeInput(),
      harness.emitter,
      new AbortController().signal,
    )

    const errorEvent = pickEvent(harness.events, 'word-error')
    expect(errorEvent.dictionaryResult).toBe(timeout)
    expect(errorEvent.result?.dictionaryNote).toBe('note-dictionary-timeout')
    expect(errorEvent.error).toMatchObject({
      code: 'ai-network',
      messageKey: 'error-ai-network',
      retryable: true,
      retryScope: 'dictionary+ai',
    })
  })

  it('keeps AI-only retry scope when the dictionary failure is not retryable', async () => {
    const authFailure: DictionaryResult = {
      status: 'auth',
      available: false,
      lookup: null,
      retryable: false,
      source: 'none',
      messageKey: 'note-dictionary-auth',
    }
    const harness = createHarness({
      dictionary: async () => authFailure,
      ai: async () => {
        throw createError({
          stage: 'ai',
          code: ERROR_CODES.aiAuth,
          messageKey: 'error-ai-auth',
          retryable: false,
        })
      },
    })

    await harness.pipeline.run(
      makeInput(),
      harness.emitter,
      new AbortController().signal,
    )

    expect(pickEvent(harness.events, 'word-error').error).toMatchObject({
      messageKey: 'error-ai-auth',
      retryable: false,
      retryScope: 'ai',
    })
  })

  it('passes an invalid sense through to mw.assemble without reimplementing assembly', async () => {
    const payload = {
      ...defaultPayload,
      context_sense_id: 'not-a-real-sense',
    }
    const dictionaryResult = makeDictionaryResult()
    const assembled = makeWordResult({
      diagnostics: ['dictionary-sense-mismatch'],
    })
    const harness = createHarness({
      dictionary: async () => dictionaryResult,
      ai: async () => ({ text: JSON.stringify(payload), truncated: false }),
      mw: { reference: availableReference, assemble: () => assembled },
    })

    await harness.pipeline.run(
      makeInput(),
      harness.emitter,
      new AbortController().signal,
    )

    expect(harness.mw.assembleCalls).toEqual([
      { payload, result: dictionaryResult, originalWord: 'went' },
    ])
    expect(pickEvent(harness.events, 'word-complete').result).toBe(assembled)
    expect(harness.events.some(event => event.type === 'word-error')).toBe(false)
  })

  it('reports invalid AI JSON with the dictionary-aware retry scope', async () => {
    const dictionaryResult = makeDictionaryResult()
    const harness = createHarness({
      dictionary: async () => dictionaryResult,
      ai: async () => ({ text: '```json\n{"lemma":"go"}\n```', truncated: false }),
      mw: { reference: availableReference },
    })

    await harness.pipeline.run(
      makeInput(),
      harness.emitter,
      new AbortController().signal,
    )

    const errorEvent = pickEvent(harness.events, 'word-error')
    expect(errorEvent.dictionaryResult).toBe(dictionaryResult)
    expect(errorEvent.result?.lemma).toBe('go')
    expect(errorEvent.error).toEqual({
      stage: 'ai',
      code: 'ai-invalid-json',
      messageKey: 'error-ai-invalid-json',
      retryable: true,
      retryScope: 'ai',
    })
    expect(harness.mw.assembleCalls).toHaveLength(0)
    expect(harness.events.some(event => event.type === 'word-complete')).toBe(false)
  })

  it('uses dictionary+ai scope for an empty plain response after a retryable dictionary failure', async () => {
    const networkFailure: DictionaryResult = {
      status: 'network',
      available: false,
      lookup: null,
      retryable: true,
      source: 'none',
      messageKey: 'note-dictionary-unavailable',
    }
    const harness = createHarness({
      dictionary: async () => networkFailure,
      ai: async () => ({ text: '   ', truncated: false }),
    })

    await harness.pipeline.run(
      makeInput(),
      harness.emitter,
      new AbortController().signal,
    )

    expect(pickEvent(harness.events, 'word-error').error).toMatchObject({
      code: 'ai-invalid-json',
      messageKey: 'error-ai-invalid-json',
      retryable: true,
      retryScope: 'dictionary+ai',
    })
  })

  it('reports a truncated AI response instead of completing the card', async () => {
    const dictionaryResult = makeDictionaryResult()
    const harness = createHarness({
      dictionary: async () => dictionaryResult,
      ai: async () => ({
        text: JSON.stringify(defaultPayload),
        truncated: true,
      }),
    })

    await harness.pipeline.run(
      makeInput(),
      harness.emitter,
      new AbortController().signal,
    )

    const errorEvent = pickEvent(harness.events, 'word-error')
    expect(errorEvent.dictionaryResult).toBe(dictionaryResult)
    expect(errorEvent.result?.lemma).toBe('go')
    expect(errorEvent.error).toEqual({
      stage: 'ai',
      code: 'ai-truncated',
      messageKey: 'error-ai-truncated',
      retryable: true,
      retryScope: 'ai',
    })
    expect(harness.mw.assembleCalls).toHaveLength(0)
    expect(harness.events.some(event => event.type === 'word-complete')).toBe(false)
  })

  it('treats a throwing response parser as an invalid AI response', async () => {
    const harness = createHarness({
      prompt: {
        parse: () => {
          throw new Error('parser exploded')
        },
      },
      mw: { reference: availableReference },
    })

    await harness.pipeline.run(
      makeInput(),
      harness.emitter,
      new AbortController().signal,
    )

    expect(pickEvent(harness.events, 'word-error').error).toMatchObject({
      code: 'ai-invalid-json',
      messageKey: 'error-ai-invalid-json',
      retryable: true,
    })
  })

  it('sends the display word, context sentence and dictionary reference to the prompt', async () => {
    const reference = {
      available: true,
      word: 'Went.',
      candidates: [],
    }
    const harness = createHarness({ mw: { reference } })

    await harness.pipeline.run(
      makeInput({
        selection: { text: 'Went.', trimmed: 'Went.' },
        classification: {
          kind: 'word',
          text: 'Went',
          word: 'Went',
          displayWord: 'Went.',
        },
        context: { sentence: 'We went home.' },
      }),
      harness.emitter,
      new AbortController().signal,
    )

    expect(pickEvent(harness.events, 'word-dict-loading')).toEqual({
      type: 'word-dict-loading',
      word: 'Went',
      displayWord: 'Went.',
    })
    expect(harness.dictionary.calls[0]?.word).toBe('Went')
    expect(harness.prompt.buildInputs[0]).toEqual({
      template: defaultSettings.dictionaryPrompt,
      word: 'Went',
      sentence: 'We went home.',
      dictionary: reference,
      targetLanguage: 'zh-Hans',
    })
    expect(harness.ai.calls[0]?.prompt).toBe('PROMPT:Went')

    const ready = pickEvent(harness.events, 'word-dict-ready')
    expect(ready.result.word).toBe('Went')
    expect(ready.result.displayWord).toBe('Went.')
    expect(harness.mw.assembleCalls[0]?.originalWord).toBe('Went.')
  })

  it('omits the English definition when the first sense is empty', async () => {
    const dictionaryResult = makeDictionaryResult({
      lookup: {
        query: 'went',
        candidates: [makeCandidate({ senses: [] })],
        fetchedAt: 1,
      },
    })
    const harness = createHarness({
      dictionary: async () => dictionaryResult,
    })

    await harness.pipeline.run(
      makeInput(),
      harness.emitter,
      new AbortController().signal,
    )

    const ready = pickEvent(harness.events, 'word-dict-ready')
    expect(ready.result.lemma).toBe('go')
    expect(ready.result.englishDefinition).toBeUndefined()
    expect(ready.result.meaningInContext).toBe('')
  })

  it('falls back to the display word when the dictionary has no candidates', async () => {
    const dictionaryResult = makeDictionaryResult({
      lookup: { query: 'went', candidates: [], fetchedAt: 1 },
    })
    const harness = createHarness({
      dictionary: async () => dictionaryResult,
    })

    await harness.pipeline.run(
      makeInput(),
      harness.emitter,
      new AbortController().signal,
    )

    const ready = pickEvent(harness.events, 'word-dict-ready')
    expect(ready.result.lemma).toBe('went')
    expect(ready.result.ipa).toBeUndefined()
    expect(ready.result.audioUrl).toBeUndefined()
    expect(ready.result.englishDefinition).toBeUndefined()
    expect(ready.result.usedDictionary).toBe(false)
    expect(ready.dictionaryResult.available).toBe(true)
  })

  it('does not emit or call dependencies when already aborted', async () => {
    const harness = createHarness()
    const controller = new AbortController()
    controller.abort()

    await harness.pipeline.run(makeInput(), harness.emitter, controller.signal)

    expect(harness.events).toEqual([])
    expect(harness.dictionary.calls).toHaveLength(0)
    expect(harness.ai.calls).toHaveLength(0)
  })

  it('stops after cancellation during the dictionary lookup', async () => {
    let release!: (value: DictionaryResult) => void
    let markStarted!: () => void
    const started = new Promise<void>(resolve => {
      markStarted = resolve
    })
    const lookup = new Promise<DictionaryResult>(resolve => {
      release = resolve
    })
    const harness = createHarness({
      dictionary: () => {
        markStarted()
        return lookup
      },
    })
    const controller = new AbortController()

    const running = harness.pipeline.run(
      makeInput(),
      harness.emitter,
      controller.signal,
    )
    await started
    controller.abort()
    release(makeDictionaryResult())
    await running

    expect(eventTypes(harness.events)).toEqual(['word-dict-loading'])
    expect(harness.ai.calls).toHaveLength(0)
  })

  it('does not emit an error for dictionary cancellation', async () => {
    const harness = createHarness({
      dictionary: async () => {
        const error = new Error('aborted')
        error.name = 'AbortError'
        throw error
      },
    })

    await harness.pipeline.run(
      makeInput(),
      harness.emitter,
      new AbortController().signal,
    )

    expect(eventTypes(harness.events)).toEqual(['word-dict-loading'])
    expect(harness.ai.calls).toHaveLength(0)
  })

  it('does not update the card when aborted while the AI request is in flight', async () => {
    let release!: (value: { text: string; truncated: boolean }) => void
    let markStarted!: () => void
    const started = new Promise<void>(resolve => {
      markStarted = resolve
    })
    const response = new Promise<{ text: string; truncated: boolean }>(resolve => {
      release = resolve
    })
    const harness = createHarness({
      ai: () => {
        markStarted()
        return response
      },
    })
    const controller = new AbortController()

    const running = harness.pipeline.run(
      makeInput(),
      harness.emitter,
      controller.signal,
    )
    await started
    controller.abort()
    release({ text: JSON.stringify(defaultPayload), truncated: false })
    await running

    expect(eventTypes(harness.events)).toEqual([
      'word-dict-loading',
      'word-dict-ready',
      'word-ai-pending',
    ])
    expect(harness.prompt.parseTexts).toHaveLength(0)
    expect(harness.mw.assembleCalls).toHaveLength(0)
  })

  it('does not emit an error when AI reports cancellation', async () => {
    const harness = createHarness({
      ai: async () => {
        throw createError({
          stage: 'ai',
          code: ERROR_CODES.cancelled,
          messageKey: 'error-cancelled',
          cancelled: true,
        })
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
    ])
  })

  const noteCases: Array<[DictionaryStatus, L10nKey | undefined]> = [
    ['hit', undefined],
    ['stale-cache', 'note-dictionary-stale'],
    ['not-configured', 'note-dictionary-no-key'],
    ['no-entry', 'note-dictionary-no-entry'],
    ['auth', 'note-dictionary-auth'],
    ['rate-limit', 'note-dictionary-rate'],
    ['timeout', 'note-dictionary-timeout'],
    ['network', 'note-dictionary-unavailable'],
    ['invalid-response', 'note-dictionary-invalid'],
    ['cache-error', 'note-dictionary-unavailable'],
  ]

  it.each(noteCases)(
    'maps dictionary status %s to note %s',
    async (status, note) => {
      const available = status === 'hit' || status === 'stale-cache'
      const retryable = status === 'network'
        || status === 'timeout'
        || status === 'rate-limit'
        || status === 'cache-error'
      const dictionaryResult: DictionaryResult = {
        status,
        available,
        lookup: available ? hitLookup : null,
        retryable,
        source: available
          ? status === 'stale-cache' ? 'stale-cache' : 'network'
          : 'none',
        messageKey: note ?? 'card-attribution',
      }
      const harness = createHarness({
        dictionary: async () => dictionaryResult,
      })

      await harness.pipeline.run(
        makeInput(),
        harness.emitter,
        new AbortController().signal,
      )

      const ready = pickEvent(harness.events, 'word-dict-ready')
      expect(ready.result.dictionaryStatus).toBe(status)
      expect(ready.result.dictionaryNote).toBe(note)
      expect(ready.retryable).toBe(retryable)
      expect(ready.retryScope).toBe(retryable ? 'dictionary+ai' : 'none')
      expect(ready.result.usedDictionary).toBe(available)
      if (available) {
        expect(ready.result.lemma).toBe('go')
        expect(ready.result.ipa).toBe('/ˈɡoʊ/')
        expect(ready.result.audioUrl).toBe('go001')
        expect(ready.result.englishDefinition).toBe('to move or travel to a place')
      }
      else {
        expect(ready.result.lemma).toBe('went')
        expect(ready.result.ipa).toBeUndefined()
        expect(ready.result.audioUrl).toBeUndefined()
        expect(ready.result.englishDefinition).toBeUndefined()
      }
    },
  )
})
