import { describe, expect, it } from 'vitest'
import type { StreamSignal } from '../../../src/foundation/interfaces'
import type { AiProtocol } from '../../../src/foundation/types'
import {
  anthropicStreamChunks,
  chatStreamChunks,
  geminiStreamChunks,
  responsesStreamChunks,
  sse,
  streamErrorFrames,
} from '../../helpers/fixtures'
import { createProtocolRegistry } from '../../../src/units/protocols'
import { collectSignals, deltaPieces, deltaText, kinds, pushChunks } from './helpers'

function decoder(protocol: AiProtocol) {
  return createProtocolRegistry().get(protocol).createStreamDecoder()
}

function expectStreamError(
  signals: readonly StreamSignal[],
  code: string,
  messageKey: string,
): void {
  const error = signals.find(
    (signal): signal is Extract<StreamSignal, { kind: 'error' }> => signal.kind === 'error',
  )
  expect(error).toBeDefined()
  expect(error?.error.code).toBe(code)
  expect(error?.error.messageKey).toBe(messageKey)
}

function expectRefused(signals: readonly StreamSignal[]): void {
  expect(kinds(signals)).toContain('refused')
  expect(kinds(signals)).not.toContain('done')
  expect(kinds(signals)).not.toContain('error')
}

describe('openai-chat 流式解码', () => {
  it('多个 delta 与 [DONE] 完成，文本不丢失不重复', () => {
    const signals = collectSignals(
      decoder('openai-chat'),
      chatStreamChunks(['Hel', 'lo', ' world']),
    )
    expect(deltaPieces(signals)).toEqual(['Hel', 'lo', ' world'])
    expect(deltaText(signals)).toBe('Hello world')
    expect(kinds(signals)).toEqual(['delta', 'delta', 'delta', 'done'])
  })

  it('finish_reason=length 报截断并保留已收到文本', () => {
    const signals = collectSignals(
      decoder('openai-chat'),
      [
        sse({ choices: [{ delta: { content: 'partial' }, finish_reason: null }] }),
        sse({ choices: [{ delta: {}, finish_reason: 'length' }] }),
      ],
    )
    expect(deltaText(signals)).toBe('partial')
    expect(kinds(signals)).toEqual(['delta', 'truncated'])
  })

  it('finish_reason=content_filter 报拒绝', () => {
    const signals = collectSignals(
      decoder('openai-chat'),
      [sse({ choices: [{ delta: {}, finish_reason: 'content_filter' }] })],
    )
    expect(kinds(signals)).toEqual(['refused'])
  })

  it('reasoning 增量被忽略', () => {
    const signals = collectSignals(
      decoder('openai-chat'),
      [
        sse({ choices: [{ delta: { reasoning_content: 'hidden' }, finish_reason: null }] }),
        sse({ choices: [{ delta: { content: 'Hi' }, finish_reason: null }] }),
        sse({ choices: [{ delta: {}, finish_reason: 'stop' }] }),
        'data: [DONE]\n\n',
      ],
    )
    expect(deltaPieces(signals)).toEqual(['Hi'])
    expect(kinds(signals)).toEqual(['delta', 'done'])
  })

  it('错误帧映射服务端、认证与限流错误', () => {
    expectStreamError(
      collectSignals(decoder('openai-chat'), [streamErrorFrames.chat]),
      'ai-server',
      'error-ai-server',
    )
    expectStreamError(
      collectSignals(
        decoder('openai-chat'),
        [sse({ error: { code: 'invalid_api_key', type: 'invalid_request_error' } })],
      ),
      'ai-auth',
      'error-ai-auth',
    )
    expectStreamError(
      collectSignals(decoder('openai-chat'), [sse({ error: { code: 'rate_limit_exceeded' } })]),
      'ai-rate-limit',
      'error-ai-rate-limit',
    )
  })

  it('流内工具调用视为结构异常', () => {
    const signals = collectSignals(
      decoder('openai-chat'),
      [sse({ choices: [{ delta: { tool_calls: [{ index: 0 }] }, finish_reason: null }] })],
    )
    expectStreamError(signals, 'ai-invalid-json', 'error-ai-invalid-json')
  })

  it('缺少 finish 时按正常关闭与文本判定', () => {
    const done = collectSignals(
      decoder('openai-chat'),
      [sse({ choices: [{ delta: { content: 'hello' }, finish_reason: null }] })],
    )
    expect(kinds(done)).toEqual(['delta', 'done'])

    const empty = collectSignals(decoder('openai-chat'), [])
    expectStreamError(empty, 'ai-invalid-json', 'error-ai-invalid-json')
  })

  it('显式 [DONE] 但无文本报错', () => {
    const signals = collectSignals(decoder('openai-chat'), ['data: [DONE]\n\n'])
    expectStreamError(signals, 'ai-invalid-json', 'error-ai-invalid-json')
  })

  it('非法 JSON 帧报结构异常', () => {
    const signals = collectSignals(decoder('openai-chat'), ['data: not-json\n\n'])
    expectStreamError(signals, 'ai-invalid-json', 'error-ai-invalid-json')
  })

  it('终结后的后续帧不再产生信号', () => {
    const streamDecoder = decoder('openai-chat')
    pushChunks(streamDecoder, chatStreamChunks(['Hi']))
    expect(streamDecoder.push({
      data: JSON.stringify({ choices: [{ delta: { content: 'X' } }] }),
    })).toEqual([])
    expect(streamDecoder.end()).toEqual([])
  })
})

