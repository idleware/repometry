import { readBoundedFile } from '../api/files/bounded.js';
import { basename, isAbsolute, resolve } from 'node:path';
import { isRecord } from '@repometry/core/internal/engine/plugin.js';
import type { Invocation } from './arguments.js';
import type { readPluginReferences } from '../compose/plugin-reference.js';
import { distributionParsers } from '../compose/distribution.js';
import type { Distribution } from '../compose/distribution.js';
import { loadPlugins } from '../compose/load-plugins.js';
import { languageRegistry } from '../compose/languages.js';
import { registeredPlugins } from '../compose/built-ins.js';
import { selectParsers } from '@repometry/core/internal/analysis-configuration.js';
import { invocationDirectory } from './store.js';
import { configuredPath } from './config-path.js';
import { GitBlobReader } from '../api/git/git.js';
import type { RangeConfiguration } from './range-inspection.js';
import { parseConfig } from './config-values.js';

export { parseConfig } from './config-values.js';

const defaultConfigName = 'repometry.config.json';
// --config takes a path or the configuration itself as JSON. Inline JSON acts as a file in the folder a path would be read
// from, so relative plugin paths resolve there and never inside a cloned repository.
const inlineConfigName = '(--config)';
const isInlineConfig = (value: string) => value.trimStart().startsWith('{');

/** The configuration file in effect, or undefined under --no-config. */
export function configFile(root: string, input: Invocation): string | undefined {
  const explicit = input.text('config');
  if (input.flag('no-config')) {
    if (explicit !== undefined) throw new Error('Choose --config or --no-config');
    return undefined;
  }
  if (explicit === undefined) return resolve(root, defaultConfigName);
  return resolve(input.remote ? '.' : invocationDirectory(input), isInlineConfig(explicit) ? inlineConfigName : explicit);
}

export async function readConfig(root: string, input: Invocation, metadataOnly = false, distribution?: Distribution) {
  return loadConfig(await readConfigValue(root, input), { root, file: configFile(root, input), metadataOnly, distribution, remote: input.remote && input.text('config') === undefined, clone: input.remote });
}

/** The configuration of an inspection, and what its file threads load it from again. */
export async function readInspectionConfig(root: string, input: Invocation, distribution?: Distribution) {
  return inspectionConfig(await readConfigValue(root, input), { root, input, distribution, fromRepository: input.text('config') === undefined });
}

export async function readReviewConfig(root: string, input: Invocation, mergeBase: string, distribution?: Distribution) {
  const file = configFile(root, input);
  if (file === undefined || input.text('config') !== undefined) {
    return { ...await readInspectionConfig(root, input, distribution), file, fromMergeBase: false };
  }
  const [data] = await new GitBlobReader(root).read([mergeBase + ':' + defaultConfigName]);
  const value = data === undefined ? {} : parseConfigJson(data.toString('utf8'), file);
  return { ...await inspectionConfig(value, { root, input, distribution, fromRepository: true, fromMergeBase: true }), file, fromMergeBase: true };
}

interface InspectionConfigOptions {
  readonly root: string;
  readonly input: Invocation;
  readonly distribution?: Distribution;
  readonly fromRepository: boolean;
  readonly fromMergeBase?: boolean;
}

async function inspectionConfig(value: unknown,
  { root, input, distribution, fromRepository, fromMergeBase = false }: InspectionConfigOptions) {
  const file = configFile(root, input);
  const remote = input.remote === true;
  const untrusted = remote && fromRepository;
  const config = await loadConfig(value, { root, file, distribution, fromMergeBase, remote: untrusted, clone: remote });
  const configuration: RangeConfiguration = { value, root, file, distributionModule: distribution?.moduleUrl, remote, untrusted };
  return { config, configuration };
}

export async function readDisplayConfig(root: string, input: Invocation, distribution?: Distribution) {
  const value = await readConfigValue(root, input);
  try {
    return parseConfig(value, distribution);
  } catch (error) {
    throw configurationError(configFile(root, input), error);
  }
}

