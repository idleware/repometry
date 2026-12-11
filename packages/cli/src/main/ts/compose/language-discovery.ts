import { posix } from 'node:path';
import type { Plugin } from '@repometry/core/internal/engine/plugin.js';
import { compoundFileTypeId, fallbackIds, fileTypeId, fileTypesByExtension, languageCatalog } from '@repometry/report/internal/json/projections/file-types.js';
import { registeredPlugins } from './built-ins.js';
import { languageFileSelection } from '@repometry/core/internal/usecases/analysis/file-selection.js';

const officialByExtension = new Map<string, string>();
const packagesByLanguage = new Map<string, Set<string>>();
const experimentalPackages = new Set(languageCatalog.filter(entry => entry.experimental).map(entry => entry.package));
const labels = new Map(languageCatalog.map(({ id, label }) => [id, label]));
for (const { id, package: name, extensions } of languageCatalog) {
  if (!name) continue;
  const packages = packagesByLanguage.get(id) ?? new Set<string>();
  packages.add(name);
  packagesByLanguage.set(id, packages);
  for (const extension of extensions ?? []) {
    if (fileTypesByExtension.get(extension) === (fallbackIds.get(id) ?? id)) officialByExtension.set(extension, id);
  }
}

export interface MissingLanguagePlugin {
  readonly language: string;
  readonly files: number;
  readonly packages: readonly string[];
}

export function detectMissingLanguages(plugins: readonly Plugin[]) {
  const providers = registeredPlugins(plugins).filter(plugin => plugin.kinds.includes('language'));
  const configured = new Set(providers.flatMap(plugin => plugin.providesLanguages?.map(({ id }) => id) ?? []));
  const matchers = providers.filter(plugin => plugin.providesLanguages?.length || plugin.claims).map(plugin => languageFileSelection(plugin, plugin.providesLanguages ?? [], fileTypeId).matches);
  const counts = new Map<string, number>();

  function candidateLanguage(path: string) {
    if (compoundFileTypeId(path) !== undefined) return undefined;
    const language = officialByExtension.get(posix.extname(path));
    return language === undefined || configured.has(language) ? undefined : language;
  }

  return {
    candidate: (path: string) => candidateLanguage(path) !== undefined,
    record(path: string) {
      const language = candidateLanguage(path);
      if (language === undefined || matchers.some(matches => matches(path))) return;
      counts.set(language, (counts.get(language) ?? 0) + 1);
    },
    results(): readonly MissingLanguagePlugin[] {
      return [...packagesByLanguage].flatMap(([language, packages]) => {
        const files = counts.get(language);
        return files === undefined ? [] : [{ language, files, packages: [...packages] }];
      });
    },
  };
}

export function missingLanguageNotice({ language, files, packages }: MissingLanguagePlugin): string {
  const label = labels.get(language) ?? language;
  const choices = packages.map(name => experimentalPackages.has(name) ? name + ' (experimental)' : name).join(' or ');
  const install = packages.map(name => 'npm install -D ' + name).join(' or ');
  const noun = files === 1 ? 'file has' : 'files have';
  return `${label}: ${files} ${noun} no configured parser. Install ${choices} next to Repometry (${install}) and add it to plugins in repometry.config.json.`;
}
