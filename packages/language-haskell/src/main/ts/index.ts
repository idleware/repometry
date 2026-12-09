import { treeSitter } from '@repometry/tree-sitter';
import { haskell } from './haskell.js';

const manifest: ReturnType<typeof treeSitter> = { ...treeSitter(haskell), version: '1.0.0' };
export default manifest;
