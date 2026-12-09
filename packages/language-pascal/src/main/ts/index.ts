import { treeSitter } from '@repometry/tree-sitter';
import { pascal } from './pascal.js';

export { pascal, pascalType } from './pascal.js';

const parser = treeSitter(pascal);
const manifest: ReturnType<typeof treeSitter> = { ...parser, languages: parser.languages?.map(language => ({
  ...language, include: language.include.filter(pattern => pattern !== '**/*.inc' && pattern !== '**/*.pp'),
})) };
export default manifest;
