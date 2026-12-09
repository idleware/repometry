import { posix } from 'node:path';
import { fileTypeId } from '@repometry/report/internal/json/projections/file-types.js';
import { vendorDirectory } from '@repometry/core/internal/model/foreign-code.js';
import type { ForeignCodeInventory } from '@repometry/core/internal/model/foreign-code.js';
import { isLicenseEvidenceDocument } from '@repometry/core/internal/model/project-license.js';
import { comparePaths } from '@repometry/core/internal/model/snapshot.js';

const artifactExtension = /\.(?:wasm|so|dll|dylib|a|lib|o|node|exe|jar|war|class|pyd)$/i;
const buildWrapper = /(?:^|\/)(?:gradle\/wrapper\/gradle-wrapper|\.mvn\/wrapper\/maven-wrapper)\.jar$/;
const testArtifactFolders = new Set(['test', 'tests', '__tests__', 'fixtures', '__fixtures__', 'testdata', 'spec', 'e2e', '__mocks__']);
const sourceKinds = new Set([
  'javascript', 'typescript', 'css', 'scss', 'less', 'html', 'shell', 'batch', 'dockerfile',
  'python', 'go', 'rust', 'java', 'kotlin', 'ruby', 'php', 'hcl', 'csharp', 'c', 'cpp',
  'dart', 'swift', 'scala', 'elixir', 'r', 'zig', 'ocaml', 'perl', 'vue', 'svelte',
]);
const otherSourceExtensions = /\.(?:lua|groovy|m|mm|fs|fsi|fsx|asm|s|clj|erl|hrl|hs|lhs)$/i;

export function foreignCodeInventory(paths: Iterable<string>, includes: (path: string) => boolean): ForeignCodeInventory | undefined {
  const tracked = new Set(paths);
  const managed = packageManagerDirectories(tracked);
  const binaries: string[] = [];
  const vendored: string[] = [];
  const licensePaths: string[] = [];
  for (const path of tracked) {
    if (!includes(path) || buildWrapper.test(path) || underManagedDirectory(path, managed)) continue;
    if (isLicenseEvidenceDocument(path)) {
      licensePaths.push(path);
      continue;
    }
    const binary = artifactExtension.test(path);
    if (binary && path.split('/').slice(0, -1).some(part => testArtifactFolders.has(part.toLowerCase()))) continue;
    if (vendorDirectory(path) !== undefined) {
      if (binary || sourceKinds.has(fileTypeId(path, 'other')) || otherSourceExtensions.test(path)) vendored.push(path);
    } else if (binary) binaries.push(path);
  }
  if (binaries.length === 0 && vendored.length === 0) return undefined;
  return { binaries: binaries.sort(comparePaths), vendored: vendored.sort(comparePaths), licensePaths: licensePaths.sort(comparePaths) };
}

function packageManagerDirectories(paths: ReadonlySet<string>): ReadonlySet<string> {
  const managed = new Set<string>();
  for (const path of paths) {
    if (/(?:^|\/)vendor\/modules\.txt$/.test(path)) managed.add(posix.dirname(path));
    if (/(?:^|\/)vendor\/composer\/installed\.(?:json|php)$/.test(path)) managed.add(posix.dirname(posix.dirname(path)));
    if (/(?:^|\/)Gemfile\.lock$/.test(path)) managed.add(posix.join(posix.dirname(path), 'vendor/bundle'));
    if (/(?:^|\/)mix\.lock$/.test(path) && paths.has(posix.join(posix.dirname(path), 'mix.exs'))) {
      managed.add(posix.join(posix.dirname(path), 'deps'));
    }
  }
  return managed;
}

function underManagedDirectory(path: string, managed: ReadonlySet<string>): boolean {
  if (managed.size === 0) return false;
  for (let index = path.lastIndexOf('/'); index >= 0; index = path.lastIndexOf('/', index - 1)) {
    if (managed.has(path.slice(0, index))) return true;
    if (index === 0) break;
  }
  return false;
}

export function vendorBannerCandidate(path: string): boolean {
  return /(?:[.-]min|[.-]minified)\.(?:[cm]?js|css)$/i.test(path);
}

export function hasVendorLicenseBanner(bytes: Uint8Array | undefined): boolean {
  if (!bytes?.length) return false;
  const head = new TextDecoder().decode(bytes.subarray(0, 8192));
  const leading = /^\s*((?:\/\*[\s\S]*?\*\/\s*|\/\/[^\n]*(?:\n|$)\s*)+)/.exec(head)?.[1];
  return leading !== undefined && /(?:\bSPDX-License-Identifier:\s*\S|\bjquery\.org\/license\b|@license\b[^\S\r\n]+[\w(]|\b(?:licensed under|released under)\s+(?:the\s+)?[\w(]|\b(?:MIT|ISC|Apache|BSD|MPL|LGPL|GPL)[-\w. ]{0,32}\blicen[cs]e\b)/i.test(leading);
}

export function withLicensedHeaders(notices: ForeignCodeInventory, licensedHeaders: readonly string[]): ForeignCodeInventory {
  return licensedHeaders.length ? { ...notices, licensedHeaders } : notices;
}
