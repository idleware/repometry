import { pep508, pypi, tableField, tableRequirement } from './python-package.js';
import type { PythonRequirement } from './python-package.js';
import { readTomlDocument } from './toml-document.js';
import { textField } from './toml-values.js';
import type { TomlValue } from './toml-values.js';
import type { LockInput } from '../model.js';

interface DeclaredRequirement extends PythonRequirement {
  readonly group?: string;
}

export interface PythonProject {
  readonly id?: string;
  readonly declarations: readonly DeclaredRequirement[];
  readonly complete: boolean;
}

export function projectFor(
  { path, manifests }: LockInput,
  kind: 'poetry' | 'pdm' = 'poetry',
  selectedGroups?: readonly string[],
): PythonProject | undefined {
  const name = path.slice(0, path.lastIndexOf('/') + 1) + 'pyproject.toml';
  if (!manifests || !Object.hasOwn(manifests, name)) return undefined;
  try {
    const { root } = readTomlDocument(manifests[name]!);
    const project = tableField(root, 'project');
    const poetry = kind === 'poetry' ? tableField(root, 'tool', 'poetry') : undefined;
    const configuration = project ?? poetry;
    if (configuration === undefined) return undefined;
    const projectName = textField(configuration, 'name');
    const id = projectName === undefined ? undefined : pypi(projectName, textField(configuration, 'version'));
    const declared = namedRequirements(root, project, poetry, kind);
    const groups = dependencyGroups(tableField(root, 'dependency-groups'));
    const dynamic = project?.get('dynamic');
    const complete = groups.complete && (!Array.isArray(dynamic)
      || (!dynamic.includes('dependencies') && !dynamic.includes('optional-dependencies')));
    const declarations = [...declared, ...groups.declarations];
    return { id, declarations: selectedGroups === undefined ? declarations
      : declarations.filter(item => item.group === undefined || selectedGroups.includes(item.group)), complete };
  } catch {
    return undefined;
  }
}

function namedRequirements(root: TomlValue, project: Map<string, TomlValue> | undefined,
  poetry: Map<string, TomlValue> | undefined, kind: 'poetry' | 'pdm'): DeclaredRequirement[] {
  const declared = [...requirementList(project?.get('dependencies'), kind === 'pdm' ? 'default' : 'main'),
    ...poetryTable(poetry?.get('dependencies'), 'main'), ...poetryTable(poetry?.get('dev-dependencies'), 'dev')];
  for (const [group, config] of tableField(poetry, 'group') ?? []) {
    declared.push(...poetryTable(tableField(config, 'dependencies'), group));
  }
  for (const [group, items] of tableField(project, 'optional-dependencies') ?? []) {
    declared.push(...requirementList(items, kind === 'pdm' ? group : undefined));
  }
  if (kind === 'pdm') {
    for (const [group, items] of tableField(root, 'tool', 'pdm', 'dev-dependencies') ?? []) {
      declared.push(...requirementList(items, group));
    }
  }
  return declared;
}

function requirementList(value: TomlValue | undefined, group?: string): DeclaredRequirement[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error('Python requirements must use an array');
  return value.map(item => {
    if (typeof item !== 'string') throw new Error('Python requirement must be text');
    return { ...pep508(item), group };
  });
}

function poetryTable(value: TomlValue | undefined, group: string): DeclaredRequirement[] {
  if (value === undefined) return [];
  if (!(value instanceof Map)) throw new Error('Poetry requirements must use a table');
  return [...value].flatMap(([name, spec]) => name.toLowerCase() === 'python' ? []
    : tableRequirement(name, spec).map(row => ({ ...row, group })));
}

function dependencyGroups(groups: ReadonlyMap<string, TomlValue> | undefined) {
  const declarations: DeclaredRequirement[] = [];
  let complete = true;
  for (const [group, values] of groups ?? []) {
    if (!Array.isArray(values)) throw new Error('Python dependency groups must use arrays');
    for (const value of values) {
      if (typeof value === 'string') declarations.push({ ...pep508(value), group });
      else complete = false;
    }
  }
  return { declarations, complete };
}
