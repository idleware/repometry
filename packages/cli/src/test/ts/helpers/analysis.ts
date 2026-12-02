import { babelProvider, jsSecurity } from '@repometry/language-javascript';
import { analyzeSnapshot as analyze } from '../../../main/ts/compose/analyze-snapshot.js';
import type { Distribution } from '../../../main/ts/compose/distribution.js';
import type { FileThreads } from '../../../main/ts/compose/file-threads.js';
import type { HistoryCache } from '../../../main/ts/compose/history-cache.js';
import { languageRegistry } from '../../../main/ts/compose/languages.js';
import type { OperationCacheOptions } from '@repometry/core/internal/engine/operation-cache.js';
import type { Plugin } from '@repometry/core/internal/engine/plugin.js';
import type { AnalysisInput } from '@repometry/core/internal/usecases/inspect.js';

/** A distribution with only the JavaScript and TypeScript plugins. */
export const languageJs: Distribution = { bundled: [babelProvider, jsSecurity] };

/** The plugins with the JavaScript and TypeScript ones that distributions bundle, unless the caller passes its own. */
export function withLanguageJs(plugins: readonly Plugin[] = []): readonly Plugin[] {
  const ids = new Set(plugins.map(({ id }) => id));
  return [...[babelProvider, jsSecurity].filter(({ id }) => !ids.has(id)), ...plugins];
}

export async function analyzeSnapshot(input: AnalysisInput, plugins: readonly Plugin[] = [], cache?: OperationCacheOptions,
  history?: HistoryCache, languages = languageRegistry(withLanguageJs(plugins)), threads?: FileThreads) {
  return analyze(input, languages, cache, history, undefined, threads);
}
