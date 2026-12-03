// The dependency inventory: counts from the summary for the Overview, and each inspection's packages on demand. Only
// this module knows how the package list is encoded; every page reads the decoded shape below.
import { decodeDependencyAsset, dependencyParts } from '../../json/wire/dependency-table.js';
import type { DependencyAdvisory, DependencyPackage as WirePackage } from '../../json/wire/inspection-details-model.js';
import type { PublicHistoryEntry } from '../../json/wire/public-history-model.js';

export type { DependencyAdvisory };

/**
 * The summary's counts at a commit. `direct` is absent where no lockfile records which packages are direct; the
 * advisory fields are absent where the inspection did not look for advisories, and `vulnerable` counts only a check.
 */
export interface DependencyCounts {
  readonly total: number;
  readonly direct?: number;
  readonly inputs: number;
  readonly withFindings: number;
  readonly vulnerable?: number;
  readonly advisoryCheckedAt?: string;
  readonly advisoryUnchecked?: number;
  readonly advisoryStatus?: 'checked' | 'not-checked';
  /** Why the advisories were not checked, where the inspection says. */
  readonly advisoryReason?: string;
}

/** The counts the summary keeps for a commit; absent where the inspection has no lockfile or SBOM. */
export function dependencyCounts(report: PublicHistoryEntry): DependencyCounts | undefined {
  return (report as PublicHistoryEntry & { readonly dependencies?: DependencyCounts }).dependencies;
}

/** A package as its lockfile lists it; a field left out was not recorded. */
export interface DependencyPackage {
  readonly name: string;
  readonly id?: string;
  readonly version?: string;
  readonly license?: string;
  readonly licenseKind: 'osi' | 'other' | 'unknown';
  readonly groups: readonly string[];
  readonly line: number;
  readonly endLine: number;
  readonly direct?: boolean;
  readonly source?: 'registry' | 'git' | 'url' | 'file' | 'workspace';
  readonly hasIntegrity?: boolean;
  readonly installScripts?: boolean;
  readonly deprecated?: string;
  /** Where the license was read when the lockfile does not name it. */
  readonly licenseSource?: WirePackage['licenseSource'];
  /** Positions in the inventory's advisories. */
  readonly advisories?: readonly number[];
}

/** What a lockfile's format records; a flag a package leaves out means "no" where its fact is listed. */
export type DependencyFact = 'direct' | 'integrity' | 'installScripts' | 'deprecated' | 'edges' | 'license';

/** A lockfile or SBOM with its packages and, where recorded, the graph from the project down to them. */
export interface DependencyInput {
  readonly path: string;
  readonly ecosystem?: string;
  readonly facts: readonly DependencyFact[];
  readonly unverified?: true;
  readonly packages: readonly DependencyPackage[];
  readonly lockfile?: {
    readonly ecosystem?: string;
    readonly roots: readonly string[];
    readonly edges: readonly { readonly from: string; readonly to: string }[];
  };
}

/** An inspection's packages, decoded, with the advisories its packages point to where they were checked. */
export interface DependencyInventory {
  readonly inputs: readonly DependencyInput[];
  readonly advisories?: readonly DependencyAdvisory[];
}

const assets = new Map<string, Promise<DependencyInventory | null>>();
const loaded = new Map<string, DependencyInventory>();
/** Parts by path: inventories of nearby commits share most of theirs, so each is fetched once. */
const parts = new Map<string, Promise<string | null>>();

/** An inventory already here, so a page drawn again shows it at once instead of a loading line. */
export function loadedDependencies(path: string): DependencyInventory | undefined {
  return loaded.get(path);
}

/** A relative path inside the report, as the inspection names it; anything else is not fetched. */
function local(path: string): boolean {
  return path !== '' && !path.startsWith('/') && !/^[a-z][a-z\d+.-]*:/i.test(path) && !path.split('/').includes('..');
}

/**
 * The asset's text as the decoded shape; a table that does not decode reads as no inventory. A yes-or-no flag a
 * package leaves out becomes "no" where its lockfile lists the fact, so it stays absent only where it is not recorded.
 */
function decode(index: string, texts: ReadonlyMap<string, string>): DependencyInventory | null {
  let asset: ReturnType<typeof decodeDependencyAsset>;
  try {
    asset = decodeDependencyAsset(index, texts);
  } catch {
    return null;
  }
  const inputs: readonly DependencyInput[] = asset.inputs;
  return { ...asset.advisories ? { advisories: asset.advisories } : {}, inputs: inputs.map(input => {
    const listed = (fact: DependencyFact) => input.facts.includes(fact);
    const defaults = { ...listed('direct') ? { direct: false } : {}, ...listed('integrity') ? { hasIntegrity: false } : {},
      ...listed('installScripts') ? { installScripts: false } : {} };
    return Object.keys(defaults).length ? { ...input, packages: input.packages.map(item => ({ ...defaults, ...item })) } : input;
  }) };
}

async function readText(path: string): Promise<string | null> {
  try {
    const response = await fetch(`./${path}`);
    return response.ok ? await response.text() : null;
  } catch {
    return null;
  }
}

function readPart(path: string): Promise<string | null> {
  const known = parts.get(path);
  if (known) return known;
  const request = readText(path).then(text => {
    if (text === null) parts.delete(path);
    return text;
  });
  parts.set(path, request);
  return request;
}

/** The index, then every part it lists at once, from the index's folder. */
async function readInventory(path: string): Promise<DependencyInventory | null> {
  const index = await readText(path);
  if (index === null) return null;
  let names: readonly string[];
  try {
    names = dependencyParts(index);
  } catch {
    return null;
  }
  const folder = path.slice(0, path.lastIndexOf('/') + 1);
  const texts = await Promise.all(names.map(name => readPart(`${folder}${name}.tsv`)));
  const found = new Map<string, string>();
  names.forEach((name, position) => {
    const text = texts[position];
    if (text !== null && text !== undefined) found.set(name, text);
  });
  return found.size === names.length ? decode(index, found) : null;
}

/**
 * The packages of an inspection, by the path its details name, which is taken as it is. Commits with the same
 * lockfiles share one index, and nearby commits most of its parts, so each file is fetched once; a failed fetch is
 * forgotten, and the next visit tries again.
 */
export function loadDependencies(path: string): Promise<DependencyInventory | null> {
  const known = assets.get(path);
  if (known) return known;
  if (!local(path)) return Promise.resolve(null);
  const request = readInventory(path).then(inventory => {
    if (inventory) loaded.set(path, inventory);
    else assets.delete(path);
    return inventory;
  });
  assets.set(path, request);
  return request;
}
