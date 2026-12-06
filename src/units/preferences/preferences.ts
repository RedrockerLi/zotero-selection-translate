import {
  DEFAULT_AI_PROTOCOL,
  DEFAULT_TARGET_LANGUAGE,
  DICTIONARY,
  LANGUAGE_LABEL_KEYS,
  PROTOCOL_LABEL_KEYS,
} from '../../foundation/constants'
import {
  DEFAULT_DICTIONARY_PROMPT,
  DEFAULT_PLAIN_PROMPT,
  defaultPrompts,
} from '../../foundation/defaults'
import type {
  CacheService,
  CredentialsService,
  PluginPublicApi,
  SettingsService,
  TestConnectionResult,
} from '../../foundation/interfaces'
import { isL10nKey, type L10nKey } from '../../foundation/l10n'
import { describeError } from '../../foundation/util'
import type {
  CacheStats,
  CredentialName,
  CredentialStatus,
  FieldError,
  SettingsSnapshot,
  TargetLanguage,
  ValidationResult,
} from '../../foundation/types'
import {
  PREFS_FIELD,
  type AiConnectionForm,
  type NormalizedAiConnection,
  type PromptKind,
  isAiProtocol,
  isTargetLanguage,
  validateAiConnectionForm,
  validateApiKeyValue,
  validatePromptValue,
  validateTargetLanguageValue,
  validateTestConnectionForm,
} from './validation'

export const PREFS_ROOT_ID = 'ztr-prefs-root'

const FTL_FILE = 'zotero-selection-translate.ftl'
const ROOT_POLL_INTERVAL_MS = 40
const ROOT_TIMEOUT_MS = 15_000
const ACTIVATION_DEDUPE_MS = 25
const MW_KEY_URL = 'https://dictionaryapi.com/'
const ATTRIBUTION_URL = DICTIONARY.attributionUrl
const API_UNAVAILABLE_TEXT =
  'Zotero Selection Translate API is unavailable. Restart Zotero and reopen this pane. '
  + '插件 API 不可用，请重启 Zotero 后重新打开设置页。'

export interface PreferencesPaneOptions {
  document?: Document
  window?: Window | null
  /** `null` forces the missing-API path; omit to read Zotero.ZoteroSelectionTranslate. */
  api?: PluginPublicApi | null
  pollIntervalMs?: number
  rootTimeoutMs?: number
}

export interface PreferencesPaneHandle {
  readonly root: Element
  refreshCredentials(): Promise<void>
  refreshCache(): Promise<void>
  destroy(): void
}

interface L10nLike {
  ready?: Promise<unknown>
  addResourceIds?(resourceIds: string[]): Promise<unknown>
  translateFragment?(fragment: Node): Promise<unknown>
}

interface ListenerRecord {
  target: EventTarget
  type: string
  handler: EventListener
}

interface ValueElement extends Element {
  value?: unknown
  disabled?: boolean
  hidden?: boolean
}

const panesByDocument = new WeakMap<Document, Promise<PreferencesPaneHandle | null>>()

const FIELD_ERROR_IDS: Record<string, string> = {
  [PREFS_FIELD.targetLanguage]: 'ztr-error-target-language',
  [PREFS_FIELD.protocol]: 'ztr-error-protocol',
  [PREFS_FIELD.baseUrl]: 'ztr-error-base-url',
  [PREFS_FIELD.model]: 'ztr-error-model',
  [PREFS_FIELD.dictionaryPrompt]: 'ztr-error-dictionary-prompt',
  [PREFS_FIELD.plainPrompt]: 'ztr-error-plain-prompt',
  [PREFS_FIELD.apiKey]: 'ztr-error-api-key',
  [PREFS_FIELD.mwKey]: 'ztr-error-mw-key',
}

function byId<T extends Element = Element>(doc: Document, id: string): T | null {
  if (!id) return null
  return doc.getElementById(id) as T | null
}

function translate(
  api: PluginPublicApi,
  key: L10nKey,
  params?: Record<string, string | number>,
): string {
  try {
    const value = params ? api.t(key, params) : api.t(key)
    if (typeof value === 'string' && value !== '') return value
  }
  catch {
    // fall through to the raw key so the pane never crashes on l10n errors
  }
  return key
}

function setText(element: Element | null, text: string): void {
  if (!element) return
  element.textContent = text
}

function setVisible(element: Element | null, visible: boolean): void {
  if (!element) return
  if (visible) element.removeAttribute('hidden')
  else element.setAttribute('hidden', 'hidden')
  try {
    ;(element as ValueElement).hidden = !visible
  }
  catch {
    // XUL elements may not expose the DOM hidden property
  }
}

function setDisabled(element: Element | null, disabled: boolean): void {
  if (!element) return
  if (disabled) element.setAttribute('disabled', 'disabled')
  else element.removeAttribute('disabled')
  try {
    ;(element as ValueElement).disabled = disabled
  }
  catch {
    // XUL elements may not expose the DOM disabled property
  }
}

function setStatus(
  element: Element | null,
  text: string,
  tone?: 'success' | 'error' | 'warning' | 'info',
): void {
  if (!element) return
  setText(element, text)
  if (text === '') {
    element.removeAttribute('data-tone')
    setVisible(element, false)
    return
  }
  if (tone) element.setAttribute('data-tone', tone)
  else element.removeAttribute('data-tone')
  setVisible(element, true)
}

function isValidationFailure(
  value: unknown,
): value is { ok: false; errors: FieldError[] } {
  if (!value || typeof value !== 'object') return false
  const record = value as { ok?: unknown; errors?: unknown }
  return record.ok === false && Array.isArray(record.errors)
}

