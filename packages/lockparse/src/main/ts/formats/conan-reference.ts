import type { LockPackage } from '../model.js';

export interface ConanReference {
  readonly name: string;
  readonly version: string;
  readonly user?: string;
  readonly channel?: string;
  readonly revision?: string;
}

export function recipe(value: unknown): ConanReference {
  if (typeof value !== 'string') throw new Error('Expected a Conan recipe reference');
  const match = /^([A-Za-z0-9_.+-]+)\/([A-Za-z0-9_.+-]+)(?:@([A-Za-z0-9_.+-]+)(?:\/([A-Za-z0-9_.+-]+))?)?(?:#([A-Za-z0-9_.+-]+)(?:%\d+(?:\.\d+)?)?)?$/.exec(value);
  if (!match) throw new Error('Invalid Conan recipe reference');
  return { name: match[1]!, version: match[2]!, user: match[3], channel: match[4], revision: match[5] };
}

export function binaryField(value: unknown): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' || !/^[A-Za-z0-9_.+-]+$/.test(value)) throw new Error('Invalid Conan binary pin');
  return value;
}

export function coordinate(
  { name, version, user, channel, revision }: ConanReference,
  packageId?: string,
  packageRevision?: string,
): Pick<LockPackage, 'id' | 'name' | 'version'> {
  const qualifiers = new URLSearchParams();
  if (channel !== undefined) qualifiers.set('channel', channel);
  if (packageId !== undefined) qualifiers.set('package_id', packageId);
  if (packageRevision !== undefined) qualifiers.set('prev', packageRevision);
  if (revision !== undefined) qualifiers.set('rrev', revision);
  if (user !== undefined) qualifiers.set('user', user);
  const query = qualifiers.toString();
  const id = 'pkg:conan/' + encodeURIComponent(name) + '@' + encodeURIComponent(version) + (query === '' ? '' : '?' + query);
  return { id, name, version };
}
