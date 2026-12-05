import { describe, expect, it } from 'vitest'
import type { AiConfig, AiProtocol } from '../../../src/foundation/types'
import {
  anthropicEnvelope,
  anthropicStreamChunks,
  chatEnvelope,
  chatStreamChunks,
  geminiEnvelope,
  geminiStreamChunks,
  responsesEnvelope,
  responsesStreamChunks,
  wordPayload,
} from '../../helpers/fixtures'
import { createProtocolRegistry } from '../../../src/units/protocols'
import { collectSignals, deltaText, kinds } from './helpers'

const PROTOCOL_URLS: Record<AiProtocol, string> = {
  'openai-chat': 'https://api.example.test/v1/chat/completions',
  'openai-responses': 'https://api.example.test/v1/responses',
  'anthropic-messages': 'https://api.example.test/v1/messages',
  gemini: 'https://api.example.test/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse',
}

function configFor(protocol: AiProtocol): AiConfig {
  return {
    protocol,
    baseUrl: protocol === 'gemini'
      ? 'https://api.example.test/v1beta/'
      : 'https://api.example.test/v1/',
    model: protocol === 'gemini' ? 'models/gemini-2.5-flash' : 'model-1',
    apiKey: 'test-key',
  }
}

describe('协议适配完整流程', () => {
  it('四个协议的非流式响应都能还原单词 JSON', () => {
    const payload = wordPayload()
    const envelopes: Record<AiProtocol, unknown> = {
      'openai-chat': chatEnvelope(payload),
      'openai-responses': responsesEnvelope(payload),
      'anthropic-messages': anthropicEnvelope(payload),
      gemini: geminiEnvelope(payload),
    }
    const registry = createProtocolRegistry()
    for (const protocol of Object.keys(envelopes) as AiProtocol[]) {
      const adapter = registry.get(protocol)
      const request = adapter.buildRequest(configFor(protocol), 'prompt', 'word', false)
      expect(request.method).toBe('POST')
      expect(() => JSON.parse(request.body as string)).not.toThrow()
      expect(adapter.extractText(envelopes[protocol])).toEqual({
        text: JSON.stringify(payload),
        truncated: false,
      })
    }
  })

  it('四个协议的流式响应都能还原句子译文', () => {
    const chunks: Record<AiProtocol, string[]> = {
      'openai-chat': chatStreamChunks(['你好', '，世界']),
      'openai-responses': responsesStreamChunks(['你好', '，世界']),
      'anthropic-messages': anthropicStreamChunks(['你好', '，世界']),
      gemini: geminiStreamChunks(['你好', '，世界']),
    }
    const registry = createProtocolRegistry()
    for (const protocol of Object.keys(chunks) as AiProtocol[]) {
      const adapter = registry.get(protocol)
      const request = adapter.buildRequest(configFor(protocol), 'prompt', 'sentence', true)
      expect(request.url).toBe(PROTOCOL_URLS[protocol])
      expect(request.headers?.Accept).toBe('text/event-stream')
      const signals = collectSignals(adapter.createStreamDecoder(), chunks[protocol])
      expect(deltaText(signals)).toBe('你好，世界')
      expect(kinds(signals)).toEqual(['delta', 'delta', 'done'])
    }
  })
})
