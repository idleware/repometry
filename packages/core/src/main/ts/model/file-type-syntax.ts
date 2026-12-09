import type { LanguageSyntax } from './language.js';

const cFamily = {
  lineComments: ['//'],
  strings: [{ quote: '"' }, { quote: "'" }],
  stringPrefixes: ['L', 'u', 'U', 'u8'],
} satisfies LanguageSyntax;

// WG14 N3096 §6.4.1, including the alternative spellings. Line splices can hide block markers.
export const cSyntax: LanguageSyntax = {
  ...cFamily,
  keywords: [
    'alignas', 'alignof', 'auto', 'bool', 'break', 'case', 'char', 'const', 'constexpr', 'continue', 'default',
    'do', 'double', 'else', 'enum', 'extern', 'false', 'float', 'for', 'goto', 'if', 'inline', 'int', 'long',
    'nullptr', 'register', 'restrict', 'return', 'short', 'signed', 'sizeof', 'static', 'static_assert', 'struct',
    'switch', 'thread_local', 'true', 'typedef', 'typeof', 'typeof_unqual', 'union', 'unsigned', 'void',
    'volatile', 'while', '_Alignas', '_Alignof', '_Atomic', '_BitInt', '_Bool', '_Complex', '_Decimal128',
    '_Decimal32', '_Decimal64', '_Generic', '_Imaginary', '_Noreturn', '_Static_assert', '_Thread_local',
  ],
};

// WG21 N4950 §5.11. Delimited raw strings can contain unbalanced block markers.
export const cppSyntax: LanguageSyntax = {
  ...cFamily,
  strings: [
    ...['R', 'LR', 'u8R', 'uR', 'UR'].map(prefix => ({ quote: prefix + '"(', end: ')"', raw: true, multiline: true })),
    ...cFamily.strings,
  ],
  keywords: [
    'alignas', 'alignof', 'and', 'and_eq', 'asm', 'auto', 'bitand', 'bitor', 'bool', 'break', 'case', 'catch',
    'char', 'char8_t', 'char16_t', 'char32_t', 'class', 'compl', 'concept', 'const', 'consteval', 'constexpr',
    'constinit', 'const_cast', 'continue', 'co_await', 'co_return', 'co_yield', 'decltype', 'default', 'delete',
    'do', 'double', 'dynamic_cast', 'else', 'enum', 'explicit', 'export', 'extern', 'false', 'float', 'for',
    'friend', 'goto', 'if', 'inline', 'int', 'long', 'mutable', 'namespace', 'new', 'noexcept', 'not', 'not_eq',
    'nullptr', 'operator', 'or', 'or_eq', 'private', 'protected', 'public', 'register', 'reinterpret_cast',
    'requires', 'return', 'short', 'signed', 'sizeof', 'static', 'static_assert', 'static_cast', 'struct',
    'switch', 'template', 'this', 'thread_local', 'throw', 'true', 'try', 'typedef', 'typeid', 'typename', 'union',
    'unsigned', 'using', 'virtual', 'void', 'volatile', 'wchar_t', 'while', 'xor', 'xor_eq',
  ],
};

// CSS Syntax Level 3 §4.3.5. Unquoted URL tokens can contain block markers.
export const cssSyntax: LanguageSyntax = {
  strings: [{ quote: '"' }, { quote: "'" }],
};

// Dockerfile reference: conventional uppercase instructions and the FROM stage marker.
export const dockerfileSyntax: LanguageSyntax = {
  strings: [{ quote: '"' }, { quote: "'" }],
  keywords: [
    'ADD', 'ARG', 'CMD', 'COPY', 'ENTRYPOINT', 'ENV', 'EXPOSE', 'FROM', 'HEALTHCHECK', 'LABEL', 'MAINTAINER',
    'ONBUILD', 'RUN', 'SHELL', 'STOPSIGNAL', 'USER', 'VOLUME', 'WORKDIR', 'AS',
  ],
};

// Go Modules Reference, lexical elements. Directive words can also occur in module paths.
export const goModuleSyntax: LanguageSyntax = {
  lineComments: ['//'],
  strings: [{ quote: '"' }, { quote: '`', raw: true }],
};

