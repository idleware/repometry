export const javascriptType = { id: 'javascript', label: 'JavaScript', color: '#f1e05a', extensions: ['.js', '.mjs', '.cjs', '.jsx'] } as const;
export const typescriptType = { id: 'typescript', label: 'TypeScript', color: '#3178c6', extensions: ['.ts', '.mts', '.cts', '.tsx'] } as const;
export const vueType = { id: 'vue', label: 'Vue', color: '#41b883', extensions: ['.vue'] } as const;
export const svelteType = { id: 'svelte', label: 'Svelte', color: '#ff3e00', extensions: ['.svelte'] } as const;

export const jsTsExtensions = [...javascriptType.extensions, ...typescriptType.extensions] as const;
export const componentExtensions = [...vueType.extensions, ...svelteType.extensions] as const;
