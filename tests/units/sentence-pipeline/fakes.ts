import type {
  AiClient,
  LanguageDetection,
  LanguageDetector,
  PromptEngine,
} from '../../../src/foundation/interfaces'
import type { Logger } from '../../../src/foundation/ports'
import type {
  AiConfig,
  Branch,
  CardEvent,
  DetectedLanguage,
  SentenceInput,
  SettingsSnapshot,
  TargetLanguage,
  ValidationResult,
  DictionaryAiPayload,
} from '../../../src/foundation/types'

export const AI_CONFIG: AiConfig = {
  protocol: 'openai-chat',
  baseUrl: 'https://example.test/v1',
  model: 'test-model',
  apiKey: 'test-key',
}

export function makeSettings(targetLanguage: TargetLanguage = 'zh-Hans'): SettingsSnapshot {
  return {
    targetLanguage,
    ai: {
      protocol: AI_CONFIG.protocol,
      baseUrl: AI_CONFIG.baseUrl,
      model: AI_CONFIG.model,
    },
    dictionaryPrompt: 'WORD {{word}}',
    plainPrompt: 'Translate {{selection}} into {{target_language}}; context: {{context}}',
    version: 1,
  }
}

export function makeInput(
  trimmed: string,
  targetLanguage: TargetLanguage = 'zh-Hans',
): SentenceInput {
  return {
    selection: { text: trimmed, trimmed },
    settings: makeSettings(targetLanguage),
    aiConfig: AI_CONFIG,
  }
}

export interface SentencePromptCall {
  template: string
  selection: string
  context: string | null
  targetLanguage: TargetLanguage
}

/** 记录 buildPlainPrompt 入参；不参与语言检测或网络请求。 */
export class RecordingPromptEngine implements PromptEngine {
  readonly sentenceCalls: SentencePromptCall[] = []

  buildPlainPrompt(input: SentencePromptCall): string {
    this.sentenceCalls.push({ ...input })
    return `sentence-prompt:${input.targetLanguage}\n${input.selection}`
  }

  validateDictionaryPrompt(): ValidationResult<void> {
    return { ok: true, value: undefined }
  }

  validatePlainPrompt(): ValidationResult<void> {
    return { ok: true, value: undefined }
  }

  buildDictionaryPrompt(): string {
    return ''
  }

  renderTestPrompt(): string {
    return ''
  }

  parseDictionaryResponse(): ValidationResult<DictionaryAiPayload> {
    return {
      ok: false,
      errors: [{ field: 'unused', code: 'unused', messageKey: 'error-unknown' }],
    }
  }
}

const SIMPLIFIED_ONLY = new Set([
  ...'这国学会个们说时对发后里为与电话门马鸟龙',
])
const TRADITIONAL_ONLY = new Set([
  ...'這國學會個們說時對發後裡為與電話門馬鳥龍',
])

/**
 * 按脚本粗略分类，用于管线测试：
 * 简繁特征同时出现时返回 ambiguous 的 `zh`，无字母时返回 `unknown`。
 */
export function classifyByScript(text: string): DetectedLanguage {
  if (/[぀-ヿ]/.test(text)) return 'ja'
  if (/[가-힯]/.test(text)) return 'ko'
  if (/[一-鿿]/.test(text)) {
    let simplified = 0
    let traditional = 0
    for (const char of text) {
      if (SIMPLIFIED_ONLY.has(char)) simplified += 1
      else if (TRADITIONAL_ONLY.has(char)) traditional += 1
    }
    if (simplified > 0 && traditional === 0) return 'zh-Hans'
    if (traditional > 0 && simplified === 0) return 'zh-Hant'
    return 'zh'
  }
  if (/[A-Za-z]/.test(text)) return 'en'
  return 'unknown'
}

export interface LanguageCall {
  text: string
  branch: Branch
  target: TargetLanguage
}

/** 记录 isSameLanguage 调用，并按注入的分类函数模拟真实检测器契约。 */
export class StubLanguageDetector implements LanguageDetector {
  readonly calls: LanguageCall[] = []
  private readonly classify: (text: string) => DetectedLanguage

  constructor(classify: (text: string) => DetectedLanguage = classifyByScript) {
    this.classify = classify
  }

  detect(text: string): LanguageDetection {
    const code = this.classify(text)
    return { code, confidence: code === 'unknown' ? 0 : 0.9 }
  }

  isSameLanguage(text: string, branch: Branch, target: TargetLanguage): boolean {
    this.calls.push({ text, branch, target })
    return this.classify(text) === target
  }
}

export type FakeStreamBehavior = (handlers: {
  onFirstDelta?(): void
  onDelta(text: string): void
}) => Promise<{ text: string; truncated: boolean }>

/** 可编程 AI 客户端；记录每次流式请求的 config 与 prompt。 */
export class FakeAiClient implements AiClient {
  readonly calls: Array<{ config: AiConfig; prompt: string }> = []
  behavior: FakeStreamBehavior = async () => ({ text: '', truncated: false })

  async stream(
    input: { config: AiConfig; prompt: string },
    handlers: { onFirstDelta?(): void; onDelta(text: string): void },
  ): Promise<{ text: string; truncated: boolean }> {
    this.calls.push({ config: { ...input.config }, prompt: input.prompt })
    return this.behavior(handlers)
  }

  async complete(): Promise<{ text: string; truncated: boolean }> {
    throw new Error('complete is not used by the sentence pipeline')
  }

  async testConnection(): Promise<{ elapsedMs: number }> {
    throw new Error('testConnection is not used by the sentence pipeline')
  }
}

export interface LoggedEvent {
  level: 'debug' | 'info' | 'warn' | 'error'
  event: string
  fields?: Record<string, unknown>
}

export class RecordingLogger implements Logger {
  readonly events: LoggedEvent[] = []

  debug(event: string, fields?: Record<string, unknown>): void {
    this.events.push({ level: 'debug', event, ...(fields ? { fields } : {}) })
  }

  info(event: string, fields?: Record<string, unknown>): void {
    this.events.push({ level: 'info', event, ...(fields ? { fields } : {}) })
  }

  warn(event: string, fields?: Record<string, unknown>): void {
    this.events.push({ level: 'warn', event, ...(fields ? { fields } : {}) })
  }

  error(event: string, fields?: Record<string, unknown>): void {
    this.events.push({ level: 'error', event, ...(fields ? { fields } : {}) })
  }
}

export function collectEvents(): {
  events: CardEvent[]
  sink: { emit(event: CardEvent): void }
} {
  const events: CardEvent[] = []
  return {
    events,
    sink: {
      emit(event: CardEvent): void {
        events.push(event)
      },
    },
  }
}

export function typesOf(events: CardEvent[]): string[] {
  return events.map(event => event.type)
}
