import assert from 'node:assert/strict';
import { test } from 'node:test';
import { detect, parse } from '../../main/ts/index.js';

test('Gradle keeps resolved coordinates, native configurations and lockfile provenance', () => {
  const path = 'sub/buildscript-gradle.lockfile';
  const text = [
    '# Generated',
    'io.example:test:1.0.1=classpath, runtimeClasspath',
    'io.other:test:2.0.0=developmentOnly',
    'io.example:test:1.0.1=compileClasspath',
    'empty=annotationProcessor',
  ].join('\r\n');
  assert.equal(detect(path, text), 'gradle');
  assert.equal(detect('sub/build.gradle', text), undefined);
  const graph = parse({ path, text });
  assert.ok(!('error' in graph));
  assert.deepEqual(graph.packages, [
    { id: 'pkg:maven/io.example/test@1.0.1', name: 'test', version: '1.0.1', groups: ['classpath', 'runtimeClasspath', 'compileClasspath'],
      source: 'unknown', direct: 'unknown', line: 2, endLine: 2 },
    { id: 'pkg:maven/io.other/test@2.0.0', name: 'test', version: '2.0.0', groups: ['developmentOnly'],
      source: 'unknown', direct: 'unknown', line: 3, endLine: 3 },
  ]);
  assert.deepEqual(graph.losses, ['edges', 'roots', 'direct', 'licenses']);
});

test('Gradle handles empty configurations and rejects malformed coordinates', () => {
  const path = 'gradle.lockfile';
  const empty = parse({ path, text: 'empty=\n' });
  assert.ok(!('error' in empty));
  assert.deepEqual(empty.packages, []);
  for (const text of ['invalid', 'x:y:3.0=', 'x:y:3.0=,main', 'x:y=classpath', 'empty=,', 'x:y:3.0=dev=test']) {
    assert.ok('error' in parse({ path, text }));
  }
});
