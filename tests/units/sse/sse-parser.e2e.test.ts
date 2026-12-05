import { describe, expect, it } from 'vitest'
import type { SseEvent } from '../../../src/foundation/types'
import { createSseParser } from '../../../src/units/sse'
import { chatStreamChunks } from '../../helpers/fixtures'

const deltas = ['The ', 'quick ', '中文', '🌏', 'a: b', 'line\nbreak', '  spaced  ']

const fixtureChunks = chatStreamChunks(deltas)

const expectedEvents: SseEvent[] = [
  ...deltas.map(content => ({
    data: JSON.stringify({ choices: [{ delta: { content }, finish_reason: null }] }),
  })),
  {
    data: JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }),
  },
  { data: '[DONE]' },
]

function collect(chunks: string[]): SseEvent[] {
  const parser = createSseParser()
  const events: SseEvent[] = []
  for (const chunk of chunks) events.push(...parser.feed(chunk))
  events.push(...parser.end())
  return events
}

function createRandom(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let value = state
    value = Math.imul(value ^ (value >>> 15), value | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
}

function sliceRandomly(text: string, random: () => number): string[] {
  const chunks: string[] = []
  let index = 0
  while (index < text.length) {
    const size = 1 + Math.floor(random() * 9)
    chunks.push(text.slice(index, index + size))
    index += size
  }
  return chunks
}

function deltaContents(events: SseEvent[]): Array<string | undefined> {
  return events.slice(0, deltas.length).map(event => {
    const parsed = JSON.parse(event.data) as {
      choices: Array<{ delta: { content?: string } }>
    }
    return parsed.choices[0].delta.content
  })
}

describe('SSE parser unit e2e', () => {
  it('parses joined chat stream chunks into the exact event sequence', () => {
    const events = collect([fixtureChunks.join('')])

    expect(events).toEqual(expectedEvents)
    expect(events).toHaveLength(deltas.length + 2)
    expect(deltaContents(events)).toEqual(deltas)
    expect(events[events.length - 1]).toEqual({ data: '[DONE]' })
  })

  it('produces identical events when fed one UTF-16 code unit at a time', () => {
    const stream = fixtureChunks.join('')
    const chunks = Array.from({ length: stream.length }, (_, index) =>
      stream.slice(index, index + 1),
    )

    const events = collect(chunks)

    expect(events).toEqual(expectedEvents)
    expect(deltaContents(events)).toEqual(deltas)
  })

  it('produces identical events for deterministic random slices', () => {
    const stream = fixtureChunks.join('')

    for (const seed of [1, 7, 42, 2026]) {
      const events = collect(sliceRandomly(stream, createRandom(seed)))
      expect(events).toEqual(expectedEvents)
      expect(deltaContents(events)).toEqual(deltas)
    }
  })
})
