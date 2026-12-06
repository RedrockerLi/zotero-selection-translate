import { describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_AI_PROTOCOL,
  DEFAULT_TARGET_LANGUAGE,
  LIMITS,
  PREF_KEYS,
} from '../../../src/foundation/constants'
import {
  DEFAULT_PLAIN_PROMPT,
  DEFAULT_DICTIONARY_PROMPT,
} from '../../../src/foundation/defaults'
import type { FieldError, ValidationResult } from '../../../src/foundation/types'
import { createSettingsService } from '../../../src/units/settings'
import { FakePrefs } from '../../helpers/fake-prefs'
import {
  FakePromptEngine,
  RecordingLogger,
  fieldError,
} from './test-helpers'

function create(
  initial: Record<string, unknown> = {},
  engine = new FakePromptEngine(),
) {
  const prefs = new FakePrefs(initial)
  const logger = new RecordingLogger()
  const service = createSettingsService({ prefs, promptEngine: engine, logger })
  return { prefs, logger, service, engine }
}

function expectFailure(result: ValidationResult<unknown>): FieldError[] {
  if (result.ok) throw new Error('expected validation failure')
  return result.errors
}

class FailingSetPrefs extends FakePrefs {
  private readonly shouldFail: (key: string) => boolean

  constructor(shouldFail: (key: string) => boolean, initial: Record<string, unknown> = {}) {
    super(initial)
    this.shouldFail = shouldFail
  }

  override set(key: string, value: unknown): void {
    if (this.shouldFail(key)) throw new Error('prefs write failed')
    super.set(key, value)
  }
}

class FailingReadPrefs extends FakePrefs {
  setCalls = 0

  override get(_key: string): unknown {
    throw new Error('prefs read failed')
  }

  override set(key: string, value: unknown): void {
    this.setCalls += 1
    super.set(key, value)
  }
}

describe('settings service defaults and snapshots', () => {
  it('returns the spec defaults when no pref is stored', () => {
    const { service } = create()

    expect(service.snapshot()).toEqual({
      targetLanguage: DEFAULT_TARGET_LANGUAGE,
      ai: {
        protocol: DEFAULT_AI_PROTOCOL,
        baseUrl: '',
        model: '',
      },
      dictionaryPrompt: DEFAULT_DICTIONARY_PROMPT,
      plainPrompt: DEFAULT_PLAIN_PROMPT,
      version: 0,
    })
  })

  it('falls back for invalid stored enums and unusable prompts', () => {
    const { service } = create({
      [PREF_KEYS.targetLanguage]: 'xx',
      [PREF_KEYS.protocol]: 'not-a-protocol',
      [PREF_KEYS.baseUrl]: 42,
      [PREF_KEYS.model]: null,
      [PREF_KEYS.dictionaryPrompt]: '   ',
      [PREF_KEYS.plainPrompt]: 7,
    })

    const snapshot = service.snapshot()
    expect(snapshot.targetLanguage).toBe(DEFAULT_TARGET_LANGUAGE)
    expect(snapshot.ai.protocol).toBe(DEFAULT_AI_PROTOCOL)
    expect(snapshot.ai.baseUrl).toBe('')
    expect(snapshot.ai.model).toBe('')
    expect(snapshot.dictionaryPrompt).toBe(DEFAULT_DICTIONARY_PROMPT)
    expect(snapshot.plainPrompt).toBe(DEFAULT_PLAIN_PROMPT)
  })

  it('reads prefs on every snapshot and returns an isolated fresh object', () => {
    const { prefs, service } = create()

    const first = service.snapshot()
    const second = service.snapshot()
    expect(second).not.toBe(first)
    expect(second.ai).not.toBe(first.ai)
    expect(second.version).toBe(first.version)

    prefs.set(PREF_KEYS.model, 'live-model')
    expect(service.snapshot().ai.model).toBe('live-model')

    first.ai.model = 'mutated'
    first.dictionaryPrompt = 'mutated'
    expect(service.snapshot().ai.model).toBe('live-model')
    expect(service.snapshot().dictionaryPrompt).toBe(DEFAULT_DICTIONARY_PROMPT)
  })

  it('keeps an in-flight snapshot unchanged when a later save happens', () => {
    const { service } = create()
    const inFlight = service.snapshot()

    expect(service.saveAiConnection({
      protocol: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      model: 'gemini-2.0-flash',
    }).ok).toBe(true)

    expect(inFlight.ai.protocol).toBe(DEFAULT_AI_PROTOCOL)
    expect(inFlight.ai.baseUrl).toBe('')
    expect(service.snapshot().ai.protocol).toBe('gemini')
    expect(service.snapshot().version).toBe(1)
  })
})

