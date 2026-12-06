import { afterEach, describe, expect, it, vi } from 'vitest'
import { LIMITS } from '../../../src/foundation/constants'
import {
  createAbortController,
  describeError,
  messageOf,
} from '../../../src/foundation/util'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('createAbortController', () => {
  it('uses a live Zotero window when the sandbox has no AbortController', () => {
    const Original = globalThis.AbortController
    vi.stubGlobal('AbortController', undefined)
    vi.stubGlobal('Services', undefined)
    vi.stubGlobal('Zotero', {
      getMainWindow: () => ({ AbortController: Original }),
    })

    const controller = createAbortController()

    expect(controller).toBeInstanceOf(Original)
    expect(controller.signal.aborted).toBe(false)
  })

  it('checks every main window before the hidden window', () => {
    const Original = globalThis.AbortController
    vi.stubGlobal('AbortController', undefined)
    vi.stubGlobal('Services', undefined)
    vi.stubGlobal('Zotero', {
      getMainWindow: () => null,
      getMainWindows: () => [null, { AbortController: Original }],
    })

    expect(createAbortController()).toBeInstanceOf(Original)
  })

  it('reports a clear error when no window exposes AbortController', () => {
    vi.stubGlobal('AbortController', undefined)
    vi.stubGlobal('Services', undefined)
    vi.stubGlobal('Zotero', { getMainWindow: () => null })

    expect(() => createAbortController()).toThrow('AbortController is unavailable')
  })
})

describe('message resolution', () => {
  it('reads message and name from cross-compartment error-like objects', () => {
    expect(messageOf({
      name: 'ReferenceError',
      message: 'responseCharset is not defined',
    })).toBe('responseCharset is not defined')
    expect(messageOf({ name: 'TimeoutException' })).toBe('TimeoutException')
  })

  it('redacts credentials and truncates details', () => {
    const text = describeError(new Error(
      'GET https://api.example/x?key=SECRET&a=1 '
      + 'Authorization: Bearer TOKEN {"api_key":"ABC"}',
    ))

    expect(text).not.toContain('SECRET')
    expect(text).not.toContain('TOKEN')
    expect(text).not.toContain('ABC')
    expect(text).toContain('***')
    expect(describeError(new Error('x'.repeat(500)))).toHaveLength(
      LIMITS.maxDetailChars,
    )
  })
})
