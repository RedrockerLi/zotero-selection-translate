import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DICTIONARY, LIMITS } from '../../../src/foundation/constants'
import type { CacheService } from '../../../src/foundation/interfaces'
import type { DatabasePort } from '../../../src/foundation/ports'
import type { DictionaryLookup } from '../../../src/foundation/types'
import { createCacheService } from '../../../src/units/cache'
import { FakeClock } from '../../helpers/fake-clock'
import { NodeSqliteDb } from '../../helpers/node-sqlite-db'
import {
  NodeFilePort,
  RecordingLogger,
  makeTempDir,
  removeTempDir,
} from './test-helpers'

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
const AUDIO_URL = 'https://media.merriam-webster.com/audio/prons/en/us/mp3/test.mp3'

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanups.length) {
    const cleanup = cleanups.pop()
    if (!cleanup) continue
    try {
      await cleanup()
    }
    catch {
      // 清理失败不掩盖测试结果。
    }
  }
})

function trackService(cache: CacheService): void {
  cleanups.push(() => cache.close())
}

function trackDir(directory: string): void {
  cleanups.push(() => removeTempDir(directory))
}

interface HarnessOptions {
  db?: DatabasePort
  reopenDb?: (dbPath: string) => DatabasePort
}

interface Harness {
  dir: string
  dbPath: string
  db: DatabasePort
  file: NodeFilePort
  clock: FakeClock
  logger: RecordingLogger
  cache: CacheService
}

async function makeHarness(options: HarnessOptions = {}): Promise<Harness> {
  const dir = await makeTempDir('ztr-cache-test-')
  trackDir(dir)
  const dbPath = path.join(dir, 'cache.sqlite')
  const db = options.db ?? new NodeSqliteDb(dbPath)
  const file = new NodeFilePort()
  const clock = new FakeClock()
  const logger = new RecordingLogger()
  const cache = createCacheService({
    db,
    file,
    dataDir: dir,
    dbPath,
    clock,
    logger,
    reopenDb: options.reopenDb,
  })
  trackService(cache)
  return { dir, dbPath, db, file, clock, logger, cache }
}

function makeLookup(query = 'word', definitions: string[] = ['a definition']): DictionaryLookup {
  return {
    query,
    fetchedAt: 0,
    candidates: [
      {
        entryId: `${query}-entry`,
        lemma: query,
        partOfSpeech: 'noun',
        ipa: 'wɜːrd',
        audio: AUDIO_URL,
        senses: definitions.map((definition, index) => ({
          id: `${query}-sense-${index}`,
          definition,
        })),
      },
    ],
  }
}

function makeNegative(query = 'missing'): DictionaryLookup {
  return { query, fetchedAt: 0, candidates: [] }
}

async function rawLookupRow(
  db: DatabasePort,
  query: string,
): Promise<Record<string, unknown> | undefined> {
  const rows = await db.queryAsync(
    'SELECT payload, fetched_at, expires_at FROM lookups WHERE query = ?',
    [query],
  )
  return Array.isArray(rows) ? rows[0] : undefined
}

async function countRows(db: DatabasePort, table: 'lookups' | 'audio'): Promise<number> {
  const rows = await db.queryAsync(`SELECT COUNT(*) AS count FROM ${table}`)
  const row = Array.isArray(rows) ? rows[0] : undefined
  return Number(row?.count ?? 0)
}

