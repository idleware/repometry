import { treeSitter } from '@repometry/tree-sitter';
import { matlab } from './matlab.js';

export { matlab };

const manifest: ReturnType<typeof treeSitter> = { ...treeSitter(matlab), include: [] };
export default manifest;
