import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { JSDOM } from 'jsdom'
import { FakeHttp } from '../helpers/fake-http'
import {
  createReaderDoc,
  createPopupAppend,
  standardReaderPopupHtml,
  standardViewerHtml,
  stubRangeRects,
  selectText,
  rect,
  type ViewerFixture,
} from '../helpers/reader-dom'
import type { FakeZoteroOptions } from '../helpers/fake-zotero'
import { createFakeZotero } from '../helpers/fake-zotero'

export interface PluginHostOptions {
  distDir: string
  dataDir: string
  prefs?: Record<string, unknown>
  http?: FakeHttp
  secureStore?: FakeZoteroOptions['secureStore']
  locale?: string
}

export interface PluginHost {
  context: vm.Context
  host: ReturnType<typeof createFakeZotero>
  start(): Promise<void>
  shutdown(): Promise<void>
  uninstall(): Promise<void>
  evaluate(source: string): unknown
}

/** Loads the built bootstrap/main bundles into a vm context with fake Zotero APIs. */
export async function createPluginHost(options: PluginHostOptions): Promise<PluginHost> {
  const distDir = path.resolve(options.distDir)
  let context: vm.Context
  const host = createFakeZotero({
    dataDir: options.dataDir,
    prefs: options.prefs,
    http: options.http,
    secureStore: options.secureStore,
    locale: options.locale,
    rootURI: `${pathToFileURL(distDir).href}/`,
    scriptLoader: (uri, _target) => {
      const resolved = uri.startsWith('file:') ? new URL(uri) : new URL(uri, `${pathToFileURL(distDir).href}/`)
      const source = readFileSync(fileURLToPath(resolved), 'utf8')
      vm.runInContext(source, context, { filename: fileURLToPath(resolved) })
    },
  })
  context = vm.createContext(host.globals)
  const evaluate = (source: string, filename = 'plugin-eval.js'): unknown =>
    vm.runInContext(source, context, { filename })

  // Node's TextEncoder returns a Uint8Array from the outer realm. The plugin
  // checks bytes with `instanceof Uint8Array` inside the sandbox realm, so wrap
  // the encoder and copy into a realm-native array, mirroring Zotero's sandbox.
  const outerTextEncoder = host.globals.TextEncoder
  ;(context as unknown as Record<string, unknown>).__ztrOuterTextEncoder = outerTextEncoder
  evaluate(`globalThis.TextEncoder = (function (Outer) {
    return class TextEncoder {
      encode(input) {
        return Uint8Array.from(new Outer().encode(input))
      }
    }
  })(__ztrOuterTextEncoder)`, 'text-encoder-shim.js')
  delete (context as unknown as Record<string, unknown>).__ztrOuterTextEncoder

  // Zotero evaluates prefs.js as a top-level script with a global pref()
  // function. Collect the defaults and install them in the fake prefs store so
  // the plugin reads the same values the real application would.
  const prefsSource = await readFile(path.join(distDir, 'prefs.js'), 'utf8')
  const defaults: Record<string, unknown> = {}
  ;(context as unknown as Record<string, unknown>).pref = (name: string, value: unknown): void => {
    defaults[name] = value
  }
  evaluate(prefsSource, 'prefs.js')
  delete (context as unknown as Record<string, unknown>).pref
  host.prefs.setAll(defaults)
  if (options.prefs) host.prefs.setAll(options.prefs)

  const bootstrapSource = await readFile(path.join(distDir, 'bootstrap.js'), 'utf8')
  evaluate(bootstrapSource)

  // Zotero calls install() when the XPI is first installed. Do the same so a
  // later uninstall can recover rootURI even if startup never ran.
  const install = (context as unknown as {
    install?: (params: { id: string; version: string; rootURI: string }) => Promise<void>
  }).install
  if (typeof install === 'function') {
    await install({
      id: 'zotero-selection-translate@example.com',
      version: '0.1.0',
      rootURI: `${pathToFileURL(distDir).href}/`,
    })
  }

  async function start(): Promise<void> {
    const startup = (context as unknown as { startup?: (p: unknown) => Promise<void> }).startup
    if (!startup) throw new Error('bootstrap startup() was not exposed')
    await startup({
      id: 'zotero-selection-translate@example.com',
      version: '0.1.0',
      rootURI: `${pathToFileURL(distDir).href}/`,
    })
  }

  async function shutdown(): Promise<void> {
    const fn = (context as unknown as { shutdown?: () => Promise<void> }).shutdown
    await fn?.()
  }

  async function uninstall(): Promise<void> {
    const fn = (context as unknown as { uninstall?: () => Promise<void> }).uninstall
    await fn?.()
  }

  return {
    context,
    host,
    start,
    shutdown,
    uninstall,
    evaluate,
  }
}