describe('cache service lookups', () => {
  it('caches a positive lookup permanently', async () => {
    const { cache, clock, db } = await makeHarness()
    await cache.ready()
    const lookup = makeLookup('permanent')

    await cache.putLookup('permanent', lookup, null)

    expect(await cache.getLookup('permanent')).toEqual(lookup)
    const row = await rawLookupRow(db, 'permanent')
    expect(row?.expires_at).toBeNull()
    expect(row?.fetched_at).toBe(0)

    clock.advance(365 * DAY)
    expect(await cache.getLookup('permanent')).toEqual(lookup)
    expect(await cache.getStaleLookup('permanent')).toEqual(lookup)
  })

  it('expires a negative lookup after 24 hours by default', async () => {
    const { cache, clock, db } = await makeHarness()
    await cache.ready()
    const negative = makeNegative('ghost')

    await cache.putLookup('ghost', negative, null)

    const row = await rawLookupRow(db, 'ghost')
    expect(row?.expires_at).toBe(DAY)
    expect(await cache.getLookup('ghost')).toEqual(negative)

    clock.advance(DAY - 1)
    expect(await cache.getLookup('ghost')).toEqual(negative)
    clock.advance(1)
    expect(await cache.getLookup('ghost')).toBeNull()
    expect(await cache.getStaleLookup('ghost')).toBeNull()
  })

  it('honors an explicit negative ttl', async () => {
    const { cache, clock, db } = await makeHarness()
    await cache.ready()

    await cache.putLookup('short', makeNegative('short'), 5_000)
    expect((await rawLookupRow(db, 'short'))?.expires_at).toBe(5_000)

    clock.advance(5_000)
    expect(await cache.getLookup('short')).toBeNull()
  })

  it('falls back to 24 hours when the ttl is not finite', async () => {
    const { cache, clock, db } = await makeHarness()
    await cache.ready()

    await cache.putLookup('nan', makeNegative('nan'), Number.NaN)
    expect((await rawLookupRow(db, 'nan'))?.expires_at).toBe(DAY)

    clock.advance(DAY)
    expect(await cache.getLookup('nan')).toBeNull()
  })

  it('returns stale results only for positive candidates', async () => {
    const { cache, clock } = await makeHarness()
    await cache.ready()
    const positive = makeLookup('kept')
    const negative = makeNegative('gone')

    await cache.putLookup('kept', positive, null)
    await cache.putLookup('gone', negative, null)
    clock.advance(10 * DAY)

    expect(await cache.getStaleLookup('kept')).toEqual(positive)
    expect(await cache.getStaleLookup('gone')).toBeNull()
    expect(await cache.getStaleLookup('unknown')).toBeNull()
  })

  it('treats a corrupted payload as a miss and deletes the row', async () => {
    const { cache, db } = await makeHarness()
    await cache.ready()
    await cache.putLookup('broken', makeLookup('broken'), null)

    await db.queryAsync('UPDATE lookups SET payload = ? WHERE query = ?', ['{not-json', 'broken'])

    expect(await cache.getLookup('broken')).toBeNull()
    expect(await countRows(db, 'lookups')).toBe(0)
  })

  it('deletes a structurally invalid payload on stale reads', async () => {
    const { cache, db } = await makeHarness()
    await cache.ready()
    await db.queryAsync(
      `INSERT INTO lookups (query, product, schema_version, payload, fetched_at, expires_at)
       VALUES (?, ?, ?, ?, ?, NULL)`,
      ['shape', DICTIONARY.product, DICTIONARY.schemaVersion, '{"query":"shape","candidates":"nope"}', 1],
    )

    expect(await cache.getStaleLookup('shape')).toBeNull()
    expect(await countRows(db, 'lookups')).toBe(0)
  })

  it('upserts an existing query without duplicating rows', async () => {
    const { cache, clock, db } = await makeHarness()
    await cache.ready()

    await cache.putLookup('same', makeLookup('same'), null)
    clock.advance(1000)
    await cache.putLookup('same', makeNegative('same'), null)

    expect(await countRows(db, 'lookups')).toBe(1)
    expect(await cache.getLookup('same')).toEqual(makeNegative('same'))
    expect((await rawLookupRow(db, 'same'))?.fetched_at).toBe(1000)
  })
})

