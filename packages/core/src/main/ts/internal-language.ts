export { readStructure } from './engine/author-contracts.js';
export { bundledPlugin } from './engine/plugin-manifest.js';
export type { BundledManifest } from './engine/plugin-manifest.js';
export { recoveredSyntax } from './model/code-structure.js';
export type {
  CodeStructure as ParsedCodeStructure, StructuralObservation as ParsedStructuralObservation, StructureMeasure,
} from './model/code-structure.js';
export type { ProvidedLanguage } from './model/language.js';
export { SourceLines, lowerBound } from './model/source-lines.js';
export type { Span } from './model/source-lines.js';
export { duplicationSettings } from './profile/maintainability.js';
