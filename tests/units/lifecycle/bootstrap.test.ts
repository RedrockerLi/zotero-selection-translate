import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BootstrapParams } from '../../../src/bootstrap/index'

const PARAMS: BootstrapParams = {
  id: 'zotero-selection-translate@example.com',
  version: '0.1.0',
  rootURI: 'file:///plugin/',
}

interface Host {
  loads: string[]
  optionLoads: Array<{ uri: string; options?: Record<string, unknown> }>
  zotero: {
    debug: ReturnType<typeof vi.fn>
    warn: ReturnType<typeof vi.fn>
    logError: ReturnType<typeof vi.fn>
  }
}

function installHost(options: {
  scriptLoader?: (uri: string) => void
  withOptionsLoader?: boolean
  zotero?: Record<string, unknown>
} = {}): Host {
  const loads: string[] = []
  const optionLoads: Array<{ uri: string; options?: Record<string, unknown> }> = []
  const services = {
    scriptloader: {
      loadSubScript: (uri: string) => {
        loads.push(uri)
        options.scriptLoader?.(uri)
      },
      ...(options.withOptionsLoader
        ? {
            loadSubScriptWithOptions: (
              uri: string,
              loadOptions?: Record<string, unknown>,
            ) => {
              loads.push(uri)
              optionLoads.push({ uri, options: loadOptions })
              options.scriptLoader?.(uri)
            },
          }
        : {}),
    },
  }
  const zotero = options.zotero ?? {
    debug: vi.fn(),
    warn: vi.fn(),
    logError: vi.fn(),
  }
  ;(globalThis as Record<string, unknown>).Services = services
  ;(globalThis as Record<string, unknown>).Zotero = zotero
  return {
    loads,
    optionLoads,
    zotero: zotero as Host['zotero'],
  }
}

async function loadBootstrap(): Promise<typeof import('../../../src/bootstrap/index')> {
  vi.resetModules()
  return import('../../../src/bootstrap/index')
}

function globalMain(value: unknown): void {
  ;(globalThis as Record<string, unknown>).ZTRMain = value
}

function logMessages(host: Host): string[] {
  return [
    ...host.zotero.debug.mock.calls,
    ...host.zotero.warn.mock.calls,
    ...host.zotero.logError.mock.calls,
  ].map((call: unknown[]) => String((call[0] as Error)?.message ?? call[0]))
}

afterEach(() => {
  const scope = globalThis as Record<string, unknown>
  delete scope.ZTRMain
  delete scope.Services
  delete scope.Zotero
  delete scope.install
  delete scope.startup
  delete scope.shutdown
  delete scope.uninstall
  delete scope.onMainWindowLoad
  delete scope.onMainWindowUnload
  vi.resetModules()
})

describe('bootstrap globals', () => {
  it('exposes all Zotero bootstrap hooks on globalThis', async () => {
    installHost()
    const module = await loadBootstrap()
    const scope = globalThis as Record<string, unknown>

    for (const name of [
      'install',
      'startup',
      'shutdown',
      'uninstall',
      'onMainWindowLoad',
      'onMainWindowUnload',
    ]) {
      expect(typeof scope[name]).toBe('function')
    }
    expect(scope.startup).toBe(module.startup)
    expect(scope.shutdown).toBe(module.shutdown)
    expect(scope.uninstall).toBe(module.uninstall)
  })
})