function isPluginApi(value: unknown): value is PluginPublicApi {
  if (!value || typeof value !== 'object') return false
  const api = value as Partial<PluginPublicApi>
  const settings = api.settings as Partial<SettingsService> | undefined
  const credentials = api.credentials as Partial<CredentialsService> | undefined
  const cache = api.cache as Partial<CacheService> | undefined
  return !!settings
    && typeof settings.snapshot === 'function'
    && !!credentials
    && typeof credentials.status === 'function'
    && typeof credentials.set === 'function'
    && typeof credentials.clear === 'function'
    && !!cache
    && typeof cache.stats === 'function'
    && typeof cache.clearLookups === 'function'
    && typeof cache.clearAudio === 'function'
    && typeof api.testConnection === 'function'
    && typeof api.testDictionaryConnection === 'function'
    && typeof api.t === 'function'
    && typeof api.languageName === 'function'
}

function resolveGlobalApi(win?: Window | null): PluginPublicApi | null {
  const candidates: unknown[] = []
  try {
    if (typeof Zotero !== 'undefined') {
      candidates.push((Zotero as { ZoteroSelectionTranslate?: unknown }).ZoteroSelectionTranslate)
    }
  }
  catch {
    // Zotero is unavailable outside the chrome sandbox
  }
  if (win) {
    try {
      const hosted = win as unknown as {
        Zotero?: { ZoteroSelectionTranslate?: unknown }
      }
      candidates.push(hosted.Zotero?.ZoteroSelectionTranslate)
    }
    catch {
      // ignore inaccessible window properties
    }
  }
  try {
    const root = globalThis as unknown as {
      Zotero?: { ZoteroSelectionTranslate?: unknown }
    }
    candidates.push(root.Zotero?.ZoteroSelectionTranslate)
  }
  catch {
    // ignore absent globals
  }
  for (const candidate of candidates) {
    if (isPluginApi(candidate)) return candidate
  }
  return null
}

function getL10n(doc: Document): L10nLike | null {
  try {
    const value = (doc as unknown as { l10n?: L10nLike }).l10n
    return value ?? null
  }
  catch {
    return null
  }
}

/**
 * The pane script is loaded before the XHTML fragment, so the root may not
 * exist yet. Poll until it appears or the timeout expires.
 */
export function waitForPreferencesRoot(
  doc: Document,
  pollIntervalMs: number = ROOT_POLL_INTERVAL_MS,
  rootTimeoutMs: number = ROOT_TIMEOUT_MS,
): Promise<Element | null> {
  const find = () => doc.getElementById(PREFS_ROOT_ID)
  const immediate = find()
  if (immediate) return Promise.resolve(immediate)

  const interval = Number.isFinite(pollIntervalMs) && pollIntervalMs > 0
    ? pollIntervalMs
    : ROOT_POLL_INTERVAL_MS
  const timeout = Number.isFinite(rootTimeoutMs) && rootTimeoutMs >= interval
    ? rootTimeoutMs
    : Math.max(interval, ROOT_TIMEOUT_MS)
  return new Promise(resolve => {
    let elapsed = 0
    const schedule = (callback: () => void, ms: number): void => {
      try {
        const win = doc.defaultView
        if (win && typeof win.setTimeout === 'function') win.setTimeout(callback, ms)
        else setTimeout(callback, ms)
      }
      catch {
        resolve(null)
      }
    }
    const tick = (): void => {
      const root = find()
      if (root) {
        resolve(root)
        return
      }
      elapsed += interval
      if (elapsed >= timeout) {
        resolve(null)
        return
      }
      schedule(tick, interval)
    }
    schedule(tick, interval)
  })
}

async function localizeFragment(doc: Document, root: Element): Promise<void> {
  const l10n = getL10n(doc)
  if (!l10n) return
  try {
    if (typeof l10n.addResourceIds === 'function') {
      await l10n.addResourceIds([FTL_FILE])
    }
  }
  catch {
    // the fragment link and Zotero's own translateFragment are fallbacks
  }
  try {
    if (l10n.ready && typeof (l10n.ready as Promise<unknown>).then === 'function') {
      await l10n.ready
    }
  }
  catch {
    // ignore a rejected readiness promise
  }
  try {
    if (typeof l10n.translateFragment === 'function') {
      await l10n.translateFragment(root)
    }
  }
  catch {
    // invalid data-l10n-id values must not break the pane
  }
}

/**
 * FTL is the primary source; the public API's Localizer fills the same strings
 * when document.l10n is missing or translation fails.
 */
function applyApiTranslations(root: Element, api: PluginPublicApi): void {
  let elements: Element[]
  try {
    elements = Array.from(root.querySelectorAll('[data-l10n-id]'))
  }
  catch {
    return
  }
  for (const element of elements) {
    const key = element.getAttribute('data-l10n-id')
    if (!key || !isL10nKey(key)) continue
    let text: string
    try {
      text = api.t(key)
    }
    catch {
      continue
    }
    if (typeof text !== 'string' || text === '') continue
    const attrs = element.getAttribute('data-l10n-attrs') ?? ''
    if (element.localName === 'menuitem' || attrs.split(/\s+/).includes('label')) {
      // Keep the static label when the localizer returned the raw key.
      if (text !== key) element.setAttribute('label', text)
    }
    else {
      element.textContent = text
    }
  }
}

