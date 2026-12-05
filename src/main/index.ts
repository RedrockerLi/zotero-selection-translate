/**
 * Composition root. The coordinator replaces this stub after the units land.
 */
export async function start(_params: {
  id: string
  version: string
  rootURI: string
}): Promise<void> {}

export async function shutdown(): Promise<void> {}

export async function uninstall(): Promise<void> {}
