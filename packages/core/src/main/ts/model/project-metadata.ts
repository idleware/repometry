import { isRecord } from './plugin-data.js';

export interface ProjectMetadata {
  readonly manifest: string;
  readonly description?: string;
  readonly keywords?: readonly string[];
  readonly homepage?: string;
}

const order = new Map([['package.json', 0], ['composer.json', 1], ['pyproject.toml', 2], ['Cargo.toml', 3], ['pom.xml', 5]]);

export function rootManifestPriority(path: string): number | undefined {
  if (/[\\/\0]/.test(path)) return undefined;
  return order.get(path) ?? (path.length > '.gemspec'.length && path.endsWith('.gemspec') ? 4 : undefined);
}

function boundedText(value: unknown, limit: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  return text.length > limit ? Array.from(text).slice(0, limit).join('').trimEnd() : text || undefined;
}

function httpsHomepage(value: unknown): string | undefined {
  if (typeof value !== 'string' || !/^https:\/\//i.test(value.trim())) return undefined;
  try {
    const url = new URL(value.trim());
    return url.protocol === 'https:' && url.hostname && !url.username && !url.password ? url.href : undefined;
  } catch {
    return undefined;
  }
}

export function projectMetadata(manifest: string, input: unknown): ProjectMetadata | undefined {
  if (!isRecord(input)) return undefined;
  const description = boundedText(input.description, 1024);
  const homepage = httpsHomepage(input.homepage);
  const keywords = new Set<string>();
  for (const value of Array.isArray(input.keywords) ? input.keywords : []) {
    const keyword = boundedText(value, 50);
    if (keyword !== undefined) keywords.add(keyword);
    if (keywords.size === 20) break;
  }
  if (description === undefined && homepage === undefined && keywords.size === 0) return undefined;
  return { manifest, ...(description === undefined ? {} : { description }), ...(keywords.size ? { keywords: [...keywords] } : {}),
    ...(homepage === undefined ? {} : { homepage }) };
}

export function isProjectMetadata(input: unknown): input is ProjectMetadata {
  if (!isRecord(input) || typeof input.manifest !== 'string' || rootManifestPriority(input.manifest) === undefined) return false;
  const { description, keywords, homepage } = input;
  if (description === undefined && keywords === undefined && homepage === undefined) return false;
  if (description !== undefined && !validText(description, 1024)) return false;
  if (keywords !== undefined && !validKeywords(keywords)) return false;
  return homepage === undefined || (typeof homepage === 'string' && httpsHomepage(homepage) === homepage);
}

function validText(value: unknown, limit: number): boolean {
  return typeof value === 'string' && boundedText(value, limit) === value;
}

function validKeywords(value: unknown): boolean {
  if (!Array.isArray(value) || value.length < 1 || value.length > 20) return false;
  return new Set(value).size === value.length && value.every(item => validText(item, 50));
}
