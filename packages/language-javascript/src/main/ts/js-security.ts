import type { Node } from '@babel/types';
import { findingResult, pluginManifestSchema, sourceFile } from '@repometry/core';
import type { SourceLines } from '@repometry/core/internal/language.js';
import { bundledPlugin } from '@repometry/core/internal/language.js';
import { utf8 } from '@repometry/core/internal/inputs.js';
import type { Finding, FindingResult } from '@repometry/core';
import { jsTsExtensions } from './extensions.js';
import { babelTools, readSharedBabel } from './babel-parse.js';
import { collectBindings, resolveImport } from './js-security-bindings.js';
import type { Bindings, Imported } from './js-security-bindings.js';
import { isPublicHost, isSecretName, sinkName } from './js-security-values.js';
import { isBuiltString, isDocumentWrite, isDynamic, isDynamicMarkup, isFalse, isGlobal, isMathRandom, isProcessEnv, isZero,
  memberName, propertyKey, staticString, unwrap, walk } from './js-security-nodes.js';

type Level = Finding['level'];
type RuleId = 'eval' | 'child-process-injection' | 'vm-code-execution' | 'dom-xss' | 'tls-verification-disabled'
  | 'weak-hash' | 'insecure-random' | 'http-url';

const catalog: Readonly<Record<RuleId, { readonly level: Level; readonly description: string }>> = {
  'eval': { level: 'high',
    description: 'eval() or the Function constructor runs a string that is not a literal, so injected text becomes code.' },
  'child-process-injection': { level: 'high',
    description: 'child_process exec or execSync runs a shell command built from interpolated or concatenated values.' },
  'vm-code-execution': { level: 'medium',
    description: 'The vm module compiles or runs code that is not a literal, and vm is not a security boundary.' },
  'dom-xss': { level: 'medium',
    description: 'Markup that is not a literal is written through innerHTML, outerHTML, insertAdjacentHTML or document.write.' },
  'tls-verification-disabled': { level: 'high',
    description: 'TLS certificate verification is turned off with rejectUnauthorized or NODE_TLS_REJECT_UNAUTHORIZED.' },
  'weak-hash': { level: 'medium', description: 'createHash or createHmac uses the broken MD5 or SHA-1 algorithm.' },
  'insecure-random': { level: 'low',
    description: 'Math.random() feeds a value named like a token, secret, password, nonce, salt, key or one-time code.' },
  'http-url': { level: 'low', description: 'A string literal points at a plain http:// URL on a public host.' },
};

const shellCalls = new Set(['exec', 'execSync']);
const hashCalls = new Set<string | undefined>(['createHash', 'createHmac']);
const markupProperties = new Set<string | undefined>(['innerHTML', 'outerHTML']);
const vmCalls = new Set(['runInThisContext', 'runInNewContext', 'runInContext']);
const weakAlgorithms = new Set(['md5', 'sha1']);
const jsSecurityRules = Object.entries(catalog).map(([id, { description }]) => ({ id, description }));

export const jsSecurity = {
  ...bundledPlugin({
    schema: pluginManifestSchema, id: 'js-security', version: '1.0.1', category: 'security',
    include: jsTsExtensions.map(extension => '**/*' + extension),
    tools: babelTools,
    checks: jsSecurityRules,
    create: () => ({
      produces: [{ contract: findingResult.id, persistence: 'report' }],
      operations: [{
        id: 'scan',
        role: 'inspection',
        inputs: { source: sourceFile },
        output: findingResult,
        execute(inputs): FindingResult {
          const file = inputs.read('source', sourceFile);
          return { measurements: [], findings: fileFindings(file.path, file.bytes) };
        },
      }],
    }),
  }, { tool: 'js-security', category: 'security' }),
  claims: { extensions: jsTsExtensions },
};

/** Syntax failures are reported by the language provider. */
function fileFindings(path: string, bytes: Uint8Array): Finding[] {
  let parsed: ReturnType<typeof readSharedBabel>;
  try {
    parsed = readSharedBabel(path, utf8(bytes), 'security');
  } catch {
    return [];
  }
  return scan(path, parsed.ast, parsed.source);
}

type Report = (rule: RuleId, node: Node, message: string) => void;

function scan(path: string, ast: Node, source: SourceLines): Finding[] {
  const bindings = collectBindings(ast);
  const findings: Finding[] = [];
  const report: Report = (rule, node, message) => {
    const line = node.start == null ? 1 : source.line(node.start);
    findings.push({ check: rule, level: catalog[rule].level, message, path,
      line, endLine: node.end == null ? line : source.line(node.end) });
  };
  walk(ast, [], (node, ancestors) => inspectNode(node, ancestors, bindings, report));
  return findings.sort((left, right) => (left.line ?? 0) - (right.line ?? 0));
}

function inspectNode(node: Node, ancestors: readonly Node[], bindings: Bindings, report: Report): void {
  switch (node.type) {
    case 'CallExpression':
    case 'OptionalCallExpression':
      inspectCall(node, ancestors, bindings, report);
      return;
    case 'NewExpression':
      inspectConstruct(node, bindings, report);
      return;
    case 'AssignmentExpression':
      inspectAssignment(node.left, node.right, node.operator, node, report);
      return;
    case 'ObjectProperty':
      if (propertyKey(node) === 'rejectUnauthorized' && isFalse(node.value)) report('tls-verification-disabled', node,
        'Setting rejectUnauthorized to false accepts any TLS certificate, which exposes the connection to man-in-the-middle attacks.');
      return;
    case 'StringLiteral':
      if (ancestors.at(-1)?.type !== 'TSLiteralType') inspectUrl(node.value, node, report);
      return;
    case 'TemplateLiteral': {
      const value = staticString(node);
      if (value !== undefined) inspectUrl(value, node, report);
    }
  }
}

