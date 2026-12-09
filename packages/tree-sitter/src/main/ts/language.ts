import type { Node } from 'web-tree-sitter';
import type { Span } from '@repometry/core/internal/model/source-lines.js';
import type { ProvidedLanguage } from '@repometry/core/internal/model/language.js';

// The published web-tree-sitter 0.27.2 declarations reference browser globals from their optional Emscripten and WASM
// APIs. The engine calls Parser.init without an options object and loads grammars from bytes. Declared here, in a module,
// so the shim ships with the declarations of every package that uses these types.
declare global {
  interface EmscriptenModule {
    locateFile?: (filename: string, directory: string) => string;
  }

  namespace WebAssembly {
    interface Module {}
  }
}

interface TokenRules {
  readonly candidates: ReadonlySet<string>;
  readonly kinds: ReadonlyMap<string, string>;
  /** Opaque literal tokens whose descendants may contain source comments. */
  readonly literalsWithComments?: ReadonlySet<string>;
  readonly normalize?: (type: string, text: string, kind: string | undefined) => readonly [string, string | undefined];
}

export interface FunctionRegion extends Span {
  readonly body: Node;
  readonly name: string | undefined;
  readonly parameters: number;
}

export interface NodeRule {
  /** Resolve a semantic rule when multiple constructs share a syntax node type. */
  readonly select?: (node: Node) => NodeRule | undefined;
  readonly flow?: 'function' | 'class' | 'decorated' | 'if' | 'elif' | 'else' | 'nest' | 'sequence' | 'clause' | 'filter';
  /** Cyclomatic increment. For a function scope it belongs to that function. */
  readonly decision?: true | ((node: Node) => number);
  readonly exit?: 'return' | 'label';
  readonly order?: readonly number[];
  /** Body members when the grammar does not expose a single body field. */
  readonly body?: (node: Node) => readonly Node[];
  /** Whether a type scope contributes to the class count. */
  readonly countsAsClass?: (node: Node) => boolean;
  /** Separate function bodies and source spans flattened into one AST node. */
  readonly functionRegions?: (node: Node) => readonly FunctionRegion[] | undefined;
  /** Keep a signature without a body outside measured functions. */
  readonly requiresBody?: boolean;
  /** Lexical parameter count when the grammar does not expose a list of formal parameters. */
  readonly parameters?: (node: Node) => number | undefined;
  /** Conditional members in source order when an ordinary child wraps both branches. */
  readonly conditionalChildren?: (node: Node) => readonly Node[];
  /** Alternate branch when the grammar does not expose an alternative field. */
  readonly alternative?: (node: Node) => Node | null;
  /** Authored alternatives stored in one transparent conditional child. */
  readonly alternativeBranches?: (child: Node) => readonly Node[] | undefined;
  /** Whether an alternative wrapper contributes its flat cognitive point. */
  readonly elseCognitive?: (node: Node) => boolean;
  /** A wrapper is transparent when its sole named child is a chained conditional. */
  readonly chainedAlternative?: true;
}

export interface Grammar {
  readonly language: ProvidedLanguage & { readonly exactNames?: readonly string[] };
  /** The grammar package the WASM file was built from, recorded in the plugin's tools. */
  readonly tool: { readonly package: string; readonly version: string };
  readonly asset: URL;
  readonly decode?: (bytes: Uint8Array) => string;
  readonly prepareSource: (text: string) => string;
  readonly lineBreaks?: RegExp;
  readonly columns: 'bytes' | 'codepoints';
  readonly name: (node: Node) => string | undefined;
  readonly countDeclarations?: (root: Node) => number;
  readonly rules: Readonly<Record<string, NodeRule>>;
  /** A named field carrying syntax outside the executable source, such as a preprocessor condition. */
  readonly ignoredFields?: Readonly<Record<string, string>>;
  readonly recoverDeclarations?: true;
  readonly parens: ReadonlySet<string>;
  readonly comments: ReadonlySet<string>;
  readonly extras: ReadonlySet<string>;
  readonly logicalTypes: ReadonlySet<string>;
  readonly logicalOperators: ReadonlySet<string>;
  /** Match named operator tokens by source spelling. */
  readonly logicalOperatorSpelling?: true;
  /** A shared named token type whose text carries the operator spelling. */
  readonly logicalOperatorToken?: string;
  /** Logical operator tokens are named direct children and use their node types. */
  readonly namedLogicalOperators?: true;
  readonly logicalCognitive: 'parent' | 'sequence';
  /** A parameters field with one of these node types is a single parameter. */
  readonly singleParameterTypes?: ReadonlySet<string>;
  readonly parameterNames?: string;
  readonly parameterSeparators?: ReadonlySet<string>;
  readonly requireFirst?: string;
  readonly requireNonemptyBlock?: string;
  readonly reportFileRange?: boolean;
  readonly trimObservationComments?: boolean;
  readonly moduleDepthLabel: string;
  readonly tokens: TokenRules;
}

type RequiredGrammarFields = 'language' | 'tool' | 'asset';
export type LanguageConfig = Pick<Grammar, RequiredGrammarFields> & Partial<Omit<Grammar, RequiredGrammarFields>> & {
  readonly variants?: Readonly<Record<string, LanguageConfig>>;
  /** Enable class counts when class rules are chosen dynamically. */
  readonly classes?: true;
};

/** Fills in the shared Tree-sitter rules while retaining the grammar's explicit choices. */
export function languageUnit({
  language, variants: _variants, classes, prepareSource = text => text, columns = 'codepoints', name = node => node.childForFieldName('name')?.text,
  rules = {}, parens = new Set(['parenthesized_expression']), comments = new Set(['comment']), extras = new Set(),
  logicalTypes = new Set(), logicalOperators = new Set(), logicalCognitive = 'sequence',
  moduleDepthLabel = 'Module · Control-flow depth', tokens = { candidates: new Set(), kinds: new Map() },
  ...configuration
}: LanguageConfig): Grammar {
  const hasClasses = classes || Object.values(rules).some(rule => rule.flow === 'class');
  return { ...configuration, language: { ...language, measures: language.measures ?? (hasClasses ? [...defaultMeasures, 'classes'] : defaultMeasures) },
    prepareSource, columns, name, rules, parens, comments, extras, logicalTypes, logicalOperators, logicalCognitive, moduleDepthLabel, tokens };
}

const defaultMeasures = ['functions', 'cyclomaticComplexity', 'cognitiveComplexity', 'commentLines', 'codeLines',
  'structuralRules', 'duplication'] as const;

export function ruleFor(grammar: Grammar, node: Node): NodeRule | undefined {
  const rule = grammar.rules[node.type];
  return rule?.select ? rule.select(node) : rule;
}
