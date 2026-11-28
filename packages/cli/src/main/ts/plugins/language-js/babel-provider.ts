import { createRequire } from 'node:module';
import { extname } from 'node:path';
import { parse } from '@babel/parser';
import type { ParserOptions } from '@babel/parser';
import { codeStructure } from '@repometry/core/internal/engine/author-contracts.js';
import type { CodeStructure } from '@repometry/core/internal/engine/author-contracts.js';
import { bundledPlugin, pluginManifestSchema } from '@repometry/core/internal/engine/plugin-manifest.js';
import { javascriptType, typescriptType } from '@repometry/core/internal/model/file-types.js';
import { physicalLines, sourceFile, utf8 } from '@repometry/core/internal/model/snapshot.js';
import { cloneCandidates } from './clone-candidates.js';
import { classifyLines } from './code-lines.js';
import { functionFacts } from './function-facts.js';
import { qualifiedNames } from './qualified-names.js';
import { structuralObservations } from './structural-observations.js';
import { jsTsExtensions } from './extensions.js';
import { jsSyntax } from './syntax.js';

const require = createRequire(import.meta.url);
export const parserDefaults = { sourceType: 'unambiguous', errorRecovery: false, attachComment: false } as const;

export const babelTypes = { '@babel/types': require('@babel/types/package.json').version as string };

const languages = [{ ...javascriptType, syntax: jsSyntax }, { ...typescriptType, syntax: jsSyntax }];

export const babelProvider = {
  ...bundledPlugin({
    schema: pluginManifestSchema, id: 'babel-syntax', version: '1.1.0', category: 'language',
    languages: languages.map(({ extensions, ...language }) =>
      ({ ...language, include: extensions.map(extension => '**/*' + extension) })),
    tools: { '@babel/parser': require('@babel/parser/package.json').version as string, ...babelTypes },
    create: () => ({
      produces: [{ contract: codeStructure.id, persistence: 'transient' }],
      operations: [{
        id: 'parse',
        role: 'provider',
        inputs: { source: sourceFile },
        output: codeStructure,
        execute(inputs): CodeStructure {
          const file = inputs.read('source', sourceFile);
          const source = utf8(file.bytes);
          const ext = extname(file.path);
          const plugins: NonNullable<ParserOptions['plugins']> = [];
          if ((typescriptType.extensions as readonly string[]).includes(ext)) {
            plugins.push(['typescript', { dts: /\.d\.[cm]?ts$/.test(file.path), disallowAmbiguousJSXLike: ext === '.mts' || ext === '.cts' }]);
          }
          if (ext === '.jsx' || ext === '.tsx') plugins.push('jsx');
          const sourceType = ext === '.mjs' || ext === '.mts' ? 'module'
            : ext === '.cjs' || ext === '.cts' ? 'commonjs' : parserDefaults.sourceType;
          const ast = parse(source, { ...parserDefaults, sourceType, plugins });
          const lines = physicalLines(source);
          const { code, comments } = classifyLines(source, ast, lines);
          const names = qualifiedNames(ast);
          return { path: file.path, lines, commentLines: comments, ...functionFacts(ast, names),
            ...structuralObservations(ast, names), clones: cloneCandidates(file.path, ast, code) };
        },
      }],
    }),
  }),
  claims: { extensions: jsTsExtensions, languages: languages.map(({ id }) => id) },
  // Existing reports record suffix selectors and the effective Babel settings.
  providesLanguages: languages,
  settings: parserDefaults,
};
