import { isRecord } from '@repometry/core/internal/engine/plugin.js';
import { normalizeExclusions } from '@repometry/core/internal/profile/exclusions.js';
import { readIgnoreRules } from '@repometry/core/internal/profile/ignore.js';
import type { Component } from '@repometry/report/internal/wire.js';
import { readParserOrder } from '@repometry/core/internal/analysis-configuration.js';
import { readPluginReferences } from '../compose/plugin-reference.js';
import { distributionParsers, type Distribution } from '../compose/distribution.js';
import { languageRegistry } from '../compose/languages.js';
import configSchema from '../../resources/report/json/config-v2.schema.json' with { type: 'json' };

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
