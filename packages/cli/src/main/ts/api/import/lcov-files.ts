import { importString, readTextImport } from '../files/bounded.js';
import { comparePaths, digest, utf8 } from '@repometry/core/internal/model/snapshot.js';
import { coberturaToLcov } from './cobertura.js';
import { jacocoToLcov } from './jacoco.js';
import { goCoverSource, goCoverToLcov } from './go-cover.js';
import type { CoverageSource } from './go-cover.js';

type LcovFiles = string | readonly string[];

export interface CoverageInputs {
  readonly lcov?: LcovFiles;
  readonly goCover?: LcovFiles;
  readonly cobertura?: LcovFiles;
  readonly jacoco?: LcovFiles;
}

export function hasCoverageInputs({ lcov, goCover, cobertura, jacoco }: CoverageInputs): boolean {
  return lcov !== undefined || goCover !== undefined || cobertura !== undefined || jacoco !== undefined;
}

export async function readCoverageFiles({ lcov, goCover, cobertura, jacoco }: CoverageInputs, source: CoverageSource,
  readBytes: (path: string) => Promise<Buffer> = readTextImport) {
  const lcovPaths = paths(lcov);
  const goPaths = paths(goCover);
  const coberturaPaths = paths(cobertura);
  const jacocoPaths = paths(jacoco);
  if (lcov !== undefined && lcovPaths.length === 0) throw new Error('Provide at least one LCOV file');
  if (goCover !== undefined && goPaths.length === 0) throw new Error('Provide at least one Go coverprofile');
  if (cobertura !== undefined && coberturaPaths.length === 0) throw new Error('Provide at least one Cobertura file');
  if (jacoco !== undefined && jacocoPaths.length === 0) throw new Error('Provide at least one JaCoCo file');
  if (lcovPaths.length === 0 && goPaths.length === 0 && coberturaPaths.length === 0 && jacocoPaths.length === 0) throw new Error('Provide at least one coverage input');
  const [lcovSources, goSources, coberturaSources, jacocoSources] = await Promise.all([
    Promise.all(lcovPaths.map(path => readInput(path, readBytes))),
    readGoCoverFiles(goPaths, source, readBytes),
    Promise.all(coberturaPaths.map(file => readXmlCoverage(file, source, readBytes, 'Cobertura', coberturaToLcov))),
    Promise.all(jacocoPaths.map(file => readXmlCoverage(file, source, readBytes, 'JaCoCo', jacocoToLcov))),
  ]);
  const sources = [...lcovSources, ...goSources, ...coberturaSources, ...jacocoSources];
  sources.sort((a, b) => comparePaths(a.digest, b.digest));
  return { text: importString('Joined coverage inputs', () => sources.map(source => source.text).join('\n')),
    inputDigests: sources.map(source => source.digest) };
}

function paths(input: LcovFiles | undefined): readonly string[] {
  return typeof input === 'string' ? [input] : input ?? [];
}

async function readGoCoverFiles(files: readonly string[], source: CoverageSource, readBytes: (path: string) => Promise<Buffer>) {
  if (files.length === 0) return [];
  const [goSource, inputs] = await Promise.all([goCoverSource(source), Promise.all(files.map(path => readInput(path, readBytes)))]);
  return inputs.map((input, index) => ({ ...input, text: importString(files[index]!, () => goCoverToLcov(input.text, files[index]!, goSource)) }));
}

async function readXmlCoverage(path: string, source: CoverageSource, readBytes: (path: string) => Promise<Buffer>,
  format: string, convert: typeof coberturaToLcov) {
  const bytes = await readBytes(path);
  let text: string;
  try {
    text = importString(path, () => utf8(bytes));
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    throw new Error('Invalid ' + format + ' report ' + path + ' at line 1: invalid UTF-8', { cause: error });
  }
  return { text: importString(path, () => convert(text, path, source)), digest: digest(text) };
}

async function readInput(path: string, readBytes: (path: string) => Promise<Buffer>) {
  const bytes = await readBytes(path);
  const text = importString(path, () => utf8(bytes));
  return { text, digest: digest(text) };
}
