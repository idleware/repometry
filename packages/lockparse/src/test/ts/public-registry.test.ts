import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parse } from '../../main/ts/index.js';
import type { LockGraph } from '../../main/ts/index.js';

function publicRows(path: string, text: string, detectPublicRegistry = true): string[] {
  const graph = parse({ path, text, detectPublicRegistry });
  assert.ok(!('error' in graph), JSON.stringify(graph));
  return (graph as LockGraph).packages.filter(row => row.publicRegistry).map(row => row.name);
}

test('Yarn classic, Cargo, Composer, Mix and renv prove the public registry only from its recorded origin', () => {
  const yarn = `# yarn lockfile v1

a@^1.0.0:
  version "1.0.0"
  resolved "https://registry.yarnpkg.com/a/-/a-1.0.0.tgz#0000000000000000000000000000000000000000"

b@^1.0.0:
  version "1.0.0"
  resolved "https://registry.npmjs.org/b/-/b-1.0.0.tgz"

c@^1.0.0:
  version "1.0.0"
  resolved "https://npm.private.example/c/-/c-1.0.0.tgz"

d@^1.0.0:
  version "1.0.0"
  resolved "https://user:secret@registry.npmjs.org/d/-/d-1.0.0.tgz"
`;
  assert.deepEqual(publicRows('yarn.lock', yarn), ['a', 'b']);
  assert.deepEqual(publicRows('yarn.lock', yarn, false), []);
  const cargo = `version = 3

[[package]]
name = "a"
version = "1.0.0"
source = "registry+https://github.com/rust-lang/crates.io-index"

[[package]]
name = "b"
version = "1.0.0"
source = "sparse+https://index.crates.io/"

[[package]]
name = "c"
version = "1.0.0"
source = "sparse+https://cargo.private.example/index/"
`;
  assert.deepEqual(publicRows('Cargo.lock', cargo), ['a', 'b']);
  const composer = JSON.stringify({ packages: [
    { name: 'a/a', version: '1.0.0', dist: { type: 'zip', url: 'https://api.github.com/repos/a/a/zipball/1' },
      'notification-url': 'https://packagist.org/downloads/' },
    { name: 'b/b', version: '1.0.0', dist: { type: 'zip', url: 'https://repo.private.example/b.zip' },
      'notification-url': 'https://repo.private.example/downloads/' },
  ] });
  assert.deepEqual(publicRows('composer.lock', composer), ['a/a']);
  const mix = `%{
  "a": {:hex, :a, "1.0.0", "${'0'.repeat(64)}", [:mix], [], "hexpm", "${'1'.repeat(64)}"},
  "b": {:hex, :b, "1.0.0", "${'0'.repeat(64)}", [:mix], [], "hexpm:acme", "${'1'.repeat(64)}"},
}
`;
  assert.deepEqual(publicRows('mix.lock', mix), ['a']);
  const renv = (url: string) => JSON.stringify({ R: { Version: '4.3.0', Repositories: [{ Name: 'CRAN', URL: url }] }, Packages: {
    a: { Package: 'a', Version: '1.0.0', Source: 'Repository', Repository: 'CRAN' },
    b: { Package: 'b', Version: '1.0.0', Source: 'GitHub', RemoteRepo: 'b' },
  } });
  assert.deepEqual(publicRows('renv.lock', renv('https://cloud.r-project.org')), ['a']);
  assert.deepEqual(publicRows('renv.lock', renv('https://cran.private.example')), []);
});
