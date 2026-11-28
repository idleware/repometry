import type { LanguageSyntax } from '@repometry/core';

export const dartSyntax: LanguageSyntax = {
  lineComments: ['//'],
  strings: [{ quote: '"' }, { quote: "'" }],
  keywords: [
    'assert', 'break', 'case', 'catch', 'class', 'const', 'continue', 'default', 'do', 'else', 'enum', 'extends',
    'false', 'final', 'finally', 'for', 'if', 'in', 'is', 'new', 'null', 'rethrow', 'return', 'super', 'switch',
    'this', 'throw', 'true', 'try', 'var', 'void', 'while', 'with',
  ],
};
