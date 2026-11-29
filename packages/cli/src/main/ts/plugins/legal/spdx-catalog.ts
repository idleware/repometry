import spdx from '../../../resources/licenses/spdx.json' with { type: 'json' };

export const licenseListVersion = spdx.version;
export const exceptions = new Set(spdx.exceptions.map(id => id.toLowerCase()));
export const catalog = new Map(Object.entries(spdx.licenses).map(([id, flags]) => [id.toLowerCase(),
  { id, osiApproved: flags[0] === true, open: flags[0] === true || flags[1] === true, kind: flags[2] }]));
const licenseReference = /^(?:DocumentRef-[A-Za-z0-9.-]+:)?LicenseRef-[A-Za-z0-9.-]+$/i;
const gnuLegacy = /^((?:AGPL|GFDL|GPL|LGPL)-\d\.\d)(\+)?$/i;
const legacyExceptions: Readonly<Record<string, string>> = {
  'gpl-2.0-with-autoconf-exception': 'GPL-2.0-only',
  'gpl-2.0-with-bison-exception': 'GPL-2.0-only',
  'gpl-2.0-with-classpath-exception': 'GPL-2.0-only',
  'gpl-2.0-with-font-exception': 'GPL-2.0-only',
  'gpl-2.0-with-gcc-exception': 'GPL-2.0-only',
  'gpl-3.0-with-autoconf-exception': 'GPL-3.0-only',
  'gpl-3.0-with-gcc-exception': 'GPL-3.0-only',
};

export function canonicalLicense(value: string): string | undefined {
  if (value === 'UNLICENSED' || value === 'proprietary') return 'UNLICENSED';
  if (licenseReference.test(value)) return value;
  const normalized = value.toLowerCase();
  const gnu = gnuLegacy.exec(value);
  const historical = legacyExceptions[normalized] ?? (gnu ? gnu[1] + (gnu[2] ? '-or-later' : '-only') : undefined);
  const id = historical?.toLowerCase() ?? normalized;
  return catalog.get(id)?.id ?? (id.endsWith('+') ? catalog.get(id.slice(0, -1))?.id : undefined);
}