function applyOptionLabels(root: Element, api: PluginPublicApi): void {
  let items: Element[]
  try {
    items = Array.from(root.getElementsByTagName('menuitem'))
  }
  catch {
    return
  }
  for (const item of items) {
    const value = item.getAttribute('value') ?? ''
    let label = ''
    if (isAiProtocol(value)) {
      const key = PROTOCOL_LABEL_KEYS[value]
      const localized = translate(api, key)
      if (localized !== key) label = localized
    }
    else if (isTargetLanguage(value)) {
      try {
        label = api.languageName(value)
      }
      catch {
        label = ''
      }
      if (!label) {
        const key = LANGUAGE_LABEL_KEYS[value]
        const localized = translate(api, key)
        if (localized !== key) label = localized
      }
    }
    // Keep the static XHTML label when localization is unavailable.
    if (label) item.setAttribute('label', label)
  }
}

function readSelectValue(element: Element | null): string {
  if (!element) return ''
  // getElementsByTagName matches qualified names in XML, unlike a type
  // selector which would be namespace-sensitive. Prefer an explicitly
  // selected item so a test or overlay can select without a live value.
  let items: Element[]
  try {
    items = Array.from(element.getElementsByTagName('menuitem'))
  }
  catch {
    items = []
  }
  for (const item of items) {
    if (item.hasAttribute('selected') && item.getAttribute('selected') !== 'false') {
      return item.getAttribute('value') ?? ''
    }
  }
  const live = element as ValueElement
  if (typeof live.value === 'string' && live.value !== '') return live.value
  const attribute = element.getAttribute('value')
  return attribute ?? ''
}

function setSelectValue(element: Element | null, value: string): void {
  if (!element) return
  try {
    // XUL menulist keeps its selection in .value; the attribute is only a
    // fallback for DOM implementations without the live property.
    ;(element as ValueElement).value = value
  }
  catch {
    // ignore a detached fragment that rejects the assignment
  }
  element.setAttribute('value', value)
}

function readValue(doc: Document, id: string): string {
  const element = byId<HTMLInputElement | HTMLTextAreaElement>(doc, id)
  return element && typeof element.value === 'string' ? element.value : ''
}

function writeValue(doc: Document, id: string, value: string): void {
  const element = byId<HTMLInputElement | HTMLTextAreaElement>(doc, id)
  if (!element) return
  element.value = value
}

function defaultSnapshot(): SettingsSnapshot {
  return {
    targetLanguage: DEFAULT_TARGET_LANGUAGE,
    ai: {
      protocol: DEFAULT_AI_PROTOCOL,
      baseUrl: '',
      model: '',
    },
    dictionaryPrompt: DEFAULT_DICTIONARY_PROMPT,
    plainPrompt: DEFAULT_PLAIN_PROMPT,
    version: 0,
  }
}

function confirmAction(
  win: Window | null | undefined,
  title: string,
  message: string,
): boolean {
  try {
    if (typeof Services !== 'undefined' && Services?.prompt?.confirm) {
      return !!Services.prompt.confirm(win ?? null, title, message)
    }
  }
  catch {
    // fall through to the window confirm
  }
  try {
    const host = win as (Window & { confirm?: (text?: string) => boolean }) | null | undefined
    if (host && typeof host.confirm === 'function') return !!host.confirm(message)
  }
  catch {
    // Some test hosts implement confirm as not-implemented; treat as declined
  }
  return false
}

function launchExternal(url: string, win: Window | null | undefined): void {
  try {
    if (typeof Zotero !== 'undefined' && typeof (Zotero as { launchURL?: unknown }).launchURL === 'function') {
      ;(Zotero as { launchURL: (target: string) => void }).launchURL(url)
      return
    }
  }
  catch {
    // fall through to the window API
  }
  try {
    const host = win as unknown as {
      Zotero?: { launchURL?: (target: string) => void }
      open?: (target: string, name?: string, features?: string) => unknown
    } | null | undefined
    if (host?.Zotero && typeof host.Zotero.launchURL === 'function') {
      host.Zotero.launchURL(url)
      return
    }
    if (host && typeof host.open === 'function') {
      host.open(url, '_blank', 'noopener,noreferrer')
    }
  }
  catch {
    // opening a help link is best-effort
  }
}

function createFallbackHandle(
  doc: Document,
  root: Element,
): PreferencesPaneHandle {
  let destroyed = false
  return {
    root,
    refreshCredentials: async () => {},
    refreshCache: async () => {},
    destroy: () => {
      if (destroyed) return
      destroyed = true
      panesByDocument.delete(doc)
    },
  }
}

