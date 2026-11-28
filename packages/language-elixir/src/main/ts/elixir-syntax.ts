import type { LanguageSyntax } from '@repometry/core';

export const elixirSyntax: LanguageSyntax = {
  lineComments: ['#'],
  strings: [{ quote: '"' }, { quote: "'" }],
  keywords: ['after', 'and', 'catch', 'do', 'else', 'end', 'false', 'fn', 'in', 'nil', 'not', 'or', 'rescue', 'true', 'when'],
};
