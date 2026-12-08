import { treeSitter } from '@repometry/tree-sitter';
import { powershell } from './powershell.js';

export { powershell };
const manifest: ReturnType<typeof treeSitter> = { ...treeSitter(powershell), version: '1.0.0' };
export default manifest;
