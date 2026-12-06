import { DICTIONARY, LIMITS } from '../../foundation/constants'
import { isRecord, messageOf } from '../../foundation/util'
import type { CacheService } from '../../foundation/interfaces'
import type { Clock, DatabasePort, FilePort, Logger } from '../../foundation/ports'
import type { CacheStats, DictionaryLookup } from '../../foundation/types'

const PRODUCT = DICTIONARY.product
const SCHEMA_VERSION = DICTIONARY.schemaVersion
const NEGATIVE_LOOKUP_TTL_MS = 24 * 60 * 60 * 1000
const LOOKUP_COLUMNS = [
  'query',
  'product',
  'schema_version',
  'payload',
  'fetched_at',
  'expires_at',
] as const
const AUDIO_COLUMNS = ['url', 'mime', 'bytes', 'size', 'fetched_at'] as const
const CORRUPTION_PATTERN = /corrupt|malformed|not a database|notadb|disk image/i
const SQLITE_CORRUPT = 11
const SQLITE_NOTADB = 26

const CREATE_LOOKUPS_SQL = `CREATE TABLE IF NOT EXISTS lookups (
  query TEXT NOT NULL,
  product TEXT NOT NULL,
  schema_version INTEGER NOT NULL,
  payload TEXT NOT NULL,
  fetched_at INTEGER NOT NULL,
  expires_at INTEGER,
  PRIMARY KEY (query, product, schema_version)
)`

const CREATE_AUDIO_SQL = `CREATE TABLE IF NOT EXISTS audio (
  url TEXT PRIMARY KEY,
  mime TEXT NOT NULL,
  bytes BLOB NOT NULL,
  size INTEGER NOT NULL,
  fetched_at INTEGER NOT NULL
)`

const SELECT_LOOKUP_SQL = `SELECT payload, expires_at FROM lookups
  WHERE query = ? AND product = ? AND schema_version = ?
  LIMIT 1`

const UPSERT_LOOKUP_SQL = `INSERT INTO lookups
  (query, product, schema_version, payload, fetched_at, expires_at)
  VALUES (?, ?, ?, ?, ?, ?)
  ON CONFLICT(query, product, schema_version) DO UPDATE SET
    payload = excluded.payload,
    fetched_at = excluded.fetched_at,
    expires_at = excluded.expires_at`

const UPSERT_AUDIO_SQL = `INSERT INTO audio (url, mime, bytes, size, fetched_at)
  VALUES (?, ?, ?, ?, ?)
  ON CONFLICT(url) DO UPDATE SET
    mime = excluded.mime,
    bytes = excluded.bytes,
    size = excluded.size,
    fetched_at = excluded.fetched_at`

export interface CacheServiceDeps {
  db: DatabasePort
  file: FilePort
  dataDir: string
  dbPath: string
  clock?: Clock
  logger?: Logger
  reopenDb?: (path: string) => DatabasePort
}

type CacheState = 'idle' | 'initializing' | 'ready' | 'unavailable' | 'closed'

function rowsOf(
  result: Record<string, unknown>[] | false | undefined,
): Record<string, unknown>[] {
  return Array.isArray(result) ? result : []
}

function toNumber(value: unknown, fallback = 0): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'bigint') return Number(value)
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return fallback
}

/** 只有损坏类错误才值得重命名重建；瞬时 IO/锁错误不应丢弃整个缓存。 */
function isCorruptionError(error: unknown): boolean {
  const code = (error as { code?: unknown })?.code
  if (typeof code === 'number' && (code === SQLITE_CORRUPT || code === SQLITE_NOTADB)) {
    return true
  }
  if (typeof code === 'string' && /^SQLITE_(CORRUPT|NOTADB)/.test(code)) return true
  return CORRUPTION_PATTERN.test(messageOf(error))
}