describe('bootstrap startup', () => {
  it('loads main.js through Services.scriptloader and then calls ZTRMain.start', async () => {
    const calls: string[] = []
    const start = vi.fn(async (_params: BootstrapParams) => {
      calls.push('start')
    })
    const host = installHost({
      scriptLoader: () => {
        calls.push('loaded')
        globalMain({ start })
      },
    })
    const module = await loadBootstrap()

    await module.startup(PARAMS)

    expect(host.loads).toEqual([`${PARAMS.rootURI}main.js`])
    expect(calls).toEqual(['loaded', 'start'])
    expect(start).toHaveBeenCalledWith(PARAMS)
  })

  it('bypasses the subscript cache for main.js when supported', async () => {
    const host = installHost({
      withOptionsLoader: true,
      scriptLoader: () => globalMain({ start: vi.fn(async () => {}) }),
    })
    const module = await loadBootstrap()

    await module.startup(PARAMS)

    expect(host.loads).toEqual([`${PARAMS.rootURI}main.js`])
    expect(host.optionLoads).toHaveLength(1)
    expect(host.optionLoads[0]?.options).toMatchObject({ ignoreCache: true })
  })

  it('is idempotent for repeated startup calls', async () => {
    const start = vi.fn(async () => {})
    const host = installHost({
      scriptLoader: () => globalMain({ start }),
    })
    const module = await loadBootstrap()

    await module.startup(PARAMS)
    await module.startup(PARAMS)

    expect(host.loads).toHaveLength(1)
    expect(start).toHaveBeenCalledTimes(1)
  })

  it('does not throw when main.js is missing and logs a diagnosable error', async () => {
    const host = installHost({
      scriptLoader: () => {
        throw new Error('no such file')
      },
    })
    const module = await loadBootstrap()

    await expect(module.startup(PARAMS)).resolves.toBeUndefined()

    expect(host.zotero.logError).toHaveBeenCalled()
    expect(logMessages(host).join('\n')).toContain('bootstrap-main-load-failed')
  })

  it('does not throw when main.js loads but defines no ZTRMain', async () => {
    const host = installHost()
    const module = await loadBootstrap()

    await expect(module.startup(PARAMS)).resolves.toBeUndefined()

    expect(logMessages(host).join('\n')).toContain('bootstrap-main-missing')
  })

  it('allows retry when ZTRMain.start fails, and reports the failure', async () => {
    const start = vi.fn()
      .mockRejectedValueOnce(new Error('start boom'))
      .mockResolvedValue(undefined)
    const host = installHost({
      scriptLoader: () => globalMain({ start }),
    })
    const module = await loadBootstrap()

    await expect(module.startup(PARAMS)).resolves.toBeUndefined()
    expect(logMessages(host).join('\n')).toContain('bootstrap-main-start-failed')

    await module.startup(PARAMS)

    expect(host.loads).toHaveLength(2)
    expect(start).toHaveBeenCalledTimes(2)
  })

  it('reports invalid params without throwing', async () => {
    const host = installHost()
    const module = await loadBootstrap()

    await expect(
      module.startup(undefined as unknown as BootstrapParams),
    ).resolves.toBeUndefined()

    expect(logMessages(host).join('\n')).toContain('bootstrap-startup-invalid-params')
    expect(host.loads).toEqual([])
  })

  it('restarts when startup is requested while shutdown is still running', async () => {
    const start = vi.fn(async () => {})
    const shutdown = vi.fn(async () => {})
    const host = installHost({
      scriptLoader: () => globalMain({ start, shutdown }),
    })
    const module = await loadBootstrap()
    await module.startup(PARAMS)

    const shuttingDown = module.shutdown()
    const restarting = module.startup(PARAMS)
    await Promise.all([shuttingDown, restarting])

    expect(shutdown).toHaveBeenCalledTimes(1)
    expect(start).toHaveBeenCalledTimes(2)
    expect(host.loads).toHaveLength(2)
  })

  it('reloads main.js after shutdown on re-enable', async () => {
    const start = vi.fn(async () => {})
    const shutdown = vi.fn(async () => {})
    const host = installHost({
      scriptLoader: () => globalMain({ start, shutdown }),
    })
    const module = await loadBootstrap()

    await module.startup(PARAMS)
    await module.shutdown()
    await module.startup(PARAMS)

    expect(host.loads).toHaveLength(2)
    expect(start).toHaveBeenCalledTimes(2)
  })
})

