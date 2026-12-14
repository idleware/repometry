import { jsonArray, rawWords } from './dockerfile-parser.js';
import type { Instruction } from './dockerfile-parser.js';

const downloads: ReadonlySet<string | undefined> = new Set(['curl', 'wget']);
const shells = new Set(['sh', 'bash', 'zsh', 'ksh', 'mksh', 'dash', 'ash', 'fish', 'csh', 'tcsh']);
const prefixes = new Set(['!', '{', 'command', 'do', 'elif', 'else', 'env', 'exec', 'if', 'nice', 'nohup', 'sudo', 'then', 'time', 'until', 'while']);
const prefixOptionsWithValues = new Set(['-C', '-D', '-S', '-T', '-U', '-g', '-h', '-n', '-p', '-r', '-t', '-u']);
const aptOptionsWithValues = new Set(['-c', '-o', '-t', '--config-file', '--option', '--target-release']);
const upgrades = new Set(['upgrade', 'dist-upgrade', 'full-upgrade']);

/** `-c` alone or inside a cluster of short options, as in `sh -ec`: the next word is the script. */
const commandFlag = /^-[A-Za-z]*c[A-Za-z]*$/;

/** The shell script a RUN executes: the exec-form `-c` argument, or the shell form plus heredocs that feed a shell. */
export function runScript({ args: raw, heredocs }: Instruction): string {
  const args = raw.replace(/^(?:--\S+\s+)*/, '');
  if (args.startsWith('[')) {
    const exec = jsonArray(args);
    if (exec !== undefined) {
      const flag = exec.findIndex(word => commandFlag.test(word));
      return shells.has(basename(exec[0] ?? '')) && flag > 0 && flag + 1 < exec.length ? exec[flag + 1]! : exec.join(' ');
    }
  }
  const items = rawWords(args);
  const feedsShell = isMarker(items[0]) || (shells.has(basename(items[0] ?? '')) && items.some(isMarker));
  return feedsShell ? [args, ...heredocs].join('\n') : args;
}

function isMarker(word: string | undefined): boolean {
  return word !== undefined && /^\d*<<-?[^<]+$/.test(word);
}

/** Split a shell script into pipelines of commands, each a list of unquoted words; comments are dropped. */
export function pipelines(script: string): string[][][] {
  return new PipelineReader(script).read();
}

class PipelineReader {
  private readonly result: string[][][] = [];
  private pipeline: string[][] = [];
  private current: string[] = [];
  private word = '';
  private started = false;
  private quote = '';

  constructor(private readonly script: string) {}

  read(): string[][][] {
    for (let index = 0; index < this.script.length; index++) {
      index = this.quote ? this.quoted(index) : this.unquoted(index);
    }
    this.endPipeline();
    return this.result;
  }

  private endWord(): void {
    if (this.started) this.current.push(this.word);
    this.word = '';
    this.started = false;
  }

  private endCommand(): void {
    this.endWord();
    if (this.current.length > 0) this.pipeline.push(this.current);
    this.current = [];
  }

  private endPipeline(): void {
    this.endCommand();
    if (this.pipeline.length > 0) this.result.push(this.pipeline);
    this.pipeline = [];
  }

  private quoted(index: number): number {
    const { script } = this;
    const char = script[index]!;
    if (char === this.quote) this.quote = '';
    else if (char === '\\' && this.quote === '"' && index + 1 < script.length) this.word += script[++index];
    else this.word += char;
    return index;
  }

  private unquoted(index: number): number {
    const { script } = this;
    const char = script[index]!;
    const next = script[index + 1];
    switch (char) {
      case '\\': return this.escaped(index);
      case '"':
      case "'":
        this.quote = char;
        this.started = true;
        return index;
      case '#':
        if (!this.started) return commentEnd(script, index);
        break;
      case '\n':
      case ';':
        this.endPipeline();
        return index;
      case '&':
      case '|':
        if (isPipelineBoundary(script[index - 1], next)) return this.operator(char, next, index);
        break;
    }
    if (/\s|[()]/.test(char)) this.endWord();
    else {
      this.word += char;
      this.started = true;
    }
    return index;
  }

  private escaped(index: number): number {
    const next = this.script[index + 1];
    if (next === undefined) return index;
    if (next !== '\n') {
      this.word += next;
      this.started = true;
    }
    return index + 1;
  }

  private operator(char: string, next: string | undefined, index: number): number {
    if (char === '|' && next !== '|') {
      this.endCommand();
      return index + Number(next === '&');
    }
    this.endPipeline();
    return index + Number(char === next);
  }
}

function commentEnd(script: string, index: number): number {
  const end = script.indexOf('\n', index + 1);
  return (end === -1 ? script.length : end) - 1;
}

function isPipelineBoundary(previous: string | undefined, next: string | undefined): boolean {
  return previous !== '>' && previous !== '<' && next !== '>';
}

/** Resolve the executed program, skipping variable assignments and wrappers such as sudo or env with their options. */
function command(items: readonly string[]): { readonly name: string | undefined; readonly args: readonly string[]; readonly sudo: boolean } {
  let sudo = false;
  let index = 0;
  while (index < items.length) {
    const word = items[index]!;
    if (/^[A-Za-z_]\w*=/.test(word)) {
      index++;
      continue;
    }
    const name = basename(word);
    if (!prefixes.has(name)) return { name, args: items.slice(index + 1), sudo };
    if (name === 'sudo') sudo = true;
    index = skipPrefixOptions(items, index + 1);
  }
  return { name: undefined, args: [], sudo };
}

function skipPrefixOptions(items: readonly string[], index: number): number {
  while (index < items.length && items[index]!.startsWith('-') && items[index] !== '-') {
    index += prefixOptionsWithValues.has(items[index]!) ? 2 : 1;
  }
  return index;
}

export function pipesDownloadToShell(pipeline: readonly string[][]): boolean {
  const commands = pipeline.map(command);
  const download = commands.findIndex(({ name, args }) => downloads.has(name) && writesToPipe(args));
  return download >= 0 && commands.slice(download + 1).some(({ name }) => name !== undefined && shells.has(name));
}

/** Standard output leaves the pipe when its last redirection is to a file; `>&N` may still point at the pipe. */
function writesToPipe(args: readonly string[]): boolean {
  return !args.findLast(arg => /^[&1]?>/.test(arg))?.match(/^[&1]?>[>|]?(?!&)/);
}

export function upgradesAllPackages(items: readonly string[]): boolean {
  const { name, args } = command(items);
  if (name !== 'apt-get' && name !== 'apt') return false;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (aptOptionsWithValues.has(arg)) index++;
    else if (!arg.startsWith('-')) return upgrades.has(arg);
  }
  return false;
}

function basename(word: string): string {
  return word.slice(word.lastIndexOf('/') + 1);
}

export function runsSudo(items: readonly string[]): boolean {
  return command(items).sudo;
}
