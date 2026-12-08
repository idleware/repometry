import { treeSitter } from '@repometry/tree-sitter';
import { erlang } from './erlang.js';

export { erlang };
const manifest: ReturnType<typeof treeSitter> = { ...treeSitter(erlang), version: '1.0.0' };
export default manifest;
