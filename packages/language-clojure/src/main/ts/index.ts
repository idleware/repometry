import { treeSitter } from '@repometry/tree-sitter';
import { clojure } from './clojure.js';

export { clojure };
const manifest: ReturnType<typeof treeSitter> = { ...treeSitter(clojure), version: '1.0.0' };
export default manifest;
