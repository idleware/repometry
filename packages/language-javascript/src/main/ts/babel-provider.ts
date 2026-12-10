import { codeStructure, pluginManifestSchema, sourceFile } from '@repometry/core';
import { bundledPlugin } from '@repometry/core/internal/engine/plugin-manifest.js';
import { utf8 } from '@repometry/core/internal/model/snapshot.js';
import type { CodeStructure, LanguageDisplay, LanguageSyntax } from '@repometry/core';
import type { BundledManifest } from '@repometry/core/internal/engine/plugin-manifest.js';
import { babelTools, parseSource, parserDefaults } from './babel-parse.js';
import { cloneCandidates } from './clone-candidates.js';
import { functionFacts } from './function-facts.js';
import { qualifiedNames } from './qualified-names.js';
import { structuralObservations } from './structural-observations.js';
import { componentExtensions, javascriptType, jsTsExtensions, svelteType, typescriptType, vueType } from './extensions.js';

const jsSyntax: LanguageSyntax = {
  lineComments: ['//'],
  blockComments: [['/*', '*/']],
  strings: [{ quote: "'" }, { quote: '"' }, { quote: '`', multiline: true }],
  keywords: ('abstract as async await break case catch class const continue debugger declare default delete do else enum '
    + 'export extends false finally for from function get if implements import in instanceof interface let new null of '
    + 'package private protected public readonly return satisfies set static super switch this throw true try type typeof '
    + 'undefined var void while with yield').split(' '),
  regexAfter: 'return typeof instanceof in of new delete void throw case do else yield await'.split(' '),
};

// Vue and Svelte components measure their top-level scripts. The viewer colours their markup by itself.
const languages: readonly (LanguageDisplay & { readonly extensions: readonly string[]; readonly syntax?: LanguageSyntax })[] =
  [{ ...javascriptType, syntax: jsSyntax }, { ...typescriptType, syntax: jsSyntax }, vueType, svelteType];

/** The manifest Repometry loads when the package is referenced from a config. */
export const babelManifest: BundledManifest = {
  schema: pluginManifestSchema, id: 'babel-syntax', version: '1.3.2', category: 'language',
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
        const { ast, source } = parseSource(file.path, utf8(file.bytes));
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
  claims: { extensions: [...jsTsExtensions, ...componentExtensions], languages: languages.map(({ id }) => id) },
  // Existing reports record suffix selectors and the effective Babel settings.
  providesLanguages: languages,
  settings: parserDefaults,
};
