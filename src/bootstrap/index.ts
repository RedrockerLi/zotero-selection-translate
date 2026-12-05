/**
 * Zotero bootstrap entry. The real lifecycle implementation is owned by U24;
 * this foundation stub keeps the build green until the unit lands.
 */
export async function install(): Promise<void> {}

export async function startup(params: {
  id: string
  version: string
  rootURI: string
}): Promise<void> {
  const scope = globalThis as unknown as {
    ZTRMain?: { start?: (p: typeof params) => Promise<void> }
  }
  Services.scriptloader.loadSubScript(`${params.rootURI}main.js`)
  await scope.ZTRMain?.start?.(params)
}

export async function shutdown(): Promise<void> {
  const scope = globalThis as unknown as {
    ZTRMain?: { shutdown?: () => Promise<void> }
  }
  await scope.ZTRMain?.shutdown?.()
}

export async function uninstall(): Promise<void> {
  const scope = globalThis as unknown as {
    ZTRMain?: { uninstall?: () => Promise<void> }
  }
  await scope.ZTRMain?.uninstall?.()
}

export function onMainWindowLoad(): void {}

export function onMainWindowUnload(): void {}

const scope = globalThis as unknown as Record<string, unknown>
Object.assign(scope, {
  install,
  startup,
  shutdown,
  uninstall,
  onMainWindowLoad,
  onMainWindowUnload,
})
