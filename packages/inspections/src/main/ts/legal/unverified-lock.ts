import { isRecord } from '@repometry/core/internal/inspection-plugin.js';

const packageMarkers: Readonly<Record<string, RegExp>> = {
  'poetry.lock': /^\[\[package\]\]\s*$/m,
  'go.sum': /^\S+\s+v\S+\s+h1:\S+/m,
  'Gemfile.lock': /^DEPENDENCIES\r?\n {2}\S/m,
  'pnpm-lock.yaml': /^(?:packages|snapshots):[ \t]*\r?\n(?:\s*\r?\n)* {2}\S/m,
  'yarn.lock': /^(?![#\s]|[^\r\n]*@workspace:)[^\r\n]*@[^\r\n]*:[ \t]*\r?$/m,
};

export function listsDependencies(name: string, text: string): boolean {
  if (name === 'Cargo.lock') return /^source\s*=\s*"|^dependencies\s*=\s*\[\s*"/m.test(text);
  if (name === 'uv.lock') return /^source\s*=\s*\{\s*(registry|git|url|path)\s*=|^dependencies\s*=\s*\[\s*\{/m.test(text);
  if (name !== 'Pipfile.lock') return packageMarkers[name]?.test(text) ?? false;
  const lock: unknown = JSON.parse(text);
  if (!isRecord(lock)) throw new Error('The Pipfile lock must contain a JSON object');
  return [lock.default, lock.develop].some(group => isRecord(group) && Object.keys(group).length > 0);
}
