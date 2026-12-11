import { textLineCount } from '@repometry/core/internal/model/snapshot.js';
import { binaryProbeBytes } from '@repometry/core/internal/model/source.js';
import { isGeneratedSource } from '@repometry/core/internal/profile/exclusions.js';
import { GeneratedAttributes } from './generated-attributes.js';

export interface BlobRequest {
  readonly id: string;
  readonly estimatedBytes: number;
  readonly contents: boolean;
  readonly head?: true;
}

interface BlobFacts {
  readonly lines: number | null;
  readonly bytes?: Buffer;
  readonly head?: Buffer;
}

type ReadBlobs = (ids: readonly string[]) => Promise<ReadonlyMap<string, Buffer>>;

export const gitBlobBatchBytes = 64 * 1024 * 1024;

/** Keeps only inventory facts and requested bytes from the preceding snapshot. */
export class GitBlobHistory {
  readonly generatedAttributes = new GeneratedAttributes();
  private previous = new Map<string, BlobFacts>();
  // Facts that depend only on a blob's bytes, which its object ID names, as answered for the last two snapshots.
  private factsBefore = new Map<string, boolean>();
  private factsNow = new Map<string, boolean>();
  // The snapshot copies of the last snapshot by path, and those handed out for the current one.
  private copiesBefore = new Map<string, Buffer>();
  private copiesNow = new Map<string, Buffer>();

  constructor(private readonly maxBatchBytes = gitBlobBatchBytes) {}

  async read(requests: readonly BlobRequest[], read: ReadBlobs): Promise<ReadonlyMap<string, BlobFacts>> {
    const current = new Map<string, BlobFacts>();
    const missing = this.missingRequests(requests, current);
    for (const batch of blobBatches(missing, this.maxBatchBytes)) await readBatch(batch, read, current);
    this.previous = current;
    this.factsBefore = this.factsNow;
    this.factsNow = new Map();
    this.copiesBefore = this.copiesNow;
    this.copiesNow = new Map();
    return current;
  }

  /**
   * A copy of a blob's bytes for one file of the current snapshot, independent of the bytes this history keeps. The copy the
   * last snapshot had for the path is handed out again while it still holds exactly these bytes, so an unchanged file costs a
   * comparison instead of an allocation; a copy an inspector changed fails the comparison and is replaced.
   */
  snapshotCopy(path: string, bytes: Buffer): Buffer {
    if (this.copiesNow.has(path)) return Buffer.from(bytes);
    const kept = this.copiesBefore.get(path);
    const copy = kept !== undefined && kept.equals(bytes) ? kept : Buffer.from(bytes);
    this.copiesNow.set(path, copy);
    return copy;
  }

  /** Whether the blob with this ID and these bytes is generated text, decided once while consecutive snapshots hold it. */
  isGenerated(id: string, bytes: Uint8Array): boolean {
    const key = `generated:${id}`;
    return this.known(key) ?? this.remember(key, isGeneratedSource(bytes));
  }

  /** Whether the blob with this ID is binary, probed once while consecutive snapshots hold it. */
  async isBinary(id: string, probe: () => Promise<boolean>): Promise<boolean> {
    const key = `binary:${id}`;
    return this.known(key) ?? this.remember(key, await probe());
  }

  private known(key: string): boolean | undefined {
    const value = this.factsNow.get(key) ?? this.factsBefore.get(key);
    if (value !== undefined) this.factsNow.set(key, value);
    return value;
  }

  private remember(key: string, value: boolean): boolean {
    this.factsNow.set(key, value);
    return value;
  }

  private missingRequests(requests: readonly BlobRequest[], current: Map<string, BlobFacts>): BlobRequest[] {
    const missing: BlobRequest[] = [];
    for (const request of requests) {
      const facts = this.previous.get(request.id);
      if (!facts || (request.contents && facts.bytes === undefined) || (request.head && facts.head === undefined && facts.bytes === undefined)) {
        missing.push(request);
      } else {
        current.set(request.id, retainedFacts(facts.lines, request, facts.bytes, facts.head));
      }
    }
    return missing;
  }
}

async function readBatch(requests: readonly BlobRequest[], read: ReadBlobs, current: Map<string, BlobFacts>): Promise<void> {
  const blobs = await read(requests.map(({ id }) => id));
  for (const request of requests) {
    const { id, contents } = request;
    const bytes = blobs.get(id);
    if (!bytes) throw new Error(`Git blob unavailable: ${id}`);
    current.set(id, retainedFacts(textLineCount(bytes), request, contents ? Buffer.from(bytes) : bytes));
  }
}

function retainedFacts(lines: number | null, request: BlobRequest, bytes: Buffer | undefined, head?: Buffer): BlobFacts {
  if (request.contents) return { lines, bytes };
  if (!request.head) return { lines };
  return { lines, head: head ?? Buffer.from(bytes!.subarray(0, binaryProbeBytes)) };
}

function* blobBatches(requests: readonly BlobRequest[], maxBytes: number): Generator<readonly BlobRequest[]> {
  let batch: BlobRequest[] = [];
  let estimatedBytes = 0;
  for (const request of requests) {
    if (batch.length && estimatedBytes + request.estimatedBytes > maxBytes) {
      yield batch;
      batch = [];
      estimatedBytes = 0;
    }
    batch.push(request);
    estimatedBytes += request.estimatedBytes;
  }
  if (batch.length) yield batch;
}
