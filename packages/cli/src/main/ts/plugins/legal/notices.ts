import { posix } from 'node:path';
import { bundledPlugin, pluginManifestSchema } from '@repometry/core/internal/engine/plugin-manifest.js';
import type { BundledManifest } from '@repometry/core/internal/engine/plugin-manifest.js';
import { findingResult } from '@repometry/core/internal/engine/author-contracts.js';
import type { FindingResult } from '@repometry/core/internal/engine/author-contracts.js';
import { checkedForeignCode, foreignCode, vendorDirectory } from '@repometry/core/internal/model/foreign-code.js';
import { evidenceDirectory } from '@repometry/core/internal/model/project-license-scope.js';
import type { ForeignCodeInventory } from '@repometry/core/internal/model/foreign-code.js';

const check = 'unlicensed-vendored-code';
const checked = {
  id: checkedForeignCode, label: 'Foreign-code paths checked', unit: 'count', scope: 'repository',
  aggregate: 'none', better: 'none', group: 'Legal',
} as const;

export const notices = bundledPlugin({
  schema: pluginManifestSchema, id: 'notices', version: '1.0.0', category: 'legal',
  checks: [{ id: check, description: 'A tracked binary or vendored directory is missing a nearby license file.' }],
  create: (): ReturnType<BundledManifest['create']> => ({
    produces: [{ contract: findingResult.id, persistence: 'report', metrics: [checked] }],
    operations: [{
      id: 'check', scope: 'repository', role: 'inspection', inputs: { foreignCode }, output: findingResult,
      execute: context => checkNotices(context.read('foreignCode', foreignCode)),
    }],
  }),
});

export function checkNotices({ binaries, vendored, licensePaths, licensedHeaders }: ForeignCodeInventory): FindingResult {
  const licenseDirectories = new Set(licensePaths.map(evidenceDirectory));
  const findings: FindingResult['findings'][number][] = [];
  const uncovered = new Map<string, string[]>();
  for (const path of binaries) {
    if (covered(path, '.', licenseDirectories)) continue;
    const folder = posix.dirname(path);
    const paths = uncovered.get(folder);
    if (paths) paths.push(path);
    else uncovered.set(folder, [path]);
  }
  for (const [folder, paths] of uncovered) {
    const names = paths.slice(0, 3).map(path => posix.basename(path));
    const count = paths.length;
    const files = count === 1 ? 'tracked binary' : 'tracked binaries';
    findings.push({ check, level: 'low', path: paths[0]!, anchor: folder,
      message: `Add a license file for ${count} ${files} in ${JSON.stringify(folder)} (${names.join(', ')}${count > names.length ? ', …' : ''}).` });
  }
  const reported = new Set<string>();
  const headers = new Set(licensedHeaders);
  for (const path of vendored) {
    const vendor = vendorDirectory(path);
    if (vendor === undefined || headers.has(path) || covered(path, vendor, licenseDirectories)) continue;
    const relative = path.slice(vendor.length + 1).split('/');
    const component = relative.length > 1 ? vendor + '/' + relative[0] : vendor;
    if (reported.has(component)) continue;
    reported.add(component);
    findings.push({ check, level: 'low', path, anchor: component,
      message: `Add a license file for the vendored code in ${JSON.stringify(component)}.` });
  }
  const checkedPaths = binaries.length + vendored.length;
  const measurements = checkedPaths ? [{ definition: checkedForeignCode, target: 'repository' as const, value: checkedPaths }] : [];
  return { findings, measurements };
}

function covered(path: string, vendor: string, licensePaths: ReadonlySet<string>): boolean {
  for (let directory = posix.dirname(path); ; directory = posix.dirname(directory)) {
    if (licensePaths.has(directory)) return true;
    if (directory === vendor || directory === '.' || directory === '/') return false;
  }
}
