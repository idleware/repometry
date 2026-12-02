import { posix } from 'node:path';

export const defaultSourceExclusions = [
  '**/.yarn', '**/.pnp.{js,cjs,loader.mjs}', '**/vendor', '**/third_party', '**/testdata', '**/fixtures', '**/__fixtures__',
  '**/*.min.{js,cjs,mjs}', '**/*{.,-}bundle.{js,cjs,mjs}',
] as const;

export function sourceExclusionMatcher(patterns: readonly string[], generated: readonly string[] = []): (path: string) => boolean {
  const matches = exclusionMatcher([...defaultSourceExclusions, ...patterns]);
  const generatedPaths = new Set(generated);
  return path => generatedPaths.has(path) || matches(path);
}

export const generatedSourcePolicy = { version: 1, minBytes: 1024, minMeanLineLength: 300 } as const;

/** Detect generated text by its source-map trailer or the density of its nonblank lines. */
export function isGeneratedSource(bytes: Uint8Array): boolean {
  const source = new TextDecoder().decode(bytes);
  if (/(?:^|\n)[ \t]*(?:\/\/[#@][ \t]*sourceMappingURL=\S+|\/\*[#@][ \t]*sourceMappingURL=[^\r\n]+\*\/)[ \t\r\n]*$/.test(source)) return true;
  if (bytes.length < generatedSourcePolicy.minBytes) return false;
  const lines = source.split(/\r\n|[\n\r\u2028\u2029]/).map(line => line.trim()).filter(Boolean);
  return lines.reduce((sum, line) => sum + line.length, 0) > lines.length * generatedSourcePolicy.minMeanLineLength;
}

export function normalizeExclusions(value: unknown, field = 'Profile exclude'): readonly string[] {
  if (!Array.isArray(value)) throw new Error(`${field} must be an array of repository-relative paths or globs`);
  const patterns = new Set<string>();
  for (const [index, item] of (value as unknown[]).entries()) {
    if (typeof item !== 'string') throw new Error(`${field}/${index} must be a string`);
    const pattern = item.replace(/^(?:\.\/)+/, '').replace(/\/+$/, '');
    if (!isRelativePath(pattern) || /[\\\0]/.test(pattern) || /^[#!]/.test(pattern)) {
      throw new Error(`${field}/${index} must be a repository-relative path or glob. Received ${JSON.stringify(item)}.`);
    }
    patterns.add(pattern);
  }
  return [...patterns];
}

/** How many answers one set of patterns remembers, and how many sets are remembered, before they start over. */
const exclusionMemoLimits = { answers: 1 << 18, patternSets: 256 } as const;

/** Answers for one set of patterns: whether a path itself matches a pattern, and whether a path or a folder above it does. */
interface Answers {
  readonly own: Map<string, boolean>;
  readonly path: Map<string, boolean>;
}

const answersByPatterns = new Map<string, Answers>();

/**
 * The answers remembered for a set of patterns. Matchers for equal patterns share them, so the commits of a range, which
 * ask about the same paths, compile each glob once per path rather than once per path and commit.
 */
function rememberedAnswers(patterns: readonly string[]): Answers {
  const key = JSON.stringify(patterns);
  let known = answersByPatterns.get(key);
  if (known === undefined) {
    if (answersByPatterns.size >= exclusionMemoLimits.patternSets) answersByPatterns.clear();
    known = { own: new Map(), path: new Map() };
    answersByPatterns.set(key, known);
  }
  return known;
}

function remember(answers: Map<string, boolean>, key: string, value: boolean): boolean {
  // A bound on memory: answers are recomputed after a clear, never changed.
  if (answers.size >= exclusionMemoLimits.answers) answers.clear();
  answers.set(key, value);
  return value;
}

export function exclusionMatcher(patterns: readonly string[]): (path: string) => boolean {
  if (patterns.length === 0) return () => false;
  // Folders repeat across thousands of paths and matchesGlob compiles its pattern on every call, so remember each answer.
  const known = rememberedAnswers(patterns);
  const matches = (candidate: string): boolean => known.own.get(candidate)
    ?? remember(known.own, candidate, patterns.some(pattern => candidate === pattern || posix.matchesGlob(candidate, pattern)));
  const decide = (path: string): boolean => {
    if (!isRelativePath(path)) return false;
    // A rule that matches a directory excludes its entire subtree; the outermost folders are checked first.
    for (let slash = path.indexOf('/'); slash !== -1; slash = path.indexOf('/', slash + 1)) {
      if (matches(path.slice(0, slash))) return true;
    }
    return matches(path);
  };
  return path => known.path.get(path) ?? remember(known.path, path, decide(path));
}

function isRelativePath(path: string): boolean {
  return !/^[A-Za-z]:/.test(path) && path.split('/').every(part => part !== '' && part !== '.' && part !== '..');
}