/** 校验并解析缓存的 DictionaryLookup；任何结构异常都视为损坏 payload。 */
function parseLookup(payload: string): DictionaryLookup | null {
  let value: unknown
  try {
    value = JSON.parse(payload)
  }
  catch {
    return null
  }
  if (!isRecord(value)) return null
  if (typeof value.query !== 'string') return null
  if (typeof value.fetchedAt !== 'number' || !Number.isFinite(value.fetchedAt)) return null
  if (!Array.isArray(value.candidates)) return null
  for (const candidate of value.candidates) {
    if (!isRecord(candidate)) return null
    if (typeof candidate.entryId !== 'string' || typeof candidate.lemma !== 'string') return null
    if (!Array.isArray(candidate.senses)) return null
    for (const key of ['partOfSpeech', 'ipa', 'audio'] as const) {
      const field = candidate[key]
      if (field !== undefined && typeof field !== 'string') return null
    }
    for (const sense of candidate.senses) {
      if (!isRecord(sense)) return null
      if (typeof sense.id !== 'string' || typeof sense.definition !== 'string') return null
    }
  }
  return value as unknown as DictionaryLookup
}

/** 兼容 Uint8Array、ArrayBuffer、TypedArray 以及 mozStorage 返回的数字数组。 */
function toBytes(value: unknown): Uint8Array | null {
  if (value instanceof Uint8Array) return value
  if (value instanceof ArrayBuffer) return new Uint8Array(value)
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
  }
  if (Array.isArray(value)) {
    const bytes = new Uint8Array(value.length)
    for (let index = 0; index < value.length; index += 1) {
      const item = value[index]
      if (typeof item !== 'number' || !Number.isFinite(item)) return null
      bytes[index] = item & 0xff
    }
    return bytes
  }
  return null
}

function emptyStats(available: boolean): CacheStats {
  return {
    lookups: { entries: 0, bytes: 0 },
    audio: { entries: 0, bytes: 0 },
    available,
  }
}

