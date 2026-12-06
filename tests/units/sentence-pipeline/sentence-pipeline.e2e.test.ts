import { describe, expect, it } from 'vitest'
import { createSentencePipeline } from '../../../src/units/sentence-pipeline'
import {
  FakeAiClient,
  RecordingLogger,
  RecordingPromptEngine,
  StubLanguageDetector,
  collectEvents,
  makeInput,
  typesOf,
} from './fakes'

function createHarness() {
  const ai = new FakeAiClient()
  const prompt = new RecordingPromptEngine()
  const language = new StubLanguageDetector()
  const logger = new RecordingLogger()
  const pipeline = createSentencePipeline({ ai, prompt, language, logger })
  return { ai, prompt, language, logger, pipeline }
}

describe('sentence pipeline end to end', () => {
  it('streams two deltas and then completes with the full translation', async () => {
    const { ai, prompt, pipeline } = createHarness()
    const text = 'The results suggest a strong correlation.'
    const input = makeInput(text, 'zh-Hans')
    const { events, sink } = collectEvents()

    ai.behavior = async handlers => {
      handlers.onFirstDelta?.()
      handlers.onDelta('结果表明')
      handlers.onDelta('存在强相关性。')
      return { text: '结果表明存在强相关性。', truncated: false }
    }

    await pipeline.run(input, sink, new AbortController().signal)

    expect(events).toEqual([
      { type: 'sentence-connecting' },
      { type: 'sentence-delta', text: '结果表明' },
      { type: 'sentence-delta', text: '存在强相关性。' },
      { type: 'sentence-complete', text: '结果表明存在强相关性。' },
    ])
    expect(prompt.sentenceCalls).toEqual([{
      template: input.settings.plainPrompt,
      selection: text,
      context: '',
      targetLanguage: 'zh-Hans',
    }])
    expect(ai.calls).toHaveLength(1)
  })

  it('keeps the partial translation when the stream throws midway', async () => {
    const { ai, pipeline } = createHarness()
    const { events, sink } = collectEvents()

    ai.behavior = async handlers => {
      handlers.onFirstDelta?.()
      handlers.onDelta('结果表明')
      handlers.onDelta('存在')
      throw new Error('Failed to fetch')
    }

    await pipeline.run(
      makeInput('The results suggest a strong correlation.', 'zh-Hans'),
      sink,
      new AbortController().signal,
    )

    expect(typesOf(events)).toEqual([
      'sentence-connecting',
      'sentence-delta',
      'sentence-delta',
      'sentence-error',
    ])
    const event = events[events.length - 1]
    expect(event.type).toBe('sentence-error')
    if (event.type !== 'sentence-error') return
    expect(event.text).toBe('结果表明存在')
    expect(event.partial).toBe(true)
    expect(event.error).toMatchObject({
      code: 'ai-network',
      retryable: true,
      retryScope: 'sentence',
      messageKey: 'error-ai-network',
    })
  })
})
