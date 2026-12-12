export { validatePlugins } from '../engine/plan.js';
export { languageFileSelection } from './analysis/file-selection.js';
export type { LanguageProvider } from './analysis/languages.js';
export { describeProvider, readParserOrder, selectedSyntax, selectParsers, type ParserOrder, type ParserPlugin } from './analysis/parser-order.js';
export { pathMemo } from './analysis/path-memo.js';
export { foreignCodeSelection, inspectionFileLimit, inspectionFileMatcher, supplementalLicenseSelection } from './analysis/phases.js';
export { pathScope, pluginScope, scopedMatcher } from './analysis/plugin-scope.js';
export { pluginRegistration, registeredPlugin, type PluginReference, type RegisteredPlugin } from './analysis/registered-plugin.js';
export { languageMeasures, restrictStructureMeasures, structureImplementation } from './analysis/structure-measures.js';