// SCSS: CSS strings plus Sass silent comments (Sass documentation, Syntax: Comments).
export const scssSyntax: LanguageSyntax = {
  lineComments: ['//'],
  strings: [{ quote: '"' }, { quote: "'" }],
};

// Less: CSS strings plus single-line comments (Less language features, Comments).
export const lessSyntax: LanguageSyntax = {
  lineComments: ['//'],
  strings: [{ quote: '"' }, { quote: "'" }],
};

const batchWords = ['call', 'cd', 'defined', 'do', 'echo', 'else', 'endlocal', 'equ', 'errorlevel', 'exist', 'exit', 'for',
  'geq', 'goto', 'gtr', 'if', 'in', 'leq', 'lss', 'neq', 'not', 'popd', 'pushd', 'rem', 'set', 'setlocal', 'shift'];

// Windows Commands reference: cmd, if, for, goto, call, set and rem. Words are case-insensitive, so both spellings are listed;
// REM stays a keyword, since a comment marker would also start inside words such as REMOTE.
export const batchSyntax: LanguageSyntax = {
  lineComments: ['::'],
  strings: [{ quote: '"', raw: true }],
  keywords: [...batchWords, ...batchWords.map(word => word.toUpperCase())],
};

// Ruby documentation, syntax/keywords.rdoc; `defined?` is listed without its question mark. An embedded =begin
// document is left out: its marker counts only at a line's start, and `x=begin` would open it anywhere.
export const rubySyntax: LanguageSyntax = {
  lineComments: ['#'],
  strings: [{ quote: '"' }, { quote: "'" }, { quote: '`' }],
  keywords: ['BEGIN', 'END', '__ENCODING__', '__FILE__', '__LINE__', 'alias', 'and', 'begin', 'break', 'case', 'class',
    'def', 'defined', 'do', 'else', 'elsif', 'end', 'ensure', 'false', 'for', 'if', 'in', 'module', 'next', 'nil', 'not',
    'or', 'redo', 'rescue', 'retry', 'return', 'self', 'super', 'then', 'true', 'undef', 'unless', 'until', 'when',
    'while', 'yield'],
  regexAfter: ['and', 'case', 'elsif', 'if', 'in', 'not', 'or', 'return', 'then', 'unless', 'until', 'when', 'while'],
};

// PHP Manual, Appendix: List of Keywords, plus the true, false and null constants. Heredocs stay plain.
export const phpSyntax: LanguageSyntax = {
  lineComments: ['//', '#'],
  blockComments: [['/*', '*/']],
  strings: [{ quote: '"' }, { quote: "'" }, { quote: '`' }],
  keywords: ['__halt_compiler', 'abstract', 'and', 'array', 'as', 'break', 'callable', 'case', 'catch', 'class', 'clone',
    'const', 'continue', 'declare', 'default', 'do', 'echo', 'else', 'elseif', 'empty', 'enddeclare', 'endfor',
    'endforeach', 'endif', 'endswitch', 'endwhile', 'enum', 'eval', 'exit', 'extends', 'false', 'final', 'finally', 'fn',
    'for', 'foreach', 'function', 'global', 'goto', 'if', 'implements', 'include', 'include_once', 'instanceof',
    'insteadof', 'interface', 'isset', 'list', 'match', 'namespace', 'new', 'null', 'or', 'print', 'private',
    'protected', 'public', 'readonly', 'require', 'require_once', 'return', 'static', 'switch', 'throw', 'trait', 'true',
    'try', 'unset', 'use', 'var', 'while', 'xor', 'yield'],
};

