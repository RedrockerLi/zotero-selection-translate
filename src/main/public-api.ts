import type {
  CacheService,
  CredentialsService,
  DictionaryTestConnectionInput,
  Localizer,
  PluginPublicApi,
  SettingsService,
  TestConnectionInput,
  TestConnectionResult,
} from '../foundation/interfaces'
import type { ZoteroFacade } from '../foundation/ports'
import { PANE_ID } from '../foundation/constants'

export function createPluginPublicApi(deps: {
  version: string
  settings: SettingsService
  credentials: CredentialsService
  cache: CacheService
  testConnection: (input: TestConnectionInput) => Promise<TestConnectionResult>
  testDictionaryConnection: (
    input: DictionaryTestConnectionInput,
  ) => Promise<TestConnectionResult>
  facade: ZoteroFacade
  localizer: Localizer
}): PluginPublicApi {
  return {
    version: deps.version,
    settings: deps.settings,
    credentials: deps.credentials,
    cache: deps.cache,
    testConnection: deps.testConnection,
    testDictionaryConnection: deps.testDictionaryConnection,
    openPreferences: () => deps.facade.openPreferences(PANE_ID),
    t: (key, params) => deps.localizer.t(key, params),
    languageName: code => deps.localizer.languageName(code),
  }
}
