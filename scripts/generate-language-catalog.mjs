import { readFile, writeFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const read = async path => JSON.parse(await readFile(new URL(path, root), 'utf8'));
const { workspaces } = await read('package.json');
const catalog = await read('scripts/unmeasured-file-types.json');
const experimental = new Set([
  '@repometry/language-c', '@repometry/language-cpp',
  '@repometry/language-groovy', '@repometry/language-fsharp', '@repometry/language-julia',
  '@repometry/language-fortran', '@repometry/language-pascal',
  '@repometry/language-objc', '@repometry/language-powershell', '@repometry/language-erlang',
]);

for (const workspace of workspaces.filter(path => path.startsWith('packages/language-'))) {
  const { name } = await read(workspace + '/package.json');
  const { default: manifest } = await import(name);
  for (const { id, label, color, syntax, include, exactNames = [] } of manifest.languages) {
    const defaultEnabled = manifest.include?.length !== 0;
    const extensions = defaultEnabled ? include.flatMap(pattern => /^\*\*\/\*(\.[a-z0-9]+)$/i.exec(pattern)?.[1] ?? []) : [];
    const names = [...new Set([...exactNames, ...include.flatMap(pattern => /^\*\*\/([^*?{}[\]\/]+)$/.exec(pattern)?.[1] ?? [])])];
    catalog.push({ id, label, color, package: name, ...(experimental.has(name) ? { experimental: true } : {}),
      ...(extensions.length ? { extensions } : {}), ...(names.length && defaultEnabled ? { exactNames: names } : {}), syntax });
  }
}

const output = '[\n' + catalog.sort((a, b) => a.id.localeCompare(b.id)).map(row => '  ' + JSON.stringify(row)).join(',\n') + '\n]\n';
const destination = new URL('packages/report/src/main/resources/language-catalog.json', root);
if (!process.argv.includes('--check')) await writeFile(destination, output, 'utf8');
else if (await readFile(destination, 'utf8') !== output) {
  throw new Error('The language catalogue is stale. Run node scripts/generate-language-catalog.mjs after building the workspaces.');
}
