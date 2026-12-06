import { describe, expect, it } from 'vitest'
import { createError } from '../../../src/foundation/errors'
import type {
  AiClient,
  CredentialsService,
  DictionaryService,
  PromptEngine,
} from '../../../src/foundation/interfaces'
import type { SettingsSnapshot } from '../../../src/foundation/types'
import {
  createDictionaryTestConnection,
  createTestConnection,
} from '../../../src/main/test-connection'

const SETTINGS: SettingsSnapshot = {
  targetLanguage: 'zh-Hans',
  ai: {
    protocol: 'openai-chat',
    baseUrl: 'http://localhost:8800/v1',
    model: 'deepseek-flash',
  },
  dictionaryPrompt: 'Explain {{word}} in {{target_language}}',
  plainPrompt: 'Translate {{selection}} into {{target_language}}',
  version: 0,
}

function credentialsWithKey(key: string | null): CredentialsService {
  return {
    get: async () => key,
  } as unknown as CredentialsService
}

function promptEngine(): PromptEngine {
  return {
    renderTestPrompt: () => 'Translate "hello"',
  } as unknown as PromptEngine
}

describe('createTestConnection', () => {
  it('keeps the underlying reason for a non-PluginError', async () => {
    const ai = {
      testConnection: async () => {
        throw new Error('AbortController is unavailable')
      },
    } as unknown as AiClient
    const test = createTestConnection({
      ai,
      prompt: promptEngine(),
      credentials: credentialsWithKey('sk-test'),
    })

    const result = await test({ settings: SETTINGS })

    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.messageKey).toBe('error-unknown')
      expect(result.error.detail).toBe('AbortController is unavailable')
    }
  })

  it('preserves a PluginError result and its detail', async () => {
    const ai = {
      testConnection: async () => {
        throw createError({
          stage: 'ai',
          code: 'ai-auth',
          messageKey: 'error-ai-auth',
          detail: 'HTTP 401',
        })
      },
    } as unknown as AiClient
    const test = createTestConnection({
      ai,
      prompt: promptEngine(),
      credentials: credentialsWithKey('sk-test'),
    })

    const result = await test({ settings: SETTINGS })

    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.messageKey).toBe('error-ai-auth')
      expect(result.error.detail).toBe('HTTP 401')
    }
  })

  it('reports incomplete settings before calling the provider', async () => {
    const ai = {
      testConnection: async () => {
        throw new Error('should not be called')
      },
    } as unknown as AiClient
    const test = createTestConnection({
      ai,
      prompt: promptEngine(),
      credentials: credentialsWithKey(null),
    })

    const result = await test({ settings: SETTINGS })

    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.messageKey).toBe('prefs-error-incomplete-ai')
    }
  })
})

describe('createDictionaryTestConnection', () => {
  it('keeps the underlying reason for a non-PluginError', async () => {
    const dictionary = {
      testConnection: async () => {
        throw new Error('boom')
      },
    } as unknown as DictionaryService
    const test = createDictionaryTestConnection({ dictionary })

    const result = await test({})

    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.messageKey).toBe('error-unknown')
      expect(result.error.detail).toBe('boom')
    }
  })

  it('preserves a PluginError result and its detail', async () => {
    const dictionary = {
      testConnection: async () => {
        throw createError({
          stage: 'dictionary',
          code: 'dictionary-auth',
          messageKey: 'note-dictionary-auth',
          detail: 'HTTP 401',
        })
      },
    } as unknown as DictionaryService
    const test = createDictionaryTestConnection({ dictionary })

    const result = await test({})

    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.messageKey).toBe('note-dictionary-auth')
      expect(result.error.detail).toBe('HTTP 401')
    }
  })
})
