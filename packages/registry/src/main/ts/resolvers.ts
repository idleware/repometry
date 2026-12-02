import { maxRegistryAuthors, maxRegistryText } from '@repometry/core/internal/model/dependency-registry.js';
import type { RegistryEcosystem, RegistryMetadata } from '@repometry/core/internal/model/dependency-registry.js';
import { spdxFromKnownName, spdxFromPomLicense, spdxLicenses } from '@repometry/core/internal/model/license-names.js';
import type { LicenseVocabulary } from '@repometry/core/internal/model/license-names.js';
import { isRecord } from '@repometry/core/internal/model/plugin-data.js';
import { readXml } from '@repometry/core/internal/model/xml.js';
import type { Get } from './http.js';

/** A package version as its lockfile names it; the ID carries qualifiers such as a CPAN author. */
export interface Coordinate {
  readonly name: string;
  readonly version: string;
  readonly id: string;
}

type Json = Readonly<Record<string, unknown>>;

/**
 * One public registry: where a version's metadata lives, and what to take from it. A JSON document is the body; a text
 * document is the body's `text`. `follow` names a second document on the same origin. `extract` gives undefined when
 * the document does not list the version.
 */
export interface Resolver {
  readonly url: (coordinate: Coordinate) => string | undefined;
  readonly text?: true;
  readonly follow?: (body: Json) => string | undefined;
  readonly extract: (body: Json, coordinate: Coordinate) => RegistryMetadata | undefined;
}

const enc = encodeURIComponent;

