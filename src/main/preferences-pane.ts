import { PANE_ID } from '../foundation/constants'

export interface PreferencePaneParams {
  pluginID: string
  rootURI: string
  label: string
}

/** Registers the plugin pane; Zotero unregisters it automatically on shutdown. */
export async function registerPreferencePane(
  params: PreferencePaneParams,
): Promise<string> {
  return Zotero.PreferencePanes.register({
    pluginID: params.pluginID,
    id: PANE_ID,
    src: `${params.rootURI}content/preferences.xhtml`,
    label: params.label,
    image: `${params.rootURI}content/icon.svg`,
    scripts: [`${params.rootURI}content/preferences.js`],
    stylesheets: [`${params.rootURI}content/preferences.css`],
  }) as Promise<string>
}
