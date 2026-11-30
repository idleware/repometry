import { projectMetadata, rootManifestPriority } from '@repometry/core/internal/model/project-metadata.js';
import type { ProjectMetadata } from '@repometry/core/internal/model/project-metadata.js';
import { comparePaths } from '@repometry/core/internal/model/snapshot.js';
import { isClaimedText } from '@repometry/core/internal/model/source.js';
import type { SourceFile } from '@repometry/core/internal/model/source.js';
import { readXml } from '@repometry/core/internal/model/xml.js';

const utf8 = new TextDecoder('utf-8', { fatal: true });

export async function readProjectManifest(files: readonly SourceFile[]): Promise<ProjectMetadata | undefined> {
  const candidates = files.flatMap(file => {
    const priority = rootManifestPriority(file.path);
    return priority === undefined || !isClaimedText(file.bytes) ? [] : [{ file, priority }];
  }).sort((left, right) => left.priority - right.priority || comparePaths(left.file.path, right.file.path));
  for (const { file: { path, bytes } } of candidates) {
    try {
      const entry = projectMetadata(path, await manifestFields(path, utf8.decode(bytes)));
      if (entry !== undefined) return entry;
    } catch {
      // Malformed or unavailable optional metadata leaves the next manifest eligible.
    }
  }
  return undefined;
}

async function manifestFields(path: string, text: string): Promise<unknown> {
  if (path === 'package.json' || path === 'composer.json') return JSON.parse(text) as unknown;
  if (path === 'pyproject.toml' || path === 'Cargo.toml') {
    const { readTomlTable } = await import('@repometry/lockparse');
    const python = path === 'pyproject.toml';
    const table = readTomlTable(text, python ? 'project' : 'package');
    const urls = table?.get('urls');
    const homepage = python && urls instanceof Map ? [...urls]
      .find(([label]) => typeof label === 'string' && label.toLowerCase() === 'homepage')?.[1] : table?.get('homepage');
    return { description: table?.get('description'), keywords: table?.get('keywords'), homepage };
  }
  return path === 'pom.xml' ? pomFields(text) : gemspecFields(text);
}

function pomFields(text: string) {
  const fields = { description: '', url: '' };
  readXml(text, 'project', (line, reason) => { throw new Error('Invalid POM at line ' + line + ': ' + reason); }, {
    open() {},
    close() {},
    text(value, parents) {
      const field = parents[1];
      if (parents.length === 2 && (field === 'description' || field === 'url')) fields[field] += value;
    },
  });
  return { description: fields.description, homepage: fields.url };
}

function gemspecFields(text: string) {
  const fields = new Map<string, string>();
  const declarations = /^[ \t]*[A-Za-z_]\w*\.(description|summary|homepage)[ \t]*=[ \t]*(?:'((?:[^'\\\r\n]|\\['\\])*)'|"((?:[^"\\\r\n]|\\["\\])*)")[ \t]*(?:#[^\r\n]*)?$/gm;
  for (const [, field, single, double] of text.matchAll(declarations)) {
    if (double !== undefined && /#[{@$]/.test(double)) continue;
    fields.set(field!, (single ?? double!).replace(/\\(['"\\])/g, '$1'));
  }
  return { description: fields.get('description') ?? fields.get('summary'), homepage: fields.get('homepage') };
}
