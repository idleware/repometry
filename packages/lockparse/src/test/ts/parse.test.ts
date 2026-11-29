import assert from 'node:assert/strict';
import { test } from 'node:test';
import { detect, formats, parse } from '../../main/ts/index.js';

test('The format catalog is immutable and detects every registered basename', () => {
  assert.ok(Object.isFrozen(formats));
  for (const { id, files } of formats) {
    assert.ok(Object.isFrozen(files));
    for (const file of files) {
      assert.equal(detect('some/project/' + file, ''), id);
      assert.equal(detect('some/project/' + file + '.bak', ''), undefined);
    }
  }
  assert.equal(new Set(formats.map(format => format.id)).size, formats.length);
});

test('Malformed text returns a graph or error value across every reader', () => {
  let seed = 91;
  const alphabet = 'aAZq0:!/\n\r. {}"\\+=\t#[_]123-@%';
  for (const format of formats) {
    const path = format.files[0]!;
    for (let limit = 0; limit <= 128; limit += 4) {
      let text = '';
      for (let index = 0; index < limit; index++) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        text += alphabet[seed % alphabet.length];
      }
      const result = parse({ path, text });
      if ('error' in result) assert.equal(result.error.code, 'invalid-input');
      else assert.equal(result.format, format.id);
    }
  }
});