// perlsyn, perlop and perlpod: compound statements, declarations, named operators and POD blocks that open with =pod
// or a heading; markers such as =for are left out, since they also start ordinary code like `$x=format`.
export const perlSyntax: LanguageSyntax = {
  lineComments: ['#'],
  blockComments: ['=pod', '=head1', '=head2', '=head3', '=head4'].map(start => [start, '=cut'] as const),
  strings: [{ quote: '"' }, { quote: "'" }, { quote: '`' }],
  keywords: ['BEGIN', 'END', '__DATA__', '__END__', 'and', 'cmp', 'continue', 'default', 'defined', 'do', 'else', 'elsif',
    'eq', 'for', 'foreach', 'ge', 'given', 'gt', 'if', 'last', 'le', 'local', 'lt', 'my', 'ne', 'next', 'no', 'not',
    'or', 'our', 'package', 'redo', 'require', 'return', 'state', 'sub', 'undef', 'unless', 'until', 'use', 'when',
    'while', 'xor'],
  regexAfter: ['and', 'grep', 'if', 'join', 'not', 'or', 'return', 'split', 'unless', 'until', 'when', 'while', 'xor'],
};

// OCaml manual, Lexical conventions: keywords, nested comments and quoted strings. A quote also marks type variables.
export const ocamlSyntax: LanguageSyntax = {
  blockComments: [['(*', '*)']],
  nestedBlockComments: true,
  strings: [{ quote: '{|', end: '|}', multiline: true, raw: true }, { quote: '"' }],
  keywords: ['and', 'as', 'assert', 'asr', 'begin', 'class', 'constraint', 'do', 'done', 'downto', 'else', 'end',
    'exception', 'external', 'false', 'for', 'fun', 'function', 'functor', 'if', 'in', 'include', 'inherit',
    'initializer', 'land', 'lazy', 'let', 'lor', 'lsl', 'lsr', 'lxor', 'match', 'method', 'mod', 'module', 'mutable',
    'new', 'nonrec', 'object', 'of', 'open', 'or', 'private', 'rec', 'sig', 'struct', 'then', 'to', 'true', 'try',
    'type', 'val', 'virtual', 'when', 'while', 'with'],
};

export const jsSyntax: LanguageSyntax = {
  lineComments: ['//'],
  blockComments: [['/*', '*/']],
  strings: [{ quote: "'" }, { quote: '"' }, { quote: '`', multiline: true }],
  keywords: ('abstract as async await break case catch class const continue debugger declare default delete do else enum '
    + 'export extends false finally for from function get if implements import in instanceof interface let new null of '
    + 'package private protected public readonly return satisfies set static super switch this throw true try type typeof '
    + 'undefined var void while with yield').split(' '),
  regexAfter: 'return typeof instanceof in of new delete void throw case do else yield await'.split(' '),
};

export const csharpSyntax: LanguageSyntax = {
  lineComments: ['//'],
  blockComments: [['/*', '*/']],
  strings: [
    { quote: '@"', end: '"', multiline: true, raw: true, doubleEnd: true },
    { quote: '"""', multiline: true, raw: true },
    { quote: '"' },
    { quote: "'" },
  ],
  stringPrefixes: ['$'],
  keywords: ['abstract', 'as', 'base', 'bool', 'break', 'byte', 'case', 'catch', 'char', 'checked', 'class', 'const',
    'continue', 'decimal', 'default', 'delegate', 'do', 'double', 'else', 'enum', 'event', 'explicit', 'extern', 'false',
    'finally', 'fixed', 'float', 'for', 'foreach', 'goto', 'if', 'implicit', 'in', 'int', 'interface', 'internal',
    'is', 'lock', 'long', 'namespace', 'new', 'null', 'object', 'operator', 'out', 'override', 'params', 'private',
    'protected', 'public', 'readonly', 'ref', 'return', 'sbyte', 'sealed', 'short', 'sizeof', 'stackalloc', 'static',
    'string', 'struct', 'switch', 'this', 'throw', 'true', 'try', 'typeof', 'uint', 'ulong', 'unchecked', 'unsafe',
    'ushort', 'using', 'virtual', 'void', 'volatile', 'while'],
};

export const dartSyntax: LanguageSyntax = {
  lineComments: ['//'],
  strings: [{ quote: '"' }, { quote: "'" }],
  keywords: [
    'assert', 'break', 'case', 'catch', 'class', 'const', 'continue', 'default', 'do', 'else', 'enum', 'extends',
    'false', 'final', 'finally', 'for', 'if', 'in', 'is', 'new', 'null', 'rethrow', 'return', 'super', 'switch',
    'this', 'throw', 'true', 'try', 'var', 'void', 'while', 'with',
  ],
};

