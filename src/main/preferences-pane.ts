import type { PreferencePaneRegistration } from '../units/lifecycle'

/**
 * Registers the plugin pane; Zotero unregisters it automatically on shutdown.
 * The lifecycle unit builds the registration so this file stays a thin adapter.
 */
export async function registerPreferencePane(
  params: PreferencePaneRegistration,
): Promise<string> {
  return Zotero.PreferencePanes.register(params) as Promise<string>
}
