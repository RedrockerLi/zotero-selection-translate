import {
  DEFAULT_AI_PROTOCOL,
  DEFAULT_TARGET_LANGUAGE,
  PREF_KEYS,
} from '../../foundation/constants'
import {
  DEFAULT_DICTIONARY_PROMPT,
  DEFAULT_PLAIN_PROMPT,
} from '../../foundation/defaults'
import type { Logger, PrefsPort } from '../../foundation/ports'
import type { PromptEngine, SettingsService } from '../../foundation/interfaces'
import type {
  AiProtocol,
  FieldError,
  SettingsSnapshot,
  TargetLanguage,
  ValidationResult,
} from '../../foundation/types'
import { messageOf } from '../../foundation/util'
import {
  SETTINGS_FIELD,
  isAiProtocol,
  isTargetLanguage,
  validateAiConnection,
  validateTargetLanguage,
} from './validation'

export interface SettingsServiceDeps {
  prefs: PrefsPort
  /** Prompt 校验由 PromptEngine 负责，这里只注入校验函数，避免依赖具体 unit。 */
  promptEngine: Pick<PromptEngine, 'validateDictionaryPrompt' | 'validatePlainPrompt'>
  logger?: Logger
}

type PromptField = typeof SETTINGS_FIELD.dictionaryPrompt | typeof SETTINGS_FIELD.plainPrompt

interface PrefWrite {
  key: string
  value: unknown
  field: string
}

function ok(): ValidationResult<void> {
  return { ok: true, value: undefined }
}

function failure(errors: FieldError[]): ValidationResult<void> {
  return { ok: false, errors }
}

/** 订阅者在回调中保存时最多补发的轮数，避免无限循环。 */
const MAX_NOTIFICATION_ROUNDS = 8

/** 快照的浅拷贝，嵌套的 ai 对象单独复制，避免订阅者之间互相影响。 */
function copySnapshot(snapshot: SettingsSnapshot): SettingsSnapshot {
  return { ...snapshot, ai: { ...snapshot.ai } }
}

class DefaultSettingsService implements SettingsService {
  private readonly prefs: PrefsPort
  private readonly promptEngine: SettingsServiceDeps['promptEngine']
  private readonly logger?: Logger
  private readonly subscribers = new Set<(snapshot: SettingsSnapshot) => void>()
  private revision = 0
  private disposed = false
  private notifying = false
  private notificationPending = false

  constructor(deps: SettingsServiceDeps) {
    this.prefs = deps.prefs
    this.promptEngine = deps.promptEngine
    this.logger = deps.logger
  }

  /**
   * 每次调用都从 prefs 读取并构造新对象；在途请求持有的快照不会被后续
   * 保存修改。
   */
  snapshot(): SettingsSnapshot {
    return {
      targetLanguage: this.readTargetLanguage(),
      ai: {
        protocol: this.readProtocol(),
        baseUrl: this.readString(PREF_KEYS.baseUrl),
        model: this.readString(PREF_KEYS.model),
      },
      dictionaryPrompt: this.readPrompt(PREF_KEYS.dictionaryPrompt, DEFAULT_DICTIONARY_PROMPT),
      plainPrompt: this.readPrompt(PREF_KEYS.plainPrompt, DEFAULT_PLAIN_PROMPT),
      version: this.revision,
    }
  }

  saveTargetLanguage(value: TargetLanguage): ValidationResult<void> {
    const result = validateTargetLanguage(value)
    if (!result.ok) return failure(result.errors)
    return this.commitOrFail([{
      key: PREF_KEYS.targetLanguage,
      value: result.value,
      field: SETTINGS_FIELD.targetLanguage,
    }])
  }

