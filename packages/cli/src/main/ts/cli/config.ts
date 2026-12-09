import { readBoundedFile } from '../api/files/bounded.js';
import { basename, isAbsolute, resolve } from 'node:path';
import { isRecord } from '@repometry/core/internal/engine/plugin.js';
import { normalizeExclusions } from '@repometry/core/internal/profile/exclusions.js';
import { readIgnoreRules } from '@repometry/core/internal/profile/ignore.js';
import type { Component } from '@repometry/report/internal/json/wire/component-model.js';
import type { Invocation } from './arguments.js';
import { readPluginReferences } from '../compose/plugin-reference.js';
import { distributionParsers } from '../compose/distribution.js';
import type { Distribution } from '../compose/distribution.js';
import { loadPlugins } from '../compose/load-plugins.js';
import { languageRegistry } from '../compose/languages.js';
import { registeredPlugins } from '../compose/built-ins.js';
import { readParserOrder, selectParsers } from '@repometry/core/internal/usecases/analysis/parser-order.js';
import { invocationDirectory } from './store.js';
import { configuredPath } from './config-path.js';
import { GitBlobReader } from '../api/git/git.js';
import type { RangeConfiguration } from './range-inspection.js';
import configSchema from '../../resources/report/json/config-v2.schema.json' with { type: 'json' };

const defaultConfigName = 'repometry.config.json';
// --config takes a path or the configuration itself as JSON. Inline JSON acts as a file in the folder a path would be read
// from, so relative plugin paths resolve there and never inside a cloned repository.
const inlineConfigName = '(--config)';
const isInlineConfig = (value: string) => value.trimStart().startsWith('{');

const keys = new Set(Object.keys(configSchema.properties));

export function parseConfig(value: unknown, distribution?: Distribution) {
  if (!isRecord(value)) throw new Error('Config must be an object');
  if (Object.hasOwn(value, 'sources')) throw new Error('Config sources is renamed. Write source.');
  const unknown = Object.keys(value).find(key => !keys.has(key));
  if (unknown !== undefined) throw new Error('Config /' + unknown + ' is not a supported field');
  string(value.$schema, '$schema');
  const exclude = normalizeExclusions(value.exclude === undefined ? [] : value.exclude);
  const ignore = readIgnoreRules(value.ignore === undefined ? [] : value.ignore);
  const plugins = readPluginReferences(value.plugins);
  const parsers = readParserOrder(value.parsers, 'Config parsers');
  if (!plugins.length && parsers !== undefined) {
    languageRegistry(distribution?.bundled ?? [], distributionParsers(distribution, parsers), 'Config parsers');
  }
  return { exclude, ignore, plugins, parsers, imports: list(value.imports, 'imports'), reports: list(value.reports, 'reports'),
    source: configuredSource(value.source), branch: string(value.branch, 'branch'),
    components: parseComponents(value.components),
    minCoverage: number(value.minCoverage, 'minCoverage', 100), minLines: number(value.minLines, 'minLines'),
    maxNewIssues: number(value.maxNewIssues, 'maxNewIssues') };
}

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
  return loadConfig(await readConfigValue(root, input), root, configFile(root, input), metadataOnly, distribution,
    { remote: input.remote && input.text('config') === undefined, clone: input.remote });
}

/** The configuration of an inspection, and what its file threads load it from again. */
export async function readInspectionConfig(root: string, input: Invocation, distribution?: Distribution) {
  return inspectionConfig(await readConfigValue(root, input), root, input, distribution, input.text('config') === undefined);
}

export async function readReviewConfig(root: string, input: Invocation, mergeBase: string, distribution?: Distribution) {
  const file = configFile(root, input);
  if (file === undefined || input.text('config') !== undefined) {
    return { ...await readInspectionConfig(root, input, distribution), file, fromMergeBase: false };
  }
  const [data] = await new GitBlobReader(root).read([mergeBase + ':' + defaultConfigName]);
  const value = data === undefined ? {} : parseConfigJson(data.toString('utf8'), file);
  return { ...await inspectionConfig(value, root, input, distribution, true, true), file, fromMergeBase: true };
}

