import type { L10nKey } from '../../../src/foundation/l10n'
import type {
  DictionaryLookup,
  DictionaryResult,
  DictionaryStatus,
  ErrorShape,
  WordResult,
} from '../../../src/foundation/types'

const NOTE_BY_STATUS: Partial<Record<DictionaryStatus, L10nKey>> = {
  'not-configured': 'note-dictionary-no-key',
  'no-entry': 'note-dictionary-no-entry',
  'stale-cache': 'note-dictionary-stale',
  timeout: 'note-dictionary-timeout',
  network: 'note-dictionary-unavailable',
  auth: 'note-dictionary-auth',
  'rate-limit': 'note-dictionary-rate',
  'invalid-response': 'note-dictionary-invalid',
  'cache-error': 'note-dictionary-unavailable',
}

const RETRYABLE_BY_STATUS: Partial<Record<DictionaryStatus, boolean>> = {
  auth: true,
  timeout: true,
  network: true,
  'rate-limit': true,
  'invalid-response': true,
  'cache-error': true,
}

export function lookupFixture(): DictionaryLookup {
  return {
    query: 'went',
    candidates: [
      {
        entryId: 'go:1',
        lemma: 'go',
        partOfSpeech: 'verb',
        ipa: '/ɡoʊ/',
        audio: 'go001',
        senses: [{ id: 'go:1#0', definition: 'to move or travel to a place' }],
      },
    ],
    fetchedAt: 1_700_000_000_000,
  }
}

export function dictionaryResultFixture(
  status: DictionaryStatus = 'hit',
  overrides: Partial<DictionaryResult> = {},
): DictionaryResult {
  const available = status === 'hit' || status === 'stale-cache'
  return {
    status,
    available,
    lookup: available ? lookupFixture() : null,
    retryable: RETRYABLE_BY_STATUS[status] ?? false,
    source: status === 'hit'
      ? 'network'
      : status === 'stale-cache'
        ? 'stale-cache'
        : 'none',
    messageKey: NOTE_BY_STATUS[status] ?? 'card-status-dictionary-stale',
    ...overrides,
  }
}

export function wordResultFixture(overrides: Partial<WordResult> = {}): WordResult {
  return {
    word: 'went',
    displayWord: 'went.',
    lemma: 'go',
    partOfSpeech: 'verb',
    ipa: '/ɡoʊ/',
    audioUrl: 'https://media.example/audio/go001.mp3',
    meaningInContext: '',
    englishDefinition: 'to move or travel to a place',
    dictionaryStatus: 'hit',
    usedDictionary: true,
    diagnostics: [],
    ...overrides,
  }
}

export function errorFixture(overrides: Partial<ErrorShape> = {}): ErrorShape {
  return {
    stage: 'ai',
    code: 'ai-network',
    retryable: true,
    retryScope: 'ai',
    messageKey: 'error-ai-network',
    ...overrides,
  }
}
