import { createRequire } from 'node:module';
import { extname } from 'node:path';
import { parse } from '@babel/parser';
import type { ParseResult, ParserOptions } from '@babel/parser';
import type { File } from '@babel/types';
import { svelteType, typescriptType, vueType } from './extensions.js';
import { SourceLines } from '@repometry/core/internal/model/source-lines.js';
import { componentScripts, maskOutside } from './component-scripts.js';
import type { ComponentKind } from './component-scripts.js';

const require = createRequire(import.meta.url);
export const parserDefaults = { sourceType: 'unambiguous', errorRecovery: false, attachComment: false } as const;
export const babelTools = {
  '@babel/parser': require('@babel/parser/package.json').version as string,
  '@babel/types': require('@babel/types/package.json').version as string,
};

function parseScript(text: string, options: ParserOptions, typescript: boolean): ParseResult<File> {
  if (!typescript) return parse(text, options);

  const plugins: NonNullable<ParserOptions['plugins']> = [...options.plugins ?? [], 'decoratorAutoAccessors'];
  try {
    return parse(text, { ...options, plugins: [...plugins, 'decorators-legacy'] });
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    try {
      return parse(text, { ...options, plugins: [...plugins, 'decorators'] });
    } catch {
      throw error;
    }
  }
}

export function parseBabel(path: string, source: SourceLines) {
  const ext = extname(path);
  const plugins: NonNullable<ParserOptions['plugins']> = [];
  const typescript = (typescriptType.extensions as readonly string[]).includes(ext);
  if (typescript) {
    plugins.push(['typescript', { dts: /\.d\.[cm]?ts$/.test(path), disallowAmbiguousJSXLike: ext === '.mts' || ext === '.cts' }]);
  }
  if (ext === '.jsx' || ext === '.tsx') plugins.push('jsx');
  // TypeScript compiles import and export in .cts files to CommonJS, so only plain .cjs parses as CommonJS.
  const sourceType = ext === '.mjs' || ext === '.mts' || ext === '.cts' ? 'module'
    : ext === '.cjs' ? 'commonjs' : parserDefaults.sourceType;
  return located(source, () => parseScript(source.text, { ...parserDefaults, sourceType, plugins }, typescript));
}

type BabelConsumer = 'metrics' | 'security';
type ParsedBabel = { ast: ParseResult<File>; source: SourceLines };

const sharedSourceLimit = 128 * 1024;
let last: { path: string; consumer: BabelConsumer; parsed: ParsedBabel } | undefined;

/** The two built-in consumers read the same AST for a file. The next request clears this single entry. */
export function readSharedBabel(path: string, text: string, consumer: BabelConsumer): ParsedBabel {
  const prior = last?.path === path && last.consumer !== consumer ? last.parsed : undefined;
  last = undefined;
  if (prior?.source.text === text) return prior;
  const source = new SourceLines(text);
  const parsed = { ast: parseBabel(path, source), source };
  if (text.length <= sharedSourceLimit) last = { path, consumer, parsed };
  return parsed;
}

const components: ReadonlyMap<string, ComponentKind> = new Map([
  ...vueType.extensions.map(extension => [extension, 'vue'] as const),
  ...svelteType.extensions.map(extension => [extension, 'svelte'] as const),
]);

/**
 * Parses a JavaScript or TypeScript file, or the top-level scripts of a Vue or Svelte component. A component's text keeps
 * only its script bodies, every other character a space, so offsets and lines are those of the file. Each script parses
 * on its own, since Vue's `<script>` and `<script setup>` may import the same name and Svelte's module script has its own
 * scope, and the programs join into one tree.
 */
export function parseSource(path: string, text: string): { ast: ParseResult<File>; source: SourceLines } {
  const kind = components.get(extname(path));
  if (kind === undefined) return readSharedBabel(path, text, 'metrics');
  const original = new SourceLines(text);
  const blocks = located(original, () => componentScripts(text, kind));
  const source = new SourceLines(maskOutside(text, blocks));
  const programs = (blocks.length ? blocks : [{ start: 0, end: 0, attributes: new Map<string, string>() }]).map(block => {
    const lang = block.attributes.get('lang');
    const plugins: NonNullable<ParserOptions['plugins']> = [];
    const typescript = lang === 'ts' || lang === 'tsx';
    if (typescript) plugins.push(['typescript', { dts: false, disallowAmbiguousJSXLike: false }]);
    if (lang === 'jsx' || lang === 'tsx') plugins.push('jsx');
    return located(source, () => parseScript(maskOutside(text, [block]), { ...parserDefaults, sourceType: 'module', plugins }, typescript));
  });
  const [first] = programs as [ParseResult<File>, ...ParseResult<File>[]];
  const ast: ParseResult<File> = { ...first, comments: programs.flatMap(({ comments }) => comments ?? []),
    program: { ...first.program, body: programs.flatMap(({ program }) => program.body),
      directives: programs.flatMap(({ program }) => program.directives) } };
  return { ast, source };
}

function located<T>(source: SourceLines, run: () => T): T {
  try {
    return run();
  } catch (error) {
    // Babel's message reports a one-based line and zero-based UTF-16 column.
    if (error instanceof SyntaxError && 'pos' in error && typeof error.pos === 'number') {
      const position = `(${source.line(error.pos)}:${source.column(error.pos, 'utf16') - 1})`;
      error.message = /\(\d+:\d+\)$/.test(error.message) ? error.message.replace(/\(\d+:\d+\)$/, position)
        : error.message + ' ' + position;
    }
    throw error;
  }
}
