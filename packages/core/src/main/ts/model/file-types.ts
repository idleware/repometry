import { posix } from 'node:path';
import type { ProvidedLanguage } from './language.js';
import {
  batchSyntax, cppSyntax, csharpSyntax, cssSyntax, cSyntax, dartSyntax, dockerfileSyntax, elixirSyntax, goModuleSyntax, goSyntax,
  hclSyntax, javaSyntax, jsSyntax, kotlinSyntax, lessSyntax, luaSyntax, ocamlSyntax, perlSyntax, phpSyntax, pythonSyntax,
  clojureSyntax, fsharpSyntax, groovySyntax, juliaSyntax, fortranSyntax, pascalSyntax, matlabSyntax, soliditySyntax, erlangSyntax, haskellSyntax, objcSyntax, powershellSyntax, rSyntax, rubySyntax, rustSyntax, scalaSyntax, scssSyntax, swiftSyntax, zigSyntax,
} from './file-type-syntax.js';

interface FileType extends ProvidedLanguage {
  readonly names?: readonly string[];
  readonly exactNames?: readonly string[];
}

export const javascriptType = { id: 'javascript', label: 'JavaScript', color: '#f1e05a', extensions: ['.js', '.mjs', '.cjs', '.jsx'] } as const;
export const typescriptType = { id: 'typescript', label: 'TypeScript', color: '#3178c6', extensions: ['.ts', '.mts', '.cts', '.tsx'] } as const;
export const vueType = { id: 'vue', label: 'Vue', color: '#41b883', extensions: ['.vue'] } as const;
export const svelteType = { id: 'svelte', label: 'Svelte', color: '#ff3e00', extensions: ['.svelte'] } as const;

export const objcType = { id: 'objc', label: 'Objective-C', color: '#438eff', extensions: ['.m'], syntax: objcSyntax } as const;
export const powershellType = { id: 'powershell', label: 'PowerShell', color: '#012456', extensions: ['.ps1', '.psm1', '.psd1'], syntax: powershellSyntax } as const;
export const haskellType = { id: 'haskell', label: 'Haskell', color: '#5e5086', extensions: ['.hs'], syntax: haskellSyntax } as const;
export const erlangType = { id: 'erlang', label: 'Erlang', color: '#b83998', extensions: ['.erl', '.hrl'], syntax: erlangSyntax } as const;

export const groovyType = { id: 'groovy', label: 'Groovy', color: '#4298b8', extensions: ['.groovy', '.gradle', '.gvy'], syntax: groovySyntax } as const;
export const fsharpType = { id: 'fsharp', label: 'F#', color: '#b845fc', extensions: ['.fs', '.fsi', '.fsx'], syntax: fsharpSyntax } as const;
export const juliaType = { id: 'julia', label: 'Julia', color: '#a270ba', extensions: ['.jl'], syntax: juliaSyntax } as const;
export const clojureType = { id: 'clojure', label: 'Clojure', color: '#db5855', extensions: ['.clj', '.cljs', '.cljc'], syntax: clojureSyntax } as const;
export const fortranType = { id: 'fortran', label: 'Fortran', color: '#4d41b1', extensions: ['.f90', '.F90', '.f95', '.F95', '.f03', '.F03', '.f08', '.F08'], syntax: fortranSyntax } as const;
export const pascalType = { id: 'pascal', label: 'Delphi/Pascal', color: '#e3f171', extensions: ['.pas', '.dpr', '.lpr'], syntax: pascalSyntax } as const;
export const matlabType = { id: 'matlab', label: 'MATLAB', color: '#e16737', syntax: matlabSyntax } as const;
export const solidityType = { id: 'solidity', label: 'Solidity', color: '#aa6746', extensions: ['.sol'], syntax: soliditySyntax } as const;

