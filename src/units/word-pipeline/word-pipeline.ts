import { ERROR_CODES } from '../../foundation/constants'
import { createError, isCancelled, isPluginError } from '../../foundation/errors'
import type {
  AiClient,
  DictionaryService,
  LanguageDetector,
  MwTools,
  PromptEngine,
  WordPipeline,
} from '../../foundation/interfaces'
import type { L10nKey } from '../../foundation/l10n'
import type { Logger } from '../../foundation/ports'
import type {
  CardEvent,
  DictionaryAiPayload,
  DictionaryResult,
  DictionaryStatus,
  ErrorShape,
  RetryScope,
  WordInput,
  WordResult,
} from '../../foundation/types'
import { isRecord } from '../../foundation/util'

export interface WordPipelineDeps {
  dictionary: DictionaryService
  ai: AiClient
  prompt: PromptEngine
  mw: MwTools
  language: LanguageDetector
  logger?: Logger
}

/** 词典状态到卡片注记键的映射；hit 不显示注记。 */
const DICTIONARY_NOTES: Partial<Record<DictionaryStatus, L10nKey>> = {
  'stale-cache': 'note-dictionary-stale',
  'not-configured': 'note-dictionary-no-key',
  'no-entry': 'note-dictionary-no-entry',
  auth: 'note-dictionary-auth',
  'rate-limit': 'note-dictionary-rate',
  timeout: 'note-dictionary-timeout',
  network: 'note-dictionary-unavailable',
  'invalid-response': 'note-dictionary-invalid',
  'cache-error': 'note-dictionary-unavailable',
}

/** AI 错误的代码、文案键与默认可重试性。 */
const AI_ERROR_MAP: Record<string, { messageKey: L10nKey; retryable: boolean }> = {
  [ERROR_CODES.aiAuth]: { messageKey: 'error-ai-auth', retryable: false },
  [ERROR_CODES.aiRateLimit]: { messageKey: 'error-ai-rate-limit', retryable: true },
  [ERROR_CODES.aiServer]: { messageKey: 'error-ai-server', retryable: true },
  [ERROR_CODES.aiNetwork]: { messageKey: 'error-ai-network', retryable: true },
  [ERROR_CODES.aiInvalidJson]: { messageKey: 'error-ai-invalid-json', retryable: true },
  [ERROR_CODES.aiTruncated]: { messageKey: 'error-ai-truncated', retryable: true },
  [ERROR_CODES.aiRefused]: { messageKey: 'error-ai-refused', retryable: false },
  [ERROR_CODES.aiStreamUnavailable]: {
    messageKey: 'error-ai-stream-unavailable',
    retryable: false,
  },
  [ERROR_CODES.aiResponseTooLarge]: {
    messageKey: 'error-ai-response-too-large',
    retryable: false,
  },
}

function noteFor(status: DictionaryStatus): L10nKey | undefined {
  return DICTIONARY_NOTES[status]
}

/** AI 失败后的重试范围：词典可重试失败时先重查词典。 */
function aiRetryScope(dictionaryResult: DictionaryResult): RetryScope {
  return dictionaryResult.retryable ? 'dictionary+ai' : 'ai'
}

function invalidJsonError(retryScope: RetryScope): ErrorShape {
  return createError({
    stage: 'ai',
    code: ERROR_CODES.aiInvalidJson,
    messageKey: 'error-ai-invalid-json',
    retryable: true,
    retryScope,
  }).app
}

/** 接口层把 reference 暴露为 unknown；只有 available 的引用才走词典 Prompt。 */
function hasAvailableReference(value: unknown): boolean {
  return isRecord(value) && value.available === true
}