describe('openai-responses 流式解码', () => {
  it('多个 output_text.delta 与 response.completed', () => {
    const signals = collectSignals(
      decoder('openai-responses'),
      responsesStreamChunks(['A', 'B', 'C']),
    )
    expect(deltaPieces(signals)).toEqual(['A', 'B', 'C'])
    expect(kinds(signals)).toEqual(['delta', 'delta', 'delta', 'done'])
  })

  it('忽略 reasoning 与 output_text.done，文本不重复', () => {
    const signals = collectSignals(
      decoder('openai-responses'),
      [
        sse({ type: 'response.reasoning_summary_text.delta', delta: 'hidden' }),
        sse({ type: 'response.output_text.delta', delta: 'Hi' }),
        sse({ type: 'response.output_text.done', text: 'Hi' }),
        sse({ type: 'response.completed' }),
      ],
    )
    expect(deltaPieces(signals)).toEqual(['Hi'])
    expect(kinds(signals)).toEqual(['delta', 'done'])
  })

  it('response.incomplete/max_output_tokens 报截断', () => {
    const signals = collectSignals(
      decoder('openai-responses'),
      [
        sse({ type: 'response.output_text.delta', delta: 'partial' }),
        sse({
          type: 'response.incomplete',
          response: { incomplete_details: { reason: 'max_output_tokens' } },
        }),
      ],
    )
    expect(deltaText(signals)).toBe('partial')
    expect(kinds(signals)).toEqual(['delta', 'truncated'])
  })

  it('response.incomplete/content_filter 与 refusal delta 报拒绝', () => {
    expectRefused(collectSignals(
      decoder('openai-responses'),
      [sse({ type: 'response.incomplete', incomplete_details: { reason: 'content_filter' } })],
    ))
    expectRefused(collectSignals(
      decoder('openai-responses'),
      [sse({ type: 'response.refusal.delta', delta: 'cannot help' })],
    ))
  })

  it('response.failed 与 error 事件映射错误', () => {
    expectStreamError(
      collectSignals(
        decoder('openai-responses'),
        [sse({
          type: 'response.failed',
          response: { error: { code: 'rate_limit_exceeded', message: 'busy' } },
        })],
      ),
      'ai-rate-limit',
      'error-ai-rate-limit',
    )
    expectStreamError(
      collectSignals(decoder('openai-responses'), [streamErrorFrames.responses]),
      'ai-server',
      'error-ai-server',
    )
  })

  it('流内工具调用视为结构异常', () => {
    expectStreamError(
      collectSignals(
        decoder('openai-responses'),
        [sse({ type: 'response.output_item.added', item: { type: 'function_call' } })],
      ),
      'ai-invalid-json',
      'error-ai-invalid-json',
    )
  })

  it('response.completed 但无文本报错', () => {
    expectStreamError(
      collectSignals(decoder('openai-responses'), [sse({ type: 'response.completed' })]),
      'ai-invalid-json',
      'error-ai-invalid-json',
    )
  })

  it('缺少完成事件时按正常关闭与文本判定', () => {
    const done = collectSignals(
      decoder('openai-responses'),
      [sse({ type: 'response.output_text.delta', delta: 'hello' })],
    )
    expect(kinds(done)).toEqual(['delta', 'done'])

    const empty = collectSignals(decoder('openai-responses'), [])
    expectStreamError(empty, 'ai-invalid-json', 'error-ai-invalid-json')
  })
})

