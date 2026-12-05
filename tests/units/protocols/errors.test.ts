import { describe, expect, it } from 'vitest'
import { ERROR_CODES, LIMITS } from '../../../src/foundation/constants'
import { PluginError } from '../../../src/foundation/errors'
import {
  classifyProviderError,
  createAiError,
  mapHttpStatus,
  providerError,
} from '../../../src/units/protocols'

function expectStatus(
  status: number,
  code: string,
  messageKey: string,
  retryable: boolean,
): PluginError {
  const error = mapHttpStatus(status)
  expect(error).toBeInstanceOf(PluginError)
  expect(error?.app.code).toBe(code)
  expect(error?.app.messageKey).toBe(messageKey)
  expect(error?.app.retryable).toBe(retryable)
  expect(error?.app.retryScope).toBe('ai')
  return error as PluginError
}

describe('HTTP 状态映射', () => {
  it('2xx 不产生错误', () => {
    expect(mapHttpStatus(200)).toBeNull()
    expect(mapHttpStatus(204)).toBeNull()
    expect(mapHttpStatus(299)).toBeNull()
  })

  it('401/403 映射为认证错误', () => {
    expectStatus(401, ERROR_CODES.aiAuth, 'error-ai-auth', true)
    expectStatus(403, ERROR_CODES.aiAuth, 'error-ai-auth', true)
  })

  it('429 映射为限流错误', () => {
    expectStatus(429, ERROR_CODES.aiRateLimit, 'error-ai-rate-limit', true)
  })

  it('5xx 映射为服务端错误', () => {
    expectStatus(500, ERROR_CODES.aiServer, 'error-ai-server', true)
    expectStatus(503, ERROR_CODES.aiServer, 'error-ai-server', true)
    expectStatus(599, ERROR_CODES.aiServer, 'error-ai-server', true)
  })

  it('3xx 视为拒绝重定向的服务端错误', () => {
    const error = expectStatus(302, ERROR_CODES.aiServer, 'error-ai-server', true)
    expect(error.app.detail).toContain('redirect')
  })

  it('其他非 2xx 归为服务端错误', () => {
    expectStatus(400, ERROR_CODES.aiServer, 'error-ai-server', true)
    expectStatus(404, ERROR_CODES.aiServer, 'error-ai-server', true)
  })

  it('缺失状态映射为网络错误', () => {
    expectStatus(0, ERROR_CODES.aiNetwork, 'error-ai-network', true)
    expectStatus(-1, ERROR_CODES.aiNetwork, 'error-ai-network', true)
    expectStatus(Number.NaN, ERROR_CODES.aiNetwork, 'error-ai-network', true)
  })
})

describe('供应商错误帧分类', () => {
  it('按状态码分类', () => {
    expect(classifyProviderError({ status: 401 }).kind).toBe('auth')
    expect(classifyProviderError({ status: '403' }).kind).toBe('auth')
    expect(classifyProviderError({ code: 429 }).kind).toBe('rate-limit')
    expect(classifyProviderError({ code: '500' }).kind).toBe('server')
    expect(classifyProviderError({ code: 400 }).kind).toBe('invalid-json')
  })

  it('按类型/代码文本分类', () => {
    expect(classifyProviderError({ type: 'authentication_error' }).kind).toBe('auth')
    expect(classifyProviderError({ code: 'invalid_api_key', type: 'invalid_request_error' }).kind)
      .toBe('auth')
    expect(classifyProviderError({ type: 'rate_limit_exceeded' }).kind).toBe('rate-limit')
    expect(classifyProviderError({ code: 'insufficient_quota' }).kind).toBe('rate-limit')
    expect(classifyProviderError({ type: 'overloaded_error' }).kind).toBe('server')
    expect(classifyProviderError({ type: 'invalid_request_error' }).kind).toBe('invalid-json')
  })

  it('无法判断时按服务端错误处理', () => {
    expect(classifyProviderError({}).kind).toBe('server')
    expect(classifyProviderError('boom').kind).toBe('server')
  })

  it('detail 不包含供应商 message 文本', () => {
    const error = providerError({
      code: 'server_error',
      message: 'SECRET MODEL OUTPUT AND PROMPT',
    })
    expect(error.app.detail).toBe('server_error')
    expect(error.app.detail ?? '').not.toContain('SECRET')
    expect(error.app.detail ?? '').not.toContain('MODEL')
  })

  it('detail 压缩换行并限制长度', () => {
    const error = providerError({
      type: `server_\n${'x'.repeat(LIMITS.maxDetailChars * 2)}`,
    })
    const detail = error.app.detail ?? ''
    expect(detail.length).toBeLessThanOrEqual(LIMITS.maxDetailChars)
    expect(detail).not.toContain('\n')
  })

  it('providerError 复用统一 code/messageKey 与重试标记', () => {
    const auth = providerError({ status: 401 })
    expect(auth.app.code).toBe(ERROR_CODES.aiAuth)
    expect(auth.app.messageKey).toBe('error-ai-auth')
    expect(auth.app.retryable).toBe(true)
    expect(auth.app.retryScope).toBe('ai')

    const truncated = createAiError('truncated', 'stream', 'finish_reason=length')
    expect(truncated.app.code).toBe(ERROR_CODES.aiTruncated)
    expect(truncated.app.messageKey).toBe('error-ai-truncated')
    expect(truncated.app.stage).toBe('stream')
    expect(truncated.app.retryable).toBe(true)

    const unavailable = createAiError('stream-unavailable')
    expect(unavailable.app.code).toBe(ERROR_CODES.aiStreamUnavailable)
    expect(unavailable.app.messageKey).toBe('error-ai-stream-unavailable')
    expect(unavailable.app.retryable).toBe(false)
    expect(unavailable.app.retryScope).toBe('none')
  })
})
