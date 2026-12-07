// The dependency inventory: counts from the summary for the Overview, and each inspection's packages on demand. Only
// this module knows how the package list is encoded; every page reads the decoded shape below.
import { decodeDependencyAsset, dependencyParts } from '../../json/wire/dependency-table.js';
import type { DependencyAdvisory, DependencyFact, DependencyPackage as WirePackage } from '../../json/wire/inspection-details-model.js';
import type { PublicHistoryEntry } from '../../json/wire/public-history-model.js';
import { textAsset, ViewerAssetCache } from './viewer-asset-cache.js';

export type { DependencyAdvisory, DependencyFact };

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

const assets = new ViewerAssetCache<DependencyInventory>(3, 24 * 1024 ** 2);
const parts = new ViewerAssetCache<string>(1024, 16 * 1024 ** 2);

/** An inventory already here, so a page drawn again shows it at once instead of a loading line. */
export function loadedDependencies(path: string): DependencyInventory | undefined {
  return assets.get(path) ?? undefined;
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

/** The index, then every part it lists at once, from the index's folder. */
async function readInventory(path: string): Promise<{ value: DependencyInventory; weight: number } | null> {
  const index = await readText(path);
  if (index === null) return null;
  let names: readonly string[];
  try {
    names = dependencyParts(index);
  } catch {
    return null;
  }
  const folder = path.slice(0, path.lastIndexOf('/') + 1);
  const texts = await Promise.all(names.map(name => {
    const part = `${folder}${name}.tsv`;
    return parts.load(part, () => readText(part).then(textAsset));
  }));
  const found = new Map<string, string>();
  names.forEach((name, position) => {
    const text = texts[position];
    if (text !== null && text !== undefined) found.set(name, text);
  });
  const value = found.size === names.length ? decode(index, found) : null;
  if (value === null) return null;
  // Charge for encoded strings and approximate the decoded object overhead by row count.
  let weight = index.length * 2 + (value.advisories?.length ?? 0) * 256;
  for (const text of found.values()) weight += text.length * 2;
  for (const input of value.inputs) {
    weight += 256 * (1 + input.packages.length) + 64 * (input.lockfile?.edges.length ?? 0);
  }
  return { value, weight };
}

/**
 * The packages of an inspection, by the path its details name, which is taken as it is. Commits with the same
 * lockfiles share one index, and nearby commits reuse recent parts. A failed fetch is retried on the next visit.
 */
export function loadDependencies(path: string): Promise<DependencyInventory | null> {
  if (!local(path)) return Promise.resolve(null);
  return assets.load(path, () => readInventory(path));
}
