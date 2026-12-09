import { readFile } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import type { Node, Parser, Tree } from 'web-tree-sitter';
import { codeStructure, pluginManifestSchema } from '@repometry/core';
import type { Operation, PluginManifest } from '@repometry/core';
import { readStructure } from '@repometry/core/internal/engine/author-contracts.js';
import { recoveredSyntax } from '@repometry/core/internal/model/code-structure.js';
import type { CodeStructure, StructureMeasure } from '@repometry/core/internal/model/code-structure.js';
import type { SourceFile } from '@repometry/core/internal/model/source.js';
import { sourceFile } from '@repometry/core/internal/model/snapshot.js';
import { languageUnit } from './language.js';
import type { Grammar, LanguageConfig } from './language.js';
import { extractRecovered } from './recovered-file.js';
import { duplicationSettings } from '@repometry/core/internal/profile/maintainability.js';
import { SourceLines } from '@repometry/core/internal/model/source-lines.js';
import { Structure } from './structure.js';
import { firstSyntaxIssue } from './syntax-issue.js';
import { scanClones } from './tokens.js';
import type { CloneLimits } from './tokens.js';

const parsers = new Map<Grammar, Promise<Parser>>();
let initialized: Promise<void> | undefined;
const structureMeasures = new Set<StructureMeasure>([
  'functions', 'cyclomaticComplexity', 'cognitiveComplexity', 'classes', 'structuralRules',
]);

type NativeManifest = PluginManifest & { readonly version: string; create(): Awaited<ReturnType<PluginManifest['create']>> };

interface GrammarVariants {
  readonly extensions?: Readonly<Record<string, LanguageConfig>>;
  /** Basenames claimed only through explicit profile includes. */
  readonly names?: Readonly<Record<string, LanguageConfig>>;
}

/** The public manifest backed by one language and its grammar variants. */
export function treeSitter(configuration: LanguageConfig, variants: GrammarVariants = {}): NativeManifest {
  const grammars = new Map<LanguageConfig, Grammar>();
  function resolve(options: LanguageConfig): Grammar {
    let grammar = grammars.get(options);
    if (!grammar) {
      grammar = languageUnit(options);
      grammars.set(options, grammar);
    }
    return grammar;
  }
  const grammar = resolve(configuration);
  const byExtension = new Map((grammar.language.extensions ?? []).map(extension => [extension, grammar] as const));
  for (const [extension, variant] of Object.entries(variants.extensions ?? {})) byExtension.set(extension, resolve(variant));
  const byName = new Map(Object.entries(variants.names ?? {}).map(([name, variant]) => [name, resolve(variant)]));
  const parseFor = (limits?: CloneLimits) => {
    const operation = parseOperation(byExtension, limits);
    return byName.size === 0 ? operation : withNamedFiles(operation, byName, limits);
  };
  const parse = parseFor();
  const implementation = grammar.recoverDeclarations
    ? JSON.stringify([parse.execute.toString(), 'tree-sitter-root-recovery/v1']) : parse.execute.toString();
  const { extensions, globs, measures, ...language } = grammar.language;
  return {
    schema: pluginManifestSchema, id: 'language-' + language.id.replaceAll('-', ''), category: 'language', version: '1.0.0',
    languages: [{ ...language, include: [...(extensions ?? []).map(ext => '**/*' + ext), ...(globs ?? [])],
      ...(measures === undefined ? {} : { measures: measures.map(measure => measure === 'structuralRules' ? 'checks' : measure) }) }],
    tools: { [grammar.tool.package]: grammar.tool.version },
    create: () => ({
      produces: [{ contract: codeStructure.id, persistence: 'transient' }],
      operations: [{ ...parse, implementation,
        execute: async inputs => readStructure(await parseFor(inputs.duplication).execute(inputs) as CodeStructure) }],
    }),
  };
}

