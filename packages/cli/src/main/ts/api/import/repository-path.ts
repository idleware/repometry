import { isAbsolute, relative, resolve, sep } from 'node:path';

export function repositoryPath(root: string, path: string): string | null {
  if (/[\0\r\n]/.test(path)) return null;
  const result = relative(root, resolve(root, path));
  if (result === '' || isAbsolute(result) || result === '..' || result.startsWith(`..${sep}`)) return null;
  return result.split(sep).join('/');
}
