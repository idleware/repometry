import type { LanguageDisplay, LanguageSyntax } from '../model/language.js';
import type { StructureMeasure } from '../model/code-structure.js';
import { category } from '../model/inspection-category.js';
import type { PluginCategory } from '../model/inspection-category.js';
import type { JsonValue } from '../model/plugin-data.js';
import { findingCategory } from './author-contracts.js';
import type { BundledFindingEncoding } from './author-contracts.js';
import { authorOperation } from './author-operation.js';
import { pluginApi } from './plugin.js';
import type { Operation, Plugin, PluginKind, ProductDeclaration, RuleDescriptor } from './plugin.js';

export const pluginManifestSchema = 'urn:repometry:schema:plugin:1';

export type { PluginCategory } from '../model/inspection-category.js';
type Language = LanguageDisplay & {
  readonly include: readonly string[];
  readonly exactNames?: readonly string[];
  readonly syntax?: LanguageSyntax;
  readonly measures?: readonly (Exclude<StructureMeasure, 'structuralRules'> | 'checks')[];
};

export type Check = Omit<RuleDescriptor, 'category'>;
export type ProductOutput = Omit<ProductDeclaration, 'schema'> & {
  readonly valueSchema?: boolean | Readonly<Record<string, unknown>>;
};

export interface PluginManifest<Options = JsonValue> {
  readonly schema: typeof pluginManifestSchema;
  readonly id: string;
  readonly category: PluginCategory;
  readonly version?: string;
  readonly include?: readonly string[];
  readonly exclude?: readonly string[];
  readonly languages?: readonly Language[];
  readonly tools?: Readonly<Record<string, string>>;
  readonly optionsSchema?: boolean | Readonly<Record<string, unknown>>;
  readonly requires?: {
    readonly node?: string;
    readonly repometry?: string;
    readonly tools?: readonly string[];
    /** The plugin runs code from the repository, so it runs only on a local one, never on a clone Repometry made from a URL. */
    readonly localRepository?: true;
  };
  readonly checks?: readonly Check[];
  create(options: Options | undefined, context: { readonly root: string; readonly matchesPath?: (path: string) => boolean; readonly repometryVersion?: string }):
    PluginOperations | Promise<PluginOperations>;
}

interface PluginOperations {
  readonly operations: readonly Operation[];
  readonly produces: readonly ProductOutput[];
  /** Executables and their versions found when the plugin was created, saved with the inspection like the manifest's `tools`. */
  readonly tools?: Readonly<Record<string, string>>;
}

export function manifestOperations({ id, category }: Pick<PluginManifest, 'id' | 'category'>, { operations, produces }: PluginOperations,
  encoding?: BundledFindingEncoding) {
  return { operations: operations.map(operation => authorOperation(id, category, operation, encoding)),
    produces: produces.map(({ valueSchema, ...product }) => valueSchema === undefined ? product : { ...product, schema: valueSchema }) };
}

export type BundledManifest = PluginManifest & {
  readonly version: string;
  create(): PluginOperations;
};

export function bundledPlugin(manifest: BundledManifest, encoding?: BundledFindingEncoding): Plugin {
  const plugin = manifestPlugin(manifest, manifest.version);
  const rules = encoding
    ? manifest.checks?.map(({ id, ...check }) => ({ id, category: encoding.category, ...check }))
    : plugin.rules;
  return { ...plugin, ...(rules === undefined ? {} : { rules }), ...manifestOperations(manifest, manifest.create(), encoding) };
}

export function pluginCategory(plugin: Plugin): PluginCategory {
  const categories = [category.language, category.source, category.security, category.coverage, category.legal];
  return categories.find(value => plugin.kinds.includes(value)) ?? category.maintainability;
}

const kindsByCategory: Record<PluginCategory, PluginKind> = {
  language: 'language', source: 'source', maintainability: 'analysis', coverage: 'coverage', security: 'security', legal: 'legal',
};

export function manifestPlugin({ id, category, languages, optionsSchema, tools, checks }: Omit<PluginManifest, 'create'>, version: string):
  Omit<Plugin, 'operations' | 'produces' | 'settings'> {
  return { id, version, api: pluginApi, kinds: [kindsByCategory[category]], config: optionsSchema, tools,
    ...(checks === undefined ? {} : { rules: checks.map(check => ({ ...check, category: findingCategory(category, check.defaults?.cost !== undefined) })) }),
    ...(languages === undefined ? {} : { providesLanguages: languages.map(({ include, exactNames, measures, ...language }) => ({ ...language, globs: include,
      ...(measures === undefined ? {} : { measures: measures.map(measure => measure === 'checks' ? 'structuralRules' : measure) }) })) }) };
}
