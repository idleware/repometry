import { treeSitter } from '@repometry/tree-sitter';
import { c } from './c.js';

const manifest: ReturnType<typeof treeSitter> = { ...treeSitter(c), version: '1.0.1' };
export default manifest;
