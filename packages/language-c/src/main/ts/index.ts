import { treeSitter } from '@repometry/tree-sitter';
import { c } from './c.js';

export { c };
const manifest: ReturnType<typeof treeSitter> = { ...treeSitter(c), version: '1.0.1' };
export default manifest;