describe('target language', () => {
  it('persists a valid language and notifies subscribers', () => {
    const { prefs, service } = create()
    const listener = vi.fn()
    service.subscribe(listener)

    const result = service.saveTargetLanguage('ja')

    expect(result).toEqual({ ok: true, value: undefined })
    expect(prefs.get(PREF_KEYS.targetLanguage)).toBe('ja')
    expect(service.snapshot().targetLanguage).toBe('ja')
    expect(service.snapshot().version).toBe(1)
    expect(listener).toHaveBeenCalledTimes(1)
    expect(listener.mock.calls[0]?.[0].targetLanguage).toBe('ja')
  })

  it('rejects a language outside the nine options without writing', () => {
    const { prefs, service, logger } = create()
    const listener = vi.fn()
    service.subscribe(listener)

    const errors = expectFailure(service.saveTargetLanguage('xx' as never))

    expect(errors).toHaveLength(1)
    expect(errors[0]).toMatchObject({
      field: 'targetLanguage',
      messageKey: 'error-settings-invalid',
    })
    expect(prefs.snapshot()).toEqual({})
    expect(service.snapshot().version).toBe(0)
    expect(listener).not.toHaveBeenCalled()
    expect(logger.events).toEqual([])
  })
})

describe('AI connection', () => {
  it('accepts an empty base URL and an empty model', () => {
    const { prefs, service } = create()

    const result = service.saveAiConnection({
      protocol: 'openai-chat',
      baseUrl: '',
      model: '',
    })

    expect(result).toEqual({ ok: true, value: undefined })
    expect(prefs.get(PREF_KEYS.protocol)).toBe('openai-chat')
    expect(prefs.get(PREF_KEYS.baseUrl)).toBe('')
    expect(prefs.get(PREF_KEYS.model)).toBe('')
    expect(service.snapshot().ai).toEqual({
      protocol: 'openai-chat',
      baseUrl: '',
      model: '',
    })
  })

  it('trims the model and accepts exactly the maximum length', () => {
    const { prefs, service } = create()
    const maxModel = 'm'.repeat(LIMITS.maxModelLength)

    expect(service.saveAiConnection({
      protocol: 'openai-chat',
      baseUrl: 'https://api.example.com',
      model: `  ${maxModel}  `,
    }).ok).toBe(true)
    expect(prefs.get(PREF_KEYS.model)).toBe(maxModel)
  })

  it('rejects a model longer than the limit without writing any AI pref', () => {
    const { prefs, service } = create({
      [PREF_KEYS.protocol]: 'openai-chat',
    })

    const errors = expectFailure(service.saveAiConnection({
      protocol: 'gemini',
      baseUrl: 'https://api.example.com',
      model: 'm'.repeat(LIMITS.maxModelLength + 1),
    }))

    expect(errors).toHaveLength(1)
    expect(errors[0]).toMatchObject({
      field: 'model',
      messageKey: 'prefs-error-model-too-long',
    })
    expect(prefs.get(PREF_KEYS.protocol)).toBe('openai-chat')
    expect(prefs.has(PREF_KEYS.baseUrl)).toBe(false)
    expect(prefs.has(PREF_KEYS.model)).toBe(false)
  })

  it('strips trailing slashes from a saved base URL', () => {
    const { prefs, service } = create()

    expect(service.saveAiConnection({
      protocol: 'openai-chat',
      baseUrl: '  https://api.example.com/v1///  ',
      model: 'gpt-4o-mini',
    }).ok).toBe(true)
    expect(prefs.get(PREF_KEYS.baseUrl)).toBe('https://api.example.com/v1')

    expect(service.saveAiConnection({
      protocol: 'openai-chat',
      baseUrl: 'https://api.example.com/',
      model: 'gpt-4o-mini',
    }).ok).toBe(true)
    expect(prefs.get(PREF_KEYS.baseUrl)).toBe('https://api.example.com')
  })

  it('rejects every invalid base URL shape and leaves prefs untouched', () => {
    const tooLong = `https://api.example.com/${'a'.repeat(LIMITS.maxBaseUrlLength)}`
    const cases: Array<[url: string, messageKey: FieldError['messageKey']]> = [
      ['not a url', 'prefs-error-invalid-url'],
      ['https://', 'prefs-error-invalid-url'],
      ['ftp://api.example.com', 'prefs-error-url-scheme'],
      ['https://user:pass@api.example.com', 'prefs-error-url-credentials'],
      ['https://user@api.example.com', 'prefs-error-url-credentials'],
      ['https://api.example.com/v1?token=1', 'prefs-error-url-query'],
      ['https://api.example.com/v1?', 'prefs-error-url-query'],
      ['https://api.example.com/v1#fragment', 'prefs-error-invalid-url'],
      ['https://api.example.com/v1#', 'prefs-error-invalid-url'],
      [tooLong, 'prefs-error-base-url-too-long'],
    ]

    for (const [baseUrl, messageKey] of cases) {
      const { prefs, service } = create()
      const errors = expectFailure(service.saveAiConnection({
        protocol: 'openai-chat',
        baseUrl,
        model: 'gpt-4o-mini',
      }))
      expect(errors).toHaveLength(1)
      expect(errors[0]).toMatchObject({ field: 'baseUrl', messageKey })
      expect(prefs.snapshot()).toEqual({})
      expect(service.snapshot().version).toBe(0)
    }
  })

  it('accepts a base URL exactly at the length limit', () => {
    const prefix = 'https://example.com/'
    const atLimit = prefix + 'a'.repeat(LIMITS.maxBaseUrlLength - prefix.length)
    expect(atLimit).toHaveLength(LIMITS.maxBaseUrlLength)
    const { prefs, service } = create()

    expect(service.saveAiConnection({
      protocol: 'openai-chat',
      baseUrl: atLimit,
      model: '',
    }).ok).toBe(true)
    expect(prefs.get(PREF_KEYS.baseUrl)).toBe(atLimit)
  })

  it('reports all connection field errors at once', () => {
    const { prefs, service } = create()

    const errors = expectFailure(service.saveAiConnection({
      protocol: 'bogus' as never,
      baseUrl: 'ftp://api.example.com',
      model: 'm'.repeat(LIMITS.maxModelLength + 1),
    }))

    expect(errors.map(error => error.field)).toEqual(['protocol', 'baseUrl', 'model'])
    expect(prefs.snapshot()).toEqual({})
  })

  it('writes only the documented pref keys', () => {
    const { prefs, service } = create()

    service.saveTargetLanguage('fr')
    service.saveAiConnection({
      protocol: 'anthropic-messages',
      baseUrl: 'https://api.example.com',
      model: 'claude-sonnet-4',
    })
    service.saveDictionaryPrompt('word {{word}} {{sentence}} {{dictionary}} {{target_language}}')
    service.savePlainPrompt('text {{text}} {{target_language}}')

    expect(Object.keys(prefs.snapshot()).sort()).toEqual([
      PREF_KEYS.targetLanguage,
      PREF_KEYS.protocol,
      PREF_KEYS.baseUrl,
      PREF_KEYS.model,
      PREF_KEYS.dictionaryPrompt,
      PREF_KEYS.plainPrompt,
    ].sort())
  })
})

