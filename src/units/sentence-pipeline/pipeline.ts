import { ERROR_CODES, LIMITS } from '../../foundation/constants'
import { createError, isCancelled, isPluginError } from '../../foundation/errors'
import type {
  AiClient,
  LanguageDetector,
  PromptEngine,
  SentencePipeline,
} from '../../foundation/interfaces'
import type { Logger } from '../../foundation/ports'
import type { CardEvent, ErrorShape } from '../../foundation/types'
import { utf8Bytes } from '../../foundation/util'

export interface SentencePipelineDeps {
  ai: AiClient
  prompt: PromptEngine
  language: LanguageDetector
  logger?: Logger
}

/** 常见网络失败的特征，用于把非结构化异常归入 ai-network。 */
const NETWORK_ERROR_PATTERN =
  /network|fetch|timeout|timed out|econn|enotfound|eai_again|socket|connection|offline/i

function errorSignature(error: unknown): string {
  if (error instanceof Error) return `${error.name} ${error.message}`
  if (error && typeof error === 'object') {
    const record = error as Record<string, unknown>
    const name = typeof record.name === 'string' ? record.name : ''
    const message = typeof record.message === 'string' ? record.message : ''
    return `${name} ${message}`
  }
  return typeof error === 'string' ? error : ''
}

/**
 * 句子分支统一使用 sentence 重试范围：重试会从头发起整条管线。
 * 上游 AppError 的 code/messageKey/stage/detail 原样保留。
 */
function toSentenceError(error: unknown): ErrorShape {
  if (isPluginError(error)) {
    const app = error.app
    return {
      stage: app.stage,
      code: app.code,
      retryable: true,
      retryScope: 'sentence',
      messageKey: app.messageKey,
      ...(app.detail !== undefined ? { detail: app.detail } : {}),
    }
  }
  const network = NETWORK_ERROR_PATTERN.test(errorSignature(error))
  return createError({
    stage: 'ai',
    code: network ? ERROR_CODES.aiNetwork : ERROR_CODES.unknown,
    messageKey: network ? 'error-ai-network' : 'error-unknown',
    retryable: true,
    retryScope: 'sentence',
  }).app
}

export function createSentencePipeline(deps: SentencePipelineDeps): SentencePipeline {
  return {
    async run(input, { emit }, signal) {
      // 已取消时不做任何读取、请求或事件更新。
      if (signal.aborted) return

      const text = input.selection.trimmed
      if (!text) return

      /** 所有事件都经过取消检查，取消后不再更新卡片。 */
      const send = (event: CardEvent): void => {
        if (!signal.aborted) emit(event)
      }

      const targetLanguage = input.settings.targetLanguage

      // 安全上限按 UTF-8 字节判断；超限不请求、不截断，只显示错误。
      if (utf8Bytes(text) > LIMITS.maxSelectionBytes) {
        deps.logger?.warn('sentence.text-too-large', { targetLanguage })
        send({
          type: 'sentence-error',
          text: '',
          error: createError({
            stage: 'ai',
            code: ERROR_CODES.textTooLarge,
            messageKey: 'error-text-too-large',
            retryable: false,
            retryScope: 'none',
          }).app,
          partial: false,
        })
        return
      }

      // 同语种判断先于请求；ambiguous（zh）与 unknown 由检测器返回 false 后继续。
      if (deps.language.isSameLanguage(text, 'sentence', targetLanguage)) {
        send({ type: 'same-language' })
        return
      }

      send({ type: 'sentence-connecting' })
      deps.logger?.debug('sentence.start', { targetLanguage })

      let streamed = ''
      try {
        const prompt = deps.prompt.buildPlainPrompt({
          template: input.settings.plainPrompt,
          selection: text,
          context: '',
          targetLanguage,
        })
        if (signal.aborted) return

        const result = await deps.ai.stream(
          { config: input.aiConfig, prompt, signal },
          {
            onFirstDelta: () => {},
            onDelta: delta => {
              streamed += delta
              send({ type: 'sentence-delta', text: delta })
            },
          },
        )
        if (signal.aborted) return

        // AI 客户端返回其聚合文本；客户端未回填时退回本地 delta 聚合。
        const aggregated = result.text.length > 0 ? result.text : streamed

        if (result.truncated) {
          deps.logger?.warn('sentence.truncated', { targetLanguage })
          send({
            type: 'sentence-error',
            text: aggregated,
            error: createError({
              stage: 'ai',
              code: ERROR_CODES.aiTruncated,
              messageKey: 'error-ai-truncated',
              retryable: true,
              retryScope: 'sentence',
            }).app,
            partial: aggregated.length > 0,
          })
          return
        }

        send({ type: 'sentence-complete', text: aggregated })
      }
      catch (error) {
        // 取消不产生错误卡片；取消后不再 emit。
        if (signal.aborted || isCancelled(error)) return
        const shape = toSentenceError(error)
        deps.logger?.warn('sentence.failed', {
          code: shape.code,
          partial: streamed.length > 0,
        })
        send({
          type: 'sentence-error',
          text: streamed,
          error: shape,
          partial: streamed.length > 0,
        })
      }
    },
  }
}
