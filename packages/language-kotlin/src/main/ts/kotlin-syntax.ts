import type { LanguageSyntax } from '@repometry/core';

export const kotlinSyntax: LanguageSyntax = {
  lineComments: ['//'],
  blockComments: [['/*', '*/']],
  nestedBlockComments: true,
  strings: [{ quote: '"""', multiline: true, raw: true }, { quote: '"' }, { quote: "'" }, { quote: '`' }],
  keywords: ['as', 'break', 'class', 'continue', 'do', 'else', 'false', 'for', 'fun', 'if', 'in', 'interface', 'is',
    'null', 'object', 'package', 'return', 'super', 'this', 'throw', 'true', 'try', 'typealias', 'typeof', 'val', 'var',
    'when', 'while'],
};
