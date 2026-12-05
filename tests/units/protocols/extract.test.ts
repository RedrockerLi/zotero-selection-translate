import { describe, expect, it } from 'vitest'
import { ERROR_CODES } from '../../../src/foundation/constants'
import { PluginError } from '../../../src/foundation/errors'
import type { AiProtocol } from '../../../src/foundation/types'
import {
  anthropicEnvelope,
  chatEnvelope,
  geminiEnvelope,
  responsesEnvelope,
  wordPayload,
} from '../../helpers/fixtures'
import { createProtocolRegistry } from '../../../src/units/protocols'

function adapter(protocol: AiProtocol) {
  return createProtocolRegistry().get(protocol)
}

function record(value: unknown): Record<string, unknown> {
  return value as Record<string, unknown>
}

function firstChoice(envelope: unknown): Record<string, unknown> {
  return record((record(envelope).choices as unknown[])[0])
}

function firstOutput(envelope: unknown): Record<string, unknown> {
  return record((record(envelope).output as unknown[])[0])
}

function firstCandidate(envelope: unknown): Record<string, unknown> {
  return record((record(envelope).candidates as unknown[])[0])
}

function capture(fn: () => unknown): PluginError {
  try {
    fn()
  }
  catch (error) {
    expect(error).toBeInstanceOf(PluginError)
    return error as PluginError
  }
  throw new Error('expected a PluginError')
}

function expectError(
  fn: () => unknown,
  code: string,
  messageKey: string,
): PluginError {
  const error = capture(fn)
  expect(error.app.code).toBe(code)
  expect(error.app.messageKey).toBe(messageKey)
  return error
}

describe('openai-chat 非流式响应', () => {
  it('提取 message.content', () => {
    expect(adapter('openai-chat').extractText(chatEnvelope('hello'))).toEqual({
      text: 'hello',
      truncated: false,
    })
    const payload = wordPayload()
    expect(adapter('openai-chat').extractText(chatEnvelope(payload))).toEqual({
      text: JSON.stringify(payload),
      truncated: false,
    })
  })

  it('finish_reason=length 返回部分文本并标记截断', () => {
    expect(adapter('openai-chat').extractText(chatEnvelope('partial', 'length'))).toEqual({
      text: 'partial',
      truncated: true,
    })
  })

  it('finish_reason=content_filter 报拒绝', () => {
    const error = expectError(
      () => adapter('openai-chat').extractText(chatEnvelope('blocked', 'content_filter')),
      ERROR_CODES.aiRefused,
      'error-ai-refused',
    )
    expect(error.app.retryable).toBe(true)
    expect(error.app.retryScope).toBe('ai')
  })

  it('message.refusal 与 refusal part 报拒绝', () => {
    const refused = chatEnvelope('ignored')
    firstChoice(refused).message = { role: 'assistant', content: null, refusal: 'cannot help' }
    expectError(
      () => adapter('openai-chat').extractText(refused),
      ERROR_CODES.aiRefused,
      'error-ai-refused',
    )

    const partRefused = chatEnvelope('ignored')
    firstChoice(partRefused).message = {
      role: 'assistant',
      content: [{ type: 'refusal', refusal: 'cannot help' }],
    }
    expectError(
      () => adapter('openai-chat').extractText(partRefused),
      ERROR_CODES.aiRefused,
      'error-ai-refused',
    )
  })

  it('忽略 reasoning 字段', () => {
    const envelope = chatEnvelope('visible')
    firstChoice(envelope).message = {
      role: 'assistant',
      content: 'visible',
      reasoning_content: 'hidden reasoning',
    }
    expect(adapter('openai-chat').extractText(envelope)).toEqual({
      text: 'visible',
      truncated: false,
    })
  })

  it('工具调用视为结构异常', () => {
    const envelope = chatEnvelope('call')
    firstChoice(envelope).message = {
      role: 'assistant',
      content: null,
      tool_calls: [{ id: 'call-1', type: 'function' }],
    }
    expectError(
      () => adapter('openai-chat').extractText(envelope),
      ERROR_CODES.aiInvalidJson,
      'error-ai-invalid-json',
    )
  })

  it('空 tool_calls/function_call/refusal 不视为错误', () => {
    const envelope = chatEnvelope('fine')
    firstChoice(envelope).message = {
      role: 'assistant',
      content: 'fine',
      refusal: '',
      tool_calls: [],
      function_call: {},
    }
    expect(adapter('openai-chat').extractText(envelope)).toEqual({
      text: 'fine',
      truncated: false,
    })
  })

  it('空文本、缺失 message、未知 finish_reason 报结构异常', () => {
    expectError(
      () => adapter('openai-chat').extractText(chatEnvelope('')),
      ERROR_CODES.aiInvalidJson,
      'error-ai-invalid-json',
    )
    const missingMessage = chatEnvelope('x')
    delete firstChoice(missingMessage).message
    expectError(
      () => adapter('openai-chat').extractText(missingMessage),
      ERROR_CODES.aiInvalidJson,
      'error-ai-invalid-json',
    )
    expectError(
      () => adapter('openai-chat').extractText(chatEnvelope('x', 'tool_calls')),
      ERROR_CODES.aiInvalidJson,
      'error-ai-invalid-json',
    )
  })

  it('错误信封映射认证、限流与服务端错误', () => {
    expectError(
      () => adapter('openai-chat').extractText({ error: { code: 'invalid_api_key' } }),
      ERROR_CODES.aiAuth,
      'error-ai-auth',
    )
    expectError(
      () => adapter('openai-chat').extractText({ error: { code: 'rate_limit_exceeded' } }),
      ERROR_CODES.aiRateLimit,
      'error-ai-rate-limit',
    )
    expectError(
      () => adapter('openai-chat').extractText({ error: { type: 'server_error' } }),
      ERROR_CODES.aiServer,
      'error-ai-server',
    )
  })

  it('缺少 finish_reason 时按文本判定完成', () => {
    const envelope = chatEnvelope('done')
    delete firstChoice(envelope).finish_reason
    expect(adapter('openai-chat').extractText(envelope)).toEqual({
      text: 'done',
      truncated: false,
    })

    const empty = chatEnvelope('')
    delete firstChoice(empty).finish_reason
    expectError(
      () => adapter('openai-chat').extractText(empty),
      ERROR_CODES.aiInvalidJson,
      'error-ai-invalid-json',
    )
  })
})