export const resolvers: Readonly<Record<RegistryEcosystem, Resolver>> = {
  npm: {
    url: ({ name, version }) => `https://registry.npmjs.org/${name.startsWith('@') ? '@' + enc(name.slice(1)) : enc(name)}/${enc(version)}`,
    extract: body => ({
      license: declared([isRecord(body.license) ? body.license.type : body.license])[0]
        ?? allOf(declared(list(body.licenses).map(item => isRecord(item) ? item.type : item))),
      authors: names([person(body.author)]) ?? names(list(body.maintainers).map(person)),
    }),
  },
  pypi: {
    url: ({ name, version }) => `https://pypi.org/pypi/${enc(name)}/${enc(version)}/json`,
    extract: body => {
      const info = record(body.info);
      const short = typeof info.license === 'string' && !/[\r\n]/.test(info.license.trim()) && info.license.trim().length <= 64
        && info.license.trim() !== 'UNKNOWN' ? info.license : undefined;
      const classifiers = list(info.classifiers).flatMap(item =>
        typeof item === 'string' && item.startsWith('License :: ') && item.split(' :: ').length > 2 ? [item] : []);
      // A classifier list maps whole by the full classifiers, or else stays as their last segments.
      const known = classifiers.map(item => spdxFromKnownName(item));
      return {
        license: declared([info.license_expression])[0] ?? declared([short])[0]
          ?? allOf(known.every(id => id !== undefined) ? known : classifiers.map(item => item.split(' :: ').at(-1))),
        authors: names(split(info.author)) ?? names(split(info.author_email).map(person)),
        publishedAt: list(body.urls).map(file => date(record(file).upload_time_iso_8601)).filter(Boolean).sort()[0],
      };
    },
  },
  cargo: {
    url: ({ name, version }) => `https://crates.io/api/v1/crates/${enc(name)}/${enc(version)}`,
    extract: body => {
      const version = record(body.version);
      const publisher = record(version.published_by);
      return { license: declared([version.license])[0], authors: names([publisher.name ?? publisher.login]), publishedAt: date(version.created_at) };
    },
  },
  rubygems: {
    url: ({ name, version }) => `https://rubygems.org/api/v2/rubygems/${enc(name)}/versions/${enc(version)}.json`,
    extract: body => ({ license: allOf(declared(list(body.licenses))), authors: names(split(body.authors)),
      publishedAt: date(body.version_created_at ?? body.created_at) }),
  },
  nuget: {
    url: ({ name, version }) => `https://api.nuget.org/v3/registration5-semver1/${enc(name.toLowerCase())}/${enc(version.toLowerCase())}.json`,
    // A registration leaf links its catalog entry, which holds the license and authors; a registration page inlines it.
    follow: body => typeof body.catalogEntry === 'string' ? body.catalogEntry : undefined,
    extract: body => {
      const entry = isRecord(body.catalogEntry) ? body.catalogEntry : body;
      const published = date(entry.published);
      return { license: declared([entry.licenseExpression])[0], authors: names(split(entry.authors)),
        // NuGet dates unlisted versions to 1900.
        publishedAt: published !== undefined && published >= '1970' ? published : undefined };
    },
  },
  composer: {
    url: ({ name }) => /^[a-z0-9][a-z0-9_.-]*\/[a-z0-9][a-z0-9_.-]*$/i.test(name) ? `https://repo.packagist.org/p2/${name.toLowerCase()}.json` : undefined,
    extract: (body, { name, version }) => {
      const entry = expandComposer(list(record(body.packages)[name.toLowerCase()])).find(item => item.version === version);
      return entry && { license: anyOf(declared(list(entry.license))), authors: names(list(entry.authors).map(person)), publishedAt: date(entry.time) };
    },
  },
  hex: {
    // The package document lists every release with its date, and the licenses that releases share.
    url: ({ name }) => `https://hex.pm/api/packages/${enc(name)}`,
    extract: (body, { version }) => {
      const release = list(body.releases).map(record).find(item => item.version === version);
      const meta = record(body.meta);
      return release && { license: allOf(declared(list(meta.licenses))), publishedAt: date(release.inserted_at),
        authors: names(list(meta.maintainers)) ?? names(list(body.owners).map(owner => record(owner).username)) };
    },
  },
  pub: {
    url: ({ name, version }) => `https://pub.dev/api/packages/${enc(name)}/versions/${enc(version)}`,
    extract: body => {
      const pubspec = record(body.pubspec);
      return { authors: names([...list(pubspec.authors), pubspec.author].map(person)), publishedAt: date(body.published) };
    },
  },
  maven: {
    url: ({ name, version }) => {
      const [group, artifact, extra] = name.split(/[:/]/);
      if (!group || !artifact || extra !== undefined) return undefined;
      return `https://repo1.maven.org/maven2/${group.split('.').map(enc).join('/')}/${enc(artifact)}/${enc(version)}/${enc(artifact)}-${enc(version)}.pom`;
    },
    text: true,
    extract: body => {
      const { licenses, developers } = readPom(String(body.text));
      const known = licenses.map(({ name, url }) => spdxFromPomLicense(name, url));
      return { license: anyOf(known.every(id => id !== undefined) ? known : licenses.map(({ name }) => name)), authors: names(developers) };
    },
  },
  go: {
    url: ({ name, version }) => `https://proxy.golang.org/${goEscape(name).split('/').map(enc).join('/')}/@v/${enc(goEscape(version))}.info`,
    extract: body => ({ publishedAt: date(body.Time) }),
  },
  cran: {
    url: ({ name, version }) => `https://crandb.r-pkg.org/${enc(name)}/${enc(version)}`,
    extract: body => {
      const published = /^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d)(?: UTC)?$/.exec(String(body['Date/Publication'] ?? ''));
      return { license: declared([body.License])[0], publishedAt: published ? date(`${published[1]}T${published[2]}Z`) : undefined,
        // Author lists roles in brackets and ORCID links in parentheses: Jane Doe [aut, cre] (<https://orcid.org/…>).
        authors: names(split(String(body.Author ?? '').replace(/\[[^\]]*\]|\([^)]*\)|<[^>]*>/g, ''))) };
    },
  },
  cpan: {
    // A CPAN release is named by its uploading author, which the Carton snapshot records.
    url: ({ name, version, id }) => {
      const author = /[?&]author=([A-Z][A-Z0-9-]*)(?:&|$)/.exec(id)?.[1];
      return author && `https://fastapi.metacpan.org/v1/release/${author}/${enc(name)}-${enc(version)}`;
    },
    extract: body => {
      const release = record(body.release);
      const published = typeof release.date === 'string' && !/(Z|[+-]\d\d:\d\d)$/.test(release.date) ? release.date + 'Z' : release.date;
      return { license: allOf(declared(list(release.license), 'cpan')), authors: names(list(record(release.metadata).author).map(person)),
        publishedAt: date(published) };
    },
  },
};

