import { findingResult, pluginManifestSchema, sourceFile } from '@repometry/core';
import type { Finding, FindingResult, PluginManifest } from '@repometry/core';
import { entriesOf, entryOf, itemsOf, readYaml, textOf, valueOf } from './actions-yaml.js';
import { auditScript, normalize } from './actions-expressions.js';
import type { Entry, YamlNode } from './actions-yaml.js';

const tool = 'actions-security';

const ruleCatalog = {
  'unpinned-action': { level: 'medium',
    description: 'A third-party action or reusable workflow is referenced by a tag or branch instead of a full commit SHA.' },
  'unpinned-first-party-action': { level: 'low',
    description: 'An action owned by actions or github is referenced by a tag or branch instead of a full commit SHA.' },
  'script-injection': { level: 'high',
    description: 'A run script expands attacker-controlled context, such as an issue title or a branch name, directly into the shell.' },
  'pull-request-target-checkout': { level: 'high',
    description: 'A pull_request_target or workflow_run workflow checks out untrusted pull request code in a privileged job.' },
  'excessive-permissions': { level: 'medium',
    description: 'The workflow or one of its jobs grants the GITHUB_TOKEN write-all permissions.' },
  'missing-permissions': { level: 'low',
    description: 'Neither the workflow nor any of its jobs declares permissions, so the GITHUB_TOKEN gets the repository default.' },
  'persisted-credentials': { level: 'low',
    description: 'An actions/checkout step leaves the GITHUB_TOKEN in the git config because persist-credentials is not false.' },
  'secrets-inherit': { level: 'low',
    description: 'A reusable workflow call passes every repository secret with secrets: inherit.' },
} as const satisfies Readonly<Record<string, { readonly level: Finding['level']; readonly description: string }>>;

type RuleId = keyof typeof ruleCatalog;

const paths = ['.github/workflows/*.yml', '.github/workflows/*.yaml', 'action.yml', 'action.yaml'];

/** The GitHub Actions security plugin: it audits workflow and action files without running anything. */
export const actionsSecurity: PluginManifest = {
  schema: pluginManifestSchema, id: tool, category: 'security',
  include: paths,
  checks: Object.entries(ruleCatalog).map(([id, { description }]) => ({ id, description })),
  create: () => ({
    produces: [{ contract: findingResult.id, persistence: 'report' }],
    operations: [{
      id: 'scan', role: 'inspection', inputs: { source: sourceFile }, output: findingResult,
      execute(inputs): FindingResult {
        const { path, bytes } = inputs.read('source', sourceFile);
        return { measurements: [], findings: audit(path, new TextDecoder().decode(bytes)) };
      },
    }],
  }),
};

// Audits

type Report = (rule: RuleId, line: number, message: string) => void;

interface LocatedFinding extends Finding {
  readonly line: number;
}

function audit(path: string, text: string): Finding[] {
  const root = readYaml(text);
  const findings = new Map<string, LocatedFinding>();
  const report: Report = (rule, line, message) => {
    // Aliased nodes are visited once per alias; report each location once.
    const key = `${rule}\0${line}\0${message}`;
    if (!findings.has(key)) {
      findings.set(key, { check: rule, level: ruleCatalog[rule].level, message, path, line });
    }
  };
  const jobs = entryOf(root, 'jobs');
  if (jobs) auditWorkflow(root, jobs, report);
  else for (const step of itemsOf(valueOf(valueOf(root, 'runs'), 'steps'))) auditStep(step, undefined, report);
  return [...findings.values()].sort((left, right) => left.line - right.line || (left.check < right.check ? -1 : left.check > right.check ? 1 : 0));
}

function auditWorkflow(root: YamlNode, jobs: Entry, report: Report): void {
  const events = triggers(valueOf(root, 'on'));
  const privileged = ['pull_request_target', 'workflow_run'].find(event => events.has(event));
  const top = entryOf(root, 'permissions');
  let declared = top !== undefined;
  if (top) auditPermissions(top, 'The workflow', report);
  for (const job of entriesOf(jobs.value)) declared = auditJob(job, privileged, report) || declared;
  if (!declared) {
    report('missing-permissions', jobs.line,
      'No permissions are set for the workflow or any of its jobs, so the GITHUB_TOKEN gets the repository default, which may allow writes.');
  }
}