/** 从异常对象的 code 推断词典不可用状态；无法判断时按网络失败处理。 */
function dictionaryStatusFromCode(
  code: string | undefined,
): { status: DictionaryStatus; retryable: boolean } {
  if (!code) return { status: 'network', retryable: true }
  if (/auth/i.test(code)) return { status: 'auth', retryable: false }
  if (/rate/i.test(code)) return { status: 'rate-limit', retryable: true }
  if (/timeout/i.test(code)) return { status: 'timeout', retryable: true }
  if (/invalid|parse/i.test(code)) return { status: 'invalid-response', retryable: false }
  if (/cache/i.test(code)) return { status: 'cache-error', retryable: true }
  if (/no-entry|not-found/i.test(code)) return { status: 'no-entry', retryable: false }
  return { status: 'network', retryable: true }
}

function errorCodeOf(error: unknown): string | undefined {
  if (isPluginError(error)) return error.app.code
  if (error && typeof error === 'object') {
    const code = (error as { code?: unknown }).code
    if (typeof code === 'string') return code
  }
  return undefined
}

/** 词典服务抛出的非取消异常统一视为词典不可用，AI 继续执行。 */
function dictionaryFailure(error: unknown): DictionaryResult {
  const mapped = dictionaryStatusFromCode(errorCodeOf(error))
  return {
    status: mapped.status,
    available: false,
    lookup: null,
    retryable: isPluginError(error) ? error.app.retryable : mapped.retryable,
    source: 'none',
    messageKey: noteFor(mapped.status) ?? 'note-dictionary-unavailable',
  }
}

/** AI 失败统一转换为 ErrorShape；PluginError 保留原字段，仅改写重试范围。 */
function aiFailure(error: unknown, retryScope: RetryScope): ErrorShape {
  if (isPluginError(error)) return { ...error.app, retryScope }
  const code = errorCodeOf(error)
  const mapped = code ? AI_ERROR_MAP[code] : undefined
  return createError({
    stage: 'ai',
    code: mapped && code ? code : ERROR_CODES.aiNetwork,
    messageKey: mapped?.messageKey ?? 'error-ai-network',
    retryable: mapped?.retryable ?? true,
    retryScope,
  }).app
}

/**
 * 构造词典阶段的临时 WordResult：有候选时展示第一个候选的 lemma、词性、
 * 音标、音频与首个义项英文释义；无候选时只保留显示用原词。
 */
function buildDictionaryStageResult(
  dictionaryResult: DictionaryResult,
  word: string,
  displayWord: string,
): WordResult {
  const candidates = dictionaryResult.available
    ? dictionaryResult.lookup?.candidates ?? []
    : []
  const candidate = candidates[0]
  const definition = candidate?.senses[0]?.definition
  const note = noteFor(dictionaryResult.status)
  return {
    word,
    displayWord,
    lemma: candidate?.lemma || displayWord,
    ...(candidate?.partOfSpeech ? { partOfSpeech: candidate.partOfSpeech } : {}),
    ...(candidate?.ipa ? { ipa: candidate.ipa } : {}),
    ...(candidate?.audio ? { audioUrl: candidate.audio } : {}),
    meaningInContext: '',
    ...(definition ? { englishDefinition: definition } : {}),
    dictionaryStatus: dictionaryResult.status,
    ...(note ? { dictionaryNote: note } : {}),
    usedDictionary: !!candidate,
    diagnostics: [],
  }
}

/**
 * 创建单词翻译管线。管线只负责流程编排与词典阶段结果，最终组装完全交给
 * 注入的 MwTools；取消后不再派发任何卡片事件。
 */