describe('prompts', () => {
  it('persists a prompt after the engine validates it', () => {
    const { prefs, service, engine } = create()
    const prompt = 'Use {{target_language}} for {{word}} in {{sentence}} with {{dictionary}}'

    const result = service.saveDictionaryPrompt(prompt)

    expect(result).toEqual({ ok: true, value: undefined })
    expect(engine.wordCalls).toEqual([prompt])
    expect(prefs.get(PREF_KEYS.dictionaryPrompt)).toBe(prompt)
    expect(service.snapshot().dictionaryPrompt).toBe(prompt)
    expect(service.snapshot().version).toBe(1)
  })

  it('does not write when prompt validation fails', () => {
    const { prefs, service, engine, logger } = create()
    const listener = vi.fn()
    service.subscribe(listener)
    engine.wordValidator = () => ({
      ok: false,
      errors: [fieldError(
        'template',
        'prompt-missing-variable',
        'prefs-error-prompt-missing-variable',
        { variable: '{{dictionary}}' },
      )],
    })

    const errors = expectFailure(service.saveDictionaryPrompt('Explain {{word}}'))

    expect(errors).toEqual([{
      field: 'dictionaryPrompt',
      code: 'prompt-missing-variable',
      messageKey: 'prefs-error-prompt-missing-variable',
      params: { variable: '{{dictionary}}' },
    }])
    expect(prefs.has(PREF_KEYS.dictionaryPrompt)).toBe(false)
    expect(service.snapshot().dictionaryPrompt).toBe(DEFAULT_DICTIONARY_PROMPT)
    expect(service.snapshot().version).toBe(0)
    expect(listener).not.toHaveBeenCalled()
    expect(logger.events).toEqual([])
  })

  it('does not write when the prompt engine throws', () => {
    const { prefs, service, engine, logger } = create()
    engine.sentenceValidator = () => {
      throw new Error('engine exploded')
    }

    let result: ValidationResult<void> | undefined
    expect(() => {
      result = service.savePlainPrompt('Translate {{text}} to {{target_language}}')
    }).not.toThrow()

    const errors = expectFailure(result as ValidationResult<void>)
    expect(errors[0]).toMatchObject({
      field: 'plainPrompt',
      messageKey: 'error-settings-invalid',
    })
    expect(prefs.has(PREF_KEYS.plainPrompt)).toBe(false)
    expect(logger.has('error', 'settings.prompt-validation-failed')).toBe(true)
  })

  it('rejects a non-string prompt without calling the engine', () => {
    const { prefs, service, engine } = create()

    const errors = expectFailure(service.saveDictionaryPrompt(42 as never))

    expect(errors[0]).toMatchObject({
      field: 'dictionaryPrompt',
      messageKey: 'error-settings-invalid',
    })
    expect(engine.wordCalls).toEqual([])
    expect(prefs.snapshot()).toEqual({})
  })

  it('restores built-in prompts and notifies subscribers', () => {
    const { prefs, service } = create()
    const listener = vi.fn()
    service.subscribe(listener)
    service.saveDictionaryPrompt('custom word {{word}} {{sentence}} {{dictionary}} {{target_language}}')
    service.savePlainPrompt('custom sentence {{text}} {{target_language}}')

    service.resetDictionaryPrompt()
    expect(prefs.get(PREF_KEYS.dictionaryPrompt)).toBe(DEFAULT_DICTIONARY_PROMPT)
    expect(service.snapshot().dictionaryPrompt).toBe(DEFAULT_DICTIONARY_PROMPT)

    service.resetPlainPrompt()
    expect(prefs.get(PREF_KEYS.plainPrompt)).toBe(DEFAULT_PLAIN_PROMPT)
    expect(service.snapshot().plainPrompt).toBe(DEFAULT_PLAIN_PROMPT)

    expect(service.snapshot().version).toBe(4)
    expect(listener).toHaveBeenCalledTimes(4)
    expect(listener.mock.calls[3]?.[0].dictionaryPrompt).toBe(DEFAULT_DICTIONARY_PROMPT)
    expect(listener.mock.calls[3]?.[0].plainPrompt).toBe(DEFAULT_PLAIN_PROMPT)
  })

  it('swallows prefs write failures while restoring defaults', () => {
    const prefs = new FailingSetPrefs(key => key === PREF_KEYS.dictionaryPrompt)
    const logger = new RecordingLogger()
    const service = createSettingsService({
      prefs,
      promptEngine: new FakePromptEngine(),
      logger,
    })

    expect(() => service.resetDictionaryPrompt()).not.toThrow()
    expect(() => service.resetPlainPrompt()).not.toThrow()
    expect(logger.has('error', 'settings.pref-write-failed')).toBe(true)
  })
})

