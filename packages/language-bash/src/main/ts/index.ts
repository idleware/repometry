import { treeSitter } from '@repometry/tree-sitter';
import { bash } from './bash.js';

export { bash };
const manifest: ReturnType<typeof treeSitter> = { ...treeSitter(bash), version: '1.0.1' };
export default manifest;