describe('openai-responses 非流式响应', () => {
  it('只取 output_text，忽略 reasoning', () => {
    const envelope = responsesEnvelope('visible')
    ;(record(envelope).output as unknown[]).unshift({
      type: 'reasoning',
      summary: [{ type: 'summary_text', text: 'hidden reasoning' }],
    })
    expect(adapter('openai-responses').extractText(envelope)).toEqual({
      text: 'visible',
      truncated: false,
    })
    const payload = wordPayload()
    expect(adapter('openai-responses').extractText(responsesEnvelope(payload))).toEqual({
      text: JSON.stringify(payload),
      truncated: false,
    })
  })

  it('status=incomplete/max_output_tokens 返回部分文本并标记截断', () => {
    const envelope = responsesEnvelope('partial')
    record(envelope).status = 'incomplete'
    record(envelope).incomplete_details = { reason: 'max_output_tokens' }
    expect(adapter('openai-responses').extractText(envelope)).toEqual({
      text: 'partial',
      truncated: true,
    })
  })

  it('status=incomplete/content_filter 报拒绝', () => {
    expectError(
      () => adapter('openai-responses').extractText({
        status: 'incomplete',
        incomplete_details: { reason: 'content_filter' },
        output: [],
      }),
      ERROR_CODES.aiRefused,
      'error-ai-refused',
    )
  })

  it('refusal content part 报拒绝', () => {
    const envelope = responsesEnvelope('x')
    firstOutput(envelope).content = [{ type: 'refusal', refusal: 'cannot help' }]
    expectError(
      () => adapter('openai-responses').extractText(envelope),
      ERROR_CODES.aiRefused,
      'error-ai-refused',
    )
  })

  it('status=failed 映射供应商错误', () => {
    expectError(
      () => adapter('openai-responses').extractText({
        status: 'failed',
        error: { code: 'server_error', message: 'failed' },
      }),
      ERROR_CODES.aiServer,
      'error-ai-server',
    )
    expectError(
      () => adapter('openai-responses').extractText({
        status: 'failed',
        error: { code: 'rate_limit_exceeded' },
      }),
      ERROR_CODES.aiRateLimit,
      'error-ai-rate-limit',
    )
  })

  it('无 output_text 时工具调用只导致结构异常', () => {
    expectError(
      () => adapter('openai-responses').extractText({
        status: 'completed',
        output: [{ type: 'function_call', name: 'lookup', arguments: '{}' }],
      }),
      ERROR_CODES.aiInvalidJson,
      'error-ai-invalid-json',
    )
  })

  it('存在 output_text 时忽略其他非文本 output', () => {
    const envelope = responsesEnvelope('visible')
    ;(record(envelope).output as unknown[]).push({
      type: 'function_call',
      name: 'lookup',
      arguments: '{}',
    })
    expect(adapter('openai-responses').extractText(envelope)).toEqual({
      text: 'visible',
      truncated: false,
    })
  })

  it('空 output 报错', () => {
    expectError(
      () => adapter('openai-responses').extractText(responsesEnvelope('')),
      ERROR_CODES.aiInvalidJson,
      'error-ai-invalid-json',
    )
    expectError(
      () => adapter('openai-responses').extractText({ status: 'completed', output: [] }),
      ERROR_CODES.aiInvalidJson,
      'error-ai-invalid-json',
    )
  })

  it('缺少 status 时按文本判定完成', () => {
    const envelope = responsesEnvelope('done')
    delete record(envelope).status
    expect(adapter('openai-responses').extractText(envelope)).toEqual({
      text: 'done',
      truncated: false,
    })

    const empty = responsesEnvelope('')
    delete record(empty).status
    expectError(
      () => adapter('openai-responses').extractText(empty),
      ERROR_CODES.aiInvalidJson,
      'error-ai-invalid-json',
    )
  })
})

