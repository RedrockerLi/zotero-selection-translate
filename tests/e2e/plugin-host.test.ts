import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { createPluginHost } from './host'

const DIST = path.resolve(__dirname, '../../dist')

describe('plugin host', () => {
  it('loads the bundles and registers the pane and reader listener', async () => {
    const dataDir = await mkdtemp(path.join(tmpdir(), 'ztr-e2e-'))
    const host = await createPluginHost({ distDir: DIST, dataDir })
    try {
      await host.start()
      expect(host.host.preferencePanes).toHaveLength(1)
      expect(host.host.preferencePanes[0]).toMatchObject({
        pluginID: 'zotero-selection-translate@example.com',
        id: 'zotero-selection-translate-pane',
      })
      expect(host.host.readerListeners.some(listener =>
        listener.type === 'renderTextSelectionPopup')).toBe(true)
      const api = (host.host.Zotero as Record<string, unknown>)
        .ZoteroSelectionTranslate as Record<string, unknown> | undefined
      expect(api?.version).toBe('0.1.0')
      expect(typeof api?.testConnection).toBe('function')
      expect(typeof api?.testDictionaryConnection).toBe('function')
    }
    finally {
      await host.shutdown()
      await host.host.closeDatabases()
      await rm(dataDir, { recursive: true, force: true })
    }
  })
})