export function createCacheService(deps: CacheServiceDeps): CacheService {
  let database = deps.db
  let state: CacheState = 'idle'
  let initPromise: Promise<void> | null = null
  let recoveryPromise: Promise<boolean> | null = null
  let closed = false
  // 串行化所有数据库操作，避免清除/写入/恢复之间交错。
  let queue: Promise<unknown> = Promise.resolve()

  const logger = deps.logger
  const clock = deps.clock
  const now = (): number => (clock ? clock.now() : Date.now())

  function warn(event: string, fields?: Record<string, unknown>): void {
    logger?.warn(event, fields)
  }

  async function moveIfExists(from: string, to: string): Promise<void> {
    if (!(await deps.file.exists(from))) return
    await deps.file.move(from, to)
  }

  async function tableColumns(table: 'lookups' | 'audio'): Promise<Set<string>> {
    const rows = rowsOf(await database.queryAsync(`PRAGMA table_info(${table})`))
    return new Set(rows.map(row => String(row.name ?? '')))
  }

  function hasColumns(columns: Set<string>, required: readonly string[]): boolean {
    return required.every(column => columns.has(column))
  }

  async function initializeSchema(): Promise<void> {
    if (deps.dataDir) await deps.file.makeDir(deps.dataDir)

    await database.queryAsync('PRAGMA journal_mode = WAL')
    await database.queryAsync('PRAGMA busy_timeout = 1000')

    const versionRows = rowsOf(await database.queryAsync('PRAGMA user_version'))
    const existingVersion = toNumber(versionRows[0]?.user_version)
    await database.queryAsync(`PRAGMA user_version = ${SCHEMA_VERSION}`)
    // 版本不匹配时丢弃旧 lookups（旧列结构未知）。
    if (existingVersion !== 0 && existingVersion !== SCHEMA_VERSION) {
      await database.queryAsync('DROP TABLE IF EXISTS lookups')
    }

    await database.queryAsync(CREATE_LOOKUPS_SQL)
    await database.queryAsync(CREATE_AUDIO_SQL)

    // 未标记版本号的旧表或半迁移表通过列结构识别并重建。
    if (!hasColumns(await tableColumns('lookups'), LOOKUP_COLUMNS)) {
      warn('cache-lookups-schema-reset')
      await database.queryAsync('DROP TABLE IF EXISTS lookups')
      await database.queryAsync(CREATE_LOOKUPS_SQL)
    }
    // audio 以 URL 为键；列结构可用时保留数据，完全不兼容时才重置。
    if (!hasColumns(await tableColumns('audio'), AUDIO_COLUMNS)) {
      warn('cache-audio-schema-reset')
      await database.queryAsync('DROP TABLE IF EXISTS audio')
      await database.queryAsync(CREATE_AUDIO_SQL)
    }

    // 同一版本内也可能残留其他 product/schema_version 的行。
    await database.queryAsync(
      'DELETE FROM lookups WHERE product != ? OR schema_version != ?',
      [PRODUCT, SCHEMA_VERSION],
    )
  }

  async function recover(): Promise<boolean> {
    if (closed || !deps.reopenDb) return false
    const corruptPath = `${deps.dbPath}.corrupt-${now()}`
    try {
      try {
        await database.closeDatabase()
      }
      catch (error) {
        warn('cache-recover-close-failed', { error: messageOf(error) })
      }
      await moveIfExists(deps.dbPath, corruptPath)
      await moveIfExists(`${deps.dbPath}-wal`, `${corruptPath}-wal`)
      await moveIfExists(`${deps.dbPath}-shm`, `${corruptPath}-shm`)
      database = deps.reopenDb(deps.dbPath)
      await initializeSchema()
      state = 'ready'
      warn('cache-recovered', { corruptPath })
      return true
    }
    catch (error) {
      warn('cache-recover-failed', { error: messageOf(error) })
      state = 'unavailable'
      return false
    }
  }

  function tryRecover(): Promise<boolean> {
    if (!recoveryPromise) {
      recoveryPromise = recover().finally(() => {
        // 成功后允许后续独立损坏再次触发恢复。
        recoveryPromise = null
      })
    }
    return recoveryPromise
  }

  async function initializeWithRecovery(): Promise<void> {
    state = 'initializing'
    try {
      await initializeSchema()
      state = 'ready'
      return
    }
    catch (error) {
      warn('cache-init-failed', { error: messageOf(error) })
    }
    if (!(await tryRecover())) state = 'unavailable'
  }

  function ensureReady(): Promise<void> {
    if (state === 'ready' || state === 'unavailable' || state === 'closed') {
      return Promise.resolve()
    }
    if (!initPromise) initPromise = initializeWithRecovery()
    return initPromise
  }

  function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const result = queue.then(task, task)
    queue = result.then(() => undefined, () => undefined)
    return result
  }

  /**
   * 所有数据库访问的统一入口：初始化失败或操作失败时降级为 no-op；
   * 损坏错误在提供 reopenDb 时重命名重建并重试一次，其他错误只降级。
   */
  async function withDatabase<T>(
    fallback: T,
    operation: (db: DatabasePort) => Promise<T>,
  ): Promise<T> {
    return enqueue(async () => {
      if (closed) return fallback
      await ensureReady()
      if (closed || state !== 'ready') return fallback
      try {
        return await operation(database)
      }
      catch (error) {
        warn('cache-query-failed', { error: messageOf(error) })
        if (!isCorruptionError(error) || !(await tryRecover())) {
          state = 'unavailable'
          return fallback
        }
      }
      try {
        return await operation(database)
      }
      catch (error) {
        warn('cache-query-failed', { error: messageOf(error) })
        state = 'unavailable'
        return fallback
      }
    })
  }

  async function deleteLookupRow(db: DatabasePort, query: string): Promise<void> {
    try {
      await db.queryAsync(
        'DELETE FROM lookups WHERE query = ? AND product = ? AND schema_version = ?',
        [query, PRODUCT, SCHEMA_VERSION],
      )
    }
    catch (error) {
      // 删除损坏行失败不改变“视为 miss”的结果。
      warn('cache-corrupt-lookup-delete-failed', { error: messageOf(error) })
    }
  }

  async function readLookup(
    query: string,
    options: { stale: boolean },
  ): Promise<DictionaryLookup | null> {
    return withDatabase<DictionaryLookup | null>(null, async db => {
      const rows = rowsOf(
        await db.queryAsync(SELECT_LOOKUP_SQL, [query, PRODUCT, SCHEMA_VERSION]),
      )
      const row = rows[0]
      if (!row) return null
      const payload = typeof row.payload === 'string' ? row.payload : ''
      const lookup = payload ? parseLookup(payload) : null
      if (!lookup) {
        await deleteLookupRow(db, query)
        return null
      }
      if (options.stale) {
        // stale 只用于网络失败后的正结果回退；负结果一律不返回。
        return lookup.candidates.length > 0 ? lookup : null
      }
      const expiresAt = row.expires_at === null || row.expires_at === undefined
        ? null
        : toNumber(row.expires_at)
      if (expiresAt !== null && now() >= expiresAt) return null
      return lookup
    })
  }

  interface EvictionSpec {
    table: 'lookups' | 'audio'
    keyColumn: 'rowid' | 'url'
    sizeExpression: string
    limit: number
  }

  /** 先做一次聚合判断，超限后才按 fetched_at 从旧到新读取并删除。 */
  async function enforceLimit(db: DatabasePort, spec: EvictionSpec): Promise<void> {
    const totals = rowsOf(
      await db.queryAsync(
        `SELECT COALESCE(SUM(${spec.sizeExpression}), 0) AS bytes FROM ${spec.table}`,
      ),
    )
    let total = toNumber(totals[0]?.bytes)
    if (total <= spec.limit) return

    const rows = rowsOf(
      await db.queryAsync(
        `SELECT ${spec.keyColumn} AS item_key, ${spec.sizeExpression} AS bytes
         FROM ${spec.table} ORDER BY fetched_at ASC, rowid ASC`,
      ),
    )
    const evicted: Array<string | number> = []
    for (const row of rows) {
      if (total <= spec.limit) break
      const key = row.item_key
      if (typeof key !== 'string' && typeof key !== 'number') continue
      evicted.push(key)
      total -= toNumber(row.bytes)
    }
    for (let index = 0; index < evicted.length; index += 200) {
      const chunk = evicted.slice(index, index + 200)
      await db.queryAsync(
        `DELETE FROM ${spec.table} WHERE ${spec.keyColumn} IN (${chunk.map(() => '?').join(', ')})`,
        chunk,
      )
    }
  }

  async function enforceLookupLimit(db: DatabasePort): Promise<void> {
    await enforceLimit(db, {
      table: 'lookups',
      keyColumn: 'rowid',
      sizeExpression: 'LENGTH(payload)',
      limit: LIMITS.lookupsCacheBytes,
    })
  }

  async function enforceAudioLimit(db: DatabasePort): Promise<void> {
    await enforceLimit(db, {
      table: 'audio',
      keyColumn: 'url',
      sizeExpression: 'size',
      limit: LIMITS.audioCacheBytes,
    })
  }

  async function ready(): Promise<void> {
    await ensureReady()
  }

  async function getLookup(query: string): Promise<DictionaryLookup | null> {
    return readLookup(query, { stale: false })
  }

  async function getStaleLookup(query: string): Promise<DictionaryLookup | null> {
    return readLookup(query, { stale: true })
  }

  async function putLookup(
    query: string,
    lookup: DictionaryLookup,
    ttlMs: number | null,
  ): Promise<void> {
    let payload: string
    try {
      payload = JSON.stringify(lookup)
    }
    catch (error) {
      warn('cache-serialize-failed', { error: messageOf(error) })
      return
    }
    const candidates = Array.isArray(lookup?.candidates) ? lookup.candidates : []
    const fetchedAt = now()
    // 正结果永久缓存；负结果默认 24 小时，调用方可用 ttlMs 覆盖。
    const effectiveTtl = ttlMs === null || !Number.isFinite(ttlMs)
      ? NEGATIVE_LOOKUP_TTL_MS
      : Math.max(0, ttlMs)
    const expiresAt = candidates.length > 0 ? null : fetchedAt + effectiveTtl

    await withDatabase<void>(undefined, async db => {
      await db.queryAsync(UPSERT_LOOKUP_SQL, [
        query,
        PRODUCT,
        SCHEMA_VERSION,
        payload,
        fetchedAt,
        expiresAt,
      ])
      await enforceLookupLimit(db)
    })
  }

  async function getAudio(
    url: string,
  ): Promise<{ mime: string; bytes: Uint8Array } | null> {
    return withDatabase<{ mime: string; bytes: Uint8Array } | null>(null, async db => {
      const rows = rowsOf(await db.queryAsync('SELECT mime, bytes FROM audio WHERE url = ?', [url]))
      const row = rows[0]
      if (!row) return null
      const mime = typeof row.mime === 'string' ? row.mime : ''
      const bytes = toBytes(row.bytes)
      if (!mime || !bytes) return null
      return { mime, bytes }
    })
  }

  async function putAudio(url: string, mime: string, bytes: Uint8Array): Promise<void> {
    const data = toBytes(bytes)
    if (!data) {
      warn('cache-audio-invalid-bytes', { url })
      return
    }
    const fetchedAt = now()
    await withDatabase<void>(undefined, async db => {
      await db.queryAsync(UPSERT_AUDIO_SQL, [url, mime, data, data.byteLength, fetchedAt])
      await enforceAudioLimit(db)
    })
  }

  async function readStats(db: DatabasePort): Promise<CacheStats> {
    const lookupRows = rowsOf(
      await db.queryAsync(
        'SELECT COUNT(*) AS entries, COALESCE(SUM(LENGTH(payload)), 0) AS bytes FROM lookups',
      ),
    )
    const audioRows = rowsOf(
      await db.queryAsync(
        'SELECT COUNT(*) AS entries, COALESCE(SUM(size), 0) AS bytes FROM audio',
      ),
    )
    return {
      lookups: {
        entries: toNumber(lookupRows[0]?.entries),
        bytes: toNumber(lookupRows[0]?.bytes),
      },
      audio: {
        entries: toNumber(audioRows[0]?.entries),
        bytes: toNumber(audioRows[0]?.bytes),
      },
      available: true,
    }
  }

  async function stats(): Promise<CacheStats> {
    if (closed) return emptyStats(false)
    await ensureReady()
    if (closed || state !== 'ready') return emptyStats(false)
    const result = await withDatabase<CacheStats | null>(null, readStats)
    return result ?? emptyStats(false)
  }

  async function clearLookups(): Promise<void> {
    await withDatabase<void>(undefined, async db => {
      await db.queryAsync('DELETE FROM lookups')
      // 只清理词典缓存表，不触碰 audio、credentials.json 与 prefs。
      await db.queryAsync('VACUUM')
    })
  }

  async function clearAudio(): Promise<void> {
    await withDatabase<void>(undefined, async db => {
      await db.queryAsync('DELETE FROM audio')
      // 只清理发音缓存表，不触碰 lookups、credentials.json 与 prefs。
      await db.queryAsync('VACUUM')
    })
  }

  async function close(): Promise<void> {
    if (closed) return
    closed = true
    state = 'closed'
    try {
      await initPromise
    }
    catch (error) {
      warn('cache-close-init-failed', { error: messageOf(error) })
    }
    // 等待已排队的操作与可能正在进行的恢复，避免关闭后又重开连接。
    try {
      await queue
    }
    catch (error) {
      warn('cache-close-queue-failed', { error: messageOf(error) })
    }
    if (recoveryPromise) {
      try {
        await recoveryPromise
      }
      catch (error) {
        warn('cache-close-recover-failed', { error: messageOf(error) })
      }
    }
    try {
      await database.closeDatabase()
    }
    catch (error) {
      warn('cache-close-failed', { error: messageOf(error) })
    }
  }

  return {
    ready,
    getLookup,
    getStaleLookup,
    putLookup,
    getAudio,
    putAudio,
    stats,
    clearLookups,
    clearAudio,
    close,
  }
}
