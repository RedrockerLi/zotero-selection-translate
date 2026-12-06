import { describe, expect, it } from 'vitest'
import { LIMITS } from '../../../src/foundation/constants'
import { cancelledError, createError } from '../../../src/foundation/errors'
import type {
  CardEvent,
  SentenceInput,
  TargetLanguage,
} from '../../../src/foundation/types'
import { createSentencePipeline } from '../../../src/units/sentence-pipeline'
import {
  AI_CONFIG,
  FakeAiClient,
  RecordingLogger,
  RecordingPromptEngine,
  StubLanguageDetector,
  collectEvents,
  makeInput,
  makeSettings,
  typesOf,
} from './fakes'

function setup(targetLanguage: TargetLanguage = 'zh-Hans') {
  const ai = new FakeAiClient()
  const prompt = new RecordingPromptEngine()
  const language = new StubLanguageDetector()
  const logger = new RecordingLogger()
  const pipeline = createSentencePipeline({ ai, prompt, language, logger })
  return { ai, prompt, language, logger, pipeline }
}

async function runOnce(
  pipeline: ReturnType<typeof createSentencePipeline>,
  input: SentenceInput,
  signal: AbortSignal = new AbortController().signal,
): Promise<CardEvent[]> {
  const { events, sink } = collectEvents()
  await pipeline.run(input, sink, signal)
  return events
}

function lastEvent(events: CardEvent[]): CardEvent {
  const event = events[events.length - 1]
  if (!event) throw new Error('expected at least one event')
  return event
}

describe('sentence pipeline same-language gate', () => {
  const cases: Array<{ name: string; text: string; target: TargetLanguage }> = [
    { name: 'simplified Chinese', text: '这是一段中文文本。', target: 'zh-Hans' },
    { name: 'English', text: 'This is an English sentence.', target: 'en' },
    { name: 'Japanese', text: 'これは日本語の文章です。', target: 'ja' },
  ]

  for (const { name, text, target } of cases) {
    it(`emits same-language without a request for ${name}`, async () => {
      const { ai, prompt, language, pipeline } = setup(target)

      const events = await runOnce(pipeline, makeInput(text, target))

      expect(events).toEqual([{ type: 'same-language' }])
      expect(language.calls).toEqual([{ text, branch: 'sentence', target }])
      expect(prompt.sentenceCalls).toHaveLength(0)
      expect(ai.calls).toHaveLength(0)
    })
  }

  it('continues when Chinese simplified and traditional features are mixed', async () => {
    const text = '这是简体與繁體混合的文本。'
    const { ai, language, pipeline } = setup('zh-Hans')

    expect(language.detect(text).code).toBe('zh')

    ai.behavior = async handlers => {
      handlers.onDelta('译文')
      return { text: '译文', truncated: false }
    }

    const events = await runOnce(pipeline, makeInput(text, 'zh-Hans'))

    expect(typesOf(events)).toEqual([
      'sentence-connecting',
      'sentence-delta',
      'sentence-complete',
    ])
    expect(ai.calls).toHaveLength(1)
  })

  it('continues when language detection is unknown', async () => {
    const text = '12345 !!!'
    const { ai, language, pipeline } = setup('zh-Hans')

    expect(language.detect(text).code).toBe('unknown')

    ai.behavior = async () => ({ text: '译文', truncated: false })

    const events = await runOnce(pipeline, makeInput(text, 'zh-Hans'))

    expect(typesOf(events)).toEqual(['sentence-connecting', 'sentence-complete'])
    expect(ai.calls).toHaveLength(1)
  })
})