async function inspectionConfig(value: unknown, root: string, input: Invocation, distribution: Distribution | undefined, fromRepository: boolean,
  fromMergeBase = false) {
  const file = configFile(root, input);
  const remote = input.remote === true;
  const untrusted = remote && fromRepository;
  const config = await loadConfig(value, root, file, false, distribution, { fromMergeBase, remote: untrusted, clone: remote });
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

export async function loadConfig(value: unknown, root: string, file: string | undefined, metadataOnly = false,
  distribution?: Distribution, { fromMergeBase = false, remote = false, clone = false } = {}) {
  try {
    const { plugins: references, ...config } = parseConfig(value, distribution);
    if (fromMergeBase || remote) requireInstalledPlugins(references, remote);
    const plugins = await loadPlugins(references, root, file, metadataOnly, distribution, clone);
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

function list(value: unknown, key: string): readonly string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.every(item => typeof item === 'string' && item.length > 0)) throw new Error(`Config ${key} must be a string list`);
  return value;
}

function string(value: unknown, key: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`Config ${key} must be a nonempty string`);
  return value;
}

function configuredSource(value: unknown): string | undefined {
  const source = string(value, 'source');
  if (source === undefined || ['auto', 'none', 'local', 'github', 'gitlab'].includes(source)) return source;
  const repository = /^(github|gitlab):([A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+)$/.exec(source);
  const parts = repository?.[2]?.split('/');
  if (parts && parts.every(part => part !== '.' && part !== '..') && (repository?.[1] === 'gitlab' || parts.length === 2)) {
    return source;
  }
  throw new Error('Config source must name a provider or a provider and repository. Set a custom forge origin with --source or CI variables.');
}

function number(value: unknown, key: string, max?: number): number | undefined {
  if (value === undefined) return undefined;
  const valid = typeof value === 'number' && value >= 0
    && (max === undefined ? Number.isSafeInteger(value) : value <= max);
  if (!valid) {
    const expected = max === undefined ? 'a non-negative integer' : 'a number from 0 to ' + max;
    throw new Error('Config ' + key + ' must be ' + expected);
  }
  return value;
}

function parseComponents(config: unknown): readonly Component[] {
  if (config === undefined) return [];
  if (!Array.isArray(config)) throw new Error('Config components must be an array');
  const names = new Set<string>();
  return config.map((entry: unknown, index: number) => {
    const base = 'Config components/' + index;
    const { name, include, description } = componentFields(entry, base);
    if (names.has(name)) throw new Error(base + '/name duplicates ' + name);
    names.add(name);
    return { name, pathGlobs: [...new Set(include)], description };
  });
}

function componentFields(entry: unknown, base: string) {
  if (!isRecord(entry)) throw new Error(base + ' must be an object');
  if (Object.hasOwn(entry, 'pathGlobs')) throw new Error(base + '/pathGlobs is renamed. Write include.');
  const unknown = Object.keys(entry).find(key => !['name', 'include', 'description'].includes(key));
  if (unknown !== undefined) throw new Error(base + '/' + unknown + ' is not a supported field');
  const { name, include, description } = entry;
  const trimmedName = typeof name === 'string' ? name.trim() : '';
  if (!trimmedName || trimmedName.length > 100) throw new Error(base + '/name must be between 1 and 100 characters');
  if (!Array.isArray(include) || include.length === 0 || !include.every(validPattern)) {
    throw new Error(base + '/include must specify repository-relative include globs');
  }
  if (description !== undefined && typeof description !== 'string') throw new Error(base + '/description must be a string');
  return { name: trimmedName, include: include as readonly string[], description };
}

function validPattern(pattern: unknown): pattern is string {
  return typeof pattern === 'string' && !/^[A-Za-z]:|[\\\0]/.test(pattern)
    && pattern.split('/').every(part => part !== '' && part !== '.' && part !== '..');
}
