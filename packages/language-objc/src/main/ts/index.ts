import { treeSitter } from '@repometry/tree-sitter';
import { objc } from './objc.js';

export { objc };

// Header files belong to C unless a profile assigns them to this parser.
const parser = treeSitter({ ...objc, language: { ...objc.language, extensions: [...objc.language.extensions ?? [], '.h'] } });
const manifest: ReturnType<typeof treeSitter> = { ...parser, languages: parser.languages?.map(language => ({
  ...language, include: language.include.filter(pattern => pattern !== '**/*.h'),
})) };

export default manifest;