describe('sentence pipeline selection limits', () => {
  it('rejects a selection over 1 MiB before building a prompt or calling AI', async () => {
    const { ai, prompt, pipeline } = setup('zh-Hans')
    const text = 'a'.repeat(LIMITS.maxSelectionBytes + 1)

    const events = await runOnce(pipeline, makeInput(text, 'zh-Hans'))

    expect(events).toHaveLength(1)
    const event = events[0]
    expect(event.type).toBe('sentence-error')
    if (event.type !== 'sentence-error') return
    expect(event.text).toBe('')
    expect(event.partial).toBe(false)
    expect(event.error).toMatchObject({
      stage: 'ai',
      code: 'text-too-large',
      retryable: false,
      retryScope: 'none',
      messageKey: 'error-text-too-large',
    })
    expect(prompt.sentenceCalls).toHaveLength(0)
    expect(ai.calls).toHaveLength(0)
  })

  it('counts the limit in UTF-8 bytes, not UTF-16 code units', async () => {
    const text = '汉'.repeat(Math.floor(LIMITS.maxSelectionBytes / 3) + 1)
    expect(text.length).toBeLessThan(LIMITS.maxSelectionBytes)

    const { ai, pipeline } = setup('zh-Hans')
    const events = await runOnce(pipeline, makeInput(text, 'zh-Hans'))

    expect(typesOf(events)).toEqual(['sentence-error'])
    expect(ai.calls).toHaveLength(0)
  })

  it('allows a selection exactly at the byte limit', async () => {
    const text = 'a'.repeat(LIMITS.maxSelectionBytes)
    const { ai, pipeline } = setup('zh-Hans')
    ai.behavior = async () => ({ text: 'ok', truncated: false })

    const events = await runOnce(pipeline, makeInput(text, 'zh-Hans'))

    expect(typesOf(events)).toEqual(['sentence-connecting', 'sentence-complete'])
    expect(ai.calls).toHaveLength(1)
  })

  it('does not truncate a long selection below the limit', async () => {
    const trimmed = 'The quick brown fox jumps over the lazy dog. '.repeat(2_500)
    const input: SentenceInput = {
      selection: { text: `\n  ${trimmed}\n`, trimmed },
      settings: makeSettings('ja'),
      aiConfig: AI_CONFIG,
    }
    const { ai, prompt, pipeline } = setup('ja')
    ai.behavior = async handlers => {
      handlers.onDelta('訳')
      return { text: '訳', truncated: false }
    }

    await runOnce(pipeline, input)

    expect(prompt.sentenceCalls).toHaveLength(1)
    expect(prompt.sentenceCalls[0]).toEqual({
      template: input.settings.plainPrompt,
      selection: trimmed,
      context: '',
      targetLanguage: 'ja',
    })
    expect(prompt.sentenceCalls[0].selection).toHaveLength(trimmed.length)
    expect(ai.calls).toEqual([{
      config: AI_CONFIG,
      prompt: `sentence-prompt:ja\n${trimmed}`,
    }])
    expect(ai.calls[0].prompt.endsWith(trimmed)).toBe(true)
  })
})

describe('sentence pipeline streaming', () => {
  it('emits connecting before the request and deltas in arrival order', async () => {
    const { ai, pipeline } = setup('zh-Hans')
    const { events, sink } = collectEvents()

    ai.behavior = async handlers => {
      expect(typesOf(events)).toEqual(['sentence-connecting'])
      expect(typeof handlers.onFirstDelta).toBe('function')
      handlers.onFirstDelta?.()
      handlers.onDelta('第一段')
      handlers.onDelta('，')
      handlers.onDelta('第二段')
      return { text: '第一段，第二段', truncated: false }
    }

    await pipeline.run(
      makeInput('Hello world.', 'zh-Hans'),
      sink,
      new AbortController().signal,
    )

    expect(events).toEqual([
      { type: 'sentence-connecting' },
      { type: 'sentence-delta', text: '第一段' },
      { type: 'sentence-delta', text: '，' },
      { type: 'sentence-delta', text: '第二段' },
      { type: 'sentence-complete', text: '第一段，第二段' },
    ])
  })

  it('reports ai-truncated with aggregated text and retry metadata', async () => {
    const { ai, pipeline } = setup('zh-Hans')
    ai.behavior = async handlers => {
      handlers.onDelta('前半段译文')
      return { text: '前半段译文', truncated: true }
    }

    const events = await runOnce(pipeline, makeInput('A long sentence.', 'zh-Hans'))
    const event = lastEvent(events)

    expect(typesOf(events)).toEqual([
      'sentence-connecting',
      'sentence-delta',
      'sentence-error',
    ])
    expect(event.type).toBe('sentence-error')
    if (event.type !== 'sentence-error') return
    expect(event.text).toBe('前半段译文')
    expect(event.partial).toBe(true)
    expect(event.error).toMatchObject({
      code: 'ai-truncated',
      retryable: true,
      retryScope: 'sentence',
      messageKey: 'error-ai-truncated',
    })
  })

  it('reports ai-truncated with no partial text when nothing streamed', async () => {
    const { ai, pipeline } = setup('zh-Hans')
    ai.behavior = async () => ({ text: '', truncated: true })

    const events = await runOnce(pipeline, makeInput('A sentence.', 'zh-Hans'))
    const event = lastEvent(events)

    expect(typesOf(events)).toEqual(['sentence-connecting', 'sentence-error'])
    expect(event.type).toBe('sentence-error')
    if (event.type !== 'sentence-error') return
    expect(event.text).toBe('')
    expect(event.partial).toBe(false)
    expect(event.error.retryable).toBe(true)
    expect(event.error.retryScope).toBe('sentence')
  })
})