function auditJob(job: Entry, privileged: string | undefined, report: Report): boolean {
  const permissions = entryOf(job.value, 'permissions');
  if (permissions) auditPermissions(permissions, 'Job ' + job.key, report);
  const call = entryOf(job.value, 'uses');
  if (call) auditReusableWorkflow(job, call, report);
  for (const step of itemsOf(valueOf(job.value, 'steps'))) auditStep(step, privileged, report);
  return permissions !== undefined;
}

function auditReusableWorkflow(job: Entry, call: Entry, report: Report): void {
  auditPinning(call, 'Reusable workflow', report);
  const secrets = entryOf(job.value, 'secrets');
  if (secrets && textOf(secrets.value)?.trim() === 'inherit') report('secrets-inherit', secrets.line,
    'Job ' + job.key + ' passes every repository secret to the called workflow with secrets: inherit instead of only the secrets it needs.');
}

function triggers(node: YamlNode | undefined): ReadonlySet<string> {
  if (node === undefined) return new Set();
  if (node.kind === 'scalar') return new Set([node.value.trim()]);
  if (node.kind === 'list') return new Set(node.items.flatMap(item => item.kind === 'scalar' ? [item.value.trim()] : []));
  return new Set(node.entries.map(entry => entry.key));
}

function auditPermissions(permissions: Entry, subject: string, report: Report): void {
  if (textOf(permissions.value)?.trim().toLowerCase() !== 'write-all') return;
  report('excessive-permissions', permissions.line,
    `${subject} sets permissions: write-all, which gives the GITHUB_TOKEN write access to every scope.`);
}

function auditPinning(uses: Entry, subject: string, report: Report): void {
  const reference = textOf(uses.value)?.trim();
  if (!reference || reference.startsWith('./') || /^docker:\/\//i.test(reference) || reference.includes('${{')) return;
  const at = reference.lastIndexOf('@');
  if (at <= 0) return;
  const name = reference.slice(0, at);
  const ref = reference.slice(at + 1);
  if (/^[0-9a-f]{40}$/i.test(ref)) return;
  const owner = name.split('/')[0]!.toLowerCase();
  if (owner === 'actions' || owner === 'github') {
    report('unpinned-first-party-action', uses.line,
      `${subject} ${name}@${ref} is not pinned to a full commit SHA, so the code behind that ref can still change.`);
  } else {
    report('unpinned-action', uses.line,
      `${subject} ${name}@${ref} is not pinned to a full commit SHA, so whoever controls that ref can change the code this workflow runs.`);
  }
}

// PR head refs, PR merge refs and the workflow_run head all point at code the pull request author controls.
const untrustedCheckout = /github\.event\.pull_request\.head\.|github\.event\.pull_request\.merge_commit_sha|github\.head_ref|github\.event\.workflow_run\.head_|refs\/pull\//;

function auditStep(step: YamlNode, privileged: string | undefined, report: Report): void {
  const uses = entryOf(step, 'uses');
  const action = textOf(uses?.value)?.trim();
  if (uses && action !== undefined) auditAction(uses, action, valueOf(step, 'with'), privileged, report);
  const run = valueOf(step, 'run');
  if (run?.kind === 'scalar') auditScript(run, report);
}

function auditAction(uses: Entry, action: string, inputs: YamlNode | undefined, privileged: string | undefined,
  report: Report): void {
  auditPinning(uses, 'Action', report);
  if (!/^actions\/checkout(?:@|$)/i.test(action)) return;
  const persist = textOf(valueOf(inputs, 'persist-credentials'))?.trim();
  if (persist === undefined || (persist.toLowerCase() !== 'false' && !persist.includes('${{'))) {
    report('persisted-credentials', uses.line,
      'This actions/checkout step keeps the GITHUB_TOKEN in .git/config for every later step because persist-credentials is not set to false.');
  }
  if (privileged !== undefined) auditCheckoutSource(inputs, privileged, report);
}

function auditCheckoutSource(inputs: YamlNode | undefined, privileged: string, report: Report): void {
  const source = ['ref', 'repository'].map(key => entryOf(inputs, key))
    .find(entry => entry !== undefined && untrustedCheckout.test(normalize(textOf(entry.value) ?? '')));
  if (source) report('pull-request-target-checkout', source.line,
    'This ' + privileged + ' workflow checks out untrusted pull request code from ' + textOf(source.value)!.trim()
    + ' in a job that can read secrets and write to the repository.');
}
