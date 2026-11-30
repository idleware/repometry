import { findingResult } from '@repometry/core/internal/engine/author-contracts.js';
import type { Finding, FindingResult } from '@repometry/core/internal/engine/author-contracts.js';
import { bundledPlugin, pluginManifestSchema } from '@repometry/core/internal/engine/plugin-manifest.js';
import { sourceFile } from '@repometry/core/internal/model/snapshot.js';
import { jsonArray, parseDockerfile, rawWords, words } from './dockerfile-parser.js';
import type { Instruction } from './dockerfile-parser.js';
import { pipelines, pipesDownloadToShell, runsSudo, runScript, upgradesAllPackages } from './dockerfile-shell.js';

const rules = {
  'unpinned-base-image': { level: 'medium',
    description: 'A FROM image has no tag or uses latest and is not pinned by digest, so rebuilds can silently change the base.' },
  'runs-as-root': { level: 'medium',
    description: 'The final stage sets no USER or switches back to root, so the container runs as root.' },
  'remote-add': { level: 'medium',
    description: 'ADD downloads a remote URL without checksum verification instead of curl with a checksum or COPY.' },
  'pipe-to-shell': { level: 'high',
    description: 'A RUN step pipes a curl or wget download straight into a shell, executing unverified remote code.' },
  'secret-in-env': { level: 'high',
    description: 'An ENV or ARG with a secret-looking name carries a literal value that is stored in the image or its history.' },
  'apt-unpinned-upgrade': { level: 'low',
    description: 'A RUN step runs apt-get upgrade or dist-upgrade, so the image contents depend on the day it was built.' },
  'sudo-usage': { level: 'low',
    description: 'A RUN step uses sudo, which is unnecessary during builds and behaves unpredictably in containers.' },
} as const satisfies Readonly<Record<string, { readonly level: Finding['level']; readonly description: string }>>;

type Rule = keyof typeof rules;

interface Stage {
  readonly from: Instruction;
  /** The expanded external image, or undefined for stage references and unresolved variables. */
  readonly image: string | undefined;
  readonly parent: number | undefined;
  readonly users: Instruction[];
}

