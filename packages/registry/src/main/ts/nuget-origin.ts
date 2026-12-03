import { readXml } from '@repometry/core/internal/model/xml.js';

const publicSource = 'https://api.nuget.org/v3/index.json';

/** A single repository config must clear inherited sources and name one unambiguous HTTPS feed. */
export function hasNuGetOrigin(manifests: Readonly<Record<string, string>> | undefined, unavailable: readonly string[] | undefined,
  mirror: URL | undefined): boolean {
  if (unavailable?.some(isNuGetConfig)) return false;
  const configs = Object.entries(manifests ?? {}).filter(([path]) => isNuGetConfig(path));
  if (configs.length !== 1) return false;
  const configsText = configs[0]![1];
  let clears = 0;
  let sections = 0;
  const sources: string[] = [];
  let ambiguous = false;
  try {
    readXml(configsText, 'configuration', (_line, reason) => { throw new Error(reason); }, {
      open(name, attributes, parents) {
        if (parents.length === 1 && (name === 'disabledPackageSources' || name === 'packageSourceMapping')) ambiguous = true;
        if (parents.length === 1 && name === 'packageSources') sections++;
        if (parents.length !== 2 || parents[1] !== 'packageSources') return;
        if (name === 'clear' && sources.length === 0) clears++;
        else if (name === 'add' && attributes.get('key')) sources.push(attributes.get('value') ?? '');
        else ambiguous = true;
      },
      close: () => {},
      text: () => {},
    });
    if (ambiguous || sections !== 1 || clears !== 1 || sources.length !== 1) return false;
    const source = new URL(sources[0]!);
    return !source.username && !source.password && !source.search && !source.hash
      && (source.href === publicSource || mirror !== undefined && source.origin === mirror.origin);
  } catch {
    return false;
  }
}

function isNuGetConfig(path: string): boolean {
  return path.slice(path.lastIndexOf('/') + 1).toLowerCase() === 'nuget.config';
}
