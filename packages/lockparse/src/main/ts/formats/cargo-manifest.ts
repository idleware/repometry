import { isSymbol, tomlKey, tomlStatements } from './toml-statements.js';
import type { TomlToken } from './toml-statements.js';

const dependencyGroups = new Set(['dependencies', 'dev-dependencies', 'build-dependencies']);

interface CargoDependency {
  readonly group: string;
  readonly package: string;
  readonly git?: string;
  readonly path?: string;
  readonly version?: string;
}

interface ManifestDependency {
  readonly alias: string;
  readonly group: string;
  readonly fields: Map<string, TomlToken>;
}

export interface CargoManifest {
  readonly name?: string;
  readonly version?: string;
  readonly workspace: boolean;
  readonly members: readonly string[];
  readonly exclude: readonly string[];
  readonly workspaceDependencies: ReadonlyMap<string, ManifestDependency>;
  readonly workspaceVersion?: string;
  readonly dependencies: readonly CargoDependency[];
}

interface Fields {
  name?: string;
  version?: string;
  inheritedVersion?: boolean;
  workspace: boolean;
  members: readonly string[];
  exclude: readonly string[];
  workspaceVersion?: string;
}

function nativeGroup(name: string): string {
  // Cargo still accepts the old underscore spelling, which remains observable in evidence.
  return name.replaceAll('_', '-');
}

export function readCargoManifest(text: string, workspace?: CargoManifest): CargoManifest {
  const fields: Fields = { workspace: false, members: [], exclude: [] };
  const dependencies = new Map<string, ManifestDependency>();
  const workspaceDependencies = new Map<string, ManifestDependency>();
  let section: string[] | undefined = [];
  for (const tokens of tomlStatements(text)) {
    if (isSymbol(tokens[0], '[')) {
      section = sectionKey(tokens);
      if (section?.[0] === 'workspace') fields.workspace = true;
    } else if (section !== undefined) {
      const [key, value] = assignment(tokens);
      const path = [...section, ...key];
      recordFields(fields, path, value);
      recordDeclaration(dependencies, workspaceDependencies, path, value);
    }
  }
  const parents = workspace?.workspaceDependencies ?? workspaceDependencies;
  const version = fields.inheritedVersion ? (workspace?.workspaceVersion ?? fields.workspaceVersion) : fields.version;
  return { ...fields, version, workspaceDependencies,
    dependencies: [...dependencies.values()].flatMap(entry => resolvedDependency(entry, parents) ?? []) };
}

function sectionKey(tokens: readonly TomlToken[]): string[] | undefined {
  if (!isSymbol(tokens.at(-1), ']')) throw new Error('Invalid TOML section');
  return isSymbol(tokens[1], '[') ? undefined : tomlKey(tokens.slice(1, -1));
}

function assignment(tokens: readonly TomlToken[]): [string[], readonly TomlToken[]] {
  const separator = tokens.findIndex(token => isSymbol(token, '='));
  if (separator < 1 || separator === tokens.length - 1) throw new Error('Invalid TOML assignment');
  return [tomlKey(tokens.slice(0, separator)), tokens.slice(separator + 1)];
}

function textValue(token: TomlToken | undefined): string | undefined {
  return token?.kind === 'text' ? token.value : undefined;
}

function isTrue(token: TomlToken | undefined): boolean {
  return token?.kind === 'bare' && token.value === 'true';
}

function fieldName(path: readonly string[]): string {
  return path.join('\0');
}

function recordFields(fields: Fields, path: readonly string[], value: readonly TomlToken[]): void {
  switch (fieldName(path)) {
    case 'package\0name':
      fields.name = textValue(value[0]);
      break;
    case 'package\0version':
      fields.version = textValue(value[0]);
      fields.inheritedVersion = isTrue(inlineFields(value).get('workspace'));
      break;
    case 'package\0version\0workspace':
      fields.inheritedVersion = isTrue(value[0]);
      break;
    case 'workspace\0package\0version':
      fields.workspaceVersion = textValue(value[0]);
      break;
    case 'workspace\0members':
      fields.workspace = true;
      fields.members = stringArray(value);
      break;
    case 'workspace\0exclude':
      fields.workspace = true;
      fields.exclude = stringArray(value);
      break;
  }
}

function stringArray(value: readonly TomlToken[]): string[] {
  if (!isSymbol(value[0], '[') || !isSymbol(value.at(-1), ']')) throw new Error('Invalid Cargo workspace list');
  const items: string[] = [];
  for (let index = 1; index < value.length - 1; index++) {
    const token = value[index]!;
    if (index % 2 === 1 && token.kind === 'text') items.push(token.value);
    else if (index % 2 === 1 || !isSymbol(token, ',')) throw new Error('Invalid Cargo workspace list');
  }
  return items;
}

function recordDeclaration(dependencies: Map<string, ManifestDependency>, workspace: Map<string, ManifestDependency>,
  path: readonly string[], value: readonly TomlToken[]): void {
  const isWorkspace = path[0] === 'workspace';
  const start = path[0] === 'target' ? 2 : isWorkspace ? 1 : 0;
  const group = path[start];
  const alias = path[start + 1];
  if (group === undefined || alias === undefined || !dependencyGroups.has(nativeGroup(group))) return;
  const declarations = isWorkspace ? workspace : dependencies;
  const key = isWorkspace ? alias : JSON.stringify(path.slice(0, start + 2));
  const stored = declarations.get(key) ?? { alias, group, fields: new Map() };
  declarations.set(key, stored);
  const attribute = path[start + 2];
  if (attribute === undefined) addInlineFields(stored.fields, value);
  else if (path.length === start + 3 && value[0] !== undefined) stored.fields.set(attribute, value[0]);
}

function addInlineFields(fields: Map<string, TomlToken>, value: readonly TomlToken[]): void {
  if (value[0]?.kind === 'text') fields.set('version', value[0]);
  for (const [key, token] of inlineFields(value)) fields.set(key, token);
}

function inlineFields(value: readonly TomlToken[]): ReadonlyMap<string, TomlToken> {
  const fields = new Map<string, TomlToken>();
  if (!isSymbol(value[0], '{') || !isSymbol(value.at(-1), '}')) return fields;
  let nesting = 0;
  let start = 1;
  for (let index = 1; index < value.length; index++) {
    const token = value[index]!;
    if ((index === value.length - 1 || isSymbol(token, ',')) && nesting === 0) {
      inlineField(fields, value.slice(start, index));
      start = index + 1;
    } else nesting += nestingDelta(token);
  }
  return fields;
}

function inlineField(fields: Map<string, TomlToken>, row: readonly TomlToken[]): void {
  if (row.length === 0) return;
  const [key, assigned] = assignment(row);
  if (key.length === 1 && assigned[0] !== undefined) fields.set(key[0]!, assigned[0]);
}

const nesting = new Map([['[', 1], ['{', 1], [']', -1], ['}', -1]]);

function nestingDelta(token: TomlToken): number {
  return token.kind === 'symbol' ? nesting.get(token.value) ?? 0 : 0;
}

function resolvedDependency(declaration: ManifestDependency, workspace: ReadonlyMap<string, ManifestDependency>): CargoDependency | undefined {
  const { alias, group, fields } = declaration;
  const source = isTrue(fields.get('workspace')) ? workspace.get(alias)?.fields : fields;
  if (source === undefined) return undefined;
  return { group, package: textValue(source.get('package')) ?? alias, git: textValue(source.get('git')),
    path: textValue(source.get('path')), version: textValue(source.get('version')) };
}
