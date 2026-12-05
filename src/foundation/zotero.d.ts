/**
 * Minimal ambient declarations for the Zotero chrome sandbox. The runtime code
 * is compiled with `types: []`, so only DOM lib globals plus these names are
 * visible. Real adapters narrow the shapes they need.
 */
declare const Zotero: any
declare const Services: any
declare const IOUtils: any
declare const PathUtils: any
declare const Localization: any
declare const ChromeUtils: any
declare const Components: any
