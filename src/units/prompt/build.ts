import {
  DICTIONARY_PROMPT_SUFFIX,
  PLAIN_PROMPT_SUFFIX,
} from '../../foundation/defaults'
import type { TargetLanguage } from '../../foundation/types'
import { replaceTemplateVariables } from '../../foundation/util'
import { targetLanguageName } from './languages'

/** 上下文提取失败时发送给 AI 的句子占位文本。 */
export const NO_SENTENCE_TEXT = '(no surrounding sentence available)'

/** “测试连接”使用的最小词典引用。 */
const TEST_DICTIONARY_REFERENCE = '{"available":false}'

export interface BuildDictionaryPromptInput {
  template: string
  word: string
  sentence: string | null
  dictionary: unknown
  targetLanguage: TargetLanguage
}

export interface BuildPlainPromptInput {
  template: string
  selection: string
  context: string | null
  targetLanguage: TargetLanguage
}

/**
 * 构造有词典请求。变量为单次字面替换：替换值中的 $& 等序列不会被展开，
 * 结果末尾追加不可编辑的固定后缀。
 */
export function buildDictionaryPromptText(input: BuildDictionaryPromptInput): string {
  const replaced = replaceTemplateVariables(input.template, {
    word: input.word,
    sentence: input.sentence ?? NO_SENTENCE_TEXT,
    dictionary: JSON.stringify(input.dictionary, null, 2) ?? 'null',
    target_language: targetLanguageName(input.targetLanguage),
  })
  return `${replaced}\n\n${DICTIONARY_PROMPT_SUFFIX}`
}

/** 构造无词典请求；同样为单次字面替换并追加固定后缀。 */
export function buildPlainPromptText(input: BuildPlainPromptInput): string {
  const replaced = replaceTemplateVariables(input.template, {
    selection: input.selection,
    context: input.context ?? NO_SENTENCE_TEXT,
    target_language: targetLanguageName(input.targetLanguage),
  })
  return `${replaced}\n\n${PLAIN_PROMPT_SUFFIX}`
}

/** 测试连接用的最小请求文本；填充两套 Prompt 的变量，不追加后缀。 */
export function renderTestPromptText(
  template: string,
  targetLanguage: TargetLanguage,
): string {
  return replaceTemplateVariables(template, {
    selection: 'Hello',
    context: '',
    word: 'hello',
    sentence: NO_SENTENCE_TEXT,
    dictionary: TEST_DICTIONARY_REFERENCE,
    target_language: targetLanguageName(targetLanguage),
  })
}
