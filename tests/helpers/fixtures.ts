import type { WordAiPayload } from '../../src/foundation/types'

export function mwEntry(
  id: string,
  headword: string,
  partOfSpeech: string,
  stems: string[],
  senses: Array<[definition: string, examples?: string[]]> = [],
  options: { shortdef?: string[]; ipa?: string; audio?: string } = {},
): Record<string, unknown> {
  const audio = options.audio ?? 'test001'
  return {
    meta: { id, stems },
    hwi: {
      hw: headword,
      prs: [{ ipa: options.ipa ?? '/test/', sound: { audio } }],
    },
    ...(partOfSpeech ? { fl: partOfSpeech } : {}),
    ...(senses.length
      ? {
          def: [
            {
              sseq: [
                senses.map(([definition, examples]) => [
                  'sense',
                  {
                    dt: [
                      ['text', definition],
                      ...(examples?.length ? [['vis', examples.map(text => ({ t: text }))]] : []),
                    ],
                  },
                ]),
              ],
            },
          ],
        }
      : {}),
    ...(options.shortdef ? { shortdef: options.shortdef } : {}),
  }
}

export const mwWentResponse = [
  mwEntry('went', 'went', '', ['went', 'go']),
  mwEntry('go:1', 'go', 'verb', ['go', 'goes', 'going', 'gone', 'went'], [
    ['{bc}to move or travel to a place', ['We {it}went{/it} home.']],
    ['{bc}to leave a place', ['She {it}went{/it} away.']],
  ]),
  mwEntry('unnoticed', 'unnoticed', 'adjective', ['unnoticed', 'went'], [
    ['not seen or noticed'],
  ]),
  mwEntry('air', 'air', 'noun', ['air', 'went off the air'], [
    ['the invisible mixture of gases'],
  ]),
]

export const mwChildrenResponse = [
  mwEntry('children', 'children', '', ['children']),
  mwEntry('child', 'child', 'noun', ['child', 'children'], [
    ['a young person', ['The {it}children{/it} played.']],
  ]),
  mwEntry('bed', 'bed', 'noun', ['bed', 'put the children to bed'], [
    ['a piece of furniture'],
  ]),
  mwEntry('flower child', 'flower child', 'noun', ['flower child', 'flower children'], [
    ['a hippie'],
  ]),
]

export const mwRunningResponse = [
  mwEntry('running:1', 'running', 'noun', ['running'], [['the activity of running']]),
  mwEntry('running:2', 'running', 'adjective', ['running'], [['operating or flowing']]),
  mwEntry('run:1', 'run', 'verb', ['run', 'ran', 'running', 'runs'], [
    ['to move swiftly', ['She {it}ran{/it}.']],
  ]),
  mwEntry('running back', 'running back', 'noun', ['running back', 'running backs'], [
    ['a football player'],
  ]),
]

export const mwBetterResponse = [
  mwEntry('better:1', 'better', 'adjective', ['better'], [['higher in quality']]),
  mwEntry('good:1', 'good', 'adjective', ['good', 'better', 'best'], [['of high quality']]),
  mwEntry('well:1', 'well', 'adverb', ['well', 'better', 'best'], [['in a good way']]),
  mwEntry('better half', 'better half', 'noun', ['better half', 'better halves'], [
    ['spouse'],
  ]),
]

export const mwSuggestions = ['goo', 'go']

export function wordPayload(overrides: Partial<WordAiPayload> = {}): WordAiPayload {
  return {
    lemma: 'go',
    context_sense_id: 'go:1#0',
    part_of_speech: 'verb',
    meaning_in_context: '去；前往',
    english_definition: 'to move or travel to a place',
    ...overrides,
  }
}

export function chatEnvelope(payload: WordAiPayload | string, finishReason = 'stop'): unknown {
  return {
    choices: [
      {
        message: {
          role: 'assistant',
          content: typeof payload === 'string' ? payload : JSON.stringify(payload),
        },
        finish_reason: finishReason,
      },
    ],
  }
}

export function responsesEnvelope(payload: WordAiPayload | string): unknown {
  return {
    status: 'completed',
    output: [
      {
        type: 'message',
        role: 'assistant',
        status: 'completed',
        content: [
          {
            type: 'output_text',
            text: typeof payload === 'string' ? payload : JSON.stringify(payload),
          },
        ],
      },
    ],
  }
}

export function anthropicEnvelope(payload: WordAiPayload | string): unknown {
  return {
    type: 'message',
    role: 'assistant',
    stop_reason: 'end_turn',
    content: [
      {
        type: 'text',
        text: typeof payload === 'string' ? payload : JSON.stringify(payload),
      },
    ],
  }
}

export function geminiEnvelope(payload: WordAiPayload | string): unknown {
  return {
    candidates: [
      {
        content: {
          parts: [
            {
              text: typeof payload === 'string' ? payload : JSON.stringify(payload),
            },
          ],
        },
        finishReason: 'STOP',
      },
    ],
  }
}

export function sse(data: unknown, event?: string): string {
  const payload = typeof data === 'string' ? data : JSON.stringify(data)
  return `${event ? `event: ${event}\n` : ''}data: ${payload}\n\n`
}

export function chatStreamChunks(deltas: string[], finishReason = 'stop'): string[] {
  return [
    ...deltas.map(delta =>
      sse({ choices: [{ delta: { content: delta }, finish_reason: null }] })),
    sse({ choices: [{ delta: {}, finish_reason: finishReason }] }),
    'data: [DONE]\n\n',
  ]
}

export function responsesStreamChunks(deltas: string[]): string[] {
  return [
    ...deltas.map(delta =>
      sse({ type: 'response.output_text.delta', delta })),
    sse({ type: 'response.completed' }),
  ]
}

export function anthropicStreamChunks(deltas: string[], stopReason = 'end_turn'): string[] {
  return [
    sse({ type: 'message_start', message: { id: 'msg', content: [] } }, 'message_start'),
    ...deltas.map(delta =>
      sse(
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: delta } },
        'content_block_delta',
      )),
    sse({ type: 'message_delta', delta: { stop_reason: stopReason } }, 'message_delta'),
    sse({ type: 'message_stop' }, 'message_stop'),
  ]
}

export function geminiStreamChunks(deltas: string[], finishReason = 'STOP'): string[] {
  return [
    ...deltas.map(delta =>
      sse({ candidates: [{ content: { parts: [{ text: delta }] }, finishReason: null }] })),
    sse({ candidates: [{ content: { parts: [] }, finishReason }] }),
  ]
}

export const streamErrorFrames = {
  chat: sse({ error: { message: 'upstream failure', type: 'server_error' } }),
  responses: sse({ type: 'error', error: { message: 'upstream failure' } }),
  anthropic: sse({ type: 'error', error: { type: 'overloaded_error', message: 'overloaded' } }),
  gemini: sse({ error: { code: 500, message: 'upstream failure' } }),
}