const substitutedDownload = /(?:^|[\s;&|(])(?:\S*\/)?(?:a|ba|da|k|z)?sh\s+(?:-\w+\s+)*["']?(?:\$\(|<\(|`)\s*(?:curl|wget)\b/;
const secretName = /_(?:[A-Z0-9]*PASS(?:WORD|WD)S?|[A-Z0-9]*SECRETS?|[A-Z0-9]*TOKENS?|API_?KEYS?|PRIVATE_?KEYS?|ACCESS_?KEYS?)_/;
const qualifiers = new Set(['DIR', 'ENABLED', 'ENDPOINT', 'EXPIRES', 'EXPIRY', 'FILE', 'FORMAT', 'HEADER', 'HOST', 'LEN', 'LENGTH',
  'LIFETIME', 'MODE', 'NAME', 'PATH', 'POLICY', 'PORT', 'REQUIRED', 'SIZE', 'TIMEOUT', 'TTL', 'TYPE', 'URI', 'URL', 'USER',
  'USERNAME', 'VERSION']);

const paths = ['**/Dockerfile', '**/Dockerfile.*', '**/*.dockerfile', '**/Containerfile'];

export const dockerfile = {
  ...bundledPlugin({
    schema: pluginManifestSchema, id: 'dockerfile', version: '1.0.0', category: 'security',
    include: paths,
    checks: Object.entries(rules).map(([id, { description }]) => ({ id, description })),
    create: () => ({
      produces: [{ contract: findingResult.id, persistence: 'report' }],
      operations: [{
        id: 'scan', role: 'inspection', inputs: { source: sourceFile }, output: findingResult,
        execute(inputs): FindingResult {
          const { path, bytes } = inputs.read('source', sourceFile);
          if (bytes.includes(0)) return { measurements: [], findings: [] };
          return { measurements: [], findings: scan(path, new TextDecoder().decode(bytes)) };
        },
      }],
    }),
  }, { tool: 'dockerfile', category: 'infrastructure', categoryBeforeRule: true }),
  claims: { globs: paths },
};

type Report = (rule: Rule, at: Instruction, message: string) => void;

function scan(path: string, text: string): Finding[] {
  const { escape, instructions } = parseDockerfile(text);
  const findings: Finding[] = [];
  const report: Report = (rule, at, message) => {
    findings.push({ check: rule, level: rules[rule].level, message, path,
      line: at.line, endLine: at.endLine });
  };
  const globals = new Map<string, string | undefined>();
  const stages: Stage[] = [];
  const names = new Map<string, number>();

  for (const instruction of instructions) inspect(instruction);
  checkFinalStage(stages, escape, report);
  return findings.sort((left, right) => left.line! - right.line! || left.endLine! - right.endLine!
    || left.check.localeCompare(right.check));

  function inspect(instruction: Instruction): void {
    switch (instruction.keyword) {
      case 'FROM': return startStage(instruction);
      case 'USER':
        stages.at(-1)?.users.push(instruction);
        return;
      case 'ENV':
      case 'ARG': return checkVariables(instruction, escape, stages.length === 0 ? globals : undefined, report);
      case 'ADD':
        if (isRemoteAdd(instruction.args, escape)) report('remote-add', instruction,
          'ADD downloads a remote URL without checksum verification; fetch it with curl and verify a checksum, or COPY a local file.');
        return;
      case 'RUN': return checkRun(instruction, report);
    }
  }

  function startStage(instruction: Instruction): void {
    const [reference = '', as, name] = words(instruction.args, escape).filter(item => !item.startsWith('--'));
    const image = expand(reference, globals);
    const parent = names.get((image ?? reference).toLowerCase());
    if (parent === undefined && image !== undefined) {
      const warning = pinningWarning(image);
      if (warning) report('unpinned-base-image', instruction, warning);
    }
    stages.push({ from: instruction, image: parent === undefined ? image : undefined, parent, users: [] });
    if (as?.toUpperCase() === 'AS' && name) names.set(name.toLowerCase(), stages.length - 1);
  }
}

function checkVariables(instruction: Instruction, escape: string, globals: Map<string, string | undefined> | undefined,
  report: Report): void {
  const { keyword } = instruction;
  for (const { name, value } of variables(instruction, escape)) {
    if (keyword === 'ARG') globals?.set(name, value);
    if (isSecretName(name) && isLiteral(value)) report('secret-in-env', instruction, variableWarning(keyword, name));
  }
}

function checkRun(instruction: Instruction, report: Report): void {
  const script = runScript(instruction);
  const commands = pipelines(script);
  const steps = commands.flat();
  if (substitutedDownload.test(script) || commands.some(pipesDownloadToShell)) {
    report('pipe-to-shell', instruction,
      'RUN pipes a curl or wget download straight into a shell; download to a file and verify its checksum before running it.');
  }
  if (steps.some(upgradesAllPackages)) {
    report('apt-unpinned-upgrade', instruction,
      'RUN upgrades every installed package with apt, which makes the build unreproducible; use a newer base image or pin packages.');
  }
  if (steps.some(runsSudo)) {
    report('sudo-usage', instruction,
      'RUN uses sudo, which behaves unpredictably in containers; run the step before switching USER or use gosu instead.');
  }
}

function checkFinalStage(stages: readonly Stage[], escape: string, report: Report): void {
  const final = stages.at(-1);
  if (final === undefined) return;
  const { user, image } = effectiveUser(stages, stages.length - 1);
  if (user === undefined) {
    if (image === undefined || !/nonroot/i.test(image)) report('runs-as-root', final.from,
      'The final stage never sets USER, so the container runs as root; add a USER with an unprivileged account.');
    return;
  }
  const account = (words(user.args, escape)[0] ?? '').split(':')[0];
  if (account === 'root' || account === '0') report('runs-as-root', user,
    'The final stage runs as root because its last USER is root; switch to an unprivileged user.');
}

function variables(instruction: Instruction, escape: string): { readonly name: string; readonly value: string | undefined }[] {
  const items = words(instruction.args, escape);
  if (instruction.keyword === 'ENV' && items[0] !== undefined && !items[0].includes('=')) {
    const rest = instruction.args.replace(/^\S+\s*/, '');
    return [{ name: items[0], value: rest === '' ? undefined : words(rest, escape).join(' ') }];
  }
  return items.map(item => {
    const at = item.indexOf('=');
    return at < 0 ? { name: item, value: undefined } : { name: item.slice(0, at), value: item.slice(at + 1) };
  });
}

function isSecretName(name: string): boolean {
  const normalized = name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[^A-Za-z0-9]+/g, '_').toUpperCase();
  const last = normalized.slice(normalized.lastIndexOf('_') + 1);
  return secretName.test(`_${normalized}_`) && !qualifiers.has(last);
}

/** A literal value is non-empty and does not merely pass a build argument or another variable through. */
function isLiteral(value: string | undefined): boolean {
  return value !== undefined && value.trim() !== '' && !/\$(?:\{|[A-Za-z_])/.test(value);
}

/** Expand `$NAME`, `${NAME}`, `${NAME:-word}` and `${NAME:+word}` from global ARG defaults; unresolved references yield undefined. */
function expand(text: string, values: ReadonlyMap<string, string | undefined>): string | undefined {
  let resolved = true;
  const result = text.replace(/\$(?:\{([A-Za-z_]\w*)(?::([-+])([^}]*))?\}|([A-Za-z_]\w*))/g,
    (_: string, braced: string | undefined, operator: string | undefined, word: string | undefined, bare: string | undefined) => {
      const value = values.get(braced ?? bare ?? '');
      if (operator === '-') return value || (word ?? '');
      if (value === undefined) resolved = false;
      return operator === '+' ? (value ? word ?? '' : '') : value ?? '';
    });
  return resolved && result !== '' && !result.includes('$') ? result : undefined;
}

function variableWarning(keyword: string, name: string): string {
  return keyword === 'ENV'
    ? 'ENV ' + name + ' sets a literal secret value that is stored in the image; inject it at runtime or with a build secret instead.'
    : 'ARG ' + name + ' has a literal default secret value that is recorded in the image history; pass it with a build secret instead.';
}

function pinningWarning(image: string): string | undefined {
  if (image.toLowerCase() === 'scratch') return;
  switch (pinningOf(image)) {
    case 'none':
      return 'Base image ' + image + ' has no tag or digest, so every build pulls whatever latest points to; pin a version tag or a digest.';
    case 'latest':
      return 'Base image ' + image + ' uses the mutable latest tag; pin a version tag or a digest.';
  }
}

function pinningOf(image: string): 'digest' | 'tag' | 'latest' | 'none' {
  if (/@[a-z0-9]+:[0-9a-f]+$/i.test(image)) return 'digest';
  const name = image.split('@')[0]!;
  const last = name.slice(name.lastIndexOf('/') + 1);
  const colon = last.indexOf(':');
  if (colon < 0) return 'none';
  return last.slice(colon + 1) === 'latest' ? 'latest' : 'tag';
}

function effectiveUser(stages: readonly Stage[], index: number): { readonly user?: Instruction; readonly image?: string } {
  const stage = stages[index]!;
  const user = stage.users.at(-1);
  if (user !== undefined) return { user };
  if (stage.parent !== undefined) return effectiveUser(stages, stage.parent);
  return stage.image === undefined ? {} : { image: stage.image };
}

function isRemoteAdd(args: string, escape: string): boolean {
  const flags = rawWords(args);
  const firstSource = flags.findIndex(word => !word.startsWith('--'));
  if (flags.slice(0, firstSource < 0 ? flags.length : firstSource).some(flag => flag.startsWith('--checksum'))) return false;
  const rest = args.replace(/^(?:--\S+\s+)*/, '');
  const items = (rest.startsWith('[') ? jsonArray(rest) : undefined) ?? words(rest, escape);
  return items.slice(0, -1).some(source => /^https?:\/\//i.test(source));
}