describe('sentence pipeline failures', () => {
  it('keeps streamed text when the stream fails after partial output', async () => {
    const { ai, pipeline } = setup('zh-Hans')
    ai.behavior = async handlers => {
      handlers.onDelta('已显示的部分')
      throw new Error('Failed to fetch')
    }

    const events = await runOnce(pipeline, makeInput('A sentence.', 'zh-Hans'))
    const event = lastEvent(events)

    expect(typesOf(events)).toEqual([
      'sentence-connecting',
      'sentence-delta',
      'sentence-error',
    ])
    expect(event.type).toBe('sentence-error')
    if (event.type !== 'sentence-error') return
    expect(event.text).toBe('已显示的部分')
    expect(event.partial).toBe(true)
    expect(event.error).toMatchObject({
      stage: 'ai',
      code: 'ai-network',
      retryable: true,
      retryScope: 'sentence',
      messageKey: 'error-ai-network',
    })
  })

  it('preserves an upstream AppError while forcing sentence retry scope', async () => {
    const { ai, pipeline } = setup('zh-Hans')
    ai.behavior = async () => {
      throw createError({
        stage: 'ai',
        code: 'ai-auth',
        messageKey: 'error-ai-auth',
        retryable: true,
        retryScope: 'ai',
        detail: 'HTTP 401',
      })
    }

    const events = await runOnce(pipeline, makeInput('A sentence.', 'zh-Hans'))
    const event = lastEvent(events)

    expect(typesOf(events)).toEqual(['sentence-connecting', 'sentence-error'])
    expect(event.type).toBe('sentence-error')
    if (event.type !== 'sentence-error') return
    expect(event.text).toBe('')
    expect(event.partial).toBe(false)
    expect(event.error).toMatchObject({
      stage: 'ai',
      code: 'ai-auth',
      retryable: true,
      retryScope: 'sentence',
      messageKey: 'error-ai-auth',
      detail: 'HTTP 401',
    })
  })

  it('maps unstructured failures to the generic error', async () => {
    const { ai, pipeline } = setup('zh-Hans')
    ai.behavior = async () => {
      throw new Error('boom')
    }

    const events = await runOnce(pipeline, makeInput('A sentence.', 'zh-Hans'))
    const event = lastEvent(events)

    expect(event.type).toBe('sentence-error')
    if (event.type !== 'sentence-error') return
    expect(event.text).toBe('')
    expect(event.error).toMatchObject({
      code: 'unknown',
      retryable: true,
      retryScope: 'sentence',
      messageKey: 'error-unknown',
    })
  })
})