describe('anthropic-messages 非流式响应', () => {
  it('拼接 text 块并忽略 thinking', () => {
    const envelope = anthropicEnvelope('hello')
    ;(record(envelope).content as unknown[]).unshift(
      { type: 'thinking', thinking: 'hidden' },
      { type: 'redacted_thinking', data: 'opaque' },
    )
    expect(adapter('anthropic-messages').extractText(envelope)).toEqual({
      text: 'hello',
      truncated: false,
    })
    const payload = wordPayload()
    expect(adapter('anthropic-messages').extractText(anthropicEnvelope(payload))).toEqual({
      text: JSON.stringify(payload),
      truncated: false,
    })
  })

  it('stop_reason=max_tokens 返回部分文本并标记截断', () => {
    const envelope = anthropicEnvelope('partial')
    record(envelope).stop_reason = 'max_tokens'
    expect(adapter('anthropic-messages').extractText(envelope)).toEqual({
      text: 'partial',
      truncated: true,
    })
  })

  it('stop_reason=refusal 报拒绝', () => {
    const envelope = anthropicEnvelope('no')
    record(envelope).stop_reason = 'refusal'
    expectError(
      () => adapter('anthropic-messages').extractText(envelope),
      ERROR_CODES.aiRefused,
      'error-ai-refused',
    )
  })

  it('非 end_turn 的 stop_reason 视为结构异常', () => {
    const envelope = anthropicEnvelope('x')
    record(envelope).stop_reason = 'stop_sequence'
    expectError(
      () => adapter('anthropic-messages').extractText(envelope),
      ERROR_CODES.aiInvalidJson,
      'error-ai-invalid-json',
    )
  })

  it('仅含工具调用 content 时视为结构异常', () => {
    const envelope = anthropicEnvelope('x')
    record(envelope).content = [{ type: 'tool_use', id: 'tool-1', name: 'lookup', input: {} }]
    expectError(
      () => adapter('anthropic-messages').extractText(envelope),
      ERROR_CODES.aiInvalidJson,
      'error-ai-invalid-json',
    )
  })

  it('空内容报错', () => {
    expectError(
      () => adapter('anthropic-messages').extractText(anthropicEnvelope('')),
      ERROR_CODES.aiInvalidJson,
      'error-ai-invalid-json',
    )
  })

  it('缺少 stop_reason 时按文本判定完成', () => {
    const envelope = anthropicEnvelope('done')
    delete record(envelope).stop_reason
    expect(adapter('anthropic-messages').extractText(envelope)).toEqual({
      text: 'done',
      truncated: false,
    })

    const empty = anthropicEnvelope('')
    delete record(empty).stop_reason
    expectError(
      () => adapter('anthropic-messages').extractText(empty),
      ERROR_CODES.aiInvalidJson,
      'error-ai-invalid-json',
    )
  })

  it('错误信封映射认证错误', () => {
    expectError(
      () => adapter('anthropic-messages').extractText({
        type: 'error',
        error: { type: 'authentication_error', message: 'bad key' },
      }),
      ERROR_CODES.aiAuth,
      'error-ai-auth',
    )
  })
})

