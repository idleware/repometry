import { bundledPlugin, pluginManifestSchema } from '@repometry/core/internal/engine/plugin-manifest.js';
import type { SourceContext, SourcePlugin, SourceProvider } from '@repometry/core/internal/ports/source-provider.js';
import type { SourceLocator } from '@repometry/core/internal/model/source-locator.js';

function sourcePlugin(id: string, locate: SourceProvider['locate'], repository?: SourceProvider['repository']): SourcePlugin {
  return { ...bundledPlugin({
    schema: pluginManifestSchema, id, version: '1.0.0', category: 'source',
    create: () => ({ operations: [], produces: [{ contract: 'repometry.source-locator/v1', persistence: 'transient' }] }),
  }), locate, ...(repository && { repository }) };
}

export const localSource = sourcePlugin('local', () => ({ provider: 'local', url: './sources/{revision}/{path}' }));

export const githubSource = sourcePlugin('github', (context): SourceLocator | undefined => {
  const project = forgeProject(context, 'github.com', context.env.GITHUB_REPOSITORY, context.env.GITHUB_SERVER_URL, 2);
  if (!project) return undefined;
  const { origin, path } = project;
  const url = origin === 'https://github.com' ? `https://raw.githubusercontent.com/${path}/{revision}/{path}`
    : `${origin}/${path}/raw/{revision}/{path}`;
  return { provider: 'github', url, web: `${origin}/${path}/blob/{revision}/{path}#L{line}` };
}, ({ web }) => /([^/]+\/[^/]+)\/blob\/\{revision\}/.exec(web ?? '')?.[1]);

export const gitlabSource = sourcePlugin('gitlab', (context): SourceLocator | undefined => {
  const project = forgeProject(context, 'gitlab.com', context.env.CI_PROJECT_PATH, context.env.CI_SERVER_URL);
  if (!project) return undefined;
  const { origin, path } = project;
  return { provider: 'gitlab', url: `${origin}/api/v4/projects/${encodeURIComponent(path)}/repository/files/{path:component}/raw?ref={revision}`,
    web: `${origin}/${path}/-/blob/{revision}/{path}#L{line}` };
  // The API address holds the whole group path, apart from any path the server itself is under.
}, ({ url }) => /\/api\/v4\/projects\/([^/]+)\/repository\//.exec(url)?.[1]?.replaceAll('%2F', '/'));

function forgeProject(context: SourceContext, host: string, ciProject?: string, ciServer?: string, segments?: number) {
  if (context.option !== undefined && context.option !== '') {
    const explicit = remoteProject(context.option) ?? projectAt('https://' + host, context.option);
    return validProject(explicit, segments);
  }
  if (ciProject) return validProject(projectAt(ciServer ?? 'https://' + host, ciProject), segments);
  const projects = context.remotes.map(remote => validProject(remoteProject(remote), segments));
  const hosted = projects.find(project => project && new URL(project.origin).hostname.toLowerCase() === host);
  // An explicit GitLab provider also identifies a self-managed origin from the actual remote.
  return hosted ?? (context.option === '' && host === 'gitlab.com' ? projects.find(project => project !== undefined) : undefined);
}

interface Project { readonly origin: string; readonly path: string }

function validProject(project: Project | undefined, segments?: number): Project | undefined {
  if (!project) return undefined;
  const parts = project.path.split('/');
  return parts.length >= 2 && (segments === undefined || parts.length === segments) ? project : undefined;
}

function projectAt(server: string, path: string): Project | undefined {
  try {
    const url = new URL(server);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return undefined;
    const project = path.replace(/^\/+|\/+$/g, '').replace(/\.git$/, '');
    const prefix = url.pathname.replace(/\/+$/, '');
    return project.split('/').every(part => /^[A-Za-z0-9_.-]+$/.test(part) && part !== '.' && part !== '..')
      ? { origin: url.origin + prefix, path: project } : undefined;
  } catch {
    return undefined;
  }
}

function remoteProject(remote: string): Project | undefined {
  const scp = /^(?:[^@/]+@)?([a-z\d.-]+):([^/][^?#]*)$/i.exec(remote);
  if (scp) return projectAt(`https://${scp[1]}`, scp[2]!);
  try {
    const url = new URL(remote);
    if (!['https:', 'http:', 'ssh:'].includes(url.protocol)) return undefined;
    return projectAt((url.protocol === 'ssh:' ? 'https://' + url.hostname : url.origin), url.pathname);
  } catch {
    return undefined;
  }
}