describe('cache service audio', () => {
  it('round-trips mime and bytes', async () => {
    const { cache } = await makeHarness()
    await cache.ready()
    const bytes = new Uint8Array([0, 1, 2, 127, 128, 255])

    await cache.putAudio(AUDIO_URL, 'audio/mpeg', bytes)

    const stored = await cache.getAudio(AUDIO_URL)
    expect(stored?.mime).toBe('audio/mpeg')
    expect(stored?.bytes).toBeInstanceOf(Uint8Array)
    expect(Array.from(stored?.bytes ?? [])).toEqual(Array.from(bytes))
    expect(await cache.getAudio('https://media.merriam-webster.com/none.mp3')).toBeNull()
  })

  it('accepts mozStorage-style numeric byte arrays on read', async () => {
    const { cache, db, file, dir, dbPath, clock } = await makeHarness()
    await cache.ready()
    const bytes = new Uint8Array([10, 20, 30, 255])
    await cache.putAudio(AUDIO_URL, 'audio/mpeg', bytes)

    const arrayBytesDb: DatabasePort = {
      async queryAsync(sql, params, options) {
        const result = await db.queryAsync(sql, params, options)
        if (!Array.isArray(result)) return result
        return result.map(row => (
          row.bytes instanceof Uint8Array
            ? { ...row, bytes: Array.from(row.bytes) }
            : row
        ))
      },
      closeDatabase() {
        return db.closeDatabase()
      },
    }
    const wrapped = createCacheService({
      db: arrayBytesDb,
      file,
      dataDir: dir,
      dbPath,
      clock,
    })
    trackService(wrapped)
    await wrapped.ready()

    const stored = await wrapped.getAudio(AUDIO_URL)
    expect(Array.from(stored?.bytes ?? [])).toEqual(Array.from(bytes))
  })

  it('replaces bytes when the same url is written again', async () => {
    const { cache } = await makeHarness()
    await cache.ready()

    await cache.putAudio(AUDIO_URL, 'audio/mpeg', new Uint8Array([1, 2, 3]))
    await cache.putAudio(AUDIO_URL, 'audio/ogg', new Uint8Array([9, 9]))

    const stored = await cache.getAudio(AUDIO_URL)
    expect(stored?.mime).toBe('audio/ogg')
    expect(Array.from(stored?.bytes ?? [])).toEqual([9, 9])
  })
})

describe('cache service stats and clear', () => {
  it('reports entry counts and byte sizes', async () => {
    const { cache, db } = await makeHarness()
    await cache.ready()
    const lookup = makeLookup('stats', ['first', 'second'])
    const bytes = new Uint8Array([1, 2, 3, 4])

    await cache.putLookup('stats', lookup, null)
    await cache.putAudio(AUDIO_URL, 'audio/mpeg', bytes)

    const stats = await cache.stats()
    const rawSize = await db.queryAsync('SELECT LENGTH(payload) AS bytes FROM lookups')
    expect(stats.available).toBe(true)
    expect(stats.lookups.entries).toBe(1)
    expect(stats.lookups.bytes).toBe(Number(Array.isArray(rawSize) ? rawSize[0]?.bytes : 0))
    expect(stats.audio).toEqual({ entries: 1, bytes: 4 })
  })

  it('clears only the lookup table and vacuums without touching credentials', async () => {
    const { cache, dir, file } = await makeHarness()
    await cache.ready()
    const credentialsPath = path.join(dir, 'credentials.json')
    await writeFile(credentialsPath, '{"ai":"secret"}')
    await cache.putLookup('key', makeLookup('key'), null)
    await cache.putAudio(AUDIO_URL, 'audio/mpeg', new Uint8Array([1, 2, 3]))

    await cache.clearLookups()

    expect(await cache.stats()).toEqual({
      lookups: { entries: 0, bytes: 0 },
      audio: { entries: 1, bytes: 3 },
      available: true,
    })
    expect(await file.readText(credentialsPath)).toBe('{"ai":"secret"}')
    expect(await cache.getAudio(AUDIO_URL)).not.toBeNull()

    await cache.putLookup('after', makeLookup('after'), null)
    expect(await cache.getLookup('after')).not.toBeNull()
  })

  it('clears only the audio table', async () => {
    const { cache } = await makeHarness()
    await cache.ready()
    await cache.putLookup('key', makeLookup('key'), null)
    await cache.putAudio(AUDIO_URL, 'audio/mpeg', new Uint8Array([1, 2, 3]))

    await cache.clearAudio()

    const stats = await cache.stats()
    expect(stats.lookups.entries).toBe(1)
    expect(stats.audio).toEqual({ entries: 0, bytes: 0 })
    expect(await cache.getAudio(AUDIO_URL)).toBeNull()
    expect(await cache.getLookup('key')).not.toBeNull()
  })

  it('serializes clear against a concurrent write', async () => {
    const { cache } = await makeHarness()
    await cache.ready()
    await cache.putAudio(AUDIO_URL, 'audio/mpeg', new Uint8Array([1, 2, 3]))

    const clearing = cache.clearLookups()
    const writing = cache.putLookup('racing', makeLookup('racing'), null)
    await Promise.all([clearing, writing])

    expect(await cache.getLookup('racing')).not.toBeNull()
    expect((await cache.stats()).audio.entries).toBe(1)
  })

  it('reports unavailable stats when the database cannot be opened', async () => {
    const failingDb: DatabasePort = {
      async queryAsync() {
        throw new Error('db offline')
      },
      async closeDatabase() {},
    }
    const { cache, logger } = await makeHarness({ db: failingDb })

    await cache.ready()

    expect(await cache.stats()).toEqual({
      lookups: { entries: 0, bytes: 0 },
      audio: { entries: 0, bytes: 0 },
      available: false,
    })
    expect(logger.warnings()).toContain('cache-init-failed')
  })
})

