import { treeSitter } from '@repometry/tree-sitter';
import { fsharp } from './fsharp.js';

export { fsharp };

const signature = { ...fsharp, asset: new URL('../resources/tree-sitter-signature.wasm', import.meta.url) };
const parser = treeSitter(fsharp, { extensions: { '.fsi': signature } });

export default {
  ...parser,
  version: '1.0.1',
  create() {
    const plugin = parser.create();
    return { ...plugin, operations: plugin.operations.map(operation => ({
      ...operation, implementation: JSON.stringify([operation.implementation, 'fsharp-function-regions/v1']),
    })) };
  },
};
