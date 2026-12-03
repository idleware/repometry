import { isRecord } from '@repometry/core/internal/engine/plugin.js';
import type { LicenseImportFormat } from '@repometry/core/internal/model/license-evidence.js';
import { locateJsonSpans, pointer } from '@repometry/core/internal/model/json-spans.js';
import type { Dependency } from './dependencies.js';

import { cyclone } from './cyclonedx.js';
import { spdx } from './spdx-sbom.js';

export function readSbom(format: LicenseImportFormat, text: string): Dependency[] {
  const value: unknown = JSON.parse(text);
  if (!isRecord(value)) throw new Error('The SBOM must be a JSON object');
  const dependencies = format === 'cyclonedx' ? cyclone(value) : spdx(value);
  const wanted = new Set(dependencies.map(({ at }) => pointer(at)));
  if (wanted.size === 0) return [];
  const depth = dependencies.reduce((max, { at }) => Math.max(max, at.length), 0);
  const ranges = locateJsonSpans(text, wanted, depth);
  return dependencies.map(({ at, ...entry }) => ({ ...entry, ...ranges.get(pointer(at)) ?? { line: 1, endLine: 1 } }));
}
