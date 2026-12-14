import type { LockInput } from '../model.js';
import type { Entry } from './pipenv.js';
import { exactPythonVersion, pythonName, tableField } from './python-package.js';
import { readTomlDocument } from './toml-document.js';
import { textField, type TomlValue } from './toml-values.js';

const nativeSections = new Map([['default', 'packages'], ['develop', 'dev-packages']]);

type CategoryLookup = ReadonlyMap<string, Map<string, Entry>>;

function getManifest({ path, manifests }: LockInput) {
  const file = path.slice(0, path.lastIndexOf('/') + 1) + 'Pipfile';
  if (!manifests || !Object.hasOwn(manifests, file)) return undefined;
  try {
    return readTomlDocument(manifests[file]!).root;
  } catch {
    // Unreadable companion data cannot establish directness.
    return undefined;
  }
}

export function directPackages(input: LockInput, categories: CategoryLookup, locators: readonly string[]) {
  const direct = new Set<Entry>();
  const manifest = getManifest(input);
  if (manifest === undefined) return { direct, complete: false };
  let complete = true;
  for (const [group, packages] of categories) {
    const declarations = tableField(manifest, nativeSections.get(group) ?? group);
    if (declarations === undefined && packages.size) complete = false;
    complete = addDeclared(direct, packages, declarations ?? [], locators) && complete;
  }
  return { direct, complete };
}

/** Add the locked packages the declarations name; false when one names no matching package. */
function addDeclared(direct: Set<Entry>, packages: ReadonlyMap<string, Entry>, declarations: Iterable<[string, TomlValue]>, locators: readonly string[]): boolean {
  let complete = true;
  for (const [name, spec] of declarations) {
    const locked = packages.get(pythonName(name));
    if (locked === undefined || !matchesManifest(locked, spec, locators)) complete = false;
    else direct.add(locked);
  }
  return complete;
}

function matchesManifest(locked: Entry, spec: TomlValue, locators: readonly string[]): boolean {
  const exact = exactPythonVersion(typeof spec === 'string' ? spec : textField(spec, 'version'));
  if (exact !== undefined && exact !== locked.version) return false;
  const [locator, address, revision] = locked.coordinate.key;
  for (const field of locators) {
    const expected = textField(spec, field);
    if (expected !== undefined && (locator !== field || address !== expected)) return false;
  }
  const reference = textField(spec, 'ref');
  return reference === undefined || !/^[a-f0-9]{40,64}$/i.test(reference) || revision === reference;
}
