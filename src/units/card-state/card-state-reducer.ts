import { ERROR_CODES } from '../../foundation/constants'
import type { CardStateReducer } from '../../foundation/interfaces'
import type { L10nKey } from '../../foundation/l10n'
import type {
  Branch,
  CardEvent,
  CardNote,
  CardState,
  DictionaryResult,
  WordResult,
} from '../../foundation/types'

/** 单词卡片与句子卡片共用的标题本地化键（SPEC 6.3/6.4 标题行）。 */
const TITLE_KEY: L10nKey = 'card-title-translate'

/** 去掉首尾空白；空白串视为缺失，供可选字段使用。 */
function text(value: string | undefined): string | undefined {
  const trimmed = value?.trim()
  return trimmed ? trimmed : undefined
}

/** 追加状态注记，按 L10n key 去重（SPEC 6.3 状态注记、FR-WORD-13）。 */
function withNote(notes: readonly CardNote[], key: L10nKey | undefined): CardNote[] {
  if (!key || notes.some(note => note.key === key)) return [...notes]
  return [...notes, { key }]
}

/** WordResult 到 CardState 的字段映射，保持 WordResult 本身不变。 */
interface WordFields {
  titleText?: string
  originalWord?: string
  showOriginal: boolean
  partOfSpeech?: string
  ipa?: string
  audioUrl?: string
  meaningInContext?: string
  englishDefinition?: string
  usedDictionary: boolean
}

/**
 * SPEC 6.3 / 7.1 / 5.6：
 * - 标题使用 lemma，lemma 与选区原词不同时提供“原词”（FR-WORD-04）；
 * - 词性、IPA、音频、英文释义直接取组装结果（FR-WORD-05/06）；
 * - 英文释义为空时保持 undefined，由视图隐藏英文行（FR-WORD-07）。
 */
function mapWordResult(previous: CardState, result: WordResult): WordFields {
  const displayWord = text(result.displayWord) ?? previous.originalWord ?? previous.titleText
  const lemma = text(result.lemma) ?? text(result.word) ?? previous.titleText
  const showOriginal = lemma !== undefined && displayWord !== undefined && lemma !== displayWord
  return {
    titleText: lemma,
    originalWord: showOriginal ? displayWord : undefined,
    showOriginal,
    partOfSpeech: text(result.partOfSpeech),
    ipa: text(result.ipa),
    audioUrl: text(result.audioUrl),
    meaningInContext: text(result.meaningInContext),
    englishDefinition: text(result.englishDefinition),
    usedDictionary: result.usedDictionary,
  }
}

/** 词典正结果（含过期缓存）对应的完成态。 */
function dictionaryComplete(status: WordResult['dictionaryStatus']): boolean {
  return status === 'hit' || status === 'stale-cache'
}

/**
 * 判断失败时是否已有可用词典字段，用于区分 word-ai-error 与 word-dict-degraded
 * （SPEC 6.6 状态表、TECHNICAL 5.1：AI 失败不丢弃已渲染的词典字段）。
 */
function hasDictionaryFields(
  previous: CardState,
  result: WordResult | undefined,
  dictionaryResult: DictionaryResult | undefined,
): boolean {
  if (dictionaryResult && dictionaryComplete(dictionaryResult.status)) return true
  if (result) {
    return (
      result.usedDictionary ||
      dictionaryComplete(result.dictionaryStatus) ||
      text(result.ipa) !== undefined ||
      text(result.audioUrl) !== undefined
    )
  }
  return (
    previous.usedDictionary ||
    previous.ipa !== undefined ||
    previous.audioUrl !== undefined
  )
}

/** 重试能力：仅可重试且存在重试范围时展示“重试”（SPEC 9.1、TECHNICAL 12）。 */
function canRetryError(error: CardState['error']): boolean {
  if (!error || error.cancelled) return false
  return error.retryable && error.retryScope !== 'none'
}

