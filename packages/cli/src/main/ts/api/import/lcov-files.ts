import { importString, readTextImport } from '../files/bounded.js';
import { comparePaths, digest, utf8 } from '@repometry/core/internal/model/snapshot.js';
import { coberturaToLcov } from './cobertura.js';
import { jacocoToLcov } from './jacoco.js';
import { simpleCovToLcov } from './simplecov.js';
import { goCoverSource, goCoverToLcov } from './go-cover.js';
import type { CoverageSource } from './go-cover.js';

type LcovFiles = string | readonly string[];

export interface CoverageInputs {
  readonly lcov?: LcovFiles;
  readonly goCover?: LcovFiles;
  readonly cobertura?: LcovFiles;
  readonly jacoco?: LcovFiles;
  readonly simplecov?: LcovFiles;
}

type ConvertCoverage = (text: string, file: string, source: CoverageSource) => string;
type ReadBytes = (path: string) => Promise<Buffer>;
type ReadCoverage = (files: readonly string[], source: CoverageSource, readBytes: ReadBytes) =>
  Promise<readonly { text: string; digest: string }[]>;

const coverageFormats = {
  lcov: { id: 'lcov', label: 'LCOV file', read: (files, _source, readBytes) =>
    Promise.all(files.map(file => readInput(file, readBytes))) },
  goCover: { id: 'go-cover', label: 'Go coverprofile', read: readGoCoverFiles },
  cobertura: { id: 'cobertura', label: 'Cobertura file', read: readConvertedFiles('Cobertura', coberturaToLcov) },
  jacoco: { id: 'jacoco', label: 'JaCoCo file', read: readConvertedFiles('JaCoCo', jacocoToLcov) },
  simplecov: { id: 'simplecov', label: 'SimpleCov file', read: readConvertedFiles('SimpleCov', simpleCovToLcov) },
} satisfies Record<keyof CoverageInputs, { id: string; label: string; read: ReadCoverage }>;

const coverageFields = Object.keys(coverageFormats) as (keyof CoverageInputs)[];
export const coverageImportFormats: ReadonlyMap<string, keyof CoverageInputs> =
  new Map(coverageFields.map(field => [coverageFormats[field].id, field]));

export function coverageEntries(inputs: CoverageInputs) {
  return coverageFields.map(field => [field, inputs[field]] as const);
}

export function hasCoverageInputs(inputs: CoverageInputs): boolean {
  return coverageFields.some(field => inputs[field] !== undefined);
}

export async function readCoverageFiles(inputs: CoverageInputs, source: CoverageSource, readBytes: ReadBytes = readTextImport) {
  const entries = coverageEntries(inputs).map(([field, input]) => {
    const format = coverageFormats[field];
    const files = coveragePaths(input);
    if (input !== undefined && !files.length) throw new Error('Provide at least one ' + format.label);
    return { format, files };
  });
  if (!entries.some(({ files }) => files.length)) throw new Error('Provide at least one coverage input');
  const sources = (await Promise.all(entries.map(({ format, files }) => format.read(files, source, readBytes)))).flat();
  sources.sort((a, b) => comparePaths(a.digest, b.digest));
  return { text: importString('Joined coverage inputs', () => sources.map(source => source.text).join('\n')),
    inputDigests: sources.map(source => source.digest) };
}

export function coveragePaths(input: LcovFiles | undefined): readonly string[] {
  return typeof input === 'string' ? [input] : input ?? [];
}

function readConvertedFiles(format: string, convert: ConvertCoverage): ReadCoverage {
  return (files, source, readBytes) => Promise.all(files.map(file => readInput(file, readBytes, { source, format, convert })));
}

async function readGoCoverFiles(files: readonly string[], source: CoverageSource, readBytes: ReadBytes) {
  if (files.length === 0) return [];
  const [goSource, inputs] = await Promise.all([goCoverSource(source), Promise.all(files.map(path => readInput(path, readBytes)))]);
  return inputs.map((input, index) => ({ ...input, text: importString(files[index]!, () => goCoverToLcov(input.text, files[index]!, goSource)) }));
}

async function readInput(path: string, readBytes: ReadBytes,
  conversion?: { source: CoverageSource; format: string; convert: ConvertCoverage }) {
  const bytes = await readBytes(path);
  let text: string;
  try {
    text = importString(path, () => utf8(bytes));
  } catch (error) {
    if (conversion === undefined || !(error instanceof TypeError)) throw error;
    throw new Error('Invalid ' + conversion.format + ' report ' + path + ' at line 1: invalid UTF-8', { cause: error });
  }
  return { text: conversion === undefined ? text : importString(path, () => conversion.convert(text, path, conversion.source)), digest: digest(text) };
}
