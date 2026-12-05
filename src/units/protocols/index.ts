import { ERROR_CODES } from '../../foundation/constants'
import { createError } from '../../foundation/errors'
import type { AiProtocolAdapter, AiProtocolRegistry } from '../../foundation/interfaces'
import type { AiProtocol } from '../../foundation/types'
import { AnthropicMessagesAdapter } from './anthropic-messages'
import { GeminiAdapter } from './gemini'
import { OpenAiChatAdapter } from './openai-chat'
import { OpenAiResponsesAdapter } from './openai-responses'

export { OpenAiChatAdapter } from './openai-chat'
export { OpenAiResponsesAdapter } from './openai-responses'
export { AnthropicMessagesAdapter } from './anthropic-messages'
export { GeminiAdapter } from './gemini'
export {
  classifyProviderError,
  createAiError,
  mapHttpStatus,
  providerError,
} from './errors'
export type { AiErrorKind, AiErrorStage, ProviderErrorInfo } from './errors'

export const openaiChatAdapter = new OpenAiChatAdapter()
export const openaiResponsesAdapter = new OpenAiResponsesAdapter()
export const anthropicMessagesAdapter = new AnthropicMessagesAdapter()
export const geminiAdapter = new GeminiAdapter()

const ADAPTERS: ReadonlyArray<readonly [AiProtocol, AiProtocolAdapter]> = [
  ['openai-chat', openaiChatAdapter],
  ['openai-responses', openaiResponsesAdapter],
  ['anthropic-messages', anthropicMessagesAdapter],
  ['gemini', geminiAdapter],
]

const ADAPTER_MAP = new Map<AiProtocol, AiProtocolAdapter>(ADAPTERS)

/** Look up adapters by protocol; unknown values fail instead of guessing. */
export function createProtocolRegistry(): AiProtocolRegistry {
  return {
    get(protocol: AiProtocol): AiProtocolAdapter {
      const adapter = ADAPTER_MAP.get(protocol)
      if (!adapter) {
        throw createError({
          stage: 'settings',
          code: ERROR_CODES.settingsInvalid,
          messageKey: 'error-settings-invalid',
          retryable: false,
          retryScope: 'none',
        })
      }
      return adapter
    },
  }
}
