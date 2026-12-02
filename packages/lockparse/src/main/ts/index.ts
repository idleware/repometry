import { npm, readNpm } from './formats/npm.js';
import { bundler, readBundler } from './formats/bundler.js';
import { bun, readBun } from './formats/bun.js';
import { deno, readDeno } from './formats/deno.js';
import { yarn, readYarn } from './formats/yarn.js';
import { carton, readCarton } from './formats/carton.js';
import { cargo, readCargo } from './formats/cargo.js';
import { conan, readConan } from './formats/conan.js';
import { composer, readComposer } from './formats/composer.js';
import { go, readGo } from './formats/go.js';
import { dart, readDart } from './formats/dart.js';
import { gradle, readGradle } from './formats/gradle.js';
import { nuget, readNuget } from './formats/nuget.js';
import { mix, readMix } from './formats/mix.js';
import { swift, readSwift } from './formats/swift.js';
import { terraform, readTerraform } from './formats/terraform.js';
import { renv, readRenv } from './formats/renv.js';
import { pdm, readPdm } from './formats/pdm.js';
import { pipenv, readPipenv } from './formats/pipenv.js';
import { poetry, readPoetry } from './formats/poetry.js';
import { pnpm, readPnpm } from './formats/pnpm.js';
import { uv, readUv } from './formats/uv.js';
import type { FormatId, LockError, LockFormat, LockGraph, LockInput } from './model.js';

export { composerEvidence } from './formats/composer.js';
export { readTomlTable } from './formats/toml-document.js';
export type { FormatId, LockError, LockFormat, LockGraph, LockInput, LockPackage, LockEdge } from './model.js';

type Reader = (input: LockInput) => LockGraph | LockError;

const registry: readonly (readonly [LockFormat, Reader])[] = [
  [composer, readComposer],
  [cargo, readCargo],
  [go, readGo],
  [bundler, readBundler],
  [poetry, readPoetry],
  [uv, readUv],
  [pipenv, readPipenv],
  [gradle, readGradle],
  [nuget, readNuget],
  [swift, readSwift],
  [dart, readDart],
  [mix, readMix],
  [terraform, readTerraform],
  [renv, readRenv],
  [carton, readCarton],
  [pdm, readPdm],
  [conan, readConan],
  [pnpm, readPnpm],
  [bun, readBun],
  [deno, readDeno],
  [yarn, readYarn],
  [npm, readNpm],
];
const readers = new Map(registry.map(([format, reader]) => [format.id, reader]));
export const formats = Object.freeze(registry.map(([format]) => Object.freeze({
  ...format, files: Object.freeze([...format.files]),
})));
const inputLimit = 64 * 1024 * 1024;

export function detect(path: string, _text: string): FormatId | undefined {
  const name = path.slice(path.lastIndexOf('/') + 1);
  return formats.find(({ files }) => files.includes(name))?.id;
}

export function parse(input: LockInput): LockGraph | LockError {
  try {
    const { path, text, manifests } = input;
    const format = detect(path, text);
    if (format === undefined) return error('unsupported-format', 'Unsupported lockfile format');
    if (text.length > inputLimit || Buffer.byteLength(text, 'utf8') > inputLimit
      || Object.values(manifests ?? {}).some(value => value.length > inputLimit || Buffer.byteLength(value, 'utf8') > inputLimit)) {
      return error('input-limit', 'A lockfile or companion manifest exceeds 64 MiB');
    }
    return readers.get(format)!(input);
  } catch (cause) {
    return error('invalid-input', cause instanceof Error && !(cause instanceof SyntaxError) ? cause.message : 'Malformed lockfile');
  }
}

function error(code: LockError['error']['code'], message: string): LockError {
  return { error: { code, message } };
}