export const elixirSyntax: LanguageSyntax = {
  lineComments: ['#'],
  strings: [{ quote: '"' }, { quote: "'" }],
  keywords: ['after', 'and', 'catch', 'do', 'else', 'end', 'false', 'fn', 'in', 'nil', 'not', 'or', 'rescue', 'true', 'when'],
};

export const goSyntax: LanguageSyntax = { lineComments: ['//'], blockComments: [['/*', '*/']],
  strings: [{ quote: '"' }, { quote: "'" }, { quote: '`', multiline: true, raw: true }],
  keywords: ['break', 'case', 'chan', 'const', 'continue', 'default', 'defer', 'else', 'fallthrough', 'for', 'func', 'go',
    'goto', 'if', 'import', 'interface', 'map', 'package', 'range', 'return', 'select', 'struct', 'switch', 'type', 'var',
    'true', 'false', 'nil', 'iota'],
};

export const javaSyntax: LanguageSyntax = {
  lineComments: ['//'],
  blockComments: [['/*', '*/']],
  strings: [{ quote: '"""', multiline: true }, { quote: '"' }, { quote: "'" }],
  // JLS §3.9 reserved keywords, plus the boolean and null literals.
  keywords: [
    'abstract', 'assert', 'boolean', 'break', 'byte', 'case', 'catch', 'char', 'class', 'const', 'continue', 'default',
    'do', 'double', 'else', 'enum', 'extends', 'final', 'finally', 'float', 'for', 'goto', 'if', 'implements', 'import',
    'instanceof', 'int', 'interface', 'long', 'native', 'new', 'package', 'private', 'protected', 'public', 'return',
    'short', 'static', 'strictfp', 'super', 'switch', 'synchronized', 'this', 'throw', 'throws', 'transient', 'try',
    'void', 'volatile', 'while', '_', 'true', 'false', 'null',
  ],
};

export const kotlinSyntax: LanguageSyntax = {
  lineComments: ['//'],
  blockComments: [['/*', '*/']],
  nestedBlockComments: true,
  strings: [{ quote: '"""', multiline: true, raw: true }, { quote: '"' }, { quote: "'" }, { quote: '`' }],
  keywords: ['as', 'break', 'class', 'continue', 'do', 'else', 'false', 'for', 'fun', 'if', 'in', 'interface', 'is',
    'null', 'object', 'package', 'return', 'super', 'this', 'throw', 'true', 'try', 'typealias', 'typeof', 'val', 'var',
    'when', 'while'],
};

export const pythonSyntax: LanguageSyntax = { lineComments: ['#'],
  strings: [{ quote: '"""', multiline: true }, { quote: "'''", multiline: true }, { quote: '"' }, { quote: "'" }],
  stringPrefixes: ['r', 'u', 'b', 'f', 't', 'br', 'rb', 'fr', 'rf', 'tr', 'rt'],
  keywords: ['False', 'None', 'True', 'and', 'as', 'assert', 'async', 'await', 'break', 'class', 'continue', 'def', 'del',
    'elif', 'else', 'except', 'finally', 'for', 'from', 'global', 'if', 'import', 'in', 'is', 'lambda', 'nonlocal', 'not',
    'or', 'pass', 'raise', 'return', 'try', 'while', 'with', 'yield'],
};

export const rSyntax: LanguageSyntax = {
  lineComments: ['#'],
  strings: [{ quote: '"' }, { quote: "'" }, { quote: '`' }],
};

export const rustSyntax: LanguageSyntax = {
  lineComments: ['//'],
  blockComments: [['/*', '*/']],
  nestedBlockComments: true,
  strings: [
    ...['r', 'br', 'cr'].flatMap(prefix => Array.from({ length: 8 - prefix.length }, (_, count) => {
      const hashes = '#'.repeat(count);
      return { quote: prefix + hashes + '"', end: '"' + hashes, raw: true, multiline: true };
    })),
    { quote: '"' },
  ],
  stringPrefixes: ['b', 'c'],
  keywords: ['as', 'async', 'await', 'break', 'const', 'continue', 'crate', 'dyn', 'else', 'enum', 'extern', 'false',
    'fn', 'for', 'if', 'impl', 'in', 'let', 'loop', 'match', 'mod', 'move', 'mut', 'pub', 'ref', 'return', 'self',
    'Self', 'static', 'struct', 'super', 'trait', 'true', 'type', 'unsafe', 'use', 'where', 'while', 'abstract',
    'become', 'box', 'do', 'final', 'gen', 'macro', 'override', 'priv', 'try', 'typeof', 'unsized', 'virtual',
    'yield'],
};

