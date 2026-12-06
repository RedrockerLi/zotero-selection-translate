import type { PromptEngine } from '../../foundation/interfaces'
import {
  buildDictionaryPromptText,
  buildPlainPromptText,
  renderTestPromptText,
} from './build'
import { parseDictionaryResponseText } from './parse'
import { validatePrompt } from './validation'

export function createPromptEngine(): PromptEngine {
  return {
    validateDictionaryPrompt: template => validatePrompt('dictionary', template),
    validatePlainPrompt: template => validatePrompt('plain', template),
    buildDictionaryPrompt: input => buildDictionaryPromptText(input),
    buildPlainPrompt: input => buildPlainPromptText(input),
    renderTestPrompt: (template, targetLanguage) =>
      renderTestPromptText(template, targetLanguage),
    parseDictionaryResponse: text => parseDictionaryResponseText(text),
  }
}
