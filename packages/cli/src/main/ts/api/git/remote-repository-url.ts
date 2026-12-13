export interface RemoteRepository {
  readonly url: string;
  readonly cacheKey: readonly string[];
}

const scheme = /^[a-z][a-z\d+.-]*:\/\//i;
const scp = /^([a-z0-9._-]+)@([a-z0-9.-]+|\[[a-f0-9:]+\]):([^\s]+)$/i;
const pathPart = /^[\p{L}\p{M}\p{N}_.~-]+$/u;
const reserved = /^(?:\.git|con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

export function isRepositoryUrl(value: string): boolean {
  return scheme.test(value) || /^(?:https?|ssh|file|git|ftp):/i.test(value) || /^[^/\\:]+::/.test(value) || /^[^/\\:@]+@[^/\\:]+:/.test(value);
}

/** Return undefined for a filesystem target and reject unsupported Git transports. */
export function parseRepositoryUrl(value: string): RemoteRepository | undefined {
  if (value.startsWith('-')) throw invalidUrl();
  if (!isRepositoryUrl(value)) return undefined;
  if (/[\s\x00-\x1f\x7f\\]/.test(value)) throw invalidUrl();
  try {
    const parsed = remotePath(value);
    const host = parsed.host.replace(/[:\[\]]/g, '_');
    const path = parsed.path;
    const parts = path.split('/').map(decodeURIComponent);
    const last = parts.length - 1;
    parts[last] = parts[last]!.replace(/\.git$/, '');
    if (!validHost(host) || parts[0]?.startsWith('-') || !parts.every(validPart)) throw invalidUrl();
    return { url: value, cacheKey: [host, ...parts] };
  } catch {
    throw invalidUrl();
  }
}

function remotePath(value: string): { host: string; path: string } {
  const shorthand = scp.exec(value);
  if (shorthand) {
    if (shorthand[1]!.startsWith('-')) throw invalidUrl();
    return { host: new URL('ssh://' + shorthand[2]).hostname.toLowerCase(), path: shorthand[3]!.replace(/^\//, '') };
  }
  const match = /^(https|ssh):\/\/[^/]+\/(.+)$/i.exec(value);
  if (!match) throw invalidUrl();
  const url = new URL(value);
  if (!url.hostname || url.password || (url.protocol === 'https:' && url.username)) throw invalidUrl();
  if (url.search || url.hash) throw invalidUrl();
  if (url.username && !/^[a-z0-9._][a-z0-9._-]*$/i.test(decodeURIComponent(url.username))) throw invalidUrl();
  return { host: url.hostname.toLowerCase() + (url.port ? '-' + url.port : ''), path: match[2]! };
}

function validHost(host: string): boolean {
  return !host.startsWith('-') && /^[a-z\d._-]+$/i.test(host) && validPart(host);
}

function validPart(part: string): boolean {
  return pathPart.test(part) && !part.endsWith('.') && !reserved.test(part);
}

function invalidUrl(): Error {
  return new Error('Use a folder or an HTTPS or SSH Git URL. Use Git credentials for authentication.');
}
