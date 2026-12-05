import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { JSDOM } from 'jsdom'
import {
  initPreferencesPane,
  type PreferencesPaneHandle,
} from '../../../src/units/preferences/preferences'
import {
  createFakeApi,
  createFakeL10n,
  type FakeApiOptions,
  type FakeL10nCalls,
  type FakePreferencesApi,
} from './fakes'

const PANE_PATH = fileURLToPath(
  new URL('../../../src/static/content/preferences.xhtml', import.meta.url),
)

export const PANE_XHTML = readFileSync(PANE_PATH, 'utf8')

export interface LoadedPane {
  dom: JSDOM
  document: Document
  window: Window
  api: FakePreferencesApi
  handle: PreferencesPaneHandle
  l10nCalls: FakeL10nCalls | null
}

export interface LoadPaneOptions extends FakeApiOptions {
  api?: FakePreferencesApi
  html?: string
  installL10n?: boolean
  beforeInit?: (document: Document, window: Window) => void
}

export async function loadPane(options: LoadPaneOptions = {}): Promise<LoadedPane> {
  const dom = new JSDOM(options.html ?? PANE_XHTML, {
    contentType: 'application/xhtml+xml',
    url: 'chrome://zotero/content/preferences.xhtml',
  })
  const document = dom.window.document
  const window = dom.window as unknown as Window
  const api = options.api ?? createFakeApi(options)
  let l10nCalls: FakeL10nCalls | null = null

  if (options.installL10n !== false) {
    const fake = createFakeL10n()
    l10nCalls = fake.calls
    Object.defineProperty(document, 'l10n', {
      value: fake.l10n,
      configurable: true,
      writable: true,
    })
  }

  options.beforeInit?.(document, window)

  const handle = await initPreferencesPane({ document, window, api })
  if (!handle) throw new Error('preferences pane did not initialize')

  return { dom, document, window, api, handle, l10nCalls }
}

export function byId<T extends Element = Element>(
  document: Document,
  id: string,
): T {
  const element = document.getElementById(id) as T | null
  if (!element) throw new Error(`missing element #${id}`)
  return element
}

export function textOf(document: Document, id: string): string {
  return byId(document, id).textContent ?? ''
}

function eventView(window: Window): Window & typeof globalThis {
  return window as unknown as Window & typeof globalThis
}

export function fireChange(window: Window, element: Element): void {
  element.dispatchEvent(new (eventView(window).Event)('change', { bubbles: true }))
}

export function fireInput(window: Window, element: Element): void {
  element.dispatchEvent(new (eventView(window).Event)('input', { bubbles: true }))
}

export function click(window: Window, element: Element): void {
  element.dispatchEvent(new (eventView(window).MouseEvent)('click', {
    bubbles: true,
    cancelable: true,
  }))
}

export function stubConfirm(window: Window, value: boolean): void {
  Object.defineProperty(window, 'confirm', {
    configurable: true,
    writable: true,
    value: () => value,
  })
}

export function isVisible(element: Element): boolean {
  return !element.hasAttribute('hidden')
}

export async function flushAsync(rounds = 4): Promise<void> {
  for (let index = 0; index < rounds; index += 1) {
    await new Promise(resolve => setTimeout(resolve, 0))
  }
}

export function closePane(pane: LoadedPane): void {
  pane.handle.destroy()
  pane.dom.window.close()
}
