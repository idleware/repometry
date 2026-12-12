import { crc32, inflateRawSync } from 'node:zlib';

export interface ZipEntry {
  readonly name: string;
  read(): Buffer;
}

class InvalidZip extends Error {
  constructor() { super('Invalid zip file'); }
}

function check(condition: boolean): asserts condition {
  if (!condition) throw new InvalidZip();
}

function endOfDirectory(bytes: Buffer): number {
  // The end record is 22 bytes plus a comment of at most 65,535 bytes.
  for (let offset = bytes.length - 22; offset >= Math.max(0, bytes.length - 65_557); offset--) {
    if (bytes.readUInt32LE(offset) === 0x06054b50) return offset;
  }
  throw new InvalidZip();
}

/**
 * Lists the entries named by the central directory, reading none. Only stored and deflated entries are accepted, and
 * the declared sizes of the entries that `include` selects must stay within `limit` in total.
 */
export function zipEntries(bytes: Buffer, limit: number, include: (name: string) => boolean): readonly ZipEntry[] {
  const end = endOfDirectory(bytes);
  const count = bytes.readUInt16LE(end + 10);
  let offset = bytes.readUInt32LE(end + 16);
  check(offset + bytes.readUInt32LE(end + 12) <= end);
  const entries: ZipEntry[] = [];
  let total = 0;
  for (let index = 0; index < count; index++) {
    check(offset + 46 <= end && bytes.readUInt32LE(offset) === 0x02014b50);
    const flags = bytes.readUInt16LE(offset + 8);
    const method = bytes.readUInt16LE(offset + 10);
    const crc = bytes.readUInt32LE(offset + 16);
    const packed = bytes.readUInt32LE(offset + 20);
    const size = bytes.readUInt32LE(offset + 24);
    const nameLength = bytes.readUInt16LE(offset + 28);
    const local = bytes.readUInt32LE(offset + 42);
    const name = bytes.toString('utf8', offset + 46, offset + 46 + nameLength);
    offset += 46 + nameLength + bytes.readUInt16LE(offset + 30) + bytes.readUInt16LE(offset + 32);
    check(offset <= end);
    if (!include(name)) continue;
    // Encrypted entries and ZIP64 sizes are not part of a plain export.
    check((flags & 1) === 0 && (method === 0 || method === 8) && packed !== 0xffffffff && size !== 0xffffffff);
    total += size;
    if (total > limit) throw new RangeError('Zip contents exceed the limit');
    entries.push({ name, read: () => entry(bytes, { local, method, packed, size, crc }) });
  }
  return entries;
}

function entry(bytes: Buffer, { local, method, packed, size, crc }: Readonly<Record<'local' | 'method' | 'packed' | 'size' | 'crc', number>>): Buffer {
  check(local + 30 <= bytes.length && bytes.readUInt32LE(local) === 0x04034b50);
  const start = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
  check(start + packed <= bytes.length);
  const data = bytes.subarray(start, start + packed);
  let content: Buffer;
  try {
    content = method === 0 ? data : inflateRawSync(data, { maxOutputLength: Math.max(1, size) });
  } catch {
    throw new InvalidZip();
  }
  check(content.length === size && crc32(content) === crc);
  return content;
}