export const fileTypes: readonly FileType[] = [
  { ...javascriptType, syntax: jsSyntax }, { ...typescriptType, syntax: jsSyntax },
  { id: 'markdown', label: 'Markdown', color: '#768390', extensions: ['.md', '.mdx', '.markdown'] },
  { id: 'yaml', label: 'YAML', color: '#c47d84', extensions: ['.yaml', '.yml'] },
  { id: 'toml', label: 'TOML', extensions: ['.toml'] },
  { id: 'json', label: 'JSON', color: '#9b86b5', extensions: ['.json'] },
  { id: 'css', label: 'CSS', color: '#663399', extensions: ['.css'], syntax: cssSyntax },
  { id: 'scss', label: 'SCSS', color: '#c6538c', extensions: ['.scss'], syntax: scssSyntax },
  { id: 'less', label: 'Less', color: '#1d365d', extensions: ['.less'], syntax: lessSyntax },
  { id: 'html', label: 'HTML', color: '#e34c26', extensions: ['.html', '.htm'] },
  { id: 'shell', label: 'Shell', color: '#89e051', extensions: ['.sh', '.bash', '.zsh', '.fish'], names: ['.bashrc', '.bash_profile'] },
  { id: 'batch', label: 'Batch', color: '#788f32', extensions: ['.bat'], syntax: batchSyntax },
  { id: 'dockerfile', label: 'Dockerfile', color: '#4f9a94', names: ['dockerfile', 'containerfile'],
    extensions: ['.dockerfile'], syntax: dockerfileSyntax },
  { id: 'python', label: 'Python', color: '#3572a5', extensions: ['.py'], syntax: pythonSyntax },
  { id: 'go', label: 'Go', color: '#00add8', extensions: ['.go'], syntax: goSyntax },
  { id: 'go-module', label: 'Go module', color: '#008ba8', exactNames: ['go.mod'], syntax: goModuleSyntax },
  { id: 'go-checksums', label: 'Go checksums', color: '#487b91', exactNames: ['go.sum'] },
  { id: 'rust', label: 'Rust', color: '#dea584', extensions: ['.rs'], syntax: rustSyntax },
  { id: 'java', label: 'Java', color: '#b07219', extensions: ['.java'], syntax: javaSyntax },
  { id: 'kotlin', label: 'Kotlin', color: '#a97bff', extensions: ['.kt', '.kts'], syntax: kotlinSyntax },
  { id: 'ruby', label: 'Ruby', color: '#701516', extensions: ['.rb'], syntax: rubySyntax },
  { id: 'php', label: 'PHP', color: '#4f5d95', extensions: ['.php'], syntax: phpSyntax },
  { id: 'hcl', label: 'HCL', color: '#844fba', extensions: ['.hcl', '.tf', '.tfvars'], syntax: hclSyntax },
  { id: 'csharp', label: 'C#', color: '#178600', extensions: ['.cs'], syntax: csharpSyntax },
  { id: 'c', label: 'C', color: '#555555', extensions: ['.c', '.h'], syntax: cSyntax },
  { id: 'cpp', label: 'C++', color: '#f34b7d', extensions: ['.cc', '.cpp', '.cxx', '.hpp', '.hh'], syntax: cppSyntax },
  { id: 'dart', label: 'Dart', color: '#00b4ab', extensions: ['.dart'], syntax: dartSyntax },
  { id: 'swift', label: 'Swift', color: '#f05138', extensions: ['.swift'], syntax: swiftSyntax },
  { id: 'scala', label: 'Scala', color: '#c22d40', extensions: ['.scala'], syntax: scalaSyntax },
  { id: 'elixir', label: 'Elixir', color: '#6e4a7e', extensions: ['.ex', '.exs'], syntax: elixirSyntax },
  { id: 'r', label: 'R', color: '#198ce7', extensions: ['.r', '.R'], syntax: rSyntax },
  { id: 'zig', label: 'Zig', color: '#ec915c', extensions: ['.zig'], syntax: zigSyntax },
  { id: 'ocaml', label: 'OCaml', color: '#ef7a08', extensions: ['.ml', '.mli'], syntax: ocamlSyntax },
  { id: 'perl', label: 'Perl', color: '#0298c3', extensions: ['.pl', '.pm'], syntax: perlSyntax },
  { id: 'lua', label: 'Lua', color: '#000080', extensions: ['.lua'], syntax: luaSyntax },
  objcType, powershellType, haskellType, erlangType,
  { ...groovyType, exactNames: ['Jenkinsfile'] }, fsharpType, juliaType, clojureType,
  fortranType, pascalType, matlabType, solidityType,
  vueType, svelteType,
  { id: 'text', label: 'Plain text', color: '#7b8794', extensions: ['.txt'] },
  { id: 'lockfile', label: 'Lockfile', color: '#d2c3a3', exactNames: [
    'package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lock', 'bun.lockb', 'deno.lock',
    'Cargo.lock', 'Gemfile.lock', 'composer.lock', 'poetry.lock', 'Pipfile.lock', 'uv.lock', 'flake.lock',
    'mix.lock', 'pubspec.lock', 'packages.lock.json', 'gradle.lockfile',
  ] },
  { id: 'other', label: 'Other', exactNames: ['py.typed'] },
];

const extensions = new Map(fileTypes.flatMap(({ id, extensions }) => extensions?.map(ext => [ext, id] as const) ?? []));
const names = new Map(fileTypes.flatMap(({ id, names }) => names?.map(name => [name, id] as const) ?? []));

const exactNames = new Map(fileTypes.flatMap(({ id, exactNames }) => exactNames?.map(name => [name, id] as const) ?? []));

export function fileTypeId(path: string, fallback?: string): string {
  const basename = posix.basename(path);
  const name = basename.toLowerCase();
  const extension = posix.extname(name);
  return exactNames.get(basename) ?? names.get(name) ?? names.get(name.split('.', 1)[0]!) ?? extensions.get(extension)
    ?? fallback ?? (extension.slice(1) || 'other');
}

export function canonicalFileTypeId(id: string): string {
  return id === 'c-sharp' ? 'csharp' : id;
}