export const scalaSyntax: LanguageSyntax = {
  lineComments: ['//'],
  blockComments: [['/*', '*/']],
  nestedBlockComments: true,
  strings: [{ quote: '"""', multiline: true, raw: true }, { quote: '"' }, { quote: '`' }],
  stringPrefixes: ['s', 'f', 'raw'],
  keywords: ['abstract', 'case', 'catch', 'class', 'def', 'do', 'else', 'enum', 'export', 'extends', 'false', 'final',
    'finally', 'for', 'forSome', 'given', 'if', 'implicit', 'import', 'lazy', 'match', 'new', 'null', 'object',
    'override', 'package', 'private', 'protected', 'return', 'sealed', 'super', 'then', 'this', 'throw', 'trait',
    'true', 'try', 'type', 'val', 'var', 'while', 'with', 'yield'],
};

export const swiftSyntax: LanguageSyntax = {
  lineComments: ['//'],
  blockComments: [['/*', '*/']],
  nestedBlockComments: true,
  strings: [
    ...['"', '"""'].flatMap(quote => Array.from({ length: 8 - quote.length }, (_, index) => {
      const hashes = '#'.repeat(index + 1);
      return { quote: hashes + quote, end: quote + hashes, raw: true, multiline: quote.length > 1 };
    })),
    { quote: '"""', multiline: true },
    { quote: '"' },
    { quote: '`' },
  ],
  keywords: ['associatedtype', 'class', 'deinit', 'enum', 'extension', 'fileprivate', 'func', 'import', 'init', 'inout',
    'internal', 'let', 'open', 'operator', 'private', 'precedencegroup', 'protocol', 'public', 'rethrows', 'static',
    'struct', 'subscript', 'typealias', 'var', 'break', 'case', 'catch', 'continue', 'default', 'defer', 'do', 'else',
    'fallthrough', 'for', 'guard', 'if', 'in', 'repeat', 'return', 'throw', 'switch', 'where', 'while', 'Any', 'as',
    'false', 'is', 'nil', 'self', 'Self', 'super', 'throws', 'true', 'try'],
};

export const zigSyntax: LanguageSyntax = {
  lineComments: ['//'],
  strings: [{ quote: '"' }, { quote: "'" }],
  keywords: [
    'addrspace', 'align', 'allowzero', 'and', 'anyframe', 'anytype', 'asm', 'break', 'callconv',
    'catch', 'comptime', 'const', 'continue', 'defer', 'else', 'enum', 'errdefer', 'error', 'export', 'extern',
    'fn', 'for', 'if', 'inline', 'linksection', 'noalias', 'noinline', 'nosuspend', 'opaque', 'or', 'orelse', 'packed', 'pub',
    'resume', 'return', 'struct', 'suspend', 'switch', 'test', 'threadlocal', 'try', 'union',
    'unreachable', 'var', 'volatile', 'while',
  ],
};

// Long brackets may use any number of equals signs; keep the viewer's forms line-scoped.
export const luaSyntax: LanguageSyntax = {
  lineComments: ['--'], strings: [{ quote: "'" }, { quote: '"' }],
  keywords: ['and', 'break', 'do', 'else', 'elseif', 'end', 'false', 'for', 'function', 'goto', 'if', 'in',
    'local', 'nil', 'not', 'or', 'repeat', 'return', 'then', 'true', 'until', 'while'],
};

// Forms stay within the line so comment-like text in a heredoc cannot recolor later code.
export const hclSyntax: LanguageSyntax = { lineComments: ['#', '//'], strings: [{ quote: '"' }], keywords: ['true', 'false', 'null'] };

