import { extname } from 'node:path';
import { sourceFile } from '@repometry/core';
import type { InspectionInputs, Operation } from '@repometry/core';
import { treeSitter } from '@repometry/tree-sitter';
import { ocaml, ocamlInterface } from './ocaml.js';

export { ocaml, ocamlInterface, ocamlLanguage } from './ocaml.js';

const implementation = treeSitter(ocaml);
const declaration = treeSitter(ocamlInterface);

const plugin: typeof implementation = {
  ...implementation,
  languages: [{ ...implementation.languages![0]!, include: ['**/*.ml', '**/*.mli'] }],
  create() {
    const { operations: [implementationParse], produces } = implementation.create();
    const { operations: [interfaceParse] } = declaration.create();
    const execute = (inputs: InspectionInputs) => {
      const { path } = inputs.read('file', sourceFile);
      return (extname(path) === '.mli' ? interfaceParse! : implementationParse!).execute(inputs);
    };
    const parse: Operation = { ...implementationParse!, execute,
      implementation: [implementationParse!.implementation, interfaceParse!.implementation, execute.toString()].join('\n') };
    return { operations: [parse], produces };
  },
};

export default plugin;
