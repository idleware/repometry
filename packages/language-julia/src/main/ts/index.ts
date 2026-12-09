import { treeSitter } from '@repometry/tree-sitter';
import { julia } from './julia.js';

const manifest: ReturnType<typeof treeSitter> = { ...treeSitter(julia), version: '1.0.0' };
export default manifest;
