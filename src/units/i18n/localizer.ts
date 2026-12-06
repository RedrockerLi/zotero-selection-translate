import type { Localizer } from '../../foundation/interfaces'
import type { L10nKey } from '../../foundation/l10n'
import { isL10nKey } from '../../foundation/l10n'
import type { LocalizationFactory, LocalizationLike } from '../../foundation/ports'
import type { TargetLanguage } from '../../foundation/types'
import {
  FALLBACK_STRINGS,
  LANGUAGE_NAMES,
  type SupportedLocale,
} from './strings'

export interface LocalizerDeps {
  localization?: LocalizationFactory
  locale?: string
}

type L10nParams = Record<string, string | number>

/**
 * 只支持随包提供的两套 FTL：中文语言标记统一落到 zh-CN，其余语言
 * 使用 en-US，保证内置回退表与 FTL 的语言选择一致。
 */
export function resolveLocale(value: unknown): SupportedLocale {
  if (typeof value !== 'string') return 'en-US'
  const tag = value.trim().replace(/_/g, '-').toLowerCase()
  if (tag === 'zh' || tag.startsWith('zh-')) return 'zh-CN'
  return 'en-US'
}

function readZoteroLocale(): string | null {
  try {
    if (typeof Zotero === 'undefined') return null
    const value = Zotero?.locale
    return typeof value === 'string' && value.trim() ? value : null
  }
  catch {
    // Zotero 全局对象在测试或非 chrome 环境下可能不可用或抛错
    return null
  }
}

function asLocalizationLike(value: unknown): LocalizationLike | null {
  if (!value || (typeof value !== 'object' && typeof value !== 'function')) return null
  const candidate = value as { formatValueSync?: unknown }
  return typeof candidate.formatValueSync === 'function'
    ? (value as LocalizationLike)
    : null
}

function createDefaultLocalization(): LocalizationLike | null {
  if (typeof Localization === 'undefined') return null
  try {
    return asLocalizationLike(new Localization(['zotero-selection-translate.ftl'], true))
  }
  catch {
    // FTL 未注册、Localization 构造参数不兼容或消息解析失败时退回内置表
    return null
  }
}

function createLocalization(factory: LocalizationFactory | undefined): LocalizationLike | null {
  if (!factory) return createDefaultLocalization()
  try {
    return asLocalizationLike(factory.create())
  }
  catch {
    return null
  }
}

/**
 * 其他单元可能用组件字段名调用同一消息（例如 CacheStats 的 entries/bytes），
 * 这里把常见别名映射到 FTL 中使用的规范参数名。
 */
const PARAM_ALIASES: Partial<Record<L10nKey, Readonly<Record<string, string>>>> = {
  'card-original-word': {
    originalWord: 'word',
    displayWord: 'word',
    text: 'word',
  },
  'prefs-key-tail': {
    masked: 'tail',
    last4: 'tail',
    suffix: 'tail',
  },
  'prefs-api-key-status-saved': {
    masked: 'tail',
    last4: 'tail',
    suffix: 'tail',
  },
  'prefs-test-success': {
    elapsed: 'elapsedMs',
    durationMs: 'elapsedMs',
    ms: 'elapsedMs',
  },
  'prefs-test-failure': {
    error: 'message',
    reason: 'message',
    detail: 'message',
  },
  'prefs-test-failure-detail': {
    error: 'message',
    reason: 'message',
  },
  'prefs-error-prompt-missing-variable': {
    names: 'variables',
    list: 'variables',
    fields: 'variables',
  },
  'prefs-error-prompt-unknown-variable': {
    names: 'variables',
    list: 'variables',
    fields: 'variables',
  },
  'cache-lookups-value': {
    count: 'entries',
    size: 'bytes',
    sizeText: 'bytes',
  },
  'cache-audio-value': {
    count: 'entries',
    size: 'bytes',
    sizeText: 'bytes',
  },
  'about-version': {
    versionString: 'version',
  },
}

function normalizeParams(key: L10nKey, params?: L10nParams): L10nParams | undefined {
  if (!params) return undefined
  const aliases = PARAM_ALIASES[key]
  if (!aliases) return params
  const normalized: L10nParams = { ...params }
  for (const [alias, canonical] of Object.entries(aliases)) {
    if (!Object.prototype.hasOwnProperty.call(normalized, canonical)
      && Object.prototype.hasOwnProperty.call(params, alias)) {
      normalized[canonical] = params[alias]
    }
  }
  return normalized
}

const PLACEHOLDER = /\{\s*\$([A-Za-z][A-Za-z0-9_-]*)\s*\}/g
const RESIDUAL_PLACEHOLDER = /\{\s*\$[A-Za-z][A-Za-z0-9_-]*\s*\}/

function interpolate(template: string, params: L10nParams | undefined): string {
  // 即使没有参数也要替换占位符，避免把 { $word } 原样显示给用户
  return template.replace(PLACEHOLDER, (_match, name: string) => {
    if (!params || !Object.prototype.hasOwnProperty.call(params, name)) return ''
    const value = params[name]
    return value === undefined || value === null ? '' : String(value)
  })
}

function isUsableMessage(value: unknown, key: string): value is string {
  // 某些 Fluent 实现会原样返回未解析的变量，这种情况也视为失败并回退
  return typeof value === 'string'
    && value.trim().length > 0
    && value !== key
    && !RESIDUAL_PLACEHOLDER.test(value)
}

export function createLocalizer(deps: LocalizerDeps = {}): Localizer {
  const zoteroLocale = readZoteroLocale()
  const hasExplicitLocale = typeof deps.locale === 'string' && deps.locale.trim().length > 0
  const requested = hasExplicitLocale ? deps.locale : zoteroLocale
  const locale = resolveLocale(requested)
  const fallback = FALLBACK_STRINGS[locale]

  let localization: LocalizationLike | null = null
  if (deps.localization) {
    localization = createLocalization(deps.localization)
  }
  else {
    // 默认 Localization 始终按 Zotero 应用语言格式化，无法指定语言。
    // 仅当 locale 没有被显式覆盖，或覆盖值与 Zotero 语言一致，或 Zotero
    // 语言未知时使用它；否则退回与 locale 一致的内置表，避免语言混杂。
    const zoteroResolved = zoteroLocale ? resolveLocale(zoteroLocale) : null
    if (!hasExplicitLocale || zoteroResolved === null || zoteroResolved === locale) {
      localization = createLocalization(undefined)
    }
  }

  return {
    locale,
    t(key: L10nKey, params?: Record<string, string | number>): string {
      // 运行时可能收到未列入清单的键（例如持久化的旧消息键），一律原样返回
      if (!isL10nKey(key)) return key
      const normalized = normalizeParams(key, params)
      if (localization) {
        try {
          const value = localization.formatValueSync(key, normalized)
          if (isUsableMessage(value, key)) return value
        }
        catch {
          // Fluent 实例可能在消息缺失或参数不合法时抛错，继续使用内置表
        }
      }
      const template = fallback[key]
      return template ? interpolate(template, normalized) : key
    },
    languageName(code: TargetLanguage): string {
      // 只认自有键，避免 'constructor'、'__proto__' 等原型属性被当成语言名
      if (Object.prototype.hasOwnProperty.call(LANGUAGE_NAMES, code)) {
        return (LANGUAGE_NAMES as Readonly<Record<string, string>>)[code]
      }
      return code
    },
  }
}
