import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadPlugins } from '../../../main/ts/compose/load-plugins.js';

/** An official plugin package that runs only when listed in `plugins`, loaded as the config loads it. */
export async function optionalPlugin(name: string) {
  const [plugin] = await loadPlugins([name], process.cwd(), undefined);
  return plugin!;
}

/** The version of a workspace package, which an installed plugin reports as its own. */
export function workspaceVersion(directory: string): string {
  return (JSON.parse(readFileSync(resolve('..', directory, 'package.json'), 'utf8')) as { version: string }).version;
}