describe('cache service eviction', () => {
  it('evicts the oldest lookups until below 16 MiB', async () => {
    const { cache, db, clock } = await makeHarness()
    await cache.ready()
    const definitionSize = 9 * 1024 * 1024
    const oldest = ['old-1', 'old-2', 'old-3']

    for (let index = 0; index < oldest.length; index += 1) {
      const query = oldest[index]
      const payload = JSON.stringify(makeLookup(query, ['x'.repeat(definitionSize)]))
      await db.queryAsync(
        `INSERT INTO lookups (query, product, schema_version, payload, fetched_at, expires_at)
         VALUES (?, ?, ?, ?, ?, NULL)`,
        [query, DICTIONARY.product, DICTIONARY.schemaVersion, payload, index + 1],
      )
    }
    clock.advance(10)

    await cache.putLookup('new', makeLookup('new'), null)

    const stats = await cache.stats()
    expect(stats.lookups.entries).toBe(2)
    expect(stats.lookups.bytes).toBeLessThanOrEqual(LIMITS.lookupsCacheBytes)
    expect(await cache.getLookup('old-1')).toBeNull()
    expect(await cache.getLookup('old-2')).toBeNull()
    expect(await cache.getLookup('old-3')).not.toBeNull()
    expect(await cache.getLookup('new')).not.toBeNull()
  })

  it('evicts the oldest audio until below 50 MiB', async () => {
    const { cache, db, clock } = await makeHarness()
    await cache.ready()
    const bigBytes = new Uint8Array(26 * 1024 * 1024)
    bigBytes.fill(7)
    const oldest = ['https://media.merriam-webster.com/old-a.mp3', 'https://media.merriam-webster.com/old-b.mp3']

    for (let index = 0; index < oldest.length; index += 1) {
      await db.queryAsync(
        `INSERT INTO audio (url, mime, bytes, size, fetched_at)
         VALUES (?, ?, ?, ?, ?)`,
        [oldest[index], 'audio/mpeg', bigBytes, bigBytes.byteLength, index + 1],
      )
    }
    clock.advance(3)

    await cache.putAudio(AUDIO_URL, 'audio/mpeg', new Uint8Array([1, 2, 3]))

    const stats = await cache.stats()
    expect(stats.audio.entries).toBe(2)
    expect(stats.audio.bytes).toBeLessThanOrEqual(LIMITS.audioCacheBytes)
    expect(await cache.getAudio(oldest[0])).toBeNull()
    expect((await cache.getAudio(oldest[1]))?.bytes.byteLength).toBe(bigBytes.byteLength)
    expect(Array.from((await cache.getAudio(AUDIO_URL))?.bytes ?? [])).toEqual([1, 2, 3])
  })
})

