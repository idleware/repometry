import { distributions } from './carton-snapshot.js';
import type { Distribution } from './carton-snapshot.js';
import type { LockEdge, LockFormat, LockGraph, LockInput, LockPackage, Loss, PackageSource } from '../model.js';

export const carton: LockFormat = { id: 'carton', ecosystem: 'cpan', files: ['cpanfile.snapshot'],
  edges: true, direct: false, licenses: false };

const versionedHeading = /^(.+?)-(v?\d+(?:[._]\d+)*(?:-TRIAL\d*)?)$/i;
const cpanArchive = /^(?:authors\/id\/)?([A-Z])\/([A-Z][A-Z0-9])\/([A-Z][A-Z0-9-]*)\/([A-Za-z0-9_.+-]+)\.(tar\.gz|tar\.bz2|tar\.xz|tgz|zip)$/;

function coordinate(dist: Distribution): { pkg: LockPackage; complete: boolean } {
  const { heading, line, endLine, pathname } = dist;
  if (pathname === undefined || dist.provides === undefined || dist.requirements === undefined) {
    throw new Error('Incomplete Carton distribution');
  }
  const archive = cpanArchive.exec(pathname);
  const cpan = archive !== null && archive[3]!.startsWith(archive[2]!) && archive[2]!.startsWith(archive[1]!)
    && archive[4] === heading;
  const versioned = cpan ? versionedHeading.exec(heading) : null;
  const name = versioned?.[1] ?? heading;
  const version = versioned?.[2];
  const source: PackageSource = cpan ? 'registry' : /^https?:\/\//i.test(pathname) ? 'url' : 'unknown';
  let id = 'pkg:cpan/' + encodeURIComponent(name);
  if (version !== undefined) id += '@' + encodeURIComponent(version);
  if (cpan) {
    id += '?author=' + archive[3];
    if (archive[5] !== 'tar.gz') id += '&ext=' + archive[5];
  }
  return { pkg: { id, name, ...(version !== undefined ? { version } : {}), source,
    groups: [], direct: 'unknown', line, endLine }, complete: cpan && version !== undefined };
}

export function readCarton({ text }: LockInput): LockGraph {
  const packages: LockPackage[] = [];
  const requirements: string[][] = [];
  const providers = new Map<string, string | undefined>();
  const seen = new Set<string>();
  let resolutionLoss = false;
  for (const dist of distributions(text)) {
    const { pkg, complete } = coordinate(dist);
    if (seen.has(pkg.id)) throw new Error('Duplicate Carton distribution');
    seen.add(pkg.id);
    packages.push(pkg);
    requirements.push(dist.requirements!);
    resolutionLoss ||= !complete;
    for (const module of dist.provides!) provide(providers, module, pkg.id);
  }
  const { edges, edgeLoss } = linkRequirements(packages, requirements, providers);
  const losses: Loss[] = ['roots', 'direct', 'groups', 'licenses'];
  if (edgeLoss) losses.push('edges');
  if (resolutionLoss) losses.push('resolution');
  return { format: 'carton', ecosystem: 'cpan', packages, edges, roots: [], losses };
}

/** Record the provider of a module; a module two distributions provide has none. */
function provide(providers: Map<string, string | undefined>, module: string, id: string): void {
  if (!providers.has(module)) providers.set(module, id);
  else if (providers.get(module) !== id) providers.set(module, undefined);
}

function linkRequirements(packages: readonly LockPackage[], requirements: readonly string[][],
  providers: ReadonlyMap<string, string | undefined>): { edges: LockEdge[]; edgeLoss: boolean } {
  const edges: LockEdge[] = [];
  let edgeLoss = false;
  for (const [index, pkg] of packages.entries()) {
    const targets = new Set<string>();
    for (const module of requirements[index]!) {
      if (module === 'perl') continue;
      const target = providers.get(module);
      if (target === undefined) edgeLoss = true;
      else if (target !== pkg.id) targets.add(target);
    }
    for (const to of targets) edges.push({ from: pkg.id, to });
  }
  return { edges, edgeLoss };
}
