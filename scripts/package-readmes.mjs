// Writes the README every published workspace ships to npm: the logo, the slogan, the package's own description from its
// package.json, and how to install and turn it on. The three distributions ship the repository README instead.
// Run by the root build before the workspaces build; the files are build output and stay out of Git.
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const distributions = new Set(['@repometry/cli', 'repometry', '@repometry/all']);
const read = async (dir) => JSON.parse(await readFile(join(root, dir, 'package.json'), 'utf8'));
const { workspaces } = await read('.');
const manifests = await Promise.all(workspaces.map(async (dir) => ({ dir, manifest: await read(dir) })));
const bundled = (name) => [...distributions].filter((dist) => {
  const found = manifests.find(({ manifest }) => manifest.name === dist);
  return found && Object.hasOwn(found.manifest.dependencies ?? {}, name);
});

const header = `<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/idleware/repometry/master/.github/assets/readme-header-dark.svg">
    <img src="https://raw.githubusercontent.com/idleware/repometry/master/.github/assets/readme-header-light.svg" alt="repometry" width="287" height="48">
  </picture>
</h1>

<p align="center">Track repository metrics without SaaS</p>
`;

const fence = (lang, text) => '```' + lang + '\n' + text + '\n```';

function install(name) {
  const id = name.slice('@repometry/'.length);
  const plugin = id.startsWith('language-') || id.startsWith('lint-') || ['advisories', 'registry', 'actions-security', 'dockerfile'].includes(id);
  if (!plugin) return fence('sh', `npm install ${name}`);
  const lines = [fence('sh', `npm install --save-dev @repometry/cli ${name}`), 'Turn it on in `repometry.config.json`:',
    fence('json', `{ "plugins": ["${name}"] }`)];
  const dists = bundled(name);
  if (dists.length && id.startsWith('language-')) lines.push(`Already included in ${dists.filter((dist) => dist !== '@repometry/cli').map((dist) => '`' + dist + '`').join(' and ')}.`);
  else if (dists.length) lines.push(`\`@repometry/all\` carries it, off until listed in \`plugins\`.`);
  return lines.join('\n\n');
}

for (const { dir, manifest } of manifests) {
  if (manifest.private || distributions.has(manifest.name)) continue;
  const text = [header, `${manifest.description ?? manifest.name}.`.replace(/\.\.$/, '.'), '## Install', install(manifest.name)].join('\n') + '\n';
  await writeFile(join(root, dir, 'README.md'), text.replace(/\n(## Install)\n/, '\n\n$1\n\n'));
}
