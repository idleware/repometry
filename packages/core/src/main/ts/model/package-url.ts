// OSV names from advisory records, mapped to their Package URL types.
const osvTypes = new Map([
  ['npm', 'npm'], ['crates.io', 'cargo'], ['PyPI', 'pypi'], ['RubyGems', 'gem'], ['Packagist', 'composer'],
  ['Go', 'golang'], ['Maven', 'maven'], ['NuGet', 'nuget'], ['Pub', 'pub'], ['Hex', 'hex'], ['SwiftURL', 'swift'],
]);

export function packageUrl(type: string, name: string): string | undefined {
  if (name.length > 512 || /[\s\\\u0000-\u001f\u007f]/u.test(name) || !name) return undefined;
  if (type === 'maven') name = name.replace(':', '/');
  if (type === 'pypi') name = name.toLowerCase().replace(/[-_.]+/g, '-');
  if (type === 'cargo') name = name.toLowerCase().replaceAll('_', '-');
  if (type === 'nuget') name = name.toLowerCase();
  const parts = name.split('/');
  if (parts.some(part => !part || part === '.' || part === '..' || !/^@?[a-zA-Z0-9_+.-]+$/.test(part))) return undefined;
  return `pkg:${type}/${parts.map(encodeURIComponent).join('/')}`;
}

export function osvPackageUrl(ecosystem: string, name: string): string | undefined {
  const type = osvTypes.get(ecosystem);
  return type === undefined ? undefined : packageUrl(type, name);
}

export function versionedPackageUrl(base: string, version: string | undefined): string | undefined {
  if (!version || version.length > 256 || !/^[a-zA-Z0-9][a-zA-Z0-9._+:-]*$/.test(version)) return undefined;
  return base + '@' + encodeURIComponent(version);
}
