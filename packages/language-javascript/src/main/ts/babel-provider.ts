import { codeStructure } from '@repometry/core/internal/engine/author-contracts.js';
import type { CodeStructure } from '@repometry/core/internal/engine/author-contracts.js';
import { bundledPlugin, pluginManifestSchema } from '@repometry/core/internal/engine/plugin-manifest.js';
import type { BundledManifest } from '@repometry/core/internal/engine/plugin-manifest.js';
import { javascriptType, typescriptType } from '@repometry/core/internal/model/file-types.js';
import { sourceFile, utf8 } from '@repometry/core/internal/model/snapshot.js';
import { SourceLines } from '@repometry/core/internal/model/source-lines.js';
import { babelTools, parseBabel, parserDefaults } from './babel-parse.js';
import { cloneCandidates } from './clone-candidates.js';
import { functionFacts } from './function-facts.js';
import { qualifiedNames } from './qualified-names.js';
import { structuralObservations } from './structural-observations.js';
import { jsTsExtensions } from './extensions.js';
import { jsSyntax } from '@repometry/core/internal/model/file-type-syntax.js';

const languages = [{ ...javascriptType, syntax: jsSyntax }, { ...typescriptType, syntax: jsSyntax }];

/** The manifest Repometry loads when the package is referenced from a config. */
export const babelManifest: BundledManifest = {
  schema: pluginManifestSchema, id: 'babel-syntax', version: '1.2.0', category: 'language',
  languages: languages.map(({ extensions, ...language }) =>
    ({ ...language, include: extensions.map(extension => '**/*' + extension) })),
  tools: babelTools,
  create: () => ({
    produces: [{ contract: codeStructure.id, persistence: 'transient' }],
    operations: [{
      id: 'parse',
      role: 'provider',
      inputs: { source: sourceFile },
      output: codeStructure,
      execute(inputs): CodeStructure {
        const file = inputs.read('source', sourceFile);
        const source = new SourceLines(utf8(file.bytes), /\n/g);
        const ast = parseBabel(file.path, source);
        const masked = [...(ast.program.interpreter ? [ast.program.interpreter] : []), ...ast.comments ?? []]
          .flatMap(({ start, end }) => start == null || end == null ? [] : [{ start, end }]);
        const { codeLines, commentLines } = source.classify(masked);
        const names = qualifiedNames(ast);
        return { path: file.path, lines: source.count, commentLines, ...functionFacts(ast, names, source),
          ...structuralObservations(ast, names, source), clones: cloneCandidates(file.path, ast, codeLines, source, inputs.duplication) };
      },
    }],
  }),
};

/** The parser a distribution bundles, with the selectors and settings that reports from the built-in parser recorded. */
export const babelProvider = {
  ...bundledPlugin(babelManifest),
  claims: { extensions: jsTsExtensions, languages: languages.map(({ id }) => id) },
  // Existing reports record suffix selectors and the effective Babel settings.
  providesLanguages: languages,
  settings: parserDefaults,
};
