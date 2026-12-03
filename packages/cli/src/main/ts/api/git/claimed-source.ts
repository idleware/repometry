import { binaryProbeBytes } from '@repometry/core/internal/model/source.js';
import { FileLimitError, readBoundedFile, withRegularFile } from '../files/bounded.js';

export async function readClaimedFile(path: string, root: string, size: number | undefined, limit: number, claimed: boolean):
  Promise<{ readonly bytes?: Buffer; readonly oversized?: boolean }> {
  if (size === undefined || size <= limit) {
    try {
      return { bytes: await readBoundedFile(path, limit, root) };
    } catch (error) {
      if (!(error instanceof FileLimitError)) throw error;
    }
  }
  if (!claimed) return {};
  return withRegularFile(path, root, async file => {
    const head = Buffer.alloc(binaryProbeBytes);
    const { bytesRead } = await file.read(head, 0, binaryProbeBytes, 0);
    return { oversized: !head.subarray(0, bytesRead).includes(0) };
  });
}