function createController(
  doc: Document,
  root: Element,
  win: Window | null,
  api: PluginPublicApi,
): PreferencesPaneHandle {
  const listeners: ListenerRecord[] = []
  const activationClock = new WeakMap<EventTarget, { type: string; time: number }>()
  let destroyed = false
  let testingAi = false
  let testingDictionary = false
  let initialSnapshot: SettingsSnapshot | null = null

  const listen = (
    target: EventTarget | null,
    type: string,
    handler: EventListener,
  ): void => {
    if (!target) return
    target.addEventListener(type, handler)
    listeners.push({ target, type, handler })
  }

  const oncePerActivation = (
    target: Element | null,
    handler: (event: Event) => void,
  ): ((event: Event) => void) => {
    return (event: Event): void => {
      if (destroyed) return
      const key = target ?? (event.currentTarget as EventTarget | null)
      if (!key) return
      const now = Date.now()
      const last = activationClock.get(key)
      // XUL buttons and menulists can emit both click/command or
      // change/command for one user action; ignore only that pair.
      if (last && last.type !== event.type && now - last.time < ACTIVATION_DEDUPE_MS) {
        return
      }
      activationClock.set(key, { type: event.type, time: now })
      handler(event)
    }
  }

  const listenButton = (target: Element | null, handler: () => void): void => {
    const wrapped = oncePerActivation(target, () => handler())
    listen(target, 'click', wrapped)
    listen(target, 'command', wrapped)
  }

  const listenValue = (target: Element | null, handler: () => void): void => {
    const wrapped = oncePerActivation(target, () => handler())
    listen(target, 'change', wrapped)
    listen(target, 'command', wrapped)
    // HTML inputs fire change on blur; a synthetic blur-only save attempt is
    // harmless and makes the pane work in hosts that emit only blur.
    listen(target, 'blur', wrapped)
  }

  const protocolSelect = byId(doc, 'prefs-protocol')
  const baseUrlInput = byId<HTMLInputElement>(doc, 'prefs-base-url')
  const modelInput = byId<HTMLInputElement>(doc, 'prefs-model')
  const apiKeyInput = byId<HTMLInputElement>(doc, 'prefs-api-key')
  const mwKeyInput = byId<HTMLInputElement>(doc, 'prefs-mw-key')
  const targetSelect = byId(doc, 'prefs-target-language')
  const dictionaryPromptInput = byId<HTMLTextAreaElement>(doc, 'prefs-dictionary-prompt')
  const plainPromptInput = byId<HTMLTextAreaElement>(doc, 'prefs-plain-prompt')

  const paneError = byId<HTMLElement>(doc, 'ztr-prefs-error')
  const baseUrlWarning = byId<HTMLElement>(doc, 'ztr-base-url-warning')
  const apiKeyError = byId<HTMLElement>(doc, 'ztr-error-api-key')
  const mwKeyError = byId<HTMLElement>(doc, 'ztr-error-mw-key')

  const aiSaveStatus = byId<HTMLElement>(doc, 'ztr-ai-save-status')
  const languageSaveStatus = byId<HTMLElement>(doc, 'ztr-language-save-status')
  const promptSaveStatus = byId<HTMLElement>(doc, 'ztr-prompts-save-status')
  const apiKeyStatus = byId<HTMLElement>(doc, 'ztr-api-key-status')
  const apiKeyWarning = byId<HTMLElement>(doc, 'ztr-api-key-warning')
  const mwKeyStatus = byId<HTMLElement>(doc, 'ztr-mw-key-status')
  const mwKeyWarning = byId<HTMLElement>(doc, 'ztr-mw-key-warning')

  const aboutVersion = byId<HTMLElement>(doc, 'ztr-about-version')

  const cacheLookups = byId<HTMLElement>(doc, 'prefs-cache-lookups')
  const cacheAudio = byId<HTMLElement>(doc, 'prefs-cache-audio')
  const cacheStatus = byId<HTMLElement>(doc, 'ztr-cache-status')
  const cacheRefreshButton = byId(doc, 'prefs-cache-refresh')
  const cacheClearLookupsButton = byId(doc, 'prefs-cache-clear-lookups')
  const cacheClearAudioButton = byId(doc, 'prefs-cache-clear-audio')

  const aiTestButton = byId(doc, 'prefs-test-ai')
  const aiTestStatus = byId<HTMLElement>(doc, 'ztr-test-ai-status')
  const dictionaryTestButton = byId(doc, 'prefs-test-dictionary')
  const dictionaryTestStatus = byId<HTMLElement>(doc, 'ztr-test-dictionary-status')

  const dictionaryPromptRestore = byId(doc, 'prefs-restore-default-dictionary')
  const plainPromptRestore = byId(doc, 'prefs-restore-default-plain')

  const showPaneError = (text: string): void => {
    if (!paneError) return
    setText(paneError, text)
    setVisible(paneError, true)
  }

  const clearFieldErrors = (fields: readonly string[]): void => {
    for (const field of fields) {
      const element = byId<HTMLElement>(doc, FIELD_ERROR_IDS[field] ?? '')
      setText(element, '')
      setVisible(element, false)
    }
  }

  const errorParams = (
    error: FieldError,
  ): Record<string, string | number> | undefined => {
    const params = error.params
    if (!params) return undefined
    // The prompt engine historically reported "variable"; the FTL message
    // expects "variables". Accept both without changing the service contract.
    if (typeof params.variables === 'undefined' && typeof params.variable === 'string') {
      return { ...params, variables: params.variable }
    }
    return params
  }

  const showFieldErrors = (errors: readonly FieldError[]): void => {
    const grouped = new Map<string, string[]>()
    for (const error of errors) {
      const message = translate(api, error.messageKey, errorParams(error))
      const messages = grouped.get(error.field) ?? []
      messages.push(message)
      grouped.set(error.field, messages)
    }
    for (const [field, messages] of grouped) {
      const element = byId<HTMLElement>(doc, FIELD_ERROR_IDS[field] ?? '')
      if (!element) {
        showPaneError(messages.join(' '))
        continue
      }
      setText(element, messages.join(' '))
      setVisible(element, true)
    }
  }

  const applySnapshot = (snapshot: SettingsSnapshot): void => {
    const ai = snapshot.ai ?? defaultSnapshot().ai
    setSelectValue(protocolSelect, isAiProtocol(ai.protocol) ? ai.protocol : DEFAULT_AI_PROTOCOL)
    writeValue(doc, 'prefs-base-url', typeof ai.baseUrl === 'string' ? ai.baseUrl : '')
    writeValue(doc, 'prefs-model', typeof ai.model === 'string' ? ai.model : '')
    setSelectValue(
      targetSelect,
      isTargetLanguage(snapshot.targetLanguage)
        ? snapshot.targetLanguage
        : DEFAULT_TARGET_LANGUAGE,
    )
    writeValue(
      doc,
      'prefs-dictionary-prompt',
      typeof snapshot.dictionaryPrompt === 'string' && snapshot.dictionaryPrompt.trim() !== ''
        ? snapshot.dictionaryPrompt
        : DEFAULT_DICTIONARY_PROMPT,
    )
    writeValue(
      doc,
      'prefs-plain-prompt',
      typeof snapshot.plainPrompt === 'string' && snapshot.plainPrompt.trim() !== ''
        ? snapshot.plainPrompt
        : DEFAULT_PLAIN_PROMPT,
    )
    initialSnapshot = snapshot
  }

  const readAiForm = (): AiConnectionForm => ({
    protocol: readSelectValue(protocolSelect),
    baseUrl: readValue(doc, 'prefs-base-url'),
    model: readValue(doc, 'prefs-model'),
  })

  const updateHttpWarning = (): void => {
    const raw = readValue(doc, 'prefs-base-url').trim()
    let insecure = false
    if (raw !== '') {
      try {
        insecure = new URL(raw).protocol === 'http:'
      }
      catch {
        insecure = /^http:\/\//i.test(raw)
      }
    }
    setVisible(baseUrlWarning, insecure)
  }

  const saveAiConnection = (): void => {
    clearFieldErrors([PREFS_FIELD.protocol, PREFS_FIELD.baseUrl, PREFS_FIELD.model])
    setStatus(aiSaveStatus, '')
    const validation = validateAiConnectionForm(readAiForm())
    if (!validation.ok) {
      showFieldErrors(validation.errors)
      return
    }

    let result: ValidationResult<void>
    try {
      result = api.settings.saveAiConnection(validation.value)
    }
    catch {
      setStatus(aiSaveStatus, translate(api, 'prefs-error-save-failed'), 'error')
      return
    }
    if (!result || result.ok !== true) {
      if (isValidationFailure(result)) showFieldErrors(result.errors)
      setStatus(aiSaveStatus, translate(api, 'prefs-error-save-failed'), 'error')
      return
    }

    const saved = validation.value
    setSelectValue(protocolSelect, saved.protocol)
    writeValue(doc, 'prefs-base-url', saved.baseUrl)
    writeValue(doc, 'prefs-model', saved.model)
    updateHttpWarning()
    setStatus(aiSaveStatus, translate(api, 'prefs-saved'), 'success')
  }

  const saveTargetLanguage = (): void => {
    clearFieldErrors([PREFS_FIELD.targetLanguage])
    setStatus(languageSaveStatus, '')
    const validation = validateTargetLanguageValue(readSelectValue(targetSelect))
    if (!validation.ok) {
      showFieldErrors(validation.errors)
      return
    }

    let result: ValidationResult<void>
    try {
      result = api.settings.saveTargetLanguage(validation.value)
    }
    catch {
      setStatus(languageSaveStatus, translate(api, 'prefs-error-save-failed'), 'error')
      return
    }
    if (!result || result.ok !== true) {
      if (isValidationFailure(result)) showFieldErrors(result.errors)
      setStatus(languageSaveStatus, translate(api, 'prefs-error-save-failed'), 'error')
      return
    }

    setSelectValue(targetSelect, validation.value)
    setStatus(languageSaveStatus, translate(api, 'prefs-saved'), 'success')
  }

  const savePrompt = (kind: PromptKind): void => {
    const field = kind === 'dictionary' ? PREFS_FIELD.dictionaryPrompt : PREFS_FIELD.plainPrompt
    const id = kind === 'dictionary' ? 'prefs-dictionary-prompt' : 'prefs-plain-prompt'
    clearFieldErrors([field])
    setStatus(promptSaveStatus, '')
    const value = readValue(doc, id)
    const validation = validatePromptValue(kind, value)
    if (!validation.ok) {
      showFieldErrors(validation.errors)
      return
    }

    let result: ValidationResult<void>
    try {
      result = kind === 'dictionary'
        ? api.settings.saveDictionaryPrompt(value)
        : api.settings.savePlainPrompt(value)
    }
    catch {
      setStatus(promptSaveStatus, translate(api, 'prefs-error-save-failed'), 'error')
      return
    }
    if (!result || result.ok !== true) {
      if (isValidationFailure(result)) showFieldErrors(result.errors)
      setStatus(promptSaveStatus, translate(api, 'prefs-error-save-failed'), 'error')
      return
    }

    setStatus(promptSaveStatus, translate(api, 'prefs-saved'), 'success')
  }

  const restorePrompt = (kind: PromptKind): void => {
    const field = kind === 'dictionary' ? PREFS_FIELD.dictionaryPrompt : PREFS_FIELD.plainPrompt
    try {
      if (kind === 'dictionary') api.settings.resetDictionaryPrompt()
      else api.settings.resetPlainPrompt()
    }
    catch {
      setStatus(promptSaveStatus, translate(api, 'prefs-error-save-failed'), 'error')
      return
    }
    const defaults = defaultPrompts()
    const value = kind === 'dictionary' ? defaults.dictionary : defaults.plain
    writeValue(doc, kind === 'dictionary' ? 'prefs-dictionary-prompt' : 'prefs-plain-prompt', value)
    clearFieldErrors([field])
    setStatus(promptSaveStatus, translate(api, 'prefs-saved'), 'success')
  }

  const renderCredentialStatus = (
    status: CredentialStatus | null,
    statusElement: HTMLElement | null,
    warningElement: HTMLElement | null,
    errorElement: HTMLElement | null,
  ): void => {
    setText(errorElement, '')
    setVisible(errorElement, false)

    if (status && status.configured) {
      const masked = typeof status.masked === 'string' && status.masked !== ''
        ? status.masked
        : '…'
      const tail = translate(api, 'prefs-key-tail', { tail: masked })
      setText(statusElement, translate(api, 'prefs-api-key-status-saved', { tail }))
    }
    else if (status && status.error) {
      setText(statusElement, translate(api, 'prefs-api-key-status-error'))
    }
    else {
      setText(statusElement, translate(api, 'prefs-api-key-status-missing'))
    }
    setVisible(statusElement, true)

    if (status && status.sessionOnly) {
      setText(warningElement, translate(api, 'prefs-api-key-status-session'))
      setVisible(warningElement, true)
    }
    else {
      setText(warningElement, '')
      setVisible(warningElement, false)
    }
  }

  const refreshCredential = async (
    name: CredentialName,
    statusElement: HTMLElement | null,
    warningElement: HTMLElement | null,
    errorElement: HTMLElement | null,
  ): Promise<void> => {
    try {
      const status = await api.credentials.status(name)
      renderCredentialStatus(status, statusElement, warningElement, errorElement)
    }
    catch {
      setText(statusElement, translate(api, 'prefs-api-key-status-error'))
      setVisible(statusElement, true)
      setText(warningElement, '')
      setVisible(warningElement, false)
      setText(errorElement, '')
      setVisible(errorElement, false)
    }
  }

  const saveCredential = async (
    name: CredentialName,
    inputElement: HTMLInputElement | null,
    statusElement: HTMLElement | null,
    warningElement: HTMLElement | null,
    errorElement: HTMLElement | null,
    field: string,
    required: boolean,
  ): Promise<void> => {
    if (name === 'ai') setStatus(aiSaveStatus, '')
    clearFieldErrors([field])
    setText(errorElement, '')
    setVisible(errorElement, false)
    const value = inputElement ? inputElement.value : ''
    const validation = validateApiKeyValue(value, required, field)
    if (!validation.ok) {
      showFieldErrors(validation.errors)
      return
    }
    if (!required && validation.value === '') return

    let status: CredentialStatus | null = null
    try {
      status = await api.credentials.set(name, validation.value)
    }
    catch {
      status = null
    }
    if (!status || !status.configured) {
      setText(errorElement, translate(api, 'prefs-error-credential-save'))
      setVisible(errorElement, true)
      return
    }

    if (inputElement) inputElement.value = ''
    renderCredentialStatus(status, statusElement, warningElement, errorElement)
    if (name === 'ai') {
      setStatus(aiSaveStatus, translate(api, 'prefs-saved'), 'success')
    }
  }

  const clearCredential = async (
    name: CredentialName,
    inputElement: HTMLInputElement | null,
    statusElement: HTMLElement | null,
    warningElement: HTMLElement | null,
    errorElement: HTMLElement | null,
  ): Promise<void> => {
    if (name === 'ai') setStatus(aiSaveStatus, '')
    try {
      await api.credentials.clear(name)
    }
    catch {
      setText(errorElement, translate(api, 'prefs-error-credential-save'))
      setVisible(errorElement, true)
      return
    }
    if (inputElement) inputElement.value = ''
    await refreshCredential(name, statusElement, warningElement, errorElement)
  }

  const renderCacheUnavailable = (): void => {
    setText(cacheLookups, translate(api, 'cache-stat-unavailable'))
    setText(cacheAudio, translate(api, 'cache-stat-unavailable'))
  }

  const formatCount = (value: unknown): number => {
    return typeof value === 'number' && Number.isFinite(value) && value > 0
      ? Math.trunc(value)
      : 0
  }

  const renderCacheStats = (stats: CacheStats | null): boolean => {
    if (!stats || !stats.available) {
      renderCacheUnavailable()
      return false
    }
    const lookups = stats.lookups ?? { entries: 0, bytes: 0 }
    const audio = stats.audio ?? { entries: 0, bytes: 0 }
    setText(cacheLookups, translate(api, 'cache-lookups-value', {
      entries: formatCount(lookups.entries),
      bytes: formatCount(lookups.bytes),
    }))
    setText(cacheAudio, translate(api, 'cache-audio-value', {
      entries: formatCount(audio.entries),
      bytes: formatCount(audio.bytes),
    }))
    return true
  }

  const loadCacheStats = async (): Promise<boolean> => {
    try {
      const stats = await api.cache.stats()
      return renderCacheStats(stats)
    }
    catch {
      renderCacheUnavailable()
      return false
    }
  }

  const refreshCache = async (): Promise<void> => {
    const available = await loadCacheStats()
    if (available) setStatus(cacheStatus, '')
    else setStatus(cacheStatus, translate(api, 'prefs-cache-unavailable'), 'error')
  }

  interface CacheClearTarget {
    button: Element | null
    title: L10nKey
    confirm: L10nKey
    cleared: L10nKey
    clear(): Promise<void>
  }

  const clearCacheTarget = async (target: CacheClearTarget): Promise<void> => {
    const confirmed = confirmAction(
      win,
      translate(api, target.title),
      translate(api, target.confirm),
    )
    if (!confirmed) return

    setDisabled(target.button, true)
    try {
      await target.clear()
      const available = await loadCacheStats()
      if (available) setStatus(cacheStatus, translate(api, target.cleared), 'success')
      else setStatus(cacheStatus, translate(api, 'prefs-cache-unavailable'), 'error')
    }
    catch {
      setStatus(cacheStatus, translate(api, 'prefs-error-cache-clear'), 'error')
    }
    finally {
      setDisabled(target.button, false)
    }
  }

  const buildTestSnapshot = (ai: NormalizedAiConnection): SettingsSnapshot => {
    const target = readSelectValue(targetSelect)
    const targetValidation = validateTargetLanguageValue(target)
    const fallbackTarget: TargetLanguage = initialSnapshot
      && isTargetLanguage(initialSnapshot.targetLanguage)
      ? initialSnapshot.targetLanguage
      : DEFAULT_TARGET_LANGUAGE
    return {
      targetLanguage: targetValidation.ok ? targetValidation.value : fallbackTarget,
      ai,
      dictionaryPrompt: readValue(doc, 'prefs-dictionary-prompt'),
      plainPrompt: readValue(doc, 'prefs-plain-prompt'),
      version: initialSnapshot?.version ?? 0,
    }
  }

  const renderTestResult = (
    element: Element | null,
    result: TestConnectionResult | null,
    thrownDetail?: string,
  ): void => {
    if (result && result.ok) {
      const elapsed = typeof result.elapsedMs === 'number'
        && Number.isFinite(result.elapsedMs)
        ? Math.max(0, Math.round(result.elapsedMs))
        : 0
      setStatus(
        element,
        translate(api, 'prefs-test-success', { elapsedMs: elapsed }),
        'success',
      )
      return
    }
    const message = result && result.ok === false
      ? translate(api, result.error.messageKey)
      : translate(api, 'error-unknown')
    const detail = (result && result.ok === false ? result.error.detail : '')
      || thrownDetail
      || ''
    const hasDetail = detail.trim() !== '' && !isL10nKey(detail)
    setStatus(
      element,
      hasDetail
        ? translate(api, 'prefs-test-failure-detail', { message, detail })
        : translate(api, 'prefs-test-failure', { message }),
      'error',
    )
  }

  const runAiTestConnection = async (): Promise<void> => {
    if (testingAi) return
    testingAi = true
    try {
      clearFieldErrors([
        PREFS_FIELD.protocol,
        PREFS_FIELD.baseUrl,
        PREFS_FIELD.model,
        PREFS_FIELD.apiKey,
      ])
      setStatus(aiTestStatus, '')

      const validation = validateTestConnectionForm(readAiForm())
      if (!validation.ok) {
        showFieldErrors(validation.errors)
        setStatus(aiTestStatus, translate(api, 'prefs-error-test-incomplete'), 'error')
        return
      }
      const keyValidation = validateApiKeyValue(
        apiKeyInput ? apiKeyInput.value : '',
        false,
        PREFS_FIELD.apiKey,
      )
      if (!keyValidation.ok) {
        showFieldErrors(keyValidation.errors)
        setStatus(aiTestStatus, translate(api, 'prefs-error-test-incomplete'), 'error')
        return
      }

      setDisabled(aiTestButton, true)
      setStatus(aiTestStatus, translate(api, 'prefs-test-connecting'), 'info')
      try {
        const input: { settings: SettingsSnapshot; apiKey?: string } = {
          settings: buildTestSnapshot(validation.value),
        }
        if (keyValidation.value !== '') input.apiKey = keyValidation.value
        renderTestResult(aiTestStatus, await api.testConnection(input))
      }
      catch (error) {
        renderTestResult(aiTestStatus, null, describeError(error))
      }
      finally {
        setDisabled(aiTestButton, false)
      }
    }
    finally {
      testingAi = false
    }
  }

  const runDictionaryTestConnection = async (): Promise<void> => {
    if (testingDictionary) return
    testingDictionary = true
    try {
      clearFieldErrors([PREFS_FIELD.mwKey])
      setStatus(dictionaryTestStatus, '')

      const keyValidation = validateApiKeyValue(
        mwKeyInput ? mwKeyInput.value : '',
        false,
        PREFS_FIELD.mwKey,
      )
      if (!keyValidation.ok) {
        showFieldErrors(keyValidation.errors)
        const first = keyValidation.errors[0]
        setStatus(
          dictionaryTestStatus,
          translate(api, 'prefs-test-failure', {
            message: first
              ? translate(api, first.messageKey, errorParams(first))
              : translate(api, 'error-unknown'),
          }),
          'error',
        )
        return
      }

      setDisabled(dictionaryTestButton, true)
      setStatus(dictionaryTestStatus, translate(api, 'prefs-test-connecting'), 'info')
      try {
        const input: { apiKey?: string } = {}
        if (keyValidation.value !== '') input.apiKey = keyValidation.value
        renderTestResult(
          dictionaryTestStatus,
          await api.testDictionaryConnection(input),
        )
      }
      catch (error) {
        renderTestResult(dictionaryTestStatus, null, describeError(error))
      }
      finally {
        setDisabled(dictionaryTestButton, false)
      }
    }
    finally {
      testingDictionary = false
    }
  }

  const bindExternalLink = (element: Element | null, url: string): void => {
    if (!element) return
    element.setAttribute('href', url)
    listen(element, 'click', event => {
      event.preventDefault()
      launchExternal(url, win)
    })
  }

  // Populate first so the pane is useful even before async status calls settle.
  let snapshot: SettingsSnapshot | null = null
  try {
    snapshot = api.settings.snapshot()
  }
  catch {
    snapshot = null
  }
  if (!snapshot) showPaneError(translate(api, 'error-unknown'))
  applySnapshot(snapshot ?? defaultSnapshot())
  applyOptionLabels(root, api)
  renderVersion()
  updateHttpWarning()

  function renderVersion(): void {
    const version = typeof api.version === 'string' ? api.version : ''
    setText(aboutVersion, version)
  }

  // Wire controls.
  listenValue(protocolSelect, saveAiConnection)
  listenValue(targetSelect, saveTargetLanguage)
  listenValue(baseUrlInput, saveAiConnection)
  listenValue(modelInput, saveAiConnection)
  listenValue(dictionaryPromptInput, () => savePrompt('dictionary'))
  listenValue(plainPromptInput, () => savePrompt('plain'))

  listen(baseUrlInput, 'input', updateHttpWarning)
  listenButton(dictionaryPromptRestore, () => restorePrompt('dictionary'))
  listenButton(plainPromptRestore, () => restorePrompt('plain'))

  listenButton(byId(doc, 'prefs-api-key-save'), () => {
    void saveCredential(
      'ai',
      apiKeyInput,
      apiKeyStatus,
      apiKeyWarning,
      apiKeyError,
      PREFS_FIELD.apiKey,
      true,
    )
  })
  listenButton(byId(doc, 'prefs-api-key-clear'), () => {
    void clearCredential('ai', apiKeyInput, apiKeyStatus, apiKeyWarning, apiKeyError)
  })
  listenButton(byId(doc, 'prefs-mw-key-save'), () => {
    void saveCredential(
      'mw',
      mwKeyInput,
      mwKeyStatus,
      mwKeyWarning,
      mwKeyError,
      PREFS_FIELD.mwKey,
      false,
    )
  })
  listenButton(byId(doc, 'prefs-mw-key-clear'), () => {
    void clearCredential('mw', mwKeyInput, mwKeyStatus, mwKeyWarning, mwKeyError)
  })

  listenButton(aiTestButton, () => {
    void runAiTestConnection()
  })
  listenButton(dictionaryTestButton, () => {
    void runDictionaryTestConnection()
  })

  listenButton(cacheRefreshButton, () => {
    void (async () => {
      setDisabled(cacheRefreshButton, true)
      await refreshCache()
      setDisabled(cacheRefreshButton, false)
    })()
  })
  listenButton(cacheClearLookupsButton, () => {
    void clearCacheTarget({
      button: cacheClearLookupsButton,
      title: 'prefs-cache-clear-lookups-title',
      confirm: 'prefs-cache-clear-lookups-confirm',
      cleared: 'prefs-cache-lookups-cleared',
      clear: () => api.cache.clearLookups(),
    })
  })
  listenButton(cacheClearAudioButton, () => {
    void clearCacheTarget({
      button: cacheClearAudioButton,
      title: 'prefs-cache-clear-audio-title',
      confirm: 'prefs-cache-clear-audio-confirm',
      cleared: 'prefs-cache-audio-cleared',
      clear: () => api.cache.clearAudio(),
    })
  })

  bindExternalLink(byId(doc, 'ztr-mw-logo-link'), ATTRIBUTION_URL)
  bindExternalLink(byId(doc, 'ztr-mw-attribution-link'), ATTRIBUTION_URL)
  bindExternalLink(byId(doc, 'prefs-mw-get-key'), MW_KEY_URL)

  const refreshAllCredentials = async (): Promise<void> => {
    await Promise.all([
      refreshCredential('ai', apiKeyStatus, apiKeyWarning, apiKeyError),
      refreshCredential('mw', mwKeyStatus, mwKeyWarning, mwKeyError),
    ])
  }

  return {
    root,
    refreshCredentials: refreshAllCredentials,
    refreshCache,
    destroy: () => {
      if (destroyed) return
      destroyed = true
      for (const record of listeners) {
        try {
          record.target.removeEventListener(record.type, record.handler)
        }
        catch {
          // best-effort listener cleanup
        }
      }
      listeners.length = 0
      panesByDocument.delete(doc)
    },
  }
}

