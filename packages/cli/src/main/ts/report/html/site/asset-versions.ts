import { digest } from '@repometry/core/internal/model/snapshot.js';

/** A module's version includes the URLs of the dependencies it loads. */
export function versionAssets(files: Map<string, Buffer>): Map<string, Buffer> {
  const versions = new Map<string, string>();
  const active = new Set<string>();
  const url = (name: string): string => './' + name + '?v=' + version(name);

  function version(name: string): string {
    const cached = versions.get(name);
    if (cached !== undefined) return cached;
    if (active.has(name)) throw new Error('Circular viewer asset reference: ' + name);
    active.add(name);
    const bytes = files.get(name)!;
    const content = name.endsWith('.js') ? versionModule(bytes) : bytes;
    const hash = digest(content);
    files.set(name, content);
    active.delete(name);
    versions.set(name, hash);
    return hash;
  }

  function versionModule(bytes: Buffer): Buffer {
    const text = bytes.toString('utf8');
    return Buffer.from(text.replace(/(["'])\.\/([\w.-]+\.(?:js|css|json))\1/g, (literal, quote: string, name: string) =>
      files.has(name) ? quote + url(name) + quote : literal));
  }

  for (const name of files.keys()) if (name.endsWith('.js')) version(name);
  const index = files.get('index.html');
  if (index) {
    const html = index.toString('utf8').replace(/\b(src|href)="\.\/([\w.-]+\.(?:js|css|json))"/g, (attribute, key: string, name: string) =>
      files.has(name) ? key + '="' + url(name) + '"' : attribute);
    files.set('index.html', Buffer.from(html));
  }
  return files;
}
