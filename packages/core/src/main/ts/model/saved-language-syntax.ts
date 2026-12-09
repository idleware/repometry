import { isLanguageSyntax } from './language.js';
import type { LanguageSyntax } from './language.js';
import { isJsonValue, isRecord } from './plugin-data.js';
import type { PluginData } from './plugin-data.js';

export const savedLanguageSyntax = 'repometry.viewer-language-syntax/v1';
const operation = 'report/language-syntax';

export function keepLanguageSyntax(data: PluginData, overrides: ReadonlyMap<string, LanguageSyntax>): PluginData {
  if (overrides.size === 0) return data;
  const languages = new Set(data.inventory?.map(file => file.language));
  const value = Object.fromEntries([...overrides].filter(([id]) => languages.has(id)));
  if (Object.keys(value).length === 0 || !isJsonValue(value)) return data;
  return { ...data, products: { ...data.products, [savedLanguageSyntax]: [{ operation, value }] } };
}

export function readLanguageSyntax(products: PluginData['products'] | undefined) {
  const rows = products?.[savedLanguageSyntax];
  if (rows === undefined) return undefined;
  const row = rows[0];
  if (rows.length !== 1 || row?.operation !== operation || row.path !== undefined || !isRecord(row.value)) return undefined;
  const syntax = new Map<string, LanguageSyntax>();
  for (const [id, value] of Object.entries(row.value)) {
    if (!/^[a-z][a-z0-9-]*$/.test(id) || !isLanguageSyntax(value)) return undefined;
    syntax.set(id, value);
  }
  return syntax;
}
