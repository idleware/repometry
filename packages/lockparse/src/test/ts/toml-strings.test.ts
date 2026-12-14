import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readTomlTable } from '../../main/ts/index.js';

const read = (value: string): unknown => readTomlTable('[t]\nv = ' + value, 't')?.get('v');

test('TOML Unicode escapes decode to the scalar they name', () => {
  assert.equal(read('"caf\\u00e9"'), 'café');
  assert.equal(read('"\\U0001F600"'), '\u{1F600}');
});

test('TOML Unicode escapes that name a surrogate are rejected', () => {
  for (const escape of ['\\ud800', '\\uDFFF', '\\U0000d83d']) {
    assert.throws(() => read('"' + escape + '"'), /Invalid TOML Unicode escape/, escape);
  }
});

test('TOML basic strings reject unknown escapes and a line continuation outside multiline strings', () => {
  assert.throws(() => read('"a\\qb"'), /Invalid TOML escape/);
  assert.throws(() => read('"a\\\nb"'), /Invalid TOML escape/);
});

test('TOML multiline strings drop the first newline and join continued lines', () => {
  assert.equal(read('"""\nline one\\\n   line two"""'), 'line one' + 'line two');
  assert.equal(read("'''\nraw \\n text'''"), 'raw \\n text');
});

test('TOML strings that never close are errors, not empty values', () => {
  for (const text of ['"open', "'open\nnext = 1", '"""open\nstill', '"closing\\"']) {
    assert.throws(() => read(text), /Unterminated TOML string/, text);
  }
});

test('TOML multiline strings keep up to two quotes before the closing delimiter', () => {
  assert.equal(read('"""say "hi""""'), 'say "hi"');
  assert.equal(read("'''it''''"), "it'");
});
