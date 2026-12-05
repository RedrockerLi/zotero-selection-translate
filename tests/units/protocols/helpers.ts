import type { StreamDecoder, StreamSignal } from '../../../src/foundation/interfaces'
import type { SseEvent } from '../../../src/foundation/types'

/**
 * Minimal SSE reader for protocol tests. Splits fixture text into frames and
 * forwards `event:`/`data:` fields; production parsing is owned by the SSE
 * unit and is not a dependency here.
 */
export function parseSseText(text: string): SseEvent[] {
  const events: SseEvent[] = []
  const normalized = text.replace(/\r\n/g, '\n')
  for (const frame of normalized.split('\n\n')) {
    if (!frame.trim()) continue
    const data: string[] = []
    let eventName: string | undefined
    for (const line of frame.split('\n')) {
      if (!line || line.startsWith(':')) continue
      const separator = line.indexOf(':')
      const field = separator === -1 ? line : line.slice(0, separator)
      let value = separator === -1 ? '' : line.slice(separator + 1)
      if (value.startsWith(' ')) value = value.slice(1)
      if (field === 'data') data.push(value)
      else if (field === 'event') eventName = value
    }
    if (!data.length && eventName === undefined) continue
    events.push({
      data: data.join('\n'),
      ...(eventName === undefined ? {} : { event: eventName }),
    })
  }
  return events
}

/** Push every frame from the chunk list; returns each push's signals. */
export function pushChunks(
  decoder: StreamDecoder,
  chunks: readonly string[],
): StreamSignal[][] {
  const results: StreamSignal[][] = []
  for (const chunk of chunks) {
    for (const event of parseSseText(chunk)) {
      results.push(decoder.push(event))
    }
  }
  return results
}

/** Push all fixtures, then call end() like a normally closed stream. */
export function collectSignals(
  decoder: StreamDecoder,
  chunks: readonly string[],
): StreamSignal[] {
  const signals = pushChunks(decoder, chunks).flat()
  signals.push(...decoder.end())
  return signals
}

export function deltaText(signals: readonly StreamSignal[]): string {
  return signals
    .filter((signal): signal is Extract<StreamSignal, { kind: 'delta' }> => signal.kind === 'delta')
    .map(signal => signal.text)
    .join('')
}

export function deltaPieces(signals: readonly StreamSignal[]): string[] {
  return signals
    .filter((signal): signal is Extract<StreamSignal, { kind: 'delta' }> => signal.kind === 'delta')
    .map(signal => signal.text)
}

export function kinds(signals: readonly StreamSignal[]): string[] {
  return signals.map(signal => signal.kind)
}