describe('gemini 非流式响应', () => {
  it('拼接 parts text 并忽略 thought', () => {
    const envelope = geminiEnvelope('hello')
    const parts = (record(firstCandidate(envelope)).content as { parts: unknown[] }).parts
    parts.unshift({ text: 'hidden thought', thought: true })
    expect(adapter('gemini').extractText(envelope)).toEqual({
      text: 'hello',
      truncated: false,
    })
    const payload = wordPayload()
    expect(adapter('gemini').extractText(geminiEnvelope(payload))).toEqual({
      text: JSON.stringify(payload),
      truncated: false,
    })
  })

  it('finishReason=MAX_TOKENS 返回部分文本并标记截断', () => {
    const envelope = geminiEnvelope('partial')
    firstCandidate(envelope).finishReason = 'MAX_TOKENS'
    expect(adapter('gemini').extractText(envelope)).toEqual({
      text: 'partial',
      truncated: true,
    })
  })

  it('SAFETY 与 RECITATION 报拒绝', () => {
    for (const reason of ['SAFETY', 'RECITATION']) {
      const envelope = geminiEnvelope('blocked')
      firstCandidate(envelope).finishReason = reason
      expectError(
        () => adapter('gemini').extractText(envelope),
        ERROR_CODES.aiRefused,
        'error-ai-refused',
      )
    }
  })

  it('promptFeedback.blockReason 报拒绝', () => {
    expectError(
      () => adapter('gemini').extractText({
        promptFeedback: { blockReason: 'SAFETY' },
        candidates: [],
      }),
      ERROR_CODES.aiRefused,
      'error-ai-refused',
    )
  })

  it('functionCall part 视为结构异常', () => {
    const envelope = geminiEnvelope('x')
    ;(record(firstCandidate(envelope)).content as { parts: unknown[] }).parts = [
      { functionCall: { name: 'lookup', args: {} } },
    ]
    expectError(
      () => adapter('gemini').extractText(envelope),
      ERROR_CODES.aiInvalidJson,
      'error-ai-invalid-json',
    )
  })

  it('空内容与空 candidates 报错', () => {
    expectError(
      () => adapter('gemini').extractText(geminiEnvelope('')),
      ERROR_CODES.aiInvalidJson,
      'error-ai-invalid-json',
    )
    expectError(
      () => adapter('gemini').extractText({ candidates: [] }),
      ERROR_CODES.aiInvalidJson,
      'error-ai-invalid-json',
    )
  })

  it('缺少 finishReason 时按文本判定完成', () => {
    const envelope = geminiEnvelope('done')
    delete firstCandidate(envelope).finishReason
    expect(adapter('gemini').extractText(envelope)).toEqual({
      text: 'done',
      truncated: false,
    })

    const empty = geminiEnvelope('')
    delete firstCandidate(empty).finishReason
    expectError(
      () => adapter('gemini').extractText(empty),
      ERROR_CODES.aiInvalidJson,
      'error-ai-invalid-json',
    )
  })

  it('错误信封映射状态', () => {
    expectError(
      () => adapter('gemini').extractText({ error: { code: 401, message: 'bad key' } }),
      ERROR_CODES.aiAuth,
      'error-ai-auth',
    )
    expectError(
      () => adapter('gemini').extractText({ error: { code: 429, message: 'busy' } }),
      ERROR_CODES.aiRateLimit,
      'error-ai-rate-limit',
    )
    expectError(
      () => adapter('gemini').extractText({ error: { code: 500, message: 'boom' } }),
      ERROR_CODES.aiServer,
      'error-ai-server',
    )
  })
})

describe('四协议共有规则', () => {
  const envelopes: Array<[AiProtocol, unknown]> = [
    ['openai-chat', chatEnvelope('hello')],
    ['openai-responses', responsesEnvelope('hello')],
    ['anthropic-messages', anthropicEnvelope('hello')],
    ['gemini', geminiEnvelope('hello')],
  ]

  it('非对象输入一律报结构异常', () => {
    for (const [protocol] of envelopes) {
      expectError(
        () => adapter(protocol).extractText('not an object'),
        ERROR_CODES.aiInvalidJson,
        'error-ai-invalid-json',
      )
      expectError(
        () => adapter(protocol).extractText({}),
        ERROR_CODES.aiInvalidJson,
        'error-ai-invalid-json',
      )
    }
  })

  it('供应商错误 detail 不包含响应 message 文本', () => {
    const error = capture(() => adapter('openai-chat').extractText({
      error: { code: 'server_error', message: 'SECRET MODEL OUTPUT' },
    }))
    expect(error.app.detail ?? '').not.toContain('SECRET MODEL OUTPUT')
    expect(error.app.detail ?? '').not.toContain('message')
  })
})
