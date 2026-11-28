import type { LanguageSyntax } from '@repometry/core';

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