type Call = Extract<Node, { type: 'CallExpression' | 'OptionalCallExpression' }>;

function inspectCall(node: Call, ancestors: readonly Node[], bindings: Bindings, report: Report): void {
  const target = unwrap(node.callee);
  const args = node.arguments;
  if (isGlobal(target, 'eval')) return inspectEval(node, report);
  if (isGlobal(target, 'Function')) return inspectFunctionConstructor(args, node, report);
  if (isMathRandom(target)) return inspectRandom(node, ancestors, report);
  const method = memberName(target);
  const name = target.type === 'Identifier' ? target.name : method;
  if (hashCalls.has(name)) return inspectHash(node, report);
  if (isDocumentWrite(target)) {
    if (args.some(isDynamicMarkup)) report('dom-xss', node,
      'document.write() with markup that is not a literal lets injected HTML run scripts in the page.');
    return;
  }
  if (method === 'insertAdjacentHTML') {
    if (args[1] !== undefined && isDynamicMarkup(args[1])) report('dom-xss', node,
      'insertAdjacentHTML() with markup that is not a literal lets injected HTML run scripts in the page.');
    return;
  }
  inspectImportedCall(node, resolveImport(target, bindings), report);
}

function inspectEval(node: Call, report: Report): void {
  const [first] = node.arguments;
  if (isDynamic(first)) report('eval', node,
    'eval() runs a string that is not a literal, so attacker-controlled input can execute as code.');
}

function inspectRandom(node: Call, ancestors: readonly Node[], report: Report): void {
  const name = sinkName(ancestors);
  if (name !== undefined && isSecretName(name)) report('insecure-random', node,
    `Math.random() is predictable, so ${name} can be guessed; use crypto.randomBytes, randomUUID or getRandomValues instead.`);
}

function inspectHash(node: Call, report: Report): void {
  const [first] = node.arguments;
  const algorithm = first === undefined ? undefined : staticString(first);
  if (algorithm !== undefined && weakAlgorithms.has(algorithm.toLowerCase())) report('weak-hash', node,
    `${algorithm.toUpperCase()} is vulnerable to collision attacks and must not protect `
    + 'integrity, signatures or passwords; use SHA-256 or stronger.');
}

function inspectImportedCall(node: Call, imported: Imported | undefined, report: Report): void {
  if (!imported) return;
  const [first] = node.arguments;
  if (imported.module === 'child_process' && shellCalls.has(imported.name)) {
    if (first !== undefined && isBuiltString(first)) report('child-process-injection', node,
      `${imported.name}() passes a command built from interpolated values to a shell, `
      + 'so metacharacters in those values can run arbitrary commands; use execFile or spawn with an argument array.');
    return;
  }
  if (imported.module === 'vm' && vmCalls.has(imported.name) && isDynamic(first)) {
    report('vm-code-execution', node, `vm.${imported.name}() executes code that is not a literal, and the vm module `
      + 'does not isolate untrusted code from the host process.');
  }
}

function inspectConstruct(node: Extract<Node, { type: 'NewExpression' }>, bindings: Bindings, report: Report): void {
  const target = unwrap(node.callee);
  if (isGlobal(target, 'Function')) return inspectFunctionConstructor(node.arguments, node, report);
  const imported = resolveImport(target, bindings);
  const [code] = node.arguments;
  if (imported?.module === 'vm' && imported.name === 'Script' && isDynamic(code)) {
    report('vm-code-execution', node, 'new vm.Script() compiles code that is not a literal, and the vm module '
      + 'does not isolate untrusted code from the host process.');
  }
}

function inspectFunctionConstructor(args: readonly Node[], node: Node, report: Report): void {
  const body = args.at(-1);
  if (isDynamic(body)) report('eval', node,
    'The Function constructor compiles a body that is not a literal, so attacker-controlled input can execute as code.');
}

function inspectAssignment(left: Node, right: Node, operator: string, node: Node, report: Report): void {
  const property = memberName(left);
  if (markupProperties.has(property) && (operator === '=' || operator === '+=') && isDynamicMarkup(right)) {
    report('dom-xss', node, `Assigning markup that is not a literal to ${property} lets injected HTML run scripts in the page.`);
  } else if (property === 'rejectUnauthorized' && operator === '=' && isFalse(right)) {
    report('tls-verification-disabled', node, 'Setting rejectUnauthorized to false accepts any TLS certificate, '
      + 'which exposes the connection to man-in-the-middle attacks.');
  } else if (property === 'NODE_TLS_REJECT_UNAUTHORIZED' && operator === '=' && isProcessEnv(unwrap(left)) && isZero(right)) {
    report('tls-verification-disabled', node, 'NODE_TLS_REJECT_UNAUTHORIZED=0 disables certificate verification '
      + 'for every TLS connection in the process, exposing them to man-in-the-middle attacks.');
  }
}

function inspectUrl(value: string, node: Node, report: Report): void {
  if (!value.startsWith('http://')) return;
  const host = /^http:\/\/(?:[^@/?#\s]*@)?(\[[^\]]*\]|[^/:?#\s]*)/.exec(value)?.[1]?.toLowerCase() ?? '';
  if (!isPublicHost(host)) return;
  report('http-url', node, `The plain HTTP URL to ${host} sends data unencrypted, so it can be read or altered in transit; use https.`);
}
