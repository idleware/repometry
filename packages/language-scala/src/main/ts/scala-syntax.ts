import type { LanguageSyntax } from '@repometry/core';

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