/** 取消错误不展示、不记录为用户错误（FR-ERR-04/06、TECHNICAL 12）。 */
function isCancelledError(error: CardState['error']): boolean {
  return error?.cancelled === true || error?.code === ERROR_CODES.cancelled
}

/** 单词卡片进入“未配置 AI”前清空词典/译文内容（FR-ERR-01）。 */
function clearWordContent(state: CardState): CardState {
  return {
    ...state,
    titleText: undefined,
    originalWord: undefined,
    showOriginal: false,
    partOfSpeech: undefined,
    ipa: undefined,
    audioUrl: undefined,
    meaningInContext: undefined,
    englishDefinition: undefined,
    translation: '',
    notes: [],
    error: undefined,
    canRetry: false,
    canOpenSettings: false,
    busy: false,
    streaming: false,
    usedDictionary: false,
  }
}

export function createCardStateReducer(): CardStateReducer {
  function initial(branch: Branch): CardState {
    return {
      branch,
      // CardState.phase 没有 idle 值；首事件到达前取该分支的首个阶段，busy=false 表示尚未发请求。
      phase: branch === 'word' ? 'word-dict-loading' : 'sentence-connecting',
      titleKey: TITLE_KEY,
      titleText: undefined,
      originalWord: undefined,
      showOriginal: false,
      partOfSpeech: undefined,
      ipa: undefined,
      audioUrl: undefined,
      meaningInContext: undefined,
      englishDefinition: undefined,
      translation: '',
      notes: [],
      statusKey: undefined,
      error: undefined,
      canRetry: false,
      canOpenSettings: false,
      busy: false,
      streaming: false,
      usedDictionary: false,
    }
  }

  function reduce(state: CardState, event: CardEvent): CardState {
    switch (event.type) {
      // SPEC 6.6 same-language：无需翻译提示，仅可关闭。
      case 'same-language':
        return {
          ...clearWordContent(state),
          phase: 'same-language',
          statusKey: 'same-language-message',
        }

      // SPEC 6.6 / 9.1：未配置 AI 时只显示配置提示与“打开设置”，不显示词典内容。
      case 'word-gate-no-ai':
        return {
          ...clearWordContent(state),
          phase: 'word-gate-no-ai',
          statusKey: 'card-status-config-required',
          canOpenSettings: true,
        }

      // SPEC 6.6 word-dict-loading：显示词条与加载态。
      case 'word-dict-loading': {
        const word = text(event.word) ?? state.titleText
        const displayWord = text(event.displayWord) ?? word
        const showOriginal = word !== undefined && displayWord !== undefined && word !== displayWord
        return {
          ...state,
          phase: 'word-dict-loading',
          titleKey: TITLE_KEY,
          titleText: word,
          originalWord: showOriginal ? displayWord : undefined,
          showOriginal,
          partOfSpeech: undefined,
          ipa: undefined,
          audioUrl: undefined,
          meaningInContext: undefined,
          englishDefinition: undefined,
          translation: '',
          notes: [],
          statusKey: 'card-status-loading',
          error: undefined,
          canRetry: false,
          canOpenSettings: false,
          busy: true,
          streaming: false,
          usedDictionary: false,
        }
      }

      // SPEC 6.6 word-ai-pending：词典已返回，AI 在途；保留词典字段与注记。
      case 'word-dict-ready': {
        const fields = mapWordResult(state, event.result)
        return {
          ...state,
          ...fields,
          phase: 'word-ai-pending',
          notes: withNote(state.notes, event.result.dictionaryNote),
          statusKey: 'card-status-translating',
          error: undefined,
          canRetry: false,
          canOpenSettings: false,
          busy: true,
          streaming: false,
        }
      }

      case 'word-ai-pending': {
        const fields = mapWordResult(state, event.result)
        return {
          ...state,
          ...fields,
          phase: 'word-ai-pending',
          notes: withNote(state.notes, event.result.dictionaryNote),
          statusKey: 'card-status-translating',
          error: undefined,
          canRetry: false,
          canOpenSettings: false,
          busy: true,
          streaming: false,
        }
      }

      // SPEC 6.6：词典命中/过期缓存 → word-complete；否则 AI 字段 + 状态注记。
      case 'word-complete': {
        const fields = mapWordResult(state, event.result)
        return {
          ...state,
          ...fields,
          phase: dictionaryComplete(event.result.dictionaryStatus)
            ? 'word-complete'
            : 'word-dict-degraded',
          // 完成态只保留最终结果的注记；词典阶段的暂定注记可能已不适用。
          notes: withNote([], event.result.dictionaryNote),
          statusKey: undefined,
          error: undefined,
          canRetry: false,
          canOpenSettings: false,
          busy: false,
          streaming: false,
        }
      }

      // SPEC 6.6 / 7.1 / 9.1：AI 失败保留词典字段；可重试时显示重试。
      case 'word-error': {
        if (isCancelledError(event.error)) {
          return { ...state, busy: false, streaming: false }
        }
        const fields = event.result ? mapWordResult(state, event.result) : undefined
        const phase = hasDictionaryFields(state, event.result, event.dictionaryResult)
          ? 'word-ai-error'
          : 'word-dict-degraded'
        return {
          ...state,
          ...fields,
          phase,
          notes: withNote(state.notes, event.result?.dictionaryNote),
          statusKey: undefined,
          error: event.error,
          canRetry: canRetryError(event.error),
          canOpenSettings: false,
          busy: false,
          streaming: false,
        }
      }

      // SPEC 6.6 sentence-connecting：请求已发、首 token 未到。
      case 'sentence-connecting':
        return {
          ...state,
          phase: 'sentence-connecting',
          titleKey: TITLE_KEY,
          titleText: undefined,
          translation: '',
          notes: [],
          statusKey: 'card-status-connecting',
          error: undefined,
          canRetry: false,
          canOpenSettings: false,
          busy: true,
          streaming: false,
        }

      // FR-SENT-04/05：流式阶段原样追加 delta，不做 trim。
      case 'sentence-delta':
        return {
          ...state,
          phase: 'sentence-streaming',
          translation: state.translation + event.text,
          notes: [...state.notes],
          statusKey: 'card-status-translating',
          error: undefined,
          canRetry: false,
          canOpenSettings: false,
          busy: true,
          streaming: true,
        }

      // FR-SENT-05：完成后去除首尾空白。
      case 'sentence-complete':
        return {
          ...state,
          phase: 'sentence-complete',
          translation: event.text.trim(),
          notes: [...state.notes],
          statusKey: undefined,
          error: undefined,
          canRetry: false,
          canOpenSettings: false,
          busy: false,
          streaming: false,
        }

      // SPEC 6.6 / 7.2 / 9.1：部分输出后失败保留已显示文本并标注“翻译中断”。
      case 'sentence-error': {
        if (isCancelledError(event.error)) {
          return { ...state, busy: false, streaming: false }
        }
        const truncated = event.error.code === ERROR_CODES.aiTruncated
        return {
          ...state,
          phase: event.partial ? 'sentence-error-partial' : 'sentence-error-empty',
          translation: event.text,
          notes: [...state.notes],
          statusKey: truncated
            ? 'note-truncated'
            : event.partial
              ? 'note-interrupted'
              : undefined,
          error: event.error,
          canRetry: canRetryError(event.error),
          canOpenSettings: false,
          busy: false,
          streaming: false,
        }
      }

      // FR-ERR-04/06：取消不产生错误，不清空已显示文本（controller 通常直接关闭卡片）。
      case 'cancelled':
        return {
          ...state,
          notes: [...state.notes],
          busy: false,
          streaming: false,
        }

      default: {
        const unreachable: never = event
        void unreachable
        return state
      }
    }
  }

  return { initial, reduce }
}