describe('bootstrap shutdown and uninstall', () => {
  it('is safe before main.js is loaded', async () => {
    installHost()
    const module = await loadBootstrap()

    await expect(module.shutdown()).resolves.toBeUndefined()
    await expect(module.uninstall()).resolves.toBeUndefined()
  })

  it('calls ZTRMain.shutdown once, even when repeated', async () => {
    const shutdown = vi.fn(async () => {})
    installHost({
      scriptLoader: () => globalMain({ start: vi.fn(async () => {}), shutdown }),
    })
    const module = await loadBootstrap()

    await module.startup(PARAMS)
    await module.shutdown()
    await module.shutdown()

    expect(shutdown).toHaveBeenCalledTimes(1)
  })

  it('calls ZTRMain.uninstall once, even when repeated', async () => {
    const uninstall = vi.fn(async () => {})
    installHost({
      scriptLoader: () => globalMain({ start: vi.fn(async () => {}), uninstall }),
    })
    const module = await loadBootstrap()

    await module.startup(PARAMS)
    await module.uninstall()
    await module.uninstall()

    expect(uninstall).toHaveBeenCalledTimes(1)
  })

  it('reports a failing ZTRMain.shutdown but still resolves', async () => {
    const shutdown = vi.fn(async () => {
      throw new Error('shutdown boom')
    })
    const host = installHost({
      scriptLoader: () => globalMain({ start: vi.fn(async () => {}), shutdown }),
    })
    const module = await loadBootstrap()

    await module.startup(PARAMS)
    await expect(module.shutdown()).resolves.toBeUndefined()

    expect(logMessages(host).join('\n')).toContain('bootstrap-main-shutdown-failed')
  })

  it('reports a failing ZTRMain.uninstall but still resolves', async () => {
    const uninstall = vi.fn(async () => {
      throw new Error('uninstall boom')
    })
    const host = installHost({
      scriptLoader: () => globalMain({ start: vi.fn(async () => {}), uninstall }),
    })
    const module = await loadBootstrap()

    await module.startup(PARAMS)
    await expect(module.uninstall()).resolves.toBeUndefined()

    expect(logMessages(host).join('\n')).toContain('bootstrap-main-uninstall-failed')
  })

  it('does not start after uninstall', async () => {
    const start = vi.fn(async () => {})
    const host = installHost({
      scriptLoader: () => globalMain({ start, uninstall: vi.fn(async () => {}) }),
    })
    const module = await loadBootstrap()
    await module.uninstall()

    await module.startup(PARAMS)

    expect(start).not.toHaveBeenCalled()
    expect(host.loads).toEqual([])
  })

  it('tolerates a ZTRMain object without lifecycle methods', async () => {
    const host = installHost({
      scriptLoader: () => globalMain({}),
    })
    const module = await loadBootstrap()

    await expect(module.startup(PARAMS)).resolves.toBeUndefined()
    await expect(module.shutdown()).resolves.toBeUndefined()
    await expect(module.uninstall()).resolves.toBeUndefined()

    expect(logMessages(host).join('\n')).toContain('bootstrap-main-start-missing')
  })
})

describe('window hooks', () => {
  it('forwards load/unload and logs a throwing hook without throwing', async () => {
    const onMainWindowLoad = vi.fn()
    const onMainWindowUnload = vi.fn(() => {
      throw new Error('unload boom')
    })
    const host = installHost({
      scriptLoader: () => globalMain({ onMainWindowLoad, onMainWindowUnload }),
    })
    globalMain({ onMainWindowLoad, onMainWindowUnload })
    const module = await loadBootstrap()
    const window = { id: 1 }

    expect(() => module.onMainWindowLoad(window)).not.toThrow()
    expect(onMainWindowLoad).toHaveBeenCalledWith(window)
    expect(() => module.onMainWindowUnload(window)).not.toThrow()
    expect(onMainWindowUnload).toHaveBeenCalledWith(window)
    expect(logMessages(host).join('\n')).toContain('bootstrap-onMainWindowUnload-failed')
  })
})