  saveAiConnection(value: {
    protocol: AiProtocol
    baseUrl: string
    model: string
  }): ValidationResult<void> {
    const result = validateAiConnection(value)
    if (!result.ok) return failure(result.errors)
    return this.commitOrFail([
      { key: PREF_KEYS.protocol, value: result.value.protocol, field: SETTINGS_FIELD.protocol },
      { key: PREF_KEYS.baseUrl, value: result.value.baseUrl, field: SETTINGS_FIELD.baseUrl },
      { key: PREF_KEYS.model, value: result.value.model, field: SETTINGS_FIELD.model },
    ])
  }

  saveDictionaryPrompt(value: string): ValidationResult<void> {
    return this.savePrompt(SETTINGS_FIELD.dictionaryPrompt, value)
  }

  savePlainPrompt(value: string): ValidationResult<void> {
    return this.savePrompt(SETTINGS_FIELD.plainPrompt, value)
  }

  resetDictionaryPrompt(): void {
    this.resetPrompt(SETTINGS_FIELD.dictionaryPrompt, DEFAULT_DICTIONARY_PROMPT)
  }

  resetPlainPrompt(): void {
    this.resetPrompt(SETTINGS_FIELD.plainPrompt, DEFAULT_PLAIN_PROMPT)
  }

  subscribe(callback: (snapshot: SettingsSnapshot) => void): () => void {
    if (this.disposed) return () => {}
    this.subscribers.add(callback)
    let active = true
    return () => {
      if (!active) return
      active = false
      this.subscribers.delete(callback)
    }
  }

  dispose(): void {
    this.disposed = true
    this.subscribers.clear()
  }

  private savePrompt(field: PromptField, value: string): ValidationResult<void> {
    if (typeof value !== 'string') {
      return failure([{
        field,
        code: 'invalid-prompt',
        messageKey: 'error-settings-invalid',
      }])
    }
    const errors = this.validatePrompt(field, value)
    if (errors) return failure(errors)
    return this.commitOrFail([{ key: PREF_KEYS[field], value, field }])
  }

  private resetPrompt(field: PromptField, value: string): void {
    const errors = this.writePrefs([{ key: PREF_KEYS[field], value, field }])
    if (errors) return
    this.commit()
  }

  private validatePrompt(field: PromptField, value: string): FieldError[] | null {
    let result: ValidationResult<void>
    try {
      result = field === SETTINGS_FIELD.dictionaryPrompt
        ? this.promptEngine.validateDictionaryPrompt(value)
        : this.promptEngine.validatePlainPrompt(value)
    }
    catch (error) {
      this.logger?.error('settings.prompt-validation-failed', {
        field,
        error: messageOf(error),
      })
      return [{
        field,
        code: 'prompt-validation-failed',
        messageKey: 'error-settings-invalid',
      }]
    }

    if (result && result.ok === false) {
      if (Array.isArray(result.errors) && result.errors.length > 0) {
        // 引擎可能使用自己的字段名；设置接口统一报告本次保存的字段。
        return result.errors.map(error => ({ ...error, field }))
      }
      return [{
        field,
        code: 'invalid-prompt',
        messageKey: 'error-settings-invalid',
      }]
    }
    if (!result || result.ok !== true) {
      this.logger?.error('settings.prompt-validation-failed', {
        field,
        error: 'malformed-result',
      })
      return [{
        field,
        code: 'invalid-prompt',
        messageKey: 'error-settings-invalid',
      }]
    }
    return null
  }

