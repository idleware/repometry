import { readLines } from './lines.js';
import type { LockEdge, LockFormat, LockGraph, LockInput, LockPackage, Loss, PackageSource } from '../model.js';

export const carton: LockFormat = { id: 'carton', ecosystem: 'cpan', files: ['cpanfile.snapshot'],
  edges: true, direct: false, licenses: false };

interface Distribution {
  readonly heading: string;
  readonly line: number;
  endLine: number;
  pathname?: string;
  provides?: string[];
  requirements?: string[];
}

const distributionName = /^[A-Za-z0-9_+.][A-Za-z0-9_.+-]*$/;
const versionedHeading = /^(.+?)-(v?\d+(?:[._]\d+)*(?:-TRIAL\d*)?)$/i;
const cpanArchive = /^(?:authors\/id\/)?([A-Z])\/([A-Z][A-Z0-9])\/([A-Z][A-Z0-9-]*)\/([A-Za-z0-9_.+-]+)\.(tar\.gz|tar\.bz2|tar\.xz|tgz|zip)$/;

function* distributions(text: string): Generator<Distribution> {
  let current: Distribution | undefined;
  let section: string[] | undefined;
  let header = false;
  let body = false;

  for (const { text: row, offset } of readLines(text)) {
    const line = offset + 1;
    if (line === 1) {
      header = /^# carton snapshot format: version 1\.0[ \t]*$/i.test(row);
      if (!header) throw new Error('Invalid or unsupported Carton snapshot header');
      continue;
    }
    if (!row.trim()) continue;
    if (!body && row === 'DISTRIBUTIONS') {
      body = true;
      continue;
    }
    const heading = /^ {2}(\S+)$/.exec(row)?.[1];
    if (body && heading && distributionName.test(heading)) {
      if (current) yield current;
      current = { heading, line, endLine: line };
      section = undefined;
      continue;
    }

    if (!current) throw new Error('Missing Carton distribution heading');
    const pathname = /^ {4}pathname: (.*)$/.exec(row)?.[1];
    if (pathname !== undefined && current.pathname === undefined) {
      current.pathname = pathname;
      section = undefined;
    } else if (row === '    provides:' && current.provides === undefined) {
      section = current.provides = [];
    } else if (row === '    requirements:' && current.requirements === undefined) {
      section = current.requirements = [];
    } else {
      const module = /^ {6}([A-Za-z0-9_:]+) +(?:[v0-9._,=!<> \t]+|undef)$/.exec(row)?.[1];
      if (!section || !module) throw new Error('Invalid Carton distribution field');
      section.push(module);
    }
    current.endLine = line;
  }
  if (!header || !body) throw new Error('Missing Carton distributions section');
  if (current) yield current;
}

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
    for (const module of dist.provides!) {
      if (!providers.has(module)) providers.set(module, pkg.id);
      else if (providers.get(module) !== pkg.id) providers.set(module, undefined);
    }
  }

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
  const losses: Loss[] = ['roots', 'direct', 'groups', 'licenses'];
  if (edgeLoss) losses.push('edges');
  if (resolutionLoss) losses.push('resolution');
  return { format: 'carton', ecosystem: 'cpan', packages, edges, roots: [], losses };
}