export function createWordPipeline(deps: WordPipelineDeps): WordPipeline {
  return {
    async run(
      input: WordInput,
      events: { emit(event: CardEvent): void },
      signal: AbortSignal,
    ): Promise<void> {
      if (signal.aborted) return

      const targetLanguage = input.settings.targetLanguage
      // 单词分支的源语言固定视为英文；同语种优先于词典与 AI。
      if (deps.language.isSameLanguage(input.selection.trimmed, 'word', targetLanguage)) {
        if (signal.aborted) return
        events.emit({ type: 'same-language' })
        return
      }

      const displayWord = input.classification.displayWord ?? input.selection.trimmed
      const word = input.classification.word ?? displayWord
      let dictionaryResult = input.dictionaryResult

      if (!dictionaryResult) {
        if (signal.aborted) return
        events.emit({ type: 'word-dict-loading', word, displayWord })

        try {
          dictionaryResult = await deps.dictionary.lookup(
            input.classification.word ?? displayWord,
            signal,
          )
        }
        catch (error) {
          if (signal.aborted || isCancelled(error)) return
          dictionaryResult = dictionaryFailure(error)
          deps.logger?.warn('word-dictionary-unavailable', {
            status: dictionaryResult.status,
          })
        }
        if (signal.aborted) return
      }

      // 保守判空：取消路径之外词典服务必须返回结果。
      if (!dictionaryResult) return

      const stageResult = buildDictionaryStageResult(
        dictionaryResult,
        word,
        displayWord,
      )
      if (signal.aborted) return
      events.emit({
        type: 'word-dict-ready',
        result: stageResult,
        dictionaryResult,
        retryable: dictionaryResult.retryable,
        retryScope: dictionaryResult.retryable ? 'dictionary+ai' : 'none',
      })
      if (signal.aborted) return
      events.emit({ type: 'word-ai-pending', result: stageResult })
      if (signal.aborted) return

      const reference = deps.mw.buildReference(dictionaryResult, word)
      const useDictionary = hasAvailableReference(reference)
      const prompt = useDictionary
        ? deps.prompt.buildDictionaryPrompt({
            template: input.settings.dictionaryPrompt,
            word,
            sentence: input.context.sentence,
            dictionary: reference,
            targetLanguage,
          })
        : deps.prompt.buildPlainPrompt({
            template: input.settings.plainPrompt,
            selection: displayWord,
            context: input.context.sentence,
            targetLanguage,
          })

      let responseText: string
      let truncated = false
      try {
        const response = await deps.ai.complete({
          config: input.aiConfig,
          prompt,
          purpose: 'word',
          signal,
        })
        responseText = response.text
        truncated = response.truncated
      }
      catch (error) {
        if (signal.aborted || isCancelled(error)) return
        const retryScope = aiRetryScope(dictionaryResult)
        deps.logger?.debug('word-ai-failed', { retryScope })
        events.emit({
          type: 'word-error',
          result: stageResult,
          dictionaryResult,
          error: aiFailure(error, retryScope),
        })
        return
      }

      if (signal.aborted) return
      // 截断的响应不能当作完整结果展示，保留词典字段并给出重试。
      if (truncated) {
        events.emit({
          type: 'word-error',
          result: stageResult,
          dictionaryResult,
          error: createError({
            stage: 'ai',
            code: ERROR_CODES.aiTruncated,
            messageKey: 'error-ai-truncated',
            retryable: true,
            retryScope: aiRetryScope(dictionaryResult),
          }).app,
        })
        return
      }

      let result: WordResult
      if (useDictionary) {
        let payload: DictionaryAiPayload | undefined
        try {
          const parsed = deps.prompt.parseDictionaryResponse(responseText)
          if (parsed.ok) payload = parsed.value
        }
        catch (error) {
          if (signal.aborted || isCancelled(error)) return
        }

        if (!payload) {
          if (signal.aborted) return
          events.emit({
            type: 'word-error',
            result: stageResult,
            dictionaryResult,
            error: invalidJsonError(aiRetryScope(dictionaryResult)),
          })
          return
        }

        if (signal.aborted) return
        result = deps.mw.assemble(payload, dictionaryResult, displayWord)
      }
      else {
        if (!responseText.trim()) {
          if (signal.aborted) return
          events.emit({
            type: 'word-error',
            result: stageResult,
            dictionaryResult,
            error: invalidJsonError(aiRetryScope(dictionaryResult)),
          })
          return
        }
        result = deps.mw.assemblePlain(responseText, dictionaryResult, displayWord)
      }

      if (signal.aborted) return
      events.emit({ type: 'word-complete', result })
    },
  }
}
