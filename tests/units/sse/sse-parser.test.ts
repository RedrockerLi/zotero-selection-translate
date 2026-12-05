import { describe, expect, it } from 'vitest'
import { LIMITS } from '../../../src/foundation/constants'
import { PluginError } from '../../../src/foundation/errors'
import type { SseEvent } from '../../../src/foundation/types'
import { createSseParser } from '../../../src/units/sse'

function parseAll(chunks: string[]): SseEvent[] {
  const parser = createSseParser()
  const events: SseEvent[] = []
  for (const chunk of chunks) events.push(...parser.feed(chunk))
  events.push(...parser.end())
  return events
}

function parseWithSingleCut(stream: string): SseEvent[][] {
  const results: SseEvent[][] = []
  for (let index = 0; index <= stream.length; index += 1) {
    results.push(parseAll([stream.slice(0, index), stream.slice(index)]))
  }
  return results
}

describe('SSE frame parser', () => {
  describe('frame and field parsing', () => {
    it('parses one data frame', () => {
      expect(parseAll(['data: hello\n\n'])).toEqual([{ data: 'hello' }])
    })

    it('parses multiple events contained in a single chunk', () => {
      expect(parseAll(['data: one\n\ndata: two\n\ndata: three\n\n'])).toEqual([
        { data: 'one' },
        { data: 'two' },
        { data: 'three' },
      ])
    })

    it('joins multiple data lines with newlines', () => {
      expect(parseAll(['data: line 1\ndata: line 2\ndata: line 3\n\n'])).toEqual([
        { data: 'line 1\nline 2\nline 3' },
      ])
    })

    it('keeps colons inside data values', () => {
      expect(parseAll(['data: {"text":"a: b:c"}\n\n'])).toEqual([
        { data: '{"text":"a: b:c"}' },
      ])
    })

    it('strips at most one leading space from field values', () => {
      expect(parseAll(['data:hello\n\ndata: hello\n\ndata:  hello\n\n'])).toEqual([
        { data: 'hello' },
        { data: 'hello' },
        { data: ' hello' },
      ])
    })

    it('parses CRLF frames', () => {
      expect(parseAll(['data: hello\r\n\r\n'])).toEqual([{ data: 'hello' }])
    })

    it('treats mixed LF and CRLF blank lines as frame boundaries', () => {
      expect(parseAll(['data: one\n\r\ndata: two\r\n\n'])).toEqual([
        { data: 'one' },
        { data: 'two' },
      ])
    })

    it('parses bare CR line and frame terminators', () => {
      expect(parseAll(['data: one\r\rdata: two\r\r'])).toEqual([
        { data: 'one' },
        { data: 'two' },
      ])
    })

    it('ignores one leading BOM', () => {
      expect(parseAll(['\uFEFFdata: hello\n\n'])).toEqual([{ data: 'hello' }])
    })

    it('ignores a BOM that arrives in its own chunk', () => {
      const parser = createSseParser()
      expect(parser.feed('\uFEFF')).toEqual([])
      expect(parser.feed('data: hello\n\n')).toEqual([{ data: 'hello' }])
    })

    it('omits an empty event name', () => {
      expect(parseAll(['event:\ndata: x\n\nevent: named\ndata: y\n\n'])).toEqual([
        { data: 'x' },
        { event: 'named', data: 'y' },
      ])
    })

    it('ignores comments, id and retry but records the event name', () => {
      const stream = ': keep-alive\nid: 42\nretry: 1500\nevent: message\ndata: payload\n\n'
      expect(parseAll([stream])).toEqual([{ event: 'message', data: 'payload' }])
    })

    it('does not dispatch comment-only frames', () => {
      expect(parseAll([': ping\n\n: pong\n\ndata: x\n\n'])).toEqual([{ data: 'x' }])
    })

    it('does not emit id or retry fields on the event', () => {
      const [event] = parseAll(['id: 9\nretry: 100\ndata: x\n\n'])
      expect(event).toEqual({ data: 'x' })
      expect(event).not.toHaveProperty('id')
      expect(event).not.toHaveProperty('retry')
    })

    it('dispatches empty data values', () => {
      expect(parseAll(['data:\n\ndata: \n\n'])).toEqual([{ data: '' }, { data: '' }])
    })

    it('resets the event name after each frame', () => {
      expect(parseAll(['event: first\ndata: 1\n\ndata: 2\n\n'])).toEqual([
        { event: 'first', data: '1' },
        { data: '2' },
      ])
    })

    it('interleaves ignored fields between data lines', () => {
      expect(parseAll(['data: a\nid: 1\ndata: b\n: note\ndata: c\n\n'])).toEqual([
        { data: 'a\nb\nc' },
      ])
    })

    it('ignores empty chunks', () => {
      const parser = createSseParser()
      expect(parser.feed('')).toEqual([])
      expect(parser.feed('data: x\n\n')).toEqual([{ data: 'x' }])
    })
  })

  describe('chunk boundaries', () => {
    it('produces identical events for every single split point', () => {
      const stream =
        'event: update\r\nid: 7\r\ndata: alpha\r\ndata: beta: gamma\r\n\r\ndata: 中文🌏\n\n'
      const expected: SseEvent[] = [
        { event: 'update', data: 'alpha\nbeta: gamma' },
        { data: '中文🌏' },
      ]
      expect(parseAll([stream])).toEqual(expected)
      for (const result of parseWithSingleCut(stream)) {
        expect(result).toEqual(expected)
      }
    })

    it('handles a CRLF pair split across chunks', () => {
      const parser = createSseParser()
      expect(parser.feed('data: hello\r')).toEqual([])
      expect(parser.feed('\n\r')).toEqual([])
      expect(parser.feed('\n')).toEqual([{ data: 'hello' }])
    })

    it('dispatches an event only after its terminating blank line arrives', () => {
      const parser = createSseParser()
      expect(parser.feed('data: one\n')).toEqual([])
      expect(parser.feed('\n')).toEqual([{ data: 'one' }])
    })

    it('handles a frame split between two feeds', () => {
      const parser = createSseParser()
      expect(parser.feed('data: one\n\ndata: tw')).toEqual([{ data: 'one' }])
      expect(parser.feed('o\n\n')).toEqual([{ data: 'two' }])
    })

    it('preserves multi-byte text split at any code-unit boundary', () => {
      const stream = 'data: 中文，世界🌏\n\ndata: 第二帧\n\n'
      const expected: SseEvent[] = [{ data: '中文，世界🌏' }, { data: '第二帧' }]
      expect(parseAll([stream])).toEqual(expected)
      for (const result of parseWithSingleCut(stream)) {
        expect(result).toEqual(expected)
      }
    })
  })

  describe('end of stream', () => {
    it('flushes an unterminated tail frame on end', () => {
      const parser = createSseParser()
      expect(parser.feed('data: tail')).toEqual([])
      expect(parser.end()).toEqual([{ data: 'tail' }])
    })

    it('flushes complete frames first and then the tail frame', () => {
      const parser = createSseParser()
      expect(parser.feed('data: one\n\ndata: two')).toEqual([{ data: 'one' }])
      expect(parser.end()).toEqual([{ data: 'two' }])
    })

    it('flushes a CRLF tail frame', () => {
      const parser = createSseParser()
      expect(parser.feed('event: e\r\ndata: a\r\ndata: b\r\n')).toEqual([])
      expect(parser.end()).toEqual([{ event: 'e', data: 'a\nb' }])
    })

    it('does not dispatch a tail frame without data lines', () => {
      const parser = createSseParser()
      expect(parser.feed('event: ping\n: note')).toEqual([])
      expect(parser.end()).toEqual([])
    })

    it('ignores feed and repeated end calls after the stream ended', () => {
      const parser = createSseParser()
      expect(parser.end()).toEqual([])
      expect(parser.feed('data: late\n\n')).toEqual([])
      expect(parser.end()).toEqual([])
    })
  })

  describe('response size limit', () => {
    it('allows a response exactly at the limit', () => {
      const parser = createSseParser()
      expect(() => parser.feed(':'.repeat(LIMITS.maxStreamBytes))).not.toThrow()
      expect(parser.end()).toEqual([])
    })

    it('throws when a single chunk exceeds the limit', () => {
      const parser = createSseParser()
      const oversize = 'x'.repeat(LIMITS.maxStreamBytes + 1)
      expect(() => parser.feed(oversize)).toThrow(PluginError)
    })

    it('throws when the cumulative response exceeds the limit', () => {
      const parser = createSseParser()
      parser.feed('a'.repeat(LIMITS.maxStreamBytes))
      expect(() => parser.feed('b')).toThrow(PluginError)
    })

    it('counts a surrogate pair split across chunks as four bytes', () => {
      const parser = createSseParser()
      const text = '🌏'.repeat(LIMITS.maxStreamBytes / 4)
      const cut = 1001
      expect(() => parser.feed(text.slice(0, cut))).not.toThrow()
      expect(() => parser.feed(text.slice(cut))).not.toThrow()
      expect(() => parser.feed('x')).toThrow(PluginError)
    })

    it('reports ai-response-too-large with the stream stage', () => {
      const parser = createSseParser()
      let caught: unknown
      try {
        parser.feed('x'.repeat(LIMITS.maxStreamBytes + 1))
      } catch (error) {
        caught = error
      }
      expect(caught).toBeInstanceOf(PluginError)
      const app = (caught as PluginError).app
      expect(app.stage).toBe('stream')
      expect(app.code).toBe('ai-response-too-large')
      expect(app.messageKey).toBe('error-ai-response-too-large')
    })
  })
})
