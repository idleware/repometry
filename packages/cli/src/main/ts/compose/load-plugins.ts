import { dirname, resolve } from 'node:path';
import { builtInConfigurations, builtInOptionChecks, builtInOptionSchemas, builtInPlugins } from './built-ins.js';
import { installedModule, javaScriptManifest, localModule } from './js-plugin.js';
import type { PluginContext } from './js-plugin.js';
import { validatePluginOptions } from './plugin-options.js';
import type { PluginReference } from './plugin-reference.js';
import { dockerPluginFile, dockerPluginImage } from './process-plugins.js';
import {
  registeredPlugin, type RegisteredPlugin, type ParserPlugin,
} from '@repometry/core/internal/analysis-configuration.js';
import type { PluginManifest } from '@repometry/core/internal/engine/plugin-manifest.js';
import { slimDistribution } from './distribution.js';
import type { Distribution } from './distribution.js';

export type PluginInput = string | PluginReference | PluginManifest;

interface PluginLoadOptions {
  readonly root: string;
  readonly configFile?: string;
  readonly metadataOnly?: boolean;
  readonly distribution?: Distribution;
  readonly clone?: boolean;
}

export async function loadPlugins(entries: readonly PluginInput[],
  { root, configFile, metadataOnly = false, distribution = slimDistribution, clone = false }: PluginLoadOptions) {
  const plugins: RegisteredPlugin[] = [];
  const configured = new Map<string, string>();
  const builtIns = new Map([...builtInPlugins, ...distribution.bundled].map(plugin => [plugin.id, plugin]));
  const folder = configFile === undefined ? root : dirname(configFile);
  for (const [index, input] of entries.entries()) {
    const base = 'Config plugins/' + index;
    const entry = referenceOf(input);
    const { use, include, exclude } = entry;
    const { plugin, builtIn, versionSource, include: defaultInclude, exclude: defaultExclude, requires, image } =
      await resolvePlugin(input, entry, folder, { root, base, metadataOnly, distribution, clone }, builtIns);
    const previous = configured.get(plugin.id) ?? (!builtIn && builtIns.has(plugin.id) ? plugin.id + ' (built-in)' : undefined);
    if (previous !== undefined) throw new Error(base + ' plugin ' + plugin.id + ' from ' + use + ' duplicates ' + previous);
    configured.set(plugin.id, use);
    plugins.push(registeredPlugin(plugin, { use, options: entry.options, include: include ?? defaultInclude, exclude: exclude ?? defaultExclude,
      builtIn, versionSource, requires, image }));
  }
  return withBundled(distribution, plugins);
}

function withBundled({ bundled }: Distribution, plugins: readonly RegisteredPlugin[]): RegisteredPlugin[] {
  if (bundled.length === 0) return [...plugins];
  const byId = new Map(plugins.map(plugin => [plugin.id, plugin]));
  const defaults = bundled.map(plugin => {
    const configured = byId.get(plugin.id);
    byId.delete(plugin.id);
    return configured ?? registeredPlugin(plugin, { use: plugin.id, builtIn: true, versionSource: 'built-in' });
  });
  return [...defaults, ...byId.values()];
}

function referenceOf(input: PluginInput): PluginReference {
  if (typeof input === 'string') return { use: input };
  return 'use' in input ? input : { use: 'manifest:' + input.id };
}

type ResolvedPlugin = Pick<PluginReference, 'include' | 'exclude'> & {
  readonly plugin: ParserPlugin;
  readonly builtIn: boolean;
  readonly versionSource: string;
  readonly requires?: PluginManifest['requires'];
  readonly image?: string;
};

async function resolvePlugin(input: PluginInput, entry: PluginReference, folder: string, context: PluginContext,
  builtIns: ReadonlyMap<string, ParserPlugin>): Promise<ResolvedPlugin> {
  const { use } = entry;
  const { base } = context;
  if (typeof input === 'object' && !('use' in input)) {
    return { ...await javaScriptManifest(input, entry, context), builtIn: false };
  }
  if (use.startsWith('docker:')) {
    return { ...await dockerPluginImage(use.slice(7), entry, { base, packageUrl: context.distribution?.packageUrl, clone: context.clone }), builtIn: false };
  }
  if (use.startsWith('./') || use.startsWith('../') || use.startsWith('/')) {
    return resolvePluginFile(resolve(folder, use), entry, context);
  }
  const pkg = use.startsWith('npm:') ? use.slice(4) : use;
  const official = pkg.startsWith('@repometry/language-');
  const alias = official ? builtIns.get(pkg.slice('@repometry/'.length)) : undefined;
  const builtIn = builtIns.get(use) ?? alias;
  if (builtIn !== undefined) return configuredBuiltIn(builtIn, entry, base);
  const installed = await installedModule(pkg, entry, context);
  // An official package whose plugin ID differs from its name, as @repometry/language-javascript, configures the bundled copy too.
  const bundled = official ? builtIns.get(installed.plugin.id) : undefined;
  if (bundled !== undefined) return configuredBuiltIn(bundled, entry, base);
  const plugin = official && pkg === '@repometry/' + installed.plugin.id
    ? { ...installed.plugin, languageProvenanceRequiresSource: true as const } : installed.plugin;
  return { ...installed, plugin, builtIn: false };
}

function configuredBuiltIn(builtIn: ParserPlugin, entry: PluginReference, base: string): ResolvedPlugin {
  builtInOptionChecks.get(builtIn.id)?.(entry.options);
  validatePluginOptions(builtIn.config ?? builtInOptionSchemas.get(builtIn.id), entry.options, base);
  const configure = builtInConfigurations.get(builtIn.id);
  const plugin = configure && entry.options !== undefined ? configure(entry.options) : builtIn;
  return { plugin, versionSource: 'built-in', builtIn: true, include: undefined, exclude: undefined, requires: undefined };
}

async function resolvePluginFile(path: string, entry: PluginReference, context: PluginContext): Promise<ResolvedPlugin> {
  if (path.endsWith('.json')) {
    return { ...await dockerPluginFile(path, entry, { base: context.base, packageUrl: context.distribution?.packageUrl, clone: context.clone }),
      builtIn: false };
  }
  return { ...await localModule(path, entry, context), builtIn: false };
}
