import type { LanguageSyntax } from '@repometry/core';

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
