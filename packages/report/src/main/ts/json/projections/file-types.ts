import { posix } from 'node:path';
import type { ProvidedLanguage } from '@repometry/core/internal/model/language.js';
import catalog from '../../../resources/language-catalog.json' with { type: 'json' };

interface FileType extends ProvidedLanguage {
  readonly package?: string;
  readonly experimental?: true;
  readonly fallbackFor?: string;
  readonly names?: readonly string[];
  readonly exactNames?: readonly string[];
}

export const languageCatalog = catalog as readonly FileType[];
export const fallbackIds = new Map(languageCatalog.flatMap(({ id, fallbackFor }) => fallbackFor ? [[fallbackFor, id] as const] : []));
export const fileTypes = languageCatalog.filter(({ id }) => !fallbackIds.has(id))
  .map(({ package: _package, experimental: _experimental, fallbackFor: _fallbackFor, ...type }) => type);
export const fileTypesById = new Map(fileTypes.map(type => [type.id, type]));
export const fileTypesByExtension = new Map(fileTypes.flatMap(({ id, extensions }) => extensions?.map(ext => [ext, id] as const) ?? []));
const compoundExtensions = [...fileTypesByExtension.keys()].filter(ext => ext.indexOf('.', 1) !== -1)
  .sort((left, right) => right.length - left.length);
const names = new Map(fileTypes.flatMap(({ id, names }) => names?.map(name => [name, id] as const) ?? []));

const exactNames = new Map(fileTypes.flatMap(({ id, exactNames }) => exactNames?.map(name => [name, id] as const) ?? []));

export function fileTypeId(path: string, fallback?: string): string {
  const basename = posix.basename(path);
  const name = basename.toLowerCase();
  const extension = posix.extname(name);
  return exactNames.get(basename) ?? names.get(name) ?? compoundType(name) ?? names.get(name.split('.', 1)[0]!)
    ?? fileTypesByExtension.get(extension)
    ?? fallback ?? (extension.slice(1) || 'other');
}

export function compoundFileTypeId(path: string): string | undefined {
  return compoundType(posix.basename(path).toLowerCase());
}

function compoundType(name: string): string | undefined {
  const extension = compoundExtensions.find(suffix => name.endsWith(suffix));
  return extension === undefined ? undefined : fileTypesByExtension.get(extension);
}

export function canonicalFileTypeId(id: string): string {
  return id === 'c-sharp' ? 'csharp' : id;
}
