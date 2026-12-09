import { bundledPlugin } from '@repometry/core/internal/engine/plugin-manifest.js';
import type { BundledManifest } from '@repometry/core/internal/engine/plugin-manifest.js';
import type { Plugin } from '@repometry/core/internal/engine/plugin.js';
import { duplicationSettings } from '@repometry/core/internal/profile/maintainability.js';
import type { ParserOrder } from '@repometry/core/internal/usecases/analysis/parser-order.js';

export interface Distribution {
  readonly bundled: readonly Plugin[];
  readonly parsers?: ParserOrder;
  readonly moduleUrl?: string;
  readonly packageUrl?: string;
  readonly resolvePackage?: (name: string) => { readonly url: string; readonly manifest: string | undefined };
}

export const slimDistribution: Distribution = { bundled: [] };

export function distributionParsers(distribution?: Distribution, user?: ParserOrder): ParserOrder | undefined {
  return distribution?.parsers === undefined ? user : { ...distribution.parsers, ...user };
}

export function bundleLanguage(manifest: BundledManifest, requiresSource?: true): Plugin {
  const plugin = bundledPlugin(manifest);
  const providesLanguages = plugin.providesLanguages?.map(({ id, label, color, globs, measures, syntax }) => {
    const suffixes = (globs ?? []).map(glob => /^\*\*\/\*(\.[A-Za-z0-9_-]+)$/.exec(glob)?.[1]);
    const extensions = suffixes.filter(extension => extension !== undefined);
    const patterns = globs?.filter((_, index) => suffixes[index] === undefined);
    return { id, label, ...(color === undefined ? {} : { color }),
      ...(extensions.length ? { extensions } : {}), ...(patterns?.length ? { globs: patterns } : {}), measures, syntax };
  });
  return { ...plugin, providesLanguages,
    ...(requiresSource === undefined ? {} : { languageProvenanceRequiresSource: requiresSource }),
    settings: { duplication: { ...duplicationSettings, minTokens: duplicationSettings.minNodes } } };
}