  /**
   * 全部写入成功，或回滚已写入的值。成功返回 null；prefs 失败不得逃逸到
   * UI 或翻译管线，因此本方法不抛异常。
   */
  private writePrefs(entries: PrefWrite[]): FieldError[] | null {
    const previous: Array<{ key: string; value: unknown }> = []
    for (const entry of entries) {
      const captured = this.readForRollback(entry.key)
      if (!captured.ok) {
        // 读取不到旧值时不写入，否则后续失败回滚可能误删已有偏好。
        this.logger?.error('settings.pref-write-failed', {
          field: entry.field,
          error: 'read-failed',
        })
        return [{
          field: entry.field,
          code: 'save-failed',
          messageKey: 'prefs-error-save-failed',
        }]
      }
      previous.push({ key: entry.key, value: captured.value })
    }
    let written = 0
    try {
      for (const entry of entries) {
        this.prefs.set(entry.key, entry.value)
        written += 1
      }
      return null
    }
    catch (error) {
      for (let index = written - 1; index >= 0; index -= 1) {
        this.restorePref(previous[index].key, previous[index].value)
      }
      const field = entries[written]?.field ?? entries[0]?.field ?? 'settings'
      this.logger?.error('settings.pref-write-failed', {
        field,
        error: messageOf(error),
      })
      return [{
        field,
        code: 'save-failed',
        messageKey: 'prefs-error-save-failed',
      }]
    }
  }

  private commitOrFail(entries: PrefWrite[]): ValidationResult<void> {
    const errors = this.writePrefs(entries)
    if (errors) return failure(errors)
    this.commit()
    return ok()
  }

  private commit(): void {
    this.revision += 1
    this.notify()
  }

  private notify(): void {
    if (this.disposed) return
    if (this.notifying) {
      // 订阅者在回调中保存：在当前轮结束后补发一轮，避免嵌套通知。
      this.notificationPending = true
      return
    }
    this.notifying = true
    let rounds = 0
    try {
      do {
        this.notificationPending = false
        // 每轮开头取一次快照，保证本轮通知的版本一致。
        const current = this.snapshot()
        // 遍历副本，允许订阅者在回调中取消订阅；同一轮中已移除的回调跳过。
        for (const callback of [...this.subscribers]) {
          if (this.disposed || !this.subscribers.has(callback)) continue
          try {
            // 每个订阅者拿到独立副本，互相修改不会串扰。
            callback(copySnapshot(current))
          }
          catch (error) {
            this.logger?.error('settings.subscriber-failed', { error: messageOf(error) })
          }
        }
        rounds += 1
      } while (
        !this.disposed
        && this.notificationPending
        && rounds < MAX_NOTIFICATION_ROUNDS
      )
      if (this.notificationPending) {
        this.logger?.warn('settings.notification-loop', { rounds })
      }
    }
    finally {
      this.notifying = false
      this.notificationPending = false
    }
  }

  private restorePref(key: string, value: unknown): void {
    try {
      if (value === undefined) this.prefs.clear(key)
      else this.prefs.set(key, value)
    }
    catch (error) {
      this.logger?.warn('settings.pref-restore-failed', {
        key,
        error: messageOf(error),
      })
    }
  }

  private readForRollback(key: string): { ok: true; value: unknown } | { ok: false } {
    try {
      return { ok: true, value: this.prefs.get(key) }
    }
    catch (error) {
      this.logger?.warn('settings.pref-read-failed', {
        key,
        error: messageOf(error),
      })
      return { ok: false }
    }
  }

  private safeGet(key: string): unknown {
    const captured = this.readForRollback(key)
    return captured.ok ? captured.value : undefined
  }

  private readString(key: string): string {
    const value = this.safeGet(key)
    return typeof value === 'string' ? value : ''
  }

  private readTargetLanguage(): TargetLanguage {
    const value = this.safeGet(PREF_KEYS.targetLanguage)
    return isTargetLanguage(value) ? value : DEFAULT_TARGET_LANGUAGE
  }

  private readProtocol(): AiProtocol {
    const value = this.safeGet(PREF_KEYS.protocol)
    return isAiProtocol(value) ? value : DEFAULT_AI_PROTOCOL
  }

  private readPrompt(key: string, fallback: string): string {
    const value = this.safeGet(key)
    // 空白的已存 prompt 无法用于翻译，按未配置处理，回退到内置 prompt。
    return typeof value === 'string' && value.trim() !== '' ? value : fallback
  }
}

export function createSettingsService(deps: SettingsServiceDeps): SettingsService {
  return new DefaultSettingsService(deps)
}