describe('subscriptions', () => {
  it('stops notifying after unsubscribe', () => {
    const { service } = create()
    const listener = vi.fn()
    const unsubscribe = service.subscribe(listener)

    service.saveTargetLanguage('de')
    expect(listener).toHaveBeenCalledTimes(1)

    unsubscribe()
    unsubscribe()
    service.saveTargetLanguage('es')
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('isolates a throwing subscriber from the save and other subscribers', () => {
    const { prefs, service, logger } = create()
    const throwing = vi.fn(() => {
      throw new Error('listener failed')
    })
    const healthy = vi.fn()
    service.subscribe(throwing)
    service.subscribe(healthy)

    let result: ValidationResult<void> | undefined
    expect(() => {
      result = service.saveTargetLanguage('ko')
    }).not.toThrow()

    expect(result?.ok).toBe(true)
    expect(prefs.get(PREF_KEYS.targetLanguage)).toBe('ko')
    expect(healthy).toHaveBeenCalledTimes(1)
    expect(logger.has('error', 'settings.subscriber-failed')).toBe(true)
  })

  it('delivers one queued round for a subscriber that saves from its callback', () => {
    const { service } = create()
    const versions: number[] = []
    service.subscribe(snapshot => {
      versions.push(snapshot.version)
      if (versions.length === 1) {
        expect(service.saveTargetLanguage('fr').ok).toBe(true)
      }
    })

    expect(service.saveTargetLanguage('ja').ok).toBe(true)

    // 回调内的保存作为第二轮补发，而不是重复第一轮通知。
    expect(versions).toEqual([1, 2])
    expect(service.snapshot()).toMatchObject({ targetLanguage: 'fr', version: 2 })
  })

  it('skips a subscriber removed by an earlier callback in the same round', () => {
    const { service } = create()
    let unsubscribeSecond: () => void = () => {}
    const second = vi.fn()
    service.subscribe(() => unsubscribeSecond())
    unsubscribeSecond = service.subscribe(second)

    service.saveTargetLanguage('ja')

    expect(second).not.toHaveBeenCalled()
  })

  it('stops notifying after dispose', () => {
    const { service } = create()
    const listener = vi.fn()
    service.subscribe(listener)

    service.dispose()
    service.saveTargetLanguage('ru')

    expect(listener).not.toHaveBeenCalled()
    expect(service.snapshot().targetLanguage).toBe('ru')
  })
})

describe('prefs failures', () => {
  it('returns a field error instead of throwing when a write fails', () => {
    const prefs = new FailingSetPrefs(key => key === PREF_KEYS.targetLanguage)
    const logger = new RecordingLogger()
    const service = createSettingsService({
      prefs,
      promptEngine: new FakePromptEngine(),
      logger,
    })

    let result: ValidationResult<void> | undefined
    expect(() => {
      result = service.saveTargetLanguage('ja')
    }).not.toThrow()

    const errors = expectFailure(result as ValidationResult<void>)
    expect(errors[0]).toMatchObject({
      field: 'targetLanguage',
      messageKey: 'prefs-error-save-failed',
    })
    expect(service.snapshot().version).toBe(0)
    expect(logger.has('error', 'settings.pref-write-failed')).toBe(true)
  })

  it('rolls back earlier AI prefs when a later write fails', () => {
    const prefs = new FailingSetPrefs(
      key => key === PREF_KEYS.baseUrl,
      { [PREF_KEYS.protocol]: 'openai-chat' },
    )
    const service = createSettingsService({
      prefs,
      promptEngine: new FakePromptEngine(),
      logger: new RecordingLogger(),
    })

    const errors = expectFailure(service.saveAiConnection({
      protocol: 'gemini',
      baseUrl: 'https://api.example.com',
      model: 'gemini-2.0-flash',
    }))

    expect(errors[0]).toMatchObject({
      field: 'baseUrl',
      messageKey: 'prefs-error-save-failed',
    })
    expect(prefs.get(PREF_KEYS.protocol)).toBe('openai-chat')
    expect(prefs.has(PREF_KEYS.baseUrl)).toBe(false)
    expect(prefs.has(PREF_KEYS.model)).toBe(false)
    expect(service.snapshot().version).toBe(0)
  })

  it('does not write when a previous value cannot be read for rollback', () => {
    const prefs = new FailingReadPrefs()
    const service = createSettingsService({
      prefs,
      promptEngine: new FakePromptEngine(),
      logger: new RecordingLogger(),
    })

    const errors = expectFailure(service.saveAiConnection({
      protocol: 'openai-chat',
      baseUrl: 'https://api.example.com',
      model: 'gpt-4o-mini',
    }))

    expect(errors[0]).toMatchObject({ messageKey: 'prefs-error-save-failed' })
    expect(prefs.setCalls).toBe(0)
    expect(service.snapshot().version).toBe(0)
  })

  it('falls back to defaults when prefs reads fail', () => {
    const prefs = new FailingReadPrefs()
    const logger = new RecordingLogger()
    const service = createSettingsService({
      prefs,
      promptEngine: new FakePromptEngine(),
      logger,
    })

    expect(() => service.snapshot()).not.toThrow()
    expect(service.snapshot()).toEqual({
      targetLanguage: DEFAULT_TARGET_LANGUAGE,
      ai: {
        protocol: DEFAULT_AI_PROTOCOL,
        baseUrl: '',
        model: '',
      },
      dictionaryPrompt: DEFAULT_DICTIONARY_PROMPT,
      plainPrompt: DEFAULT_PLAIN_PROMPT,
      version: 0,
    })
    expect(logger.has('warn', 'settings.pref-read-failed')).toBe(true)
  })
})
