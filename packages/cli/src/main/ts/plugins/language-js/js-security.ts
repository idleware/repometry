import { createRequire } from 'node:module';
import { extname } from 'node:path';
import { parse } from '@babel/parser';
import type { ParserOptions } from '@babel/parser';
import type { Node } from '@babel/types';
import { findingResult } from '@repometry/core/internal/engine/author-contracts.js';
import type { Finding, FindingResult } from '@repometry/core/internal/engine/author-contracts.js';
import { bundledPlugin, pluginManifestSchema } from '@repometry/core/internal/engine/plugin-manifest.js';
import { sourceFile, utf8 } from '@repometry/core/internal/model/snapshot.js';
import { jsTsExtensions } from './extensions.js';
import { babelTypes, parserDefaults } from './babel-provider.js';
import { collectBindings, memberName, propertyKey, resolveImport, unwrap, walk } from './js-security-bindings.js';
import type { Bindings, Imported } from './js-security-bindings.js';
import { isPublicHost, isSecretName, sinkName } from './js-security-values.js';

export { isSecretName } from './js-security-values.js';

const require = createRequire(import.meta.url);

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
const vmCalls = new Set(['runInThisContext', 'runInNewContext', 'runInContext']);
const weakAlgorithms = new Set(['md5', 'sha1']);
const jsSecurityRules = Object.entries(catalog).map(([id, { description }]) => ({ id, description }));

export const jsSecurity = {
  ...bundledPlugin({
    schema: pluginManifestSchema, id: 'js-security', version: '1.0.0', category: 'security',
    include: jsTsExtensions.map(extension => '**/*' + extension),
    tools: { '@babel/parser': require('@babel/parser/package.json').version as string, ...babelTypes },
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
          const ast = parseSource(file.path, file.bytes);
          return { measurements: [], findings: ast === undefined ? [] : scan(file.path, ast) };
        },
      }],
    }),
  }, { tool: 'js-security', category: 'security' }),
  claims: { extensions: jsTsExtensions },
};

/** Parses like the babel-syntax provider; a file it rejects is that plugin's diagnostic, not a security finding. */
function parseSource(path: string, bytes: Uint8Array): Node | undefined {
  const ext = extname(path);
  const plugins: NonNullable<ParserOptions['plugins']> = [];
  if (['.ts', '.mts', '.cts', '.tsx'].includes(ext)) {
    plugins.push(['typescript', { dts: /\.d\.[cm]?ts$/.test(path), disallowAmbiguousJSXLike: ext === '.mts' || ext === '.cts' }]);
  }
  if (ext === '.jsx' || ext === '.tsx') plugins.push('jsx');
  const sourceType = ext === '.mjs' || ext === '.mts' ? 'module'
    : ext === '.cjs' || ext === '.cts' ? 'commonjs' : parserDefaults.sourceType;
  try {
    return parse(utf8(bytes), { ...parserDefaults, sourceType, plugins });
  } catch {
    return undefined;
  }
}

type Report = (rule: RuleId, node: Node, message: string) => void;

