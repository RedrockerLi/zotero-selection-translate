import { vi } from 'vitest'
import type { CardView, CardViewCallbacks } from '../../../src/foundation/interfaces'
import type { L10nKey } from '../../../src/foundation/l10n'
import type {
  CardNote,
  CardState,
  ErrorShape,
} from '../../../src/foundation/types'
import { createCardViewFactory } from '../../../src/units/card-view'
import { createFakeLocalizer } from '../../helpers/fake-localizer'
import { createReaderDoc } from '../../helpers/reader-dom'

export type MockCallbacks = {
  [K in keyof CardViewCallbacks]: ReturnType<typeof vi.fn>
}

export interface CardHarness {
  doc: Document
  card: CardView
  callbacks: MockCallbacks
  localizer: ReturnType<typeof createFakeLocalizer>
}

export function wordState(overrides: Partial<CardState> = {}): CardState {
  return baseState('word', overrides)
}

export function sentenceState(overrides: Partial<CardState> = {}): CardState {
  return baseState('sentence', overrides)
}

function baseState(branch: CardState['branch'], overrides: Partial<CardState>): CardState {
  return {
    branch,
    phase: branch === 'word' ? 'word-dict-loading' : 'sentence-connecting',
    titleKey: 'card-title-translate',
    titleText: undefined,
    originalWord: undefined,
    showOriginal: false,
    partOfSpeech: undefined,
    ipa: undefined,
    audioUrl: undefined,
    meaningInContext: undefined,
    englishDefinition: undefined,
    translation: '',
    notes: [],
    statusKey: undefined,
    error: undefined,
    canRetry: false,
    canOpenSettings: false,
    busy: false,
    streaming: false,
    usedDictionary: false,
    ...overrides,
  }
}

export function note(
  key: L10nKey,
  tone?: CardNote['tone'],
): CardNote {
  return tone ? { key, tone } : { key }
}

export function cardError(overrides: Partial<ErrorShape> = {}): ErrorShape {
  return {
    stage: 'ai',
    code: 'ai-network',
    retryable: true,
    retryScope: 'ai',
    messageKey: 'error-ai-network',
    ...overrides,
  }
}

export function setupCard(
  localizerOverrides: Partial<Record<L10nKey, string>> = {},
  html = '<!doctype html><html><head></head><body></body></html>',
): CardHarness {
  const { doc } = createReaderDoc(html)
  const localizer = createFakeLocalizer(localizerOverrides)
  const callbacks: MockCallbacks = {
    onClose: vi.fn(),
    onRetry: vi.fn(),
    onOpenSettings: vi.fn(),
    onPronounce: vi.fn(),
  }
  const factory = createCardViewFactory({ localizer })
  const card = factory.create(doc, callbacks)
  card.mount()
  return { doc, card, callbacks, localizer }
}

export function role(card: CardHarness['card'], name: string): HTMLElement {
  const element = card.getElement().querySelector(`[data-ztr-role="${name}"]`)
  if (!element) throw new Error(`missing data-ztr-role=${name}`)
  return element as HTMLElement
}

export function roles(card: CardHarness['card'], name: string): HTMLElement[] {
  return Array.from(
    card.getElement().querySelectorAll(`[data-ztr-role="${name}"]`),
  ) as HTMLElement[]
}

export function action(card: CardHarness['card'], name: string): HTMLButtonElement {
  const element = card.getElement().querySelector(`[data-ztr-action="${name}"]`)
  if (!element) throw new Error(`missing data-ztr-action=${name}`)
  return element as HTMLButtonElement
}

export function bodyElement(card: CardHarness['card']): HTMLElement {
  const element = card.getElement().querySelector('.zt-card-body')
  if (!element) throw new Error('missing .zt-card-body')
  return element as HTMLElement
}

/** 模拟浏览器布局：jsdom 不做排版，用固定指标验证滚动上限逻辑。 */
export function setScrollMetrics(
  element: HTMLElement,
  metrics: { clientHeight: number; scrollHeight: number; scrollTop?: number },
): void {
  Object.defineProperty(element, 'clientHeight', {
    configurable: true,
    value: metrics.clientHeight,
  })
  Object.defineProperty(element, 'scrollHeight', {
    configurable: true,
    value: metrics.scrollHeight,
  })
  if (metrics.scrollTop !== undefined) element.scrollTop = metrics.scrollTop
}

export function isVisible(element: HTMLElement): boolean {
  let current: HTMLElement | null = element
  while (current) {
    if (current.hidden) return false
    current = current.parentElement
  }
  return true
}
