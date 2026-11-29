import type { Distribution } from '../compose/distribution.js';

const candidates = [
  ['all', '@repometry/all/internal/distribution'],
  ['repometry', 'repometry/internal/distribution'],
] as const;

export interface CliDistribution {
  readonly name: 'cli' | (typeof candidates)[number][0];
  readonly distribution?: Distribution;
}

export async function installedDistribution(): Promise<CliDistribution> {
  for (const [name, specifier] of candidates) {
    let entry: string;
    try {
      entry = import.meta.resolve(specifier);
    } catch (error) {
      // A distribution may be absent or predate the optional entry point.
      if (error instanceof Error && 'code' in error
        && (error.code === 'ERR_MODULE_NOT_FOUND' || error.code === 'ERR_PACKAGE_PATH_NOT_EXPORTED')) continue;
      throw error;
    }
    const { default: distribution } = await import(entry) as { default: Distribution };
    return { name, distribution };
  }
  return { name: 'cli' };
}