function parseOperation(byExtension: ReadonlyMap<string, Grammar>, limits: CloneLimits = duplicationSettings) {
  const inspectFile = (file: SourceFile, grammar: Grammar) => parseFile(file, grammar, limits);
  // At this depth the emitted `execute` keeps the text it had as a module constant: profiles digest that text.
  const [parse] = [{
    id: 'parse', role: 'provider', inputs: { file: sourceFile }, output: codeStructure,
    async execute(inputs) {
      const file = inputs.read('file', sourceFile);
      const grammar = byExtension.get(extname(file.path));
      if (!grammar) throw new Error('No grammar for ' + file.path);
      return inspectFile(file, grammar);
    },
  }] satisfies [Operation];
  return parse;
}

function withNamedFiles(operation: Operation, byName: ReadonlyMap<string, Grammar>, limits: CloneLimits = duplicationSettings): Operation {
  return { ...operation, async execute(inputs) {
    const file = inputs.read('file', sourceFile);
    const grammar = byName.get(basename(file.path));
    return grammar ? parseFile(file, grammar, limits) : operation.execute(inputs);
  } };
}

async function parseFile({ path, bytes }: SourceFile, grammar: Grammar, limits: CloneLimits) {
  const text = grammar.decode?.(bytes) ?? new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  const source = new SourceLines(text, grammar.lineBreaks);
  const input = grammar.prepareSource(text);
  const parser = await parserFor(grammar);
  const tree = parser.parse(input);
  try {
    return extract(path, grammar, source, tree, limits);
  } finally {
    tree?.delete();
  }
}

function extract(path: string, grammar: Grammar, source: SourceLines, tree: Tree | null, limits: CloneLimits) {
  if (!tree) throw new SyntaxError('No syntax tree at ' + source.location(0, grammar.columns));
  const root = tree.rootNode;
  if (root.hasError) return recoverOrReject(path, grammar, source, tree, limits);
  const header = grammar.requireFirst && firstHeader(root, grammar);
  if (grammar.requireFirst && (!header || header.type !== grammar.requireFirst)) {
    throw new SyntaxError('Expected a ' + grammar.requireFirst.replaceAll('_', ' ') +
      ' at ' + source.location(header ? header.startIndex : 0, grammar.columns));
  }
  const facts = scanClones(path, tree, source, grammar, limits);
  const structure = grammar.language.measures?.some(measure => structureMeasures.has(measure)) !== false
    ? new Structure(grammar, source, facts.codeLines).measure(root) : { lines: source.count };
  const declarations = grammar.countDeclarations?.(root);
  return { path, ...structure, ...facts, ...(declarations === undefined ? {} : { declarations }) };
}

function recoverOrReject(path: string, grammar: Grammar, source: SourceLines, tree: Tree, limits: CloneLimits) {
  if (grammar.recoverDeclarations) {
    const { structure, ...details } = extractRecovered(path, tree, source, grammar, limits);
    return { ...structure, [recoveredSyntax]: details };
  }
  const { offset, reason } = firstSyntaxIssue(tree.rootNode, grammar);
  throw new SyntaxError(reason + ' at ' + source.location(offset, grammar.columns));
}

function firstHeader(root: Node, grammar: Grammar): Node | null {
  let node = root.firstNamedChild;
  while (node && grammar.comments.has(node.type)) node = node.nextNamedSibling;
  return node;
}

function parserFor(grammar: Grammar): Promise<Parser> {
  const existing = parsers.get(grammar);
  if (existing) return existing;
  const parser = makeParser(grammar);
  parsers.set(grammar, parser);
  void parser.catch(() => parsers.delete(grammar));
  return parser;
}

async function makeParser({ asset }: Grammar): Promise<Parser> {
  const { Language, Parser } = await import('web-tree-sitter');
  await (initialized ??= Parser.init());
  const language = await Language.load(await readFile(asset));
  const parser = new Parser();
  parser.setLanguage(language);
  return parser;
}
