import { javascriptType, svelteType, typescriptType, vueType } from '@repometry/core/internal/model/file-types.js';

export const jsTsExtensions = [...javascriptType.extensions, ...typescriptType.extensions] as const;
export const componentExtensions = [...vueType.extensions, ...svelteType.extensions] as const;
