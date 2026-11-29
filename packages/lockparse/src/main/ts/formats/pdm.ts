import { pythonGraph } from './python-graph.js';
import { fileDigests, pep508, pypi, pypiIds, pythonName, tableField } from './python-package.js';
import { projectFor } from './python-project.js';
import { readTomlDocument } from './toml-document.js';
import { textField } from './toml-values.js';
import type { TomlValue } from './toml-values.js';
import type { LockFormat, LockGraph, LockInput, PackageSource } from '../model.js';

export const pdm: LockFormat = { id: 'pdm', ecosystem: 'pypi', files: ['pdm.lock'],
  edges: true, direct: true, licenses: false, integrity: true };

function texts(values: TomlValue | undefined): string[] | undefined {
  if (values === undefined) return undefined;
  if (!Array.isArray(values) || !values.every((item): item is string => typeof item === 'string' && item !== '')) {
    throw new Error('Invalid PDM text list');
  }
  return [...new Set(values)];
}

function packageRow(pkg: TomlValue, document: ReturnType<typeof readTomlDocument>) {
  if (!(pkg instanceof Map)) throw new Error('Invalid PDM package');
  const name = textField(pkg, 'name');
  const version = textField(pkg, 'version');
  const ranges = document.spans.get(pkg);
  if (!name || !ranges) throw new Error('Incomplete PDM package');

  const vcs = ['git', 'hg', 'svn', 'bzr'].find(key => textField(pkg, key) !== undefined);
  const path = textField(pkg, 'path');
  const url = textField(pkg, 'url');
  const source: PackageSource = vcs === 'git' ? 'git' : vcs !== undefined ? 'url'
    : path !== undefined ? 'path' : url !== undefined ? 'url' : 'registry';
  if (source === 'registry' && !version) throw new Error('Missing PDM registry package version');
  const extras = texts(pkg.get('extras'))?.map(pythonName).sort();
  const sourceKey = [vcs, vcs !== undefined ? textField(pkg, vcs) : undefined, path, url, textField(pkg, 'ref'),
    textField(pkg, 'revision'), textField(pkg, 'subdirectory'), textField(pkg, 'marker'),
    textField(pkg, 'requires_python'), extras];
  return { name, version, ranges, source, extras, sourceKey,
    groups: texts(pkg.get('groups')), hashes: fileDigests(pkg.get('files')),
    dependencies: (texts(pkg.get('dependencies')) ?? []).map(pep508) };
}

export function readPdm(input: LockInput): LockGraph {
  const document = readTomlDocument(input.text);
  const metadata = tableField(document.root, 'metadata');
  if (!/^4\.\d+(?:\.\d+)?$/.test(textField(metadata, 'lock_version') ?? '')) {
    throw new Error('Unsupported PDM lock version');
  }
  const rows = document.root.get('package') ?? [];
  if (!Array.isArray(rows)) throw new Error('Invalid PDM package list');
  const packages = rows.map(pkg => packageRow(pkg, document));
  const ids = pypiIds(packages, pkg => pypi(pkg.name, pkg.version), pkg => pkg.sourceKey);
  return pythonGraph('pdm', packages.map(({ sourceKey: _sourceKey, ...pkg }, index) => ({ ...pkg, id: ids[index]! })),
    projectFor(input, 'pdm', texts(metadata?.get('groups'))));
}
