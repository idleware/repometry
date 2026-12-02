// Lints many files in one process with the ESLint package given as the first argument, from the current folder.
// It reads [{ path, text }] as JSON on stdin and prints [{ path, messages } | { path, error }] as JSON on stdout,
// or { error } when ESLint or its configuration cannot load.
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { text } from 'node:stream/consumers';
import { pathToFileURL } from 'node:url';

type Message = Readonly<Record<'ruleId' | 'severity' | 'message' | 'line' | 'endLine' | 'fatal', unknown>>;
interface ESLintInstance {
  calculateConfigForFile(filePath: string): Promise<unknown>;
  lintText(code: string, options: { filePath: string; warnIgnored: boolean }): Promise<readonly { readonly messages: readonly Message[] }[]>;
}
type ESLintModule = { loadESLint?: (options: { cwd: string }) => Promise<new (options: { cwd: string }) => ESLintInstance> };

// Rules and plugins may print; stdout carries only the results.
const print = process.stdout.write.bind(process.stdout);
process.stdout.write = process.stderr.write.bind(process.stderr) as typeof process.stdout.write;

async function main(): Promise<void> {
  const [eslintPackage] = process.argv.slice(2);
  const files = JSON.parse(await text(process.stdin)) as readonly { path: string; text: string }[];
  const cwd = process.cwd();
  let eslint: ESLintInstance;
  try {
    const entry = createRequire(resolve(eslintPackage!, 'package.json')).resolve(eslintPackage!);
    const module = await import(pathToFileURL(entry).href) as ESLintModule & { default?: ESLintModule };
    // A CommonJS ESLint exports its API as the default export, and as named exports where Node.js detects them.
    const loadESLint = module.loadESLint ?? module.default?.loadESLint;
    if (typeof loadESLint !== 'function') return fail('ESLint 8.57.0 or later is required');
    // loadESLint chooses the flat or the legacy configuration as the eslint command does.
    const ESLint = await loadESLint({ cwd });
    eslint = new ESLint({ cwd });
    // ESLint loads its configuration on first use; a broken one fails the run rather than each file.
    if (files[0] !== undefined) await eslint.calculateConfigForFile(resolve(cwd, files[0].path));
  } catch (error) {
    return fail(firstLine(error));
  }
  const results = [];
  for (const { path, text: code } of files) {
    try {
      const linted = await eslint.lintText(code, { filePath: resolve(cwd, path), warnIgnored: false });
      const messages = linted.flatMap(result => result.messages.map(({ ruleId, severity, message, line, endLine, fatal }) =>
        ({ ruleId, severity, message, line, endLine, fatal })));
      results.push({ path, messages });
    } catch (error) {
      results.push({ path, error: firstLine(error) });
    }
  }
  print(JSON.stringify(results));
}

function fail(error: string): void {
  print(JSON.stringify({ error }));
}

function firstLine(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.split('\n').map(line => line.trim()).find(Boolean) ?? 'unknown error';
}

await main();