describe('anthropic-messages 流式解码', () => {
  it('多个 text_delta 与 message_stop', () => {
    const signals = collectSignals(
      decoder('anthropic-messages'),
      anthropicStreamChunks(['Hello', ', ', 'world']),
    )
    expect(deltaPieces(signals)).toEqual(['Hello', ', ', 'world'])
    expect(deltaText(signals)).toBe('Hello, world')
    expect(kinds(signals)).toEqual(['delta', 'delta', 'delta', 'done'])
  })

  it('忽略 thinking_delta 与 ping', () => {
    const signals = collectSignals(
      decoder('anthropic-messages'),
      [
        sse({ type: 'message_start', message: { id: 'msg', content: [] } }, 'message_start'),
        sse({ type: 'ping' }, 'ping'),
        sse({ type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'hidden' } }),
        sse({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hi' } }),
        sse({ type: 'message_stop' }, 'message_stop'),
      ],
    )
    expect(deltaPieces(signals)).toEqual(['Hi'])
    expect(kinds(signals)).toEqual(['delta', 'done'])
  })

  it('message_delta/max_tokens 与 model_context_window_exceeded 报截断', () => {
    for (const stop of ['max_tokens', 'model_context_window_exceeded']) {
      const signals = collectSignals(
        decoder('anthropic-messages'),
        [
          sse({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'partial' } }),
          sse({ type: 'message_delta', delta: { stop_reason: stop } }),
        ],
      )
      expect(deltaText(signals)).toBe('partial')
      expect(kinds(signals)).toEqual(['delta', 'truncated'])
    }
  })

  it('stop_reason=refusal 报拒绝', () => {
    expectRefused(collectSignals(
      decoder('anthropic-messages'),
      [sse({ type: 'message_delta', delta: { stop_reason: 'refusal' } })],
    ))
  })

  it('stop_sequence 等待 message_stop 并按完成处理', () => {
    const signals = collectSignals(
      decoder('anthropic-messages'),
      [
        sse({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'done' } }),
        sse({ type: 'message_delta', delta: { stop_reason: 'stop_sequence' } }),
        sse({ type: 'message_stop' }),
      ],
    )
    expect(kinds(signals)).toEqual(['delta', 'done'])
  })

  it('错误帧映射服务端与认证错误', () => {
    expectStreamError(
      collectSignals(decoder('anthropic-messages'), [streamErrorFrames.anthropic]),
      'ai-server',
      'error-ai-server',
    )
    expectStreamError(
      collectSignals(
        decoder('anthropic-messages'),
        [sse({ type: 'error', error: { type: 'authentication_error', message: 'bad key' } })],
      ),
      'ai-auth',
      'error-ai-auth',
    )
  })

  it('message_stop 但无文本报错', () => {
    expectStreamError(
      collectSignals(decoder('anthropic-messages'), [sse({ type: 'message_stop' })]),
      'ai-invalid-json',
      'error-ai-invalid-json',
    )
  })

  it('流内 tool_use 视为结构异常', () => {
    expectStreamError(
      collectSignals(
        decoder('anthropic-messages'),
        [sse({ type: 'content_block_start', content_block: { type: 'tool_use', id: 't' } })],
      ),
      'ai-invalid-json',
      'error-ai-invalid-json',
    )
  })

  it('缺少 message_stop 时按正常关闭与文本判定', () => {
    const done = collectSignals(
      decoder('anthropic-messages'),
      [sse({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'hello' } })],
    )
    expect(kinds(done)).toEqual(['delta', 'done'])

    const empty = collectSignals(decoder('anthropic-messages'), [])
    expectStreamError(empty, 'ai-invalid-json', 'error-ai-invalid-json')
  })
})