describe('sentence pipeline cancellation', () => {
  it('does nothing when the signal is already aborted', async () => {
    const { ai, prompt, language, pipeline } = setup('zh-Hans')
    const controller = new AbortController()
    controller.abort()

    const events = await runOnce(
      pipeline,
      makeInput('Hello world.', 'zh-Hans'),
      controller.signal,
    )

    expect(events).toEqual([])
    expect(ai.calls).toHaveLength(0)
    expect(prompt.sentenceCalls).toHaveLength(0)
    expect(language.calls).toHaveLength(0)
  })

  it('stops emitting deltas and completion after abort', async () => {
    const { ai, pipeline } = setup('zh-Hans')
    const controller = new AbortController()
    ai.behavior = async handlers => {
      handlers.onDelta('取消前')
      controller.abort()
      handlers.onDelta('取消后')
      return { text: '取消前取消后', truncated: false }
    }

    const events = await runOnce(
      pipeline,
      makeInput('A sentence.', 'zh-Hans'),
      controller.signal,
    )

    expect(events).toEqual([
      { type: 'sentence-connecting' },
      { type: 'sentence-delta', text: '取消前' },
    ])
  })

  it('does not emit an error for cancellation failures', async () => {
    const { ai, pipeline } = setup('zh-Hans')
    ai.behavior = async () => {
      throw cancelledError('ai')
    }

    const events = await runOnce(pipeline, makeInput('A sentence.', 'zh-Hans'))

    expect(typesOf(events)).toEqual(['sentence-connecting'])
  })

  it('does not emit an error when abort happens while failing', async () => {
    const { ai, pipeline } = setup('zh-Hans')
    const controller = new AbortController()
    ai.behavior = async handlers => {
      handlers.onDelta('已显示')
      controller.abort()
      throw new Error('boom')
    }

    const events = await runOnce(
      pipeline,
      makeInput('A sentence.', 'zh-Hans'),
      controller.signal,
    )

    expect(typesOf(events)).toEqual(['sentence-connecting', 'sentence-delta'])
  })
})

describe('sentence pipeline retry semantics', () => {
  it('starts each run from scratch without appending previous text', async () => {
    const { ai, pipeline } = setup('zh-Hans')
    const input = makeInput('Retry this sentence.', 'zh-Hans')

    ai.behavior = async handlers => {
      handlers.onDelta('旧译文')
      throw new Error('network down')
    }
    const firstEvents = await runOnce(pipeline, input)
    const firstError = lastEvent(firstEvents)
    expect(firstError.type).toBe('sentence-error')
    if (firstError.type === 'sentence-error') {
      expect(firstError.text).toBe('旧译文')
      expect(firstError.partial).toBe(true)
    }

    ai.behavior = async handlers => {
      handlers.onDelta('新译文')
      return { text: '新译文', truncated: false }
    }
    const secondEvents = await runOnce(pipeline, input)

    expect(secondEvents).toEqual([
      { type: 'sentence-connecting' },
      { type: 'sentence-delta', text: '新译文' },
      { type: 'sentence-complete', text: '新译文' },
    ])
    expect(secondEvents.some(event =>
      event.type === 'sentence-complete' && event.text.includes('旧译文'))).toBe(false)
    expect(ai.calls).toHaveLength(2)
    expect(ai.calls[1]).toEqual(ai.calls[0])
  })
})

describe('sentence pipeline privacy', () => {
  it('does not write selection text or the prompt to the logger', async () => {
    const { ai, prompt, logger, pipeline } = setup('zh-Hans')
    const text = 'Confidential selection content.'
    ai.behavior = async handlers => {
      handlers.onDelta('部分')
      throw new Error('boom')
    }

    await runOnce(pipeline, makeInput(text, 'zh-Hans'))

    const serialized = JSON.stringify(logger.events)
    expect(serialized).not.toContain(text)
    expect(serialized).not.toContain(prompt.sentenceCalls[0].selection)
  })

  it('sends only the selection text and target language to the prompt engine', async () => {
    const { ai, prompt, pipeline } = setup('zh-Hans')
    const text = 'Only this text should be translated.'
    ai.behavior = async () => ({ text: '译文', truncated: false })

    await runOnce(pipeline, makeInput(text, 'zh-Hans'))

    expect(prompt.sentenceCalls[0]).toEqual({
      template: makeSettings('zh-Hans').plainPrompt,
      selection: text,
      context: '',
      targetLanguage: 'zh-Hans',
    })
    expect(ai.calls[0]).toEqual({
      config: AI_CONFIG,
      prompt: `sentence-prompt:zh-Hans\n${text}`,
    })
  })
})