describe('cache service schema handling', () => {
  it('drops obsolete lookups but keeps audio on user_version mismatch', async () => {
    const { cache, db } = await makeHarness()
    await db.queryAsync('CREATE TABLE lookups (query TEXT, legacy INTEGER)')
    await db.queryAsync('INSERT INTO lookups (query, legacy) VALUES (?, ?)', ['legacy', 1])
    await db.queryAsync(
      `CREATE TABLE audio (
        url TEXT PRIMARY KEY,
        mime TEXT NOT NULL,
        bytes BLOB NOT NULL,
        size INTEGER NOT NULL,
        fetched_at INTEGER NOT NULL
      )`,
    )
    const keptBytes = new Uint8Array([9, 8, 7])
    await db.queryAsync(
      `INSERT INTO audio (url, mime, bytes, size, fetched_at)
       VALUES (?, ?, ?, ?, ?)`,
      [AUDIO_URL, 'audio/mpeg', keptBytes, keptBytes.byteLength, 1],
    )
    await db.queryAsync('PRAGMA user_version = 2')

    await cache.ready()

    expect((await cache.stats()).lookups.entries).toBe(0)
    expect(Array.from((await cache.getAudio(AUDIO_URL))?.bytes ?? [])).toEqual([9, 8, 7])
    await cache.putLookup('fresh', makeLookup('fresh'), null)
    expect(await cache.getLookup('fresh')).not.toBeNull()

    const versionRows = await db.queryAsync('PRAGMA user_version')
    expect(Array.isArray(versionRows) ? Number(versionRows[0]?.user_version) : -1).toBe(1)
  })

  it('resets an unversioned legacy lookups table', async () => {
    const { cache, db } = await makeHarness()
    await db.queryAsync('CREATE TABLE lookups (query TEXT, legacy INTEGER)')
    await db.queryAsync('INSERT INTO lookups (query, legacy) VALUES (?, ?)', ['legacy', 1])

    await cache.ready()

    expect((await cache.stats()).lookups.entries).toBe(0)
    await cache.putLookup('fresh', makeLookup('fresh'), null)
    expect(await cache.getLookup('fresh')).not.toBeNull()
  })

  it('deletes rows with a mismatched product or schema_version', async () => {
    const harness = await makeHarness()
    await harness.cache.ready()
    await harness.db.queryAsync(
      `INSERT INTO lookups (query, product, schema_version, payload, fetched_at, expires_at)
       VALUES (?, ?, ?, ?, ?, NULL)`,
      ['obsolete', DICTIONARY.product, 0, JSON.stringify(makeLookup('obsolete')), 1],
    )
    await harness.db.queryAsync(
      `INSERT INTO lookups (query, product, schema_version, payload, fetched_at, expires_at)
       VALUES (?, ?, ?, ?, ?, NULL)`,
      ['other-product', 'spanish', DICTIONARY.schemaVersion, JSON.stringify(makeLookup('other-product')), 1],
    )

    const fresh = createCacheService({
      db: harness.db,
      file: harness.file,
      dataDir: harness.dir,
      dbPath: harness.dbPath,
      clock: harness.clock,
      logger: harness.logger,
    })
    trackService(fresh)
    await fresh.ready()

    expect((await fresh.stats()).lookups.entries).toBe(0)
  })
})

