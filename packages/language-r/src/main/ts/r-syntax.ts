import type { LanguageSyntax } from '@repometry/core';

export const rSyntax: LanguageSyntax = {
  lineComments: ['#'],
  strings: [{ quote: '"' }, { quote: "'" }, { quote: '`' }],
};
