import type { Scalar } from './actions-yaml.js';

type ReportInjection = (rule: 'script-injection', line: number, message: string) => void;

export function auditScript(script: Scalar, report: ReportInjection): void {
  const { fragments } = script;
  const starts: number[] = [];
  let offset = 0;
  for (const fragment of fragments) {
    starts.push(offset);
    offset += fragment.text.length + 1;
  }
  const source = fragments.map(fragment => fragment.text).join('\n');
  for (const match of source.matchAll(/\$\{\{([\s\S]*?)\}\}/g)) {
    const contexts = untrustedContexts(match[1]!);
    if (contexts.length === 0) continue;
    let index = 0;
    while (index + 1 < starts.length && starts[index + 1]! <= match.index) index++;
    report('script-injection', fragments[index]?.line ?? script.line,
      `The run script expands ${contexts.join(', ')} directly into the shell, so a crafted value can run arbitrary commands; pass it through an env variable instead.`);
  }
}

// Context an outside contributor can set through an issue, a comment, a pull request, a branch name or a commit.
const untrustedContext = new RegExp(String.raw`(?<![\w.-])(?:github\.head_ref|github\.event\.(?:`
  + String.raw`issue\.(?:title|body)|pull_request\.(?:title|body|head\.(?:ref|label|repo\.default_branch))|comment\.body|review\.body`
  + String.raw`|discussion\.(?:title|body)|pages\.\*\.page_name|commits\.\*\.(?:message|author\.(?:name|email)|committer\.(?:name|email))`
  + String.raw`|head_commit\.(?:message|author\.(?:name|email)|committer\.(?:name|email))`
  + String.raw`|workflow_run\.(?:head_branch|head_commit\.(?:message|author\.(?:name|email)))))(?![\w-])`, 'g');

function untrustedContexts(expression: string): string[] {
  const source = normalize(expression).replace(/'(?:[^']|'')*'/g, literal => `'${'_'.repeat(literal.length - 2)}'`);
  const found = new Set<string>();
  for (const match of source.matchAll(untrustedContext)) {
    if (!isBooleanOperand(source, match.index, match.index + match[0].length)) found.add(match[0]);
  }
  return [...found];
}

/** Expression property access is case-insensitive and may use index syntax: github.event['issue'].title, commits[0]. */
export function normalize(expression: string): string {
  return expression.toLowerCase()
    .replace(/\[\s*(['"])([^'"]*)\1\s*\]/g, '.$2')
    .replace(/\[\s*(?:\*|\d+)\s*\]/g, '.*');
}

/** A comparison or contains/startsWith/endsWith call turns the untrusted value into a boolean, which is safe to expand. */
function isBooleanOperand(source: string, start: number, end: number): boolean {
  if (/(?:[=!<>]=|[<>!])$/.test(source.slice(0, start).trimEnd()) || /^(?:[=!<>]=|[<>])/.test(source.slice(end).trimStart())) return true;
  let depth = 0;
  for (let index = start - 1; index >= 0; index--) {
    if (source[index] === ')') depth++;
    else if (source[index] === '(') {
      if (depth > 0) depth--;
      else if (/(?:^|[^\w.])(?:contains|startswith|endswith)\s*$/.test(source.slice(0, index))) return true;
    }
  }
  return false;
}
