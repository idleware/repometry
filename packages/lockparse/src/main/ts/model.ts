export type FormatId = 'composer' | 'cargo' | 'go' | 'bundler' | 'poetry' | 'uv' | 'pipenv' | 'gradle' | 'nuget' | 'swift' | 'dart' | 'mix' | 'terraform' | 'renv' | 'carton' | 'pdm' | 'conan'
  | 'pnpm' | 'bun' | 'deno' | 'yarn' | 'npm';
export type Ecosystem = 'composer' | 'cargo' | 'go' | 'rubygems' | 'pypi' | 'maven' | 'nuget' | 'swift' | 'pub' | 'hex' | 'terraform' | 'cran' | 'cpan' | 'conan'
  | 'npm' | 'deno';
export type Loss = 'edges' | 'roots' | 'direct' | 'groups' | 'licenses' | 'resolution' | 'integrity';
export type PackageSource = 'registry' | 'git' | 'path' | 'url' | 'workspace' | 'unknown';

export interface LockPackage {
  readonly id: string;
  readonly name: string;
  readonly version?: string;
  readonly source: PackageSource;
  readonly publicRegistry?: true;
  /** Exact checkout revision, when requested for local package evidence. */
  readonly sourceRevision?: string;
  /** Install directory alias from a native lockfile, when requested for local package evidence. */
  readonly installName?: string;
  readonly integrity?: string;
  readonly hasIntegrity?: boolean;
  readonly installScripts?: boolean;
  readonly deprecated?: string;
  readonly license?: string;
  readonly groups: readonly string[];
  readonly direct: boolean | 'unknown';
  readonly line: number;
  readonly endLine: number;
}

export interface LockEdge {
  readonly from: string;
  readonly to: string;
}

export interface LockGraph {
  readonly format: FormatId;
  readonly formatVersion?: number;
  readonly ecosystem: Ecosystem;
  readonly packages: readonly LockPackage[];
  readonly edges: readonly LockEdge[];
  readonly roots: readonly string[];
  readonly losses: readonly Loss[];
}

export interface LockInput {
  readonly path: string;
  readonly text: string;
  readonly manifests?: Readonly<Record<string, string>>;
  /** Record cases where the lockfile proves a package uses the ecosystem's public registry. */
  readonly detectPublicRegistry?: boolean;
  /** Retain lockfile fields that identify the package in a local store. */
  readonly recordLocalPackageEvidence?: boolean;
}

export interface LockError {
  readonly error: { readonly code: 'unsupported-format' | 'unsupported-version' | 'invalid-input' | 'input-limit'; readonly message: string };
}

export interface LockFormat {
  readonly id: FormatId;
  readonly ecosystem: Ecosystem;
  readonly files: readonly string[];
  readonly edges: boolean;
  readonly direct: boolean;
  readonly licenses: boolean;
  readonly integrity?: true;
}
