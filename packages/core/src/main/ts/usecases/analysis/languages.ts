import type { Operation, Plugin } from '../../engine/plugin.js';
import type { LanguageDisplay, LanguageSyntax } from '../../model/language.js';
import type { ParserPlugin } from './parser-order.js';

export interface LanguageProvider {
  readonly plugin: Plugin;
  readonly operation: Operation;
  readonly key: string;
  readonly batch: boolean;
  readonly language: (path: string) => string | undefined;
  readonly implementationFor: (present: ReadonlySet<string>) => string | undefined;
}

export interface AnalysisLanguages {
  readonly plugins: readonly ParserPlugin[];
  readonly providers: readonly LanguageProvider[];
  readonly diffCoveragePlugins: ReadonlySet<string>;
  readonly syntaxOverrides: ReadonlyMap<string, LanguageSyntax>;
  select(path: string): LanguageProvider | undefined;
  id(path: string): string;
  fileTypeId(path: string): string;
  skipped(path: string): boolean;
  describe(plugin: ParserPlugin): ParserPlugin;
  reportSelection(present: ReadonlySet<string>): {
    readonly extensions: readonly string[];
    readonly globs: readonly string[];
    readonly catalog: readonly LanguageDisplay[];
  };
}