export const objcSyntax: LanguageSyntax = {
  ...cSyntax,
  keywords: [...cSyntax.keywords ?? [], 'BOOL', 'Class', 'IMP', 'NO', 'SEL', 'YES', 'id', 'instancetype',
    'nil', 'self', 'super'],
};

export const powershellSyntax: LanguageSyntax = {
  lineComments: ['#'],
  blockComments: [['<#', '#>']],
  strings: [
    { quote: '"', doubleEnd: true },
    { quote: "'", raw: true, doubleEnd: true },
    { quote: '@"', end: '"@', multiline: true },
    { quote: "@'", end: "'@", multiline: true, raw: true },
  ],
  keywords: ['begin', 'break', 'catch', 'class', 'continue', 'data', 'do', 'else', 'elseif', 'end', 'enum', 'exit',
    'filter', 'finally', 'for', 'foreach', 'function', 'if', 'in', 'param', 'process', 'return', 'switch',
    'throw', 'trap', 'try', 'until', 'using', 'while', 'workflow'],
};

export const haskellSyntax: LanguageSyntax = {
  lineComments: ['--'],
  blockComments: [['{-', '-}']],
  nestedBlockComments: true,
  strings: [{ quote: '"' }],
  keywords: ['as', 'case', 'class', 'data', 'default', 'deriving', 'do', 'else', 'family', 'forall', 'foreign',
    'hiding', 'if', 'import', 'in', 'infix', 'infixl', 'infixr', 'instance', 'let', 'module', 'newtype',
    'of', 'qualified', 'then', 'type', 'where'],
};

export const erlangSyntax: LanguageSyntax = {
  lineComments: ['%'],
  strings: [{ quote: '"' }, { quote: "'" }],
  keywords: ['after', 'and', 'andalso', 'begin', 'case', 'catch', 'div', 'else', 'end', 'fun', 'if',
    'maybe', 'not', 'of', 'or', 'orelse', 'receive', 'rem', 'try', 'when', 'xor'],
};

export const groovySyntax: LanguageSyntax = {
  lineComments: ['//'],
  blockComments: [['/*', '*/']],
  strings: [
    { quote: '"""', multiline: true }, { quote: "'''", multiline: true },
    { quote: '$/', end: '/$', multiline: true, raw: true }, { quote: '"' }, { quote: "'" },
  ],
  keywords: ['abstract', 'as', 'assert', 'break', 'case', 'catch', 'class', 'continue', 'def', 'default', 'do',
    'else', 'enum', 'extends', 'false', 'final', 'finally', 'for', 'if', 'implements', 'import', 'in',
    'instanceof', 'interface', 'new', 'null', 'package', 'private', 'protected', 'public', 'record',
    'return', 'sealed', 'static', 'super', 'switch', 'synchronized', 'this', 'throw', 'throws', 'trait',
    'true', 'try', 'var', 'void', 'while', 'yield'],
};

export const fsharpSyntax: LanguageSyntax = {
  lineComments: ['//'],
  blockComments: [['(*', '*)']],
  nestedBlockComments: true,
  strings: [{ quote: '"""', raw: true, multiline: true }, { quote: '@"', end: '"', raw: true, doubleEnd: true },
    { quote: '"' }],
  keywords: ['abstract', 'and', 'as', 'assert', 'base', 'begin', 'class', 'default', 'delegate', 'do', 'done',
    'downcast', 'downto', 'elif', 'else', 'end', 'exception', 'extern', 'false', 'finally', 'fixed', 'for',
    'fun', 'function', 'if', 'in', 'inherit', 'inline', 'interface', 'internal', 'lazy', 'let', 'match', 'member',
    'module', 'mutable', 'namespace', 'new', 'null', 'of', 'open', 'or', 'override', 'private', 'public',
    'rec', 'return', 'static', 'struct', 'then', 'to', 'true', 'try', 'type', 'upcast', 'use', 'val', 'when',
    'while', 'with', 'yield'],
};