interface ConfigLoadOptions {
  readonly root: string;
  readonly file?: string;
  readonly metadataOnly?: boolean;
  readonly distribution?: Distribution;
  readonly fromMergeBase?: boolean;
  readonly remote?: boolean;
  readonly clone?: boolean;
}

export async function loadConfig(value: unknown,
  { root, file, metadataOnly = false, distribution, fromMergeBase = false, remote = false, clone = false }: ConfigLoadOptions) {
  try {
    const { plugins: references, ...config } = parseConfig(value, distribution);
    if (fromMergeBase || remote) requireInstalledPlugins(references, remote);
    const plugins = await loadPlugins(references, { root, configFile: file, metadataOnly, distribution, clone });
    checkIgnoredPlugins(config.ignore, references, registeredPlugins(plugins).map(({ id }) => id));
    const parsers = distributionParsers(distribution, config.parsers);
    if (metadataOnly) selectParsers(registeredPlugins(plugins), parsers, 'Config parsers');
    else if (plugins.length) languageRegistry(plugins, parsers, 'Config parsers');
    return { ...config, parsers, plugins };
  } catch (error) {
    throw configurationError(file, error);
  }
}

/** An ignore rule names a plugin by its id; a package name, such as `@repometry/lint-zizmor`, would match nothing. */
function checkIgnoredPlugins(ignore: ReturnType<typeof parseConfig>['ignore'], references: ReturnType<typeof readPluginReferences>,
  ids: readonly string[]): void {
  const packages = new Set(references.map(({ use }) => use.replace(/^npm:/, '')));
  for (const [index, { plugin }] of ignore.entries()) {
    if (plugin === undefined || ids.includes(plugin) || !packages.has(plugin)) continue;
    throw new Error(`Config ignore/${index}/plugin "${plugin}" is not a plugin in effect; use one of: ${ids.join(', ')}`);
  }
}

function requireInstalledPlugins(references: ReturnType<typeof readPluginReferences>, remote: boolean): void {
  for (const [index, { use, options }] of references.entries()) {
    const installed = use.replace(/^npm:/, '');
    if (remote && !installed.startsWith('@repometry/')) {
      throw new Error(`Config plugins/${index} requires an installed plugin from @repometry or a trusted --config for a remote repository.`);
    }
    const mirror = installed === '@repometry/advisories' ? 'baseUrl' : installed === '@repometry/registry' ? 'mirrors' : undefined;
    if (remote && mirror !== undefined && isRecord(options) && Object.hasOwn(options, mirror)) {
      throw new Error(`Config plugins/${index} requires a trusted --config to set an external mirror.`);
    }
    const local = isAbsolute(use) || use.startsWith('./') || use.startsWith('../');
    if (local) {
      throw new Error('Config plugins/' + index + ' references a checkout file. Review requires an installed plugin or a trusted --config.');
    }
  }
}

function configurationError(file: string | undefined, error: unknown): unknown {
  if (file === undefined) return error;
  const message = error instanceof Error ? error.message : String(error);
  const source = basename(file) === inlineConfigName ? '--config' : file;
  return new Error(source + ': ' + message.replace(/^Config /, ''), { cause: error });
}

async function readConfigValue(root: string, input: Invocation): Promise<unknown> {
  const explicit = input.text('config');
  const file = configFile(root, input);
  if (file === undefined) return {};
  if (explicit !== undefined && isInlineConfig(explicit)) return parseConfigJson(explicit, file);
  let json: string;
  try {
    const path = input.remote && explicit === undefined ? await configuredPath(root, file, 'configuration', true) : file;
    json = (await readBoundedFile(path, 4 * 1024 * 1024)).toString('utf8');
  } catch (error) {
    if (explicit === undefined && error instanceof Error && 'code' in error && error.code === 'ENOENT') return {};
    throw configurationError(file, error);
  }
  return parseConfigJson(json, file);
}

function parseConfigJson(json: string, file: string): unknown {
  try {
    return JSON.parse(json) as unknown;
  } catch (error) {
    throw configurationError(file, error);
  }
}

export function listOption(input: Invocation, name: string, configured: readonly string[]): readonly string[] {
  const typed = input.many(name);
  return typed.length ? typed : configured;
}
