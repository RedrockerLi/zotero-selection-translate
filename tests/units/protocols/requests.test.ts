import { describe, expect, it } from 'vitest'
import { AI_PROTOCOLS, LIMITS } from '../../../src/foundation/constants'
import type { AiConfig, AiProtocol } from '../../../src/foundation/types'
import { createProtocolRegistry } from '../../../src/units/protocols'

const API_KEY = 'sk-test-123'
const PROMPT = 'Translate the following text into 简体中文.\nText:\nHello world.'
const MAX_TOKENS = { word: 1024, sentence: 8192, test: 64 } as const
const PURPOSES = ['word', 'sentence', 'test'] as const

const CONFIGS: Record<AiProtocol, AiConfig> = {
  'openai-chat': {
    protocol: 'openai-chat',
    baseUrl: 'https://api.openai.com/v1/',
    model: 'gpt-4.1-mini',
    apiKey: API_KEY,
  },
  'openai-responses': {
    protocol: 'openai-responses',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4.1-mini',
    apiKey: API_KEY,
  },
  'anthropic-messages': {
    protocol: 'anthropic-messages',
    baseUrl: 'https://api.anthropic.com/v1/',
    model: 'claude-sonnet-4-20250514',
    apiKey: API_KEY,
  },
  gemini: {
    protocol: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/',
    model: 'gemini-2.5-flash',
    apiKey: API_KEY,
  },
}

function headersFor(protocol: AiProtocol, stream: boolean): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (protocol === 'openai-chat' || protocol === 'openai-responses') {
    headers.Authorization = `Bearer ${API_KEY}`
  }
  else if (protocol === 'anthropic-messages') {
    headers['x-api-key'] = API_KEY
    headers['anthropic-version'] = '2023-06-01'
  }
  else {
    headers['x-goog-api-key'] = API_KEY
  }
  if (stream) headers.Accept = 'text/event-stream'
  return headers
}

function urlFor(protocol: AiProtocol, config: AiConfig, stream: boolean): string {
  const base = config.baseUrl.replace(/\/+$/, '')
  switch (protocol) {
    case 'openai-chat':
      return `${base}/chat/completions`
    case 'openai-responses':
      return `${base}/responses`
    case 'anthropic-messages':
      return `${base}/messages`
    case 'gemini': {
      const model = config.model.replace(/^models\//, '')
      return `${base}/models/${model}${stream ? ':streamGenerateContent?alt=sse' : ':generateContent'}`
    }
  }
}

function bodyFor(
  protocol: AiProtocol,
  config: AiConfig,
  purpose: (typeof PURPOSES)[number],
  stream: boolean,
): Record<string, unknown> {
  const max = MAX_TOKENS[purpose]
  switch (protocol) {
    case 'openai-chat':
      return {
        model: config.model,
        messages: [{ role: 'user', content: PROMPT }],
        max_tokens: max,
        stream,
      }
    case 'openai-responses':
      return {
        model: config.model,
        input: PROMPT,
        max_output_tokens: max,
        stream,
      }
    case 'anthropic-messages':
      return {
        model: config.model,
        max_tokens: max,
        messages: [{ role: 'user', content: PROMPT }],
        stream,
      }
    case 'gemini':
      return {
        contents: [{ parts: [{ text: PROMPT }] }],
        generationConfig: { maxOutputTokens: max },
      }
  }
}

describe('AI 协议请求构造', () => {
  for (const protocol of AI_PROTOCOLS) {
    describe(protocol, () => {
      const adapter = createProtocolRegistry().get(protocol)
      const config = CONFIGS[protocol]

      for (const purpose of PURPOSES) {
        for (const stream of [false, true]) {
          it(`${purpose} ${stream ? '流式' : '非流式'}请求快照`, () => {
            const spec = adapter.buildRequest(config, PROMPT, purpose, stream)
            const expectedBody = bodyFor(protocol, config, purpose, stream)
            expect(spec).toEqual({
              method: 'POST',
              url: urlFor(protocol, config, stream),
              headers: headersFor(protocol, stream),
              body: JSON.stringify(expectedBody),
              responseType: 'text',
              maxResponseBytes: LIMITS.maxResponseBytes,
            })
          })
        }
      }

      it('只使用 user 消息，不使用 system/JSON mode', () => {
        const body = JSON.parse(
          adapter.buildRequest(config, PROMPT, 'word', false).body as string,
        ) as Record<string, unknown>
        expect(body.system).toBeUndefined()
        expect(body.response_format).toBeUndefined()
        expect(body.text).toBeUndefined()
        const messages = body.messages
        if (Array.isArray(messages)) {
          expect(messages).toHaveLength(1)
          expect((messages[0] as Record<string, unknown>).role).toBe('user')
        }
      })
    })
  }

  it('Base URL 去除末尾斜杠并保留已有路径', () => {
    const adapter = createProtocolRegistry().get('openai-chat')
    const spec = adapter.buildRequest(
      {
        protocol: 'openai-chat',
        baseUrl: 'https://proxy.example.com/openai/v1///',
        model: 'model',
        apiKey: 'key',
      },
      PROMPT,
      'word',
      false,
    )
    expect(spec.url).toBe('https://proxy.example.com/openai/v1/chat/completions')
  })

  it('Gemini 去除可选 models/ 前缀并显式携带 alt=sse', () => {
    const adapter = createProtocolRegistry().get('gemini')
    const config: AiConfig = {
      protocol: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      model: 'models/gemini-2.5-flash',
      apiKey: API_KEY,
    }
    expect(adapter.buildRequest(config, PROMPT, 'word', false).url)
      .toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent')
    expect(adapter.buildRequest(config, PROMPT, 'sentence', true).url)
      .toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse')
  })

  it('Gemini 非流式与流式请求体一致，不含供应商专有 stream 字段', () => {
    const adapter = createProtocolRegistry().get('gemini')
    const config = CONFIGS.gemini
    const normal = adapter.buildRequest(config, PROMPT, 'word', false)
    const stream = adapter.buildRequest(config, PROMPT, 'word', true)
    expect(JSON.parse(stream.body as string)).toEqual(JSON.parse(normal.body as string))
    expect((JSON.parse(stream.body as string) as Record<string, unknown>).stream).toBeUndefined()
  })

  it('注册四个协议，未知协议抛错', () => {
    const registry = createProtocolRegistry()
    for (const protocol of AI_PROTOCOLS) {
      expect(registry.get(protocol).protocol).toBe(protocol)
    }
    expect(() => registry.get('unknown' as AiProtocol)).toThrow()
    expect(() => registry.get('__proto__' as AiProtocol)).toThrow()
    expect(() => registry.get('constructor' as AiProtocol)).toThrow()
  })
})
