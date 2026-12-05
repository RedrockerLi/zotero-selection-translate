import type { PromptEngine } from '../../foundation/interfaces'
import {
  buildSentencePromptText,
  buildWordPromptText,
  renderTestPromptText,
} from './build'
import { parseWordResponseText } from './parse'
import { validatePrompt } from './validation'

export function createPromptEngine(): PromptEngine {
  return {
    validateWordPrompt: template => validatePrompt('word', template),
    validateSentencePrompt: template => validatePrompt('sentence', template),
    buildWordPrompt: input => buildWordPromptText(input),
    buildSentencePrompt: input => buildSentencePromptText(input),
    renderTestPrompt: (template, targetLanguage) =>
      renderTestPromptText(template, targetLanguage),
    parseWordResponse: text => parseWordResponseText(text),
  }
}
