import { createRequire } from 'node:module';
import { extname } from 'node:path';
import { parse } from '@babel/parser';
import type { ParserOptions } from '@babel/parser';
import { typescriptType } from '@repometry/core/internal/model/file-types.js';
import type { SourceLines } from '@repometry/core/internal/model/source-lines.js';

const require = createRequire(import.meta.url);
export const parserDefaults = { sourceType: 'unambiguous', errorRecovery: false, attachComment: false } as const;
export const babelTools = {
  '@babel/parser': require('@babel/parser/package.json').version as string,
  '@babel/types': require('@babel/types/package.json').version as string,
};

export function parseBabel(path: string, source: SourceLines) {
  const ext = extname(path);
  const plugins: NonNullable<ParserOptions['plugins']> = [];
  if ((typescriptType.extensions as readonly string[]).includes(ext)) {
    plugins.push(['typescript', { dts: /\.d\.[cm]?ts$/.test(path), disallowAmbiguousJSXLike: ext === '.mts' || ext === '.cts' }]);
  }
  if (ext === '.jsx' || ext === '.tsx') plugins.push('jsx');
  // TypeScript compiles import and export in .cts files to CommonJS, so only plain .cjs parses as CommonJS.
  const sourceType = ext === '.mjs' || ext === '.mts' || ext === '.cts' ? 'module'
    : ext === '.cjs' ? 'commonjs' : parserDefaults.sourceType;
  try {
    return parse(source.text, { ...parserDefaults, sourceType, plugins });
  } catch (error) {
    // Babel's message reports a one-based line and zero-based UTF-16 column.
    if (error instanceof SyntaxError && 'pos' in error && typeof error.pos === 'number') {
      const line = source.line(error.pos);
      const column = source.column(error.pos, 'utf16') - 1;
      error.message = error.message.replace(/\(\d+:\d+\)$/, `(${line}:${column})`);
    }
    throw error;
  }
}