/** Composer's minified format repeats a field only when it changes; `__unset` removes one. */
export function expandComposer(versions: readonly unknown[]): Json[] {
  let current: Record<string, unknown> = {};
  return versions.map(item => {
    const next = { ...current };
    for (const [key, value] of Object.entries(record(item))) {
      if (value === '__unset') delete next[key];
      else next[key] = value;
    }
    current = next;
    return next;
  });
}

/** The licenses and developer names of a POM, with no parent lookup. */
export function readPom(pom: string): { readonly licenses: { name: string; url: string }[]; readonly developers: string[] } {
  const licenses: { name: string; url: string }[] = [];
  const developers: string[] = [];
  const fields = new Map<string, string>();
  readXml(pom, 'project', (line, reason) => { throw new Error(`Malformed POM at line ${line}: ${reason}`); }, {
    open: () => {},
    close(name, parents) {
      const path = [...parents, name].join('/');
      if (path === 'project/licenses/license') licenses.push({ name: fields.get('license')?.trim() ?? '', url: fields.get('url')?.trim() ?? '' });
      if (path === 'project/developers/developer') developers.push(fields.get('developer')?.trim() ?? '');
      if (path === 'project/licenses/license' || path === 'project/developers/developer') fields.clear();
    },
    text(value, parents) {
      const path = parents.join('/');
      if (path === 'project/licenses/license/name') fields.set('license', (fields.get('license') ?? '') + value);
      if (path === 'project/licenses/license/url') fields.set('url', (fields.get('url') ?? '') + value);
      if (path === 'project/developers/developer/name') fields.set('developer', (fields.get('developer') ?? '') + value);
    },
  });
  return { licenses, developers };
}

/** Go module proxy paths write each uppercase letter as `!` and its lowercase. */
export function goEscape(path: string): string {
  return path.replace(/[A-Z]/g, letter => '!' + letter.toLowerCase());
}

function record(value: unknown): Json {
  return isRecord(value) ? value : {};
}

function list(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}

function text(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim().replace(/\s+/g, ' ');
  return trimmed && trimmed.length <= maxRegistryText ? trimmed : undefined;
}

/**
 * Declared licenses in SPDX when every one is an SPDX expression or a known name; otherwise as declared, so a list maps
 * whole or not at all.
 */
function declared(values: readonly unknown[], vocabulary?: LicenseVocabulary): string[] {
  const found = values.map(text).filter((value): value is string => value !== undefined);
  return spdxLicenses(found, vocabulary) ?? found;
}

/** Composer and Maven define a license list as a choice between its licenses. */
function anyOf(values: readonly unknown[]): string | undefined {
  return joined([...new Set(values.map(text).filter(value => value !== undefined))], 'OR');
}

/** Other lists name no choice, so every license must pass, as for licenses found in a local package store. */
function allOf(values: readonly unknown[]): string | undefined {
  return joined([...new Set(values.map(text).filter(value => value !== undefined))].sort(), 'AND');
}

function joined(licenses: readonly string[], operator: 'AND' | 'OR'): string | undefined {
  if (licenses.length < 2) return licenses[0];
  return text(licenses.map(license => /\s/.test(license) ? `(${license})` : license).join(` ${operator} `));
}

/** A name from `Name <email> (url)` or `{ name }`, never the email. */
function person(value: unknown): unknown {
  if (isRecord(value)) return value.name;
  return typeof value === 'string' ? value.replace(/<[^>]*>|\([^)]*\)/g, '') : value;
}

function split(value: unknown): string[] {
  return typeof value === 'string' ? value.split(/,|;|\n|\band\b/) : [];
}

function names(values: readonly unknown[]): string[] | undefined {
  const found = [...new Set(values.map(text).filter((value): value is string => value !== undefined && !value.includes('@')))];
  return found.length ? found.slice(0, maxRegistryAuthors) : undefined;
}

function date(value: unknown): string | undefined {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT/.test(value)) return undefined;
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toISOString() : undefined;
}