describe('cache service corruption recovery', () => {
  it('renames the corrupt database and sidecars, then rebuilds', async () => {
    class ThrowingDb implements DatabasePort {
      async queryAsync(): Promise<Record<string, unknown>[] | false | undefined> {
        throw new Error('database disk image is malformed')
      }

      async closeDatabase(): Promise<void> {}
    }

    const dir = await makeTempDir('ztr-cache-corrupt-')
    trackDir(dir)
    const dbPath = path.join(dir, 'cache.sqlite')
    await writeFile(dbPath, 'not a sqlite database')
    await writeFile(`${dbPath}-wal`, 'stale wal')
    await writeFile(`${dbPath}-shm`, 'stale shm')
    const file = new NodeFilePort()
    const clock = new FakeClock()
    clock.advance(1234)
    const logger = new RecordingLogger()
    const reopened: NodeSqliteDb[] = []
    const cache = createCacheService({
      db: new ThrowingDb(),
      file,
      dataDir: dir,
      dbPath,
      clock,
      logger,
      reopenDb: pathToOpen => {
        const db = new NodeSqliteDb(pathToOpen)
        reopened.push(db)
        return db
      },
    })
    trackService(cache)

    await cache.ready()

    expect(reopened).toHaveLength(1)
    expect(await file.exists(`${dbPath}.corrupt-1234`)).toBe(true)
    expect(await file.exists(`${dbPath}.corrupt-1234-wal`)).toBe(true)
    expect(await file.exists(`${dbPath}.corrupt-1234-shm`)).toBe(true)
    expect((await cache.stats()).available).toBe(true)
    expect(logger.warnings()).toContain('cache-init-failed')
    expect(logger.warnings()).toContain('cache-recovered')

    await cache.putLookup('after', makeLookup('after'), null)
    expect(await cache.getLookup('after')).not.toBeNull()
  })
})

describe('cache service failure and lifecycle', () => {
  it('degrades to a silent no-op when the database is unavailable', async () => {
    const failingDb: DatabasePort = {
      async queryAsync() {
        throw new Error('db offline')
      },
      async closeDatabase() {},
    }
    const { cache, logger } = await makeHarness({ db: failingDb })

    await cache.ready()

    expect((await cache.stats()).available).toBe(false)
    expect(await cache.getLookup('word')).toBeNull()
    expect(await cache.getStaleLookup('word')).toBeNull()
    expect(await cache.getAudio(AUDIO_URL)).toBeNull()
    await expect(cache.putLookup('word', makeLookup('word'), null)).resolves.toBeUndefined()
    await expect(cache.putAudio(AUDIO_URL, 'audio/mpeg', new Uint8Array([1]))).resolves.toBeUndefined()
    await expect(cache.clearLookups()).resolves.toBeUndefined()
    await expect(cache.clearAudio()).resolves.toBeUndefined()
    await expect(cache.close()).resolves.toBeUndefined()
    expect(logger.warnings()).toContain('cache-init-failed')
  })

  it('closes the database and stays inert afterwards', async () => {
    const harness = await makeHarness()
    await harness.cache.ready()
    await harness.cache.putLookup('before', makeLookup('before'), null)

    await harness.cache.close()

    expect((harness.db as NodeSqliteDb).closed).toBe(true)
    expect((await harness.cache.stats()).available).toBe(false)
    expect(await harness.cache.getLookup('before')).toBeNull()
    await expect(harness.cache.close()).resolves.toBeUndefined()
  })

  it('persists positive lookups across a close and reopen', async () => {
    const harness = await makeHarness()
    await harness.cache.ready()
    const lookup = makeLookup('persisted')
    await harness.cache.putLookup('persisted', lookup, null)
    await harness.cache.close()

    const reopenedDb = new NodeSqliteDb(harness.dbPath)
    const reopened = createCacheService({
      db: reopenedDb,
      file: harness.file,
      dataDir: harness.dir,
      dbPath: harness.dbPath,
      clock: harness.clock,
      logger: harness.logger,
    })
    trackService(reopened)
    await reopened.ready()

    expect(await reopened.getLookup('persisted')).toEqual(lookup)
  })

  it('is idempotent when ready is awaited more than once', async () => {
    const harness = await makeHarness()

    await Promise.all([harness.cache.ready(), harness.cache.ready(), harness.cache.ready()])

    expect((await harness.cache.stats()).available).toBe(true)
  })
})
