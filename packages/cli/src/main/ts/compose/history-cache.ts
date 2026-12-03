import { GitBlobHistory } from '../api/git/blob-history.js';
import type { Plugin } from '@repometry/core/internal/engine/plugin.js';
import { AnalysisHistory } from '@repometry/core/internal/usecases/analysis/history-cache.js';
import type { ParserOrder } from '@repometry/core/internal/usecases/analysis/parser-order.js';
import { languageRegistry } from './languages.js';
import type { LanguageRegistry } from './languages.js';

/** Reuses Git blobs, language routing and analysis results over a range. */
export class HistoryCache {
  readonly blobs = new GitBlobHistory();
  readonly analysis: AnalysisHistory;
  private registry?: { readonly plugins: readonly Plugin[]; readonly parsers: ParserOrder | undefined; readonly languages: LanguageRegistry };

  constructor(configuration?: unknown) {
    this.analysis = new AnalysisHistory(configuration);
  }

  /**
   * The language registry of the previous inspection while it has the same plugins and parser order, so the file matchers
   * derived from it keep what they learned about each path.
   */
  languages(plugins: readonly Plugin[], parsers: ParserOrder | undefined): LanguageRegistry {
    if (this.registry?.plugins !== plugins || this.registry.parsers !== parsers) {
      this.registry = { plugins, parsers, languages: languageRegistry(plugins, parsers) };
    }
    return this.registry.languages;
  }
}