export const juliaSyntax: LanguageSyntax = {
  lineComments: ['#'],
  blockComments: [['#=', '=#']],
  nestedBlockComments: true,
  strings: [{ quote: '"""', multiline: true }, { quote: '"' }, { quote: '`', multiline: true }],
  keywords: ['abstract', 'baremodule', 'begin', 'break', 'catch', 'const', 'continue', 'do', 'else', 'elseif',
    'end', 'export', 'false', 'finally', 'for', 'function', 'global', 'if', 'import', 'let', 'local',
    'macro', 'module', 'mutable', 'nothing', 'primitive', 'public', 'quote', 'return', 'struct', 'true',
    'try', 'type', 'using', 'where', 'while'],
};

export const clojureSyntax: LanguageSyntax = {
  lineComments: [';'],
  strings: [{ quote: '#"', end: '"', multiline: true }, { quote: '"', multiline: true }],
  keywords: ['and', 'case', 'catch', 'cond', 'def', 'defmacro', 'defmethod', 'defmulti', 'defn', 'defprotocol',
    'defrecord', 'deftype', 'do', 'doseq', 'dotimes', 'false', 'finally', 'fn', 'for', 'if', 'let', 'loop',
    'new', 'nil', 'ns', 'or', 'quote', 'recur', 'set', 'throw', 'true', 'try', 'var', 'when'],
};

export const fortranSyntax: LanguageSyntax = {
  lineComments: ['!'],
  strings: [{ quote: "'", raw: true, doubleEnd: true }, { quote: '"', raw: true, doubleEnd: true }],
  keywords: ['allocate', 'associate', 'block', 'call', 'case', 'class', 'contains', 'continue', 'cycle',
    'deallocate', 'do', 'else', 'elseif', 'elsewhere', 'end', 'enddo', 'endif', 'exit', 'function', 'if', 'implicit',
    'interface', 'module', 'none', 'procedure', 'program', 'pure', 'recursive', 'return', 'select', 'stop',
    'submodule', 'subroutine', 'then', 'type', 'use', 'where', 'while'].flatMap(keyword => [keyword, keyword.toUpperCase()]),
};

export const pascalSyntax: LanguageSyntax = {
  lineComments: ['//'], blockComments: [['{', '}'], ['(*', '*)']],
  strings: [{ quote: "'", raw: true, doubleEnd: true }],
  keywords: ['and', 'array', 'as', 'begin', 'case', 'class', 'const', 'constructor', 'destructor', 'do', 'downto', 'else',
    'end', 'except', 'exit', 'false', 'finally', 'for', 'function', 'goto', 'if', 'implementation', 'in', 'interface',
    'is', 'nil', 'not', 'of', 'on', 'or', 'procedure', 'program', 'property', 'raise', 'record', 'repeat', 'then',
    'to', 'true', 'try', 'type', 'unit', 'until', 'uses', 'var', 'while', 'with'].flatMap(keyword => [keyword, keyword.toUpperCase()]),
};

export const matlabSyntax: LanguageSyntax = {
  lineComments: ['%'], blockComments: [['%{', '%}']],
  strings: [{ quote: "'", raw: true, doubleEnd: true }, { quote: '"', raw: true, doubleEnd: true }],
  keywords: ['arguments', 'break', 'case', 'catch', 'classdef', 'continue', 'else', 'elseif', 'end', 'enumeration',
    'events', 'for', 'function', 'if', 'methods', 'otherwise', 'parfor', 'persistent', 'properties', 'return', 'spmd',
    'switch', 'try', 'while'],
};

export const soliditySyntax: LanguageSyntax = {
  lineComments: ['//'], blockComments: [['/*', '*/']], strings: [{ quote: '"' }, { quote: "'" }],
  keywords: ['abstract', 'assembly', 'break', 'catch', 'constructor', 'continue', 'contract', 'delete', 'do', 'else',
    'emit', 'enum', 'error', 'event', 'external', 'fallback', 'false', 'for', 'function', 'if', 'immutable', 'import',
    'interface', 'library', 'mapping', 'modifier', 'new', 'override', 'payable', 'pragma', 'private', 'public', 'pure',
    'receive', 'return', 'returns', 'revert', 'struct', 'true', 'try', 'type', 'unchecked', 'using', 'view', 'virtual', 'while'],
};
