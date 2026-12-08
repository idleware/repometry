import { treeSitter } from '@repometry/tree-sitter';
import { dart } from './dart.js';

export { dart };
const manifest: ReturnType<typeof treeSitter> = { ...treeSitter(dart), version: '1.0.1' };
export default manifest;
