import { PLAIN_PROMPT_SUFFIX } from '../foundation/defaults'
import { createError, isPluginError } from '../foundation/errors'
import { describeError } from '../foundation/util'
import type {
  AiClient,
  CredentialsService,
  DictionaryService,
  DictionaryTestConnectionInput,
  PromptEngine,
  TestConnectionInput,
  TestConnectionResult,
} from '../foundation/interfaces'
import type { Logger } from '../foundation/ports'

/**
 * Minimal sentence translation used by the settings pane. It never stores the
 * output and only reports success plus elapsed time until the first delta.
 */
export function createTestConnection(deps: {
  ai: AiClient
  prompt: PromptEngine
  credentials: CredentialsService
  logger?: Logger
}): (input: TestConnectionInput) => Promise<TestConnectionResult> {
  return async (input: TestConnectionInput): Promise<TestConnectionResult> => {
    const { settings } = input
    try {
      const key = (input.apiKey ?? (await deps.credentials.get('ai')) ?? '').trim()
      if (!settings.ai.baseUrl.trim() || !settings.ai.model.trim() || !key) {
        return {
          ok: false,
          error: createError({
            stage: 'settings',
            code: 'settings-incomplete',
            messageKey: 'prefs-error-incomplete-ai',
          }).app,
        }
      }
      const rendered = deps.prompt.renderTestPrompt(
        settings.plainPrompt,
        settings.targetLanguage,
      )
      const prompt = rendered.trimEnd().endsWith(PLAIN_PROMPT_SUFFIX)
        ? rendered
        : `${rendered.trimEnd()}\n\n${PLAIN_PROMPT_SUFFIX}`
      const result = await deps.ai.testConnection({
        config: {
          protocol: settings.ai.protocol,
          baseUrl: settings.ai.baseUrl,
          model: settings.ai.model,
          apiKey: key,
        },
        prompt,
      })
      deps.logger?.debug('test-connection-result', { ok: true })
      return { ok: true, elapsedMs: result.elapsedMs }
    }
    catch (error) {
      deps.logger?.debug('test-connection-failed', {})
      if (isPluginError(error)) return { ok: false, error: error.app }
      return {
        ok: false,
        error: createError({
          stage: 'ai',
          code: 'unknown',
          messageKey: 'error-unknown',
          detail: describeError(error),
        }).app,
      }
    }
  }
}

/**
 * Probes the Merriam-Webster endpoint with the current or saved MW key. The
 * dictionary service owns key resolution and the network request; this layer
 * only converts its PluginError into the shared settings result shape.
 */
export function createDictionaryTestConnection(deps: {
  dictionary: DictionaryService
  logger?: Logger
}): (input: DictionaryTestConnectionInput) => Promise<TestConnectionResult> {
  return async (input: DictionaryTestConnectionInput): Promise<TestConnectionResult> => {
    try {
      const result = await deps.dictionary.testConnection(input)
      deps.logger?.debug('dictionary-test-connection-result', { ok: true })
      return { ok: true, elapsedMs: result.elapsedMs }
    }
    catch (error) {
      deps.logger?.debug('dictionary-test-connection-failed', {})
      if (isPluginError(error)) return { ok: false, error: error.app }
      return {
        ok: false,
        error: createError({
          stage: 'dictionary',
          code: 'unknown',
          messageKey: 'error-unknown',
          detail: describeError(error),
        }).app,
      }
    }
  }
}