function scan(path: string, ast: Node): Finding[] {
  const bindings = collectBindings(ast);
  const findings: Finding[] = [];
  const report: Report = (rule, node, message) => {
    const line = node.loc?.start.line ?? 1;
    findings.push({ check: rule, level: catalog[rule].level, message, path,
      line, endLine: Math.max(line, node.loc?.end.line ?? line) });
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
    case 'TemplateLiteral':
      if (node.expressions.length === 0 && node.quasis[0]?.value.cooked != null) {
        inspectUrl(node.quasis[0].value.cooked, node, report);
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
  if (name === 'createHash' || name === 'createHmac') return inspectHash(node, report);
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

function isDynamicMarkup(node: Node): boolean {
  return !isStatic(node) && !isSanitized(node);
}

function inspectEval(node: Call, report: Report): void {
  const [first] = node.arguments;
  if (first !== undefined && !isStatic(first)) report('eval', node,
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
  if (imported.module === 'vm' && vmCalls.has(imported.name) && first !== undefined && !isStatic(first)) {
    report('vm-code-execution', node, `vm.${imported.name}() executes code that is not a literal, and the vm module `
      + 'does not isolate untrusted code from the host process.');
  }
}

function inspectConstruct(node: Extract<Node, { type: 'NewExpression' }>, bindings: Bindings, report: Report): void {
  const target = unwrap(node.callee);
  if (isGlobal(target, 'Function')) return inspectFunctionConstructor(node.arguments, node, report);
  const imported = resolveImport(target, bindings);
  const [code] = node.arguments;
  if (imported?.module === 'vm' && imported.name === 'Script' && code !== undefined && !isStatic(code)) {
    report('vm-code-execution', node, 'new vm.Script() compiles code that is not a literal, and the vm module '
      + 'does not isolate untrusted code from the host process.');
  }
}

function inspectFunctionConstructor(args: readonly Node[], node: Node, report: Report): void {
  const body = args.at(-1);
  if (body !== undefined && !isStatic(body)) report('eval', node,
    'The Function constructor compiles a body that is not a literal, so attacker-controlled input can execute as code.');
}

function inspectAssignment(left: Node, right: Node, operator: string, node: Node, report: Report): void {
  const property = memberName(left);
  if ((property === 'innerHTML' || property === 'outerHTML') && (operator === '=' || operator === '+=')) {
    if (isDynamicMarkup(right)) report('dom-xss', node,
      `Assigning markup that is not a literal to ${property} lets injected HTML run scripts in the page.`);
    return;
  }
  if (property === 'rejectUnauthorized' && operator === '=' && isFalse(right)) {
    report('tls-verification-disabled', node, 'Setting rejectUnauthorized to false accepts any TLS certificate, '
      + 'which exposes the connection to man-in-the-middle attacks.');
    return;
  }
  if (property === 'NODE_TLS_REJECT_UNAUTHORIZED' && operator === '=' && isProcessEnv(unwrap(left)) && isZero(right)) {
    report('tls-verification-disabled', node, 'NODE_TLS_REJECT_UNAUTHORIZED=0 disables certificate verification '
      + 'for every TLS connection in the process, exposing them to man-in-the-middle attacks.');
  }
}

function isZero(node: Node): boolean {
  const value = unwrap(node);
  return (value.type === 'StringLiteral' && value.value === '0') || (value.type === 'NumericLiteral' && value.value === 0);
}

function inspectUrl(value: string, node: Node, report: Report): void {
  if (!value.startsWith('http://')) return;
  const host = /^http:\/\/(?:[^@/?#\s]*@)?(\[[^\]]*\]|[^/:?#\s]*)/.exec(value)?.[1]?.toLowerCase() ?? '';
  if (!isPublicHost(host)) return;
  report('http-url', node, `The plain HTTP URL to ${host} sends data unencrypted, so it can be read or altered in transit; use https.`);
}

/** A value fixed at write time: literals, expression-free templates and concatenations of those. */
function isStatic(node: Node): boolean {
  const value = unwrap(node);
  switch (value.type) {
    case 'StringLiteral': case 'NumericLiteral': case 'BooleanLiteral': case 'NullLiteral': case 'BigIntLiteral': case 'RegExpLiteral':
      return true;
    case 'TemplateLiteral':
      return value.expressions.every(isStatic);
    case 'BinaryExpression':
      return value.operator === '+' && value.left.type !== 'PrivateName' && isStatic(value.left) && isStatic(value.right);
    default:
      return false;
  }
}

/** A template with interpolations or a `+` concatenation whose parts are not all literal. */
function isBuiltString(node: Node): boolean {
  const value = unwrap(node);
  return (value.type === 'TemplateLiteral' || (value.type === 'BinaryExpression' && value.operator === '+')) && !isStatic(value);
}

function staticString(node: Node): string | undefined {
  const value = unwrap(node);
  if (value.type === 'StringLiteral') return value.value;
  if (value.type === 'TemplateLiteral' && value.expressions.length === 0) return value.quasis[0]?.value.cooked ?? undefined;
  return undefined;
}

function isFalse(node: Node): boolean {
  const value = unwrap(node);
  return value.type === 'BooleanLiteral' && !value.value;
}

/** Markup passed through a function named like a sanitizer or escaper, such as DOMPurify.sanitize(html). */
function isSanitized(node: Node): boolean {
  const value = unwrap(node);
  if (value.type !== 'CallExpression' && value.type !== 'OptionalCallExpression') return false;
  const callee = unwrap(value.callee);
  const name = callee.type === 'Identifier' ? callee.name : memberName(callee);
  return name !== undefined && /sanitize|escape/i.test(name);
}

/** `eval`, `Function` or the same name read from globalThis, window, self or global. */
function isGlobal(node: Node, name: string): boolean {
  if (node.type === 'Identifier') return node.name === name;
  if (memberName(node) !== name || (node.type !== 'MemberExpression' && node.type !== 'OptionalMemberExpression')) return false;
  const object = unwrap(node.object);
  return object.type === 'Identifier' && ['globalThis', 'window', 'self', 'global'].includes(object.name);
}

function isMathRandom(node: Node): boolean {
  if (memberName(node) !== 'random' || (node.type !== 'MemberExpression' && node.type !== 'OptionalMemberExpression')) return false;
  const object = unwrap(node.object);
  return object.type === 'Identifier' && object.name === 'Math';
}

function isDocumentWrite(node: Node): boolean {
  const name = memberName(node);
  if ((name !== 'write' && name !== 'writeln') || (node.type !== 'MemberExpression' && node.type !== 'OptionalMemberExpression')) return false;
  const object = unwrap(node.object);
  return isGlobal(object, 'document');
}

function isProcessEnv(node: Node): boolean {
  if (node.type !== 'MemberExpression' && node.type !== 'OptionalMemberExpression') return false;
  const env = unwrap(node.object);
  if (memberName(env) !== 'env' || (env.type !== 'MemberExpression' && env.type !== 'OptionalMemberExpression')) return false;
  const process = unwrap(env.object);
  return process.type === 'Identifier' && process.name === 'process';
}
