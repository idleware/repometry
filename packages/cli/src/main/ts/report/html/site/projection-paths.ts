import { InspectionPathCollector, InspectionPaths } from '@repometry/report/internal/json/wire/inspection-path-index.js';
import { isInspectionPathKey } from '@repometry/report/internal/json/wire/inspection-records.js';
import type { InspectionRecords } from '@repometry/report/internal/json/wire/inspection-records.js';
import type { InspectionDetails } from '@repometry/report/internal/json/wire/inspection-details-model.js';
import type { ComponentMetrics } from '@repometry/report/internal/json/wire/component-model.js';

export type ProjectedPaths = readonly (readonly [path: string, directory: boolean])[];

type PathPoint = string | number;
type RunLink = readonly [count: number, next?: PathPoint];
type IndexedFinding = Readonly<Record<string, unknown>> & { readonly related?: readonly { path: PathPoint }[] };
type IndexedPathRow = Readonly<Record<string, unknown>> & {
  readonly x?: readonly IndexedFinding[];
  readonly go?: readonly RunLink[];
  readonly xo?: readonly RunLink[];
};

export function mapInspectionRow(row: IndexedPathRow, id: (value: PathPoint) => PathPoint): IndexedPathRow {
  const hasRelated = row.x?.some(finding => finding.related !== undefined);
  if (row.go === undefined && row.xo === undefined && !hasRelated) return row;
  const links = (runs: readonly RunLink[]): readonly RunLink[] =>
    runs.map(([count, next]) => next === undefined ? [count] : [count, id(next)]);
  return {
    ...row,
    ...(hasRelated ? { x: row.x!.map(finding => finding.related === undefined ? finding
      : { ...finding, related: finding.related.map(location => ({ ...location, path: id(location.path) })) }) } : {}),
    ...(row.go === undefined ? {} : { go: links(row.go) }),
    ...(row.xo === undefined ? {} : { xo: links(row.xo) }),
  };
}

export function projectPaths(inspection: InspectionDetails) {
  const local = new InspectionPathCollector();
  local.add(inspection);
  const index = new InspectionPaths(local.text());
  const paths: Array<ProjectedPaths[number]> = [];
  const { files, directories } = local.snapshot();
  for (const path of files) paths[index.id(path)] = [path, false];
  for (const path of directories) paths[index.id(path, true)] = [path, true];
  return paths;
}

export function pathLookup(paths: ProjectedPaths): Pick<InspectionPaths, 'id'> {
  const files = new Map<string, number>();
  const directories = new Map<string, number>();
  paths.forEach(([path, directory], index) => (directory ? directories : files).set(path, index));
  return { id(path, directory) {
    const index = (directory ? directories : files).get(path);
    if (index === undefined) throw new Error('Path is missing from the projection index');
    return index;
  } };
}

export function collectProjectedPaths(collector: InspectionPathCollector, paths: ProjectedPaths): void {
  const files = new Set<string>();
  const directories = new Set<string>();
  for (const [path, directory] of paths) (directory ? directories : files).add(path);
  collector.merge({ files, directories });
}

/** Convert a projection's local path numbers to the shared export index. */
export function reindexInspectionRecords(records: InspectionRecords, positions: readonly number[]): InspectionRecords {
  const id = (value: number) => value === -1 ? value : positions[value]!;
  const reindex: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(records)) {
    if (isInspectionPathKey(key)) {
      reindex[id(Number(key))] = mapInspectionRow(value as IndexedPathRow, value => id(value as number));
    } else if (key === 'diagnostics' || key === 'findings') {
      reindex[key] = value === null ? null : id(value as number);
    } else if (key === 'inspection.licenseInputs') {
      reindex[key] = (value as readonly (Omit<NonNullable<InspectionDetails['licenseInputs']>[number], 'path'> & { path: number })[])
        .map(row => ({ ...row, path: id(row.path) }));
    } else if (key === 'inspection.components') {
      reindex[key] = (value as readonly { component: ComponentMetrics['component']; paths: readonly number[] }[])
        .map(({ component, paths }) => ({ component, paths: paths.map(id) }));
    } else {
      reindex[key] = value;
    }
  }
  return reindex;
}
