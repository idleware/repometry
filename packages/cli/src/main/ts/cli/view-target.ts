import { basename, resolve } from 'node:path';
import { lineProgress, timed } from '@repometry/core/internal/model/progress.js';
import { readExportedSummary, serveExportedSite, serveSite } from '@repometry/report/internal/site.js';
import { commitMetadataReader } from '../api/git/commit-metadata.js';
import { readLocalSources, sourceRemotes } from '../api/git/local-sources.js';
import type { Distribution } from '../compose/distribution.js';
import { repositoryName, resolveSourceLocator } from '../compose/sources.js';
import type { Invocation } from './arguments.js';
import { readDisplayConfig } from './config.js';
import { tryGitExport } from './git-export.js';
import { displayLanguages } from './reporting.js';
import { findRepository, invocationDirectory, isDirectory, selectStore } from './store.js';

export async function viewTarget(input: Invocation, port: number, distribution?: Distribution) {
  const target = input.directory ?? resolve(input.args[0] ?? '.');
  const storeOption = input.text('store');
  const exported = input.directory === undefined && storeOption === undefined ? await readExportedSummary(target) : undefined;
  const repository = await findRepository(target);
  if (exported) {
    const sourceRoot = repository ?? (exported.change ? await findRepository(invocationDirectory(input)) : undefined);
    const local = exported.sources?.provider === 'local' && sourceRoot ? readLocalSources(sourceRoot) : undefined;
    return { ...await serveExportedSite(target, port, local), label: target + ' (exported report)' };
  }
  const root = repository ?? target;
  if (storeOption?.startsWith('git:') && storeOption.length > 4) {
    const prepared = await tryGitExport(root, storeOption.slice(4), port, input.text('title'),
      repository && !input.remote ? () => readLocalSources(repository) : undefined);
    if (prepared) return { ...prepared, label: `${basename(root)} (exported Git report)` };
  }
  return serveLiveReport({ root, target, repository }, storeOption, input, port, distribution);
}

async function serveLiveReport({ root, target, repository }: { root: string; target: string; repository: string | undefined },
  storeOption: string | undefined, input: Invocation, port: number, distribution?: Distribution) {
  const store = await liveStore(root, target, storeOption, input, repository !== undefined);
  const config = await readDisplayConfig(root, input, distribution);
  const local = repository ? readLocalSources(repository) : undefined;
  const sourceOption = input.text('source') ?? (input.remote ? config.source : local ? 'local' : 'none');
  const context = { remotes: await sourceRemotes(root), env: input.remote ? {} : process.env };
  const source = resolveSourceLocator(sourceOption, context);
  // Sources read from the local clone name no repository; its remote does.
  const name = repositoryName(source?.provider === 'local' ? resolveSourceLocator('auto', context) : source) ?? basename(root);
  const progress = lineProgress(line => process.stderr.write(line + '\n'));
  const server = await timed(progress, () => serveSite(store.reader, port, { languages: displayLanguages(distribution), title: input.text('title'), repository: name, components: config.components,
    branch: input.text('branch') ?? config.branch, readCommitMetadata: repository ? commitMetadataReader(repository) : undefined,
    sources: source, progress }, local));
  return { ...server, label: `${basename(root)} (live from ${store.path ?? storeOption})` };
}

async function liveStore(root: string, target: string, storeOption: string | undefined, input: Invocation, inRepository: boolean) {
  const data = resolve(target, 'data');
  const dataStore = input.directory === undefined && basename(target) === '.repometry' && await isDirectory(data);
  const directStore = input.directory === undefined && await isDirectory(resolve(target, 'commits'));
  if (!inRepository && !dataStore && !directStore && storeOption === undefined) {
    throw new Error(`No report at ${target}: expected a repository, a .repometry folder or an exported report`);
  }
  const store = selectStore(root, storeOption ?? (dataStore ? data : directStore ? target : undefined), invocationDirectory(input));
  if ((await store.reader.listSummaries?.() ?? []).length === 0) throw new Error(`No saved inspections in ${store.path ?? storeOption}. Run repometry analyze first.`);
  return store;
}
