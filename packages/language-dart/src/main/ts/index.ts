import { treeSitter } from '@repometry/tree-sitter';
import { dart } from './dart.js';

const manifest: ReturnType<typeof treeSitter> = { ...treeSitter(dart), version: '1.0.1' };
export default manifest;
