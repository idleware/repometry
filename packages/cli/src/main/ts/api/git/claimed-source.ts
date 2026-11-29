import { lstat, open, readFile } from 'node:fs/promises';
import { binaryProbeBytes } from '@repometry/core/internal/model/source.js';

export async function readClaimedFile(path: string, size: number | undefined, limit: number, claimed: boolean):
  Promise<{ readonly bytes?: Buffer; readonly oversized?: boolean }> {
  if ((size ?? (await lstat(path)).size) > limit) return { oversized: claimed && !await isBinaryHead(path) };
  const bytes = await readFile(path);
  return bytes.length <= limit ? { bytes } : { oversized: claimed && !bytes.subarray(0, binaryProbeBytes).includes(0) };
}

/** Whether the start of a file holds a NUL byte, without reading the rest. */
async function isBinaryHead(path: string): Promise<boolean> {
  const handle = await open(path, 'r');
  try {
    const head = Buffer.alloc(binaryProbeBytes);
    const { bytesRead } = await handle.read(head, 0, binaryProbeBytes, 0);
    return head.subarray(0, bytesRead).includes(0);
  } finally {
    await handle.close();
  }
}
