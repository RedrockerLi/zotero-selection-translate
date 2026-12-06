import { describe, expect, it } from 'vitest'
import type { DictionaryLookup } from '../../../src/foundation/types'
import { createCacheService } from '../../../src/units/cache'
import { FakeClock } from '../../helpers/fake-clock'
import { NodeSqliteDb } from '../../helpers/node-sqlite-db'
import { NodeFilePort, makeTempDir, removeTempDir } from './test-helpers'

const AUDIO_URL = 'https://media.merriam-webster.com/audio/prons/en/us/mp3/e2e.mp3'
const DAY = 24 * 60 * 60 * 1000

describe('cache service unit e2e', () => {
  it('runs open -> put -> get -> stale -> stats -> clear -> close', async () => {
    const dir = await makeTempDir('ztr-cache-e2e-')
    const file = new NodeFilePort()
    const dbPath = file.join(dir, 'cache.sqlite')
    const db = new NodeSqliteDb(dbPath)
    const clock = new FakeClock()
    const cache = createCacheService({ db, file, dataDir: dir, dbPath, clock })

    try {
      await cache.ready()

      const lookup: DictionaryLookup = {
        query: 'e2e',
        fetchedAt: 1,
        candidates: [
          {
            entryId: 'e2e-entry',
            lemma: 'e2e',
            partOfSpeech: 'noun',
            senses: [{ id: 'e2e-sense', definition: 'end to end' }],
          },
        ],
      }
      await cache.putLookup('e2e', lookup, null)
      expect(await cache.getLookup('e2e')).toEqual(lookup)

      clock.advance(365 * DAY)
      expect(await cache.getLookup('e2e')).toEqual(lookup)
      expect(await cache.getStaleLookup('e2e')).toEqual(lookup)

      const bytes = new Uint8Array([1, 2, 3, 250, 251, 252])
      await cache.putAudio(AUDIO_URL, 'audio/mpeg', bytes)
      const audio = await cache.getAudio(AUDIO_URL)
      expect(audio?.mime).toBe('audio/mpeg')
      expect(Array.from(audio?.bytes ?? [])).toEqual(Array.from(bytes))

      const stats = await cache.stats()
      expect(stats.available).toBe(true)
      expect(stats.lookups.entries).toBe(1)
      expect(stats.audio).toEqual({ entries: 1, bytes: bytes.byteLength })

      await cache.clearLookups()
      expect(await cache.stats()).toEqual({
        lookups: { entries: 0, bytes: 0 },
        audio: { entries: 1, bytes: bytes.byteLength },
        available: true,
      })
      expect(await cache.getLookup('e2e')).toBeNull()
      expect(await cache.getStaleLookup('e2e')).toBeNull()
      expect(await cache.getAudio(AUDIO_URL)).not.toBeNull()

      await cache.clearAudio()
      expect(await cache.stats()).toEqual({
        lookups: { entries: 0, bytes: 0 },
        audio: { entries: 0, bytes: 0 },
        available: true,
      })
      expect(await cache.getAudio(AUDIO_URL)).toBeNull()

      await cache.close()
      expect(db.closed).toBe(true)
    }
    finally {
      await cache.close()
      await removeTempDir(dir)
    }
  })
})