async function createPreferencesPane(
  doc: Document,
  options: PreferencesPaneOptions,
): Promise<PreferencesPaneHandle | null> {
  const root = await waitForPreferencesRoot(
    doc,
    options.pollIntervalMs,
    options.rootTimeoutMs,
  )
  if (!root) return null

  const win = options.window ?? doc.defaultView
  const api = options.api !== undefined ? options.api : resolveGlobalApi(win)

  await localizeFragment(doc, root)
  if (api) applyApiTranslations(root, api)

  if (!api) {
    const paneError = byId<HTMLElement>(doc, 'ztr-prefs-error')
    setText(paneError, API_UNAVAILABLE_TEXT)
    setVisible(paneError, true)
    return createFallbackHandle(doc, root)
  }

  const handle = createController(doc, root, win, api)
  await Promise.all([
    handle.refreshCredentials(),
    handle.refreshCache(),
  ])
  return handle
}

/**
 * Idempotent per document. The built script calls this on load before the XHTML
 * fragment exists; tests can pass an explicit document and API.
 */
export function initPreferencesPane(
  options: PreferencesPaneOptions = {},
): Promise<PreferencesPaneHandle | null> {
  const doc = options.document
    ?? (typeof document !== 'undefined' ? document : null)
  if (!doc) return Promise.resolve(null)
  const existing = panesByDocument.get(doc)
  if (existing) return existing
  const promise = createPreferencesPane(doc, options).catch(() => {
    const paneError = byId<HTMLElement>(doc, 'ztr-prefs-error')
    if (paneError) {
      const api = options.api !== undefined ? options.api : resolveGlobalApi(doc.defaultView)
      setText(paneError, api ? translate(api, 'error-unknown') : API_UNAVAILABLE_TEXT)
      setVisible(paneError, true)
    }
    return null
  })
  panesByDocument.set(doc, promise)
  // Allow a later attempt if the fragment never appeared.
  void promise.then(handle => {
    if (!handle && panesByDocument.get(doc) === promise) {
      panesByDocument.delete(doc)
    }
  })
  return promise
}

// The preferences window loads scripts before inserting the XHTML fragment.
if (typeof document !== 'undefined') {
  void initPreferencesPane({ document }).catch(() => {})
}