export interface ReaderScenario {
  dom: JSDOM
  /** Outer reader UI document hosting the popup, button, and card. */
  doc: Document
  /** Nested viewer document holding the text layer, like Zotero's PDF view. */
  viewer: ViewerFixture | null
  /** Document that owns the live selection. */
  selectionDoc: Document
  button: HTMLButtonElement
  popup: ReturnType<typeof createPopupAppend>
}

export function createReaderScenario(options: {
  text: string
  selection: string
  html?: string
  viewerHtml?: string
  rects?: ReturnType<typeof rect>[]
  cloneNodes?: boolean
}): ReaderScenario {
  const fixture = options.html === undefined
    ? createReaderDoc(
        standardReaderPopupHtml(),
        options.viewerHtml ?? standardViewerHtml(options.text),
      )
    : createReaderDoc(options.html)
  const { dom, doc, viewer } = fixture
  const window = dom.window as unknown as Window
  const selectionDoc = viewer?.doc ?? doc
  // An empty selection models a reader that exposes annotation text only.
  if (options.selection) {
    const range = selectText(selectionDoc, options.selection)
    stubRangeRects(range, options.rects ?? [rect(100, 120, 180, 140)])
  }
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1024 })
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 768 })
  const popup = createPopupAppend(doc, { cloneNodes: options.cloneNodes ?? true })
  return {
    dom,
    doc,
    viewer,
    selectionDoc,
    button: undefined as unknown as HTMLButtonElement,
    popup,
  }
}

export function dispatchPopup(
  host: PluginHost,
  scenario: ReaderScenario,
  options: { text: string; pageLabel?: string; position?: unknown; readOnly?: boolean; reader?: unknown },
): void {
  const handler = host.host.readerListeners.find(listener => listener.type === 'renderTextSelectionPopup')
  if (!handler) throw new Error('renderTextSelectionPopup handler not registered')
  handler.handler({
    reader: options.reader ?? {
      _isReadOnly: () => options.readOnly === true,
    },
    doc: scenario.doc,
    params: {
      annotation: {
        text: options.text,
        position: options.position ?? { pageIndex: 0, rects: [[100, 120, 180, 140]] },
        pageLabel: options.pageLabel ?? '1',
      },
    },
    append: (...nodes: Node[]) => scenario.popup.append(...nodes),
  })
  scenario.popup.finish()
  const section = scenario.popup.sections().at(-1)
  const button = section?.querySelector('button[data-ztr-translate]') as HTMLButtonElement | null
  if (button) scenario.button = button
}

function windowOf(node: Element | Document): Window & typeof globalThis {
  const doc = node.nodeType === 9 ? (node as Document) : (node as Element).ownerDocument
  const view = doc?.defaultView as (Window & typeof globalThis) | null
  if (!view) throw new Error('Node is not attached to a window')
  return view
}

export function click(element: Element): void {
  const view = windowOf(element)
  element.dispatchEvent(new view.MouseEvent('click', { bubbles: true, cancelable: true }))
}

export function keydown(doc: Document, key: string): void {
  const view = windowOf(doc)
  doc.dispatchEvent(new view.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
}

export function pointerDown(node: Element | Document): void {
  const view = windowOf(node)
  node.dispatchEvent(new view.MouseEvent('pointerdown', { bubbles: true, cancelable: true }))
}

export function scroll(node: Element | Document): void {
  const view = windowOf(node)
  node.dispatchEvent(new view.Event('scroll', { bubbles: true }))
}

export function card(doc: Document): HTMLElement | null {
  return doc.querySelector('[data-ztr-card]') as HTMLElement | null
}

export function role(doc: Document, name: string): HTMLElement | null {
  return doc.querySelector(`[data-ztr-role="${name}"]`) as HTMLElement | null
}

export function action(doc: Document, name: string): HTMLElement | null {
  return doc.querySelector(`[data-ztr-action="${name}"]`) as HTMLElement | null
}
