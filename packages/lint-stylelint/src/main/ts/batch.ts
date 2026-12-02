// Lints many files in one process with the Stylelint package given as the first argument, from the current folder.
// It reads [{ path, text }] as JSON on stdin and prints [{ path, warnings, invalidOptions } | { path, error }] as JSON
// on stdout, or { error } when Stylelint cannot load.
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { text } from 'node:stream/consumers';
import { pathToFileURL } from 'node:url';

type Warning = Readonly<Record<'rule' | 'severity' | 'text' | 'line' | 'column' | 'endLine', unknown>>;
interface LintResult {
  readonly warnings?: readonly Warning[];
  readonly parseErrors?: readonly Readonly<Record<'stylelintType' | 'text' | 'line' | 'column', unknown>>[];
  readonly invalidOptionWarnings?: readonly { readonly text: unknown }[];
}
type Lint = (options: { code: string; codeFilename: string; cwd: string }) => Promise<{ readonly results: readonly LintResult[] }>;
type StylelintModule = { lint?: Lint };

// Plugins may print; stdout carries only the results.
const print = process.stdout.write.bind(process.stdout);
process.stdout.write = process.stderr.write.bind(process.stderr) as typeof process.stdout.write;

async function main(): Promise<void> {
  const [stylelintPackage] = process.argv.slice(2);
  const files = JSON.parse(await text(process.stdin)) as readonly { path: string; text: string }[];
  const cwd = process.cwd();
  let lint: Lint;
  try {
    const entry = createRequire(resolve(stylelintPackage!, 'package.json')).resolve(stylelintPackage!);
    const module = await import(pathToFileURL(entry).href) as StylelintModule & { default?: StylelintModule };
    // A CommonJS Stylelint exports its API as the default export, and as named exports where Node.js detects them.
    const found = module.lint ?? module.default?.lint;
    if (typeof found !== 'function') return fail('the Stylelint package has no lint function');
    lint = found;
  } catch (error) {
    return fail(firstLine(error));
  }
  const results = [];
  for (const { path, text: code } of files) {
    try {
      // As `stylelint --stdin-filename PATH`: the configuration is looked up from the file's folder, and an ignored file gives no result.
      const { results: linted } = await lint({ code, codeFilename: resolve(cwd, path), cwd });
      // Stylelint's own formatters show a parse error as an error with its type as the rule, and a warning without severity as an error.
      const warnings = linted.flatMap(result => [
        ...(result.parseErrors ?? []).map(({ stylelintType, text: message, line, column }) =>
          ({ rule: stylelintType, severity: 'error', text: message, line, column })),
        ...(result.warnings ?? []).map(({ rule, severity, text: message, line, column, endLine }) =>
          ({ rule, severity: severity ?? 'error', text: message, line, column, endLine })),
      ]);
      const invalidOptions = linted.flatMap(result => (result.invalidOptionWarnings ?? []).map(warning => warning.text));
      results.push({ path, warnings, invalidOptions });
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
