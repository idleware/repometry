import { treeSitter } from '@repometry/tree-sitter';
import { php } from './php.js';

export { php };
const manifest: ReturnType<typeof treeSitter> = { ...treeSitter(php), version: '1.0.1' };
export default manifest;