describe('gemini 流式解码', () => {
  it('多个 delta 与 finishReason=STOP', () => {
    const signals = collectSignals(
      decoder('gemini'),
      geminiStreamChunks(['你', '好', '，世界']),
    )
    expect(deltaPieces(signals)).toEqual(['你', '好', '，世界'])
    expect(deltaText(signals)).toBe('你好，世界')
    expect(kinds(signals)).toEqual(['delta', 'delta', 'delta', 'done'])
  })

  it('忽略 thought part、usage-only 帧与仅含 thoughtSignature 的 part', () => {
    const signals = collectSignals(
      decoder('gemini'),
      [
        sse({ usageMetadata: { promptTokenCount: 10 } }),
        sse({ candidates: [{ content: { parts: [{ thoughtSignature: 'sig' }] } }] }),
        sse({ candidates: [{ content: { parts: [
          { text: 'hidden', thought: true },
          { text: 'Hi' },
        ] }, finishReason: null }] }),
        sse({ candidates: [{ content: { parts: [] }, finishReason: 'STOP' }] }),
      ],
    )
    expect(deltaPieces(signals)).toEqual(['Hi'])
    expect(kinds(signals)).toEqual(['delta', 'done'])
  })

  it('MAX_TOKENS 报截断并保留文本', () => {
    const signals = collectSignals(
      decoder('gemini'),
      [
        sse({ candidates: [{ content: { parts: [{ text: 'partial' }] }, finishReason: null }] }),
        sse({ candidates: [{ content: { parts: [] }, finishReason: 'MAX_TOKENS' }] }),
      ],
    )
    expect(deltaText(signals)).toBe('partial')
    expect(kinds(signals)).toEqual(['delta', 'truncated'])
  })

  it('SAFETY、RECITATION 与 promptFeedback.blockReason 报拒绝', () => {
    for (const reason of ['SAFETY', 'RECITATION']) {
      expectRefused(collectSignals(
        decoder('gemini'),
        [sse({ candidates: [{ content: { parts: [] }, finishReason: reason }] })],
      ))
    }
    expectRefused(collectSignals(
      decoder('gemini'),
      [sse({ promptFeedback: { blockReason: 'SAFETY' }, candidates: [] })],
    ))
  })

  it('错误帧映射服务端、认证与限流错误', () => {
    expectStreamError(
      collectSignals(decoder('gemini'), [streamErrorFrames.gemini]),
      'ai-server',
      'error-ai-server',
    )
    expectStreamError(
      collectSignals(decoder('gemini'), [sse({ error: { code: 401, message: 'bad key' } })]),
      'ai-auth',
      'error-ai-auth',
    )
    expectStreamError(
      collectSignals(decoder('gemini'), [sse({ error: { code: 429, message: 'busy' } })]),
      'ai-rate-limit',
      'error-ai-rate-limit',
    )
  })

  it('流内 functionCall 视为结构异常', () => {
    expectStreamError(
      collectSignals(
        decoder('gemini'),
        [sse({ candidates: [{ content: { parts: [{ functionCall: { name: 'lookup' } }] } }] })],
      ),
      'ai-invalid-json',
      'error-ai-invalid-json',
    )
  })

  it('缺少 finishReason 时按正常关闭与文本判定', () => {
    const done = collectSignals(
      decoder('gemini'),
      [sse({ candidates: [{ content: { parts: [{ text: 'hello' }] } }] })],
    )
    expect(kinds(done)).toEqual(['delta', 'done'])

    const empty = collectSignals(decoder('gemini'), [])
    expectStreamError(empty, 'ai-invalid-json', 'error-ai-invalid-json')
  })
})

describe('四协议流式共有规则', () => {
  const protocols: AiProtocol[] = [
    'openai-chat',
    'openai-responses',
    'anthropic-messages',
    'gemini',
  ]

  it('非法 JSON 帧统一报结构异常', () => {
    for (const protocol of protocols) {
      expectStreamError(
        collectSignals(decoder(protocol), ['data: {broken\n\n']),
        'ai-invalid-json',
        'error-ai-invalid-json',
      )
    }
  })

  it('空流统一报错', () => {
    for (const protocol of protocols) {
      expectStreamError(
        collectSignals(decoder(protocol), []),
        'ai-invalid-json',
        'error-ai-invalid-json',
      )
    }
  })
})
