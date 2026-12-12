import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { deserialize } from 'node:v8';
import { MessageChannel, Worker } from 'node:worker_threads';
import { definitions } from '@repometry/core/internal/model/measurement.js';
import { LocalReportStore } from '../../main/ts/json/store/local-store.js';
import { reportSchema } from '../../main/ts/json/validation/report.js';
import type { InspectionAsset } from '../../main/ts/json/wire/inspection-details-model.js';

test('a delayed export lookup notification cannot assign JavaScript syntax to a JSON file', { timeout: 10_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'repometry-lookup-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const spool = join(directory, 'spool');
  await mkdir(spool);
  const storePath = join(directory, 'store');
  const store = new LocalReportStore(storePath);
  const subject = { kind: 'commit', id: 'a'.repeat(40) } as const;
  await store.save({ schema: reportSchema, subject, generatedAt: '2026-01-01T00:00:00Z', appliedConfig: { profile: 'fixture' },
    definitions: { [definitions.lines]: 'Physical lines' }, status: 'complete', scope: { files: 2, parsed: 2 }, diagnostics: [],
    measurements: ['a.js', 'b.json'].map(path => ({ definition: definitions.lines, target: 'file', path, value: 1 })) });

  const { port1, port2 } = new MessageChannel();
  const signal = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
  const done = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
  const javascript = { lineComments: ['//'] };
  let previousSequence: number | undefined;
  let staleSent = false;
  port1.on('message', ({ sequence, kind, key }: { sequence?: number; kind: string; key: string }) => {
    if (kind === 'syntax' && key === 'json') {
      // Queue the old reply and notify before publishing the response for the current request.
      port1.postMessage({ sequence: previousSequence, value: javascript });
      Atomics.notify(signal, 0);
      staleSent = true;
    }
    const value = kind === 'id' ? (key.endsWith('.json') ? 'json' : 'javascript')
      : key === 'javascript' ? javascript : undefined;
    port1.postMessage({ sequence, value });
    Atomics.store(signal, 0, sequence ?? 1);
    Atomics.notify(signal, 0);
    previousSequence = sequence;
  });
  const worker = new Worker(new URL('../../main/ts/html/site/local-export-worker.js', import.meta.url), {
    workerData: { directory: storePath, staging: directory, spool, subjects: [subject], catalog: [], syntax: true, lookup: port2, signal, done },
    transferList: [port2], execArgv: [],
  });
  t.after(async () => {
    port1.close();
    await worker.terminate();
  });
  await once(worker, 'message');
  assert.ok(staleSent);
  const { inspection } = deserialize(await readFile(join(spool, subject.id))) as InspectionAsset;
  const languages = new Map(inspection.metrics.languages?.map(language => [language.id, language.syntax]));
  assert.deepEqual(languages.get('javascript'), javascript);
  assert.ok(languages.has('json'));
  assert.equal(languages.get('json'), undefined);
});
