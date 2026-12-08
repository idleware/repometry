import { treeSitter } from '@repometry/tree-sitter';
import { groovy } from './groovy.js';

export { groovy };

export default treeSitter(groovy, { names: { Jenkinsfile: groovy } });
