import assert from 'node:assert/strict';
import { test } from 'node:test';
import { versionAssets } from '@repometry/report/internal/html/site/asset-versions.js';

const files = () => new Map<string, Buffer>([
  ['index.html', Buffer.from('<head><link rel="stylesheet" href="./styles.css">\n<script type="module" src="./viewer.js"></script></head>')],
  ['styles.css', Buffer.from('body {}')],
  ['viewer.js', Buffer.from("import { a } from './a.js';\nimport './side-effect.js';\nexport { b } from './b.js';\nfetch('./summary.json');\n")],
  ['a.js', Buffer.from("import { c } from './c.js';\nexport const a = c;\n")],
  ['b.js', Buffer.from('export const b = 1;\n')],
  ['c.js', Buffer.from('export const c = 1;\n')],
  ['side-effect.js', Buffer.from('globalThis.x = 1;\n')],
  ['unused.js', Buffer.from('export const unused = 1;\n')],
  ['summary.json', Buffer.from('{}')],
]);

test('the page preloads every module the viewer imports and its summary, so a static host serves them in one round trip', () => {
  const versioned = versionAssets(files());
  const html = versioned.get('index.html')!.toString('utf8');
  const preloads = [...html.matchAll(/<link rel="modulepreload" href="\.\/([\w.-]+)\?v=[a-f0-9]+">/g)].map(match => match[1]);
  assert.deepEqual(preloads.sort(), ['a.js', 'b.js', 'c.js', 'side-effect.js']);
  assert.match(html, /<link rel="preload" href="\.\/summary\.json\?v=[a-f0-9]+" as="fetch" crossorigin="anonymous">/);
  // The links come before the module script, and each URL is the versioned one the modules themselves request.
  assert.ok(html.indexOf('modulepreload') < html.indexOf('<script'));
  const viewer = versioned.get('viewer.js')!.toString('utf8');
  const aUrl = /'(\.\/a\.js\?v=[a-f0-9]+)'/.exec(viewer)![1]!;
  assert.ok(html.includes(`href="${aUrl}"`));
  assert.ok(viewer.includes(/href="(\.\/summary\.json\?v=[a-f0-9]+)"/.exec(html)![1]!));
});

test('a page without the viewer module gets no preloads', () => {
  const plain = new Map([['index.html', Buffer.from('<head></head>')], ['a.js', Buffer.from('export const a = 1;\n')]]);
  assert.equal(versionAssets(plain).get('index.html')!.toString('utf8'), '<head></head>');
});
