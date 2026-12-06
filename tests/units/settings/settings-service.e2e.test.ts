import { describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_AI_PROTOCOL,
  DEFAULT_TARGET_LANGUAGE,
  PREF_KEYS,
} from '../../../src/foundation/constants'
import {
  DEFAULT_PLAIN_PROMPT,
  DEFAULT_DICTIONARY_PROMPT,
} from '../../../src/foundation/defaults'
import { createSettingsService } from '../../../src/units/settings'
import { FakePrefs } from '../../helpers/fake-prefs'
import {
  FakePromptEngine,
  RecordingLogger,
  createVariableValidator,
} from './test-helpers'

/**
 * 单元级端到端流程：真实设置服务 + 假 pref 存储 + 假 PromptEngine。
 * 合法值必须写入 prefs 并反映到 snapshot；非法值不得改动两者。
 */
describe('settings service flow', () => {
  function createFlow() {
    const prefs = new FakePrefs()
    const engine = new FakePromptEngine()
    engine.wordValidator = createVariableValidator({
      required: ['word', 'sentence', 'dictionary', 'target_language'],
      allowed: ['word', 'sentence', 'dictionary', 'target_language'],
      field: 'dictionaryPrompt',
    })
    engine.sentenceValidator = createVariableValidator({
      required: ['text', 'target_language'],
      allowed: ['text', 'target_language'],
      field: 'plainPrompt',
    })
    const logger = new RecordingLogger()
    const service = createSettingsService({ prefs, promptEngine: engine, logger })
    const notifications = vi.fn()
    service.subscribe(notifications)
    return { prefs, engine, logger, service, notifications }
  }

  it('applies only valid saves and keeps the snapshot current', () => {
    const { prefs, engine, service, notifications } = createFlow()

    // 初始状态完全来自默认值。
    expect(service.snapshot()).toMatchObject({
      targetLanguage: DEFAULT_TARGET_LANGUAGE,
      ai: { protocol: DEFAULT_AI_PROTOCOL, baseUrl: '', model: '' },
      dictionaryPrompt: DEFAULT_DICTIONARY_PROMPT,
      plainPrompt: DEFAULT_PLAIN_PROMPT,
      version: 0,
    })

    // 合法：目标语言。
    expect(service.saveTargetLanguage('ja').ok).toBe(true)
    expect(service.snapshot().targetLanguage).toBe('ja')
    expect(prefs.get(PREF_KEYS.targetLanguage)).toBe('ja')

    // 非法目标语言：不改动任何内容。
    let before = prefs.snapshot()
    expect(service.saveTargetLanguage('xx' as never).ok).toBe(false)
    expect(prefs.snapshot()).toEqual(before)
    expect(service.snapshot().targetLanguage).toBe('ja')

    // 合法：AI 连接，保存时规范化 Base URL。
    expect(service.saveAiConnection({
      protocol: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/',
      model: '  gemini-2.0-flash  ',
    }).ok).toBe(true)
    expect(prefs.get(PREF_KEYS.protocol)).toBe('gemini')
    expect(prefs.get(PREF_KEYS.baseUrl))
      .toBe('https://generativelanguage.googleapis.com/v1beta')
    expect(prefs.get(PREF_KEYS.model)).toBe('gemini-2.0-flash')
    expect(service.snapshot().ai).toEqual({
      protocol: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      model: 'gemini-2.0-flash',
    })

    // 非法 AI 连接：不改动任何内容。
    before = prefs.snapshot()
    expect(service.saveAiConnection({
      protocol: 'openai-chat',
      baseUrl: 'https://api.example.com/v1?token=secret',
      model: 'gpt-4o',
    }).ok).toBe(false)
    expect(prefs.snapshot()).toEqual(before)
    expect(service.snapshot().ai.baseUrl)
      .toBe('https://generativelanguage.googleapis.com/v1beta')

    // 非法 prompt：缺失变量、未知变量、花括号不平衡。
    const wordBase = '{{word}} {{sentence}} {{dictionary}} {{target_language}}'
    const invalidPrompts = [
      'Explain {{word}} in {{sentence}} with {{target_language}}',
      `${wordBase} {{unknown_variable}}`,
      `${wordBase} {{oops`,
    ]
    for (const prompt of invalidPrompts) {
      before = prefs.snapshot()
      expect(service.saveDictionaryPrompt(prompt).ok).toBe(false)
      expect(prefs.snapshot()).toEqual(before)
      expect(service.snapshot().dictionaryPrompt).toBe(DEFAULT_DICTIONARY_PROMPT)
    }

    // 合法：自定义单词 prompt。
    const customWordPrompt = `Custom {{word}} / {{sentence}} / {{dictionary}} / {{target_language}}`
    expect(service.saveDictionaryPrompt(customWordPrompt).ok).toBe(true)
    expect(prefs.get(PREF_KEYS.dictionaryPrompt)).toBe(customWordPrompt)
    expect(service.snapshot().dictionaryPrompt).toBe(customWordPrompt)

    // 恢复默认本身也是一次保存。
    service.resetDictionaryPrompt()
    expect(prefs.get(PREF_KEYS.dictionaryPrompt)).toBe(DEFAULT_DICTIONARY_PROMPT)
    expect(service.snapshot().dictionaryPrompt).toBe(DEFAULT_DICTIONARY_PROMPT)

    // 先保存非法句子 prompt，再保存合法值。
    before = prefs.snapshot()
    expect(service.savePlainPrompt('Translate {{text}}').ok).toBe(false)
    expect(prefs.snapshot()).toEqual(before)

    const customSentencePrompt = 'Translate {{text}} to {{target_language}}'
    expect(service.savePlainPrompt(customSentencePrompt).ok).toBe(true)
    expect(service.snapshot().plainPrompt).toBe(customSentencePrompt)

    // 共 5 次成功保存；失败的保存从不通知。
    expect(notifications).toHaveBeenCalledTimes(5)
    expect(service.snapshot().version).toBe(5)

    // 引擎既看到被拒绝的模板，也看到被接受的模板。
    expect(engine.wordCalls).toContain(`${wordBase} {{unknown_variable}}`)
    expect(engine.wordCalls).toContain(customWordPrompt)
    expect(engine.sentenceCalls).toContain('Translate {{text}}')
    expect(engine.sentenceCalls).toContain(customSentencePrompt)

    // 最终快照反映最新的合法状态。
    expect(service.snapshot()).toEqual({
      targetLanguage: 'ja',
      ai: {
        protocol: 'gemini',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        model: 'gemini-2.0-flash',
      },
      dictionaryPrompt: DEFAULT_DICTIONARY_PROMPT,
      plainPrompt: customSentencePrompt,
      version: 5,
    })
  })

  it('never lets failed prefs writes escape as uncaught errors', () => {
    const prefs = new FakePrefs()
    const engine = new FakePromptEngine()
    const service = createSettingsService({
      prefs,
      promptEngine: engine,
      logger: new RecordingLogger(),
    })

    // 假 pref 存储初始正常；构造后破坏它，以覆盖直接保存与恢复默认两条路径。
    const originalSet = prefs.set.bind(prefs)
    prefs.set = () => {
      throw new Error('disk full')
    }

    expect(() => service.saveTargetLanguage('ja')).not.toThrow()
    expect(() => service.saveAiConnection({
      protocol: 'openai-chat',
      baseUrl: '',
      model: '',
    })).not.toThrow()
    expect(() => service.saveDictionaryPrompt('{{word}} {{sentence}} {{dictionary}} {{target_language}}'))
      .not.toThrow()
    expect(() => service.resetDictionaryPrompt()).not.toThrow()
    expect(service.snapshot().version).toBe(0)

    prefs.set = originalSet
    expect(service.saveTargetLanguage('ja').ok).toBe(true)
    expect(service.snapshot().version).toBe(1)
  })
})
