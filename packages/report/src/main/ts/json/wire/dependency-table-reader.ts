import { byId, byName } from './dependency-table-format.js';

const escapes: Readonly<Record<string, string>> = { '\\': '\\', t: '\t', n: '\n', r: '\r' };

export function invalid(field: string): never {
  throw new Error('Invalid dependency asset ' + field);
}

export function number(value: string, field: string, signed = false): number {
  const pattern = signed ? /^-?[1-9]\d*$|^0$/ : /^(0|[1-9]\d*)$/;
  const parsed = Number(value);
  if (!pattern.test(value) || !Number.isSafeInteger(parsed)) invalid(field);
  return parsed;
}

export function required(value: string, field: string): string {
  if (value === '') invalid(field);
  return value;
}

export function choice<T extends string>(value: string, options: readonly T[], field: string): T {
  const result = options.find(item => item === value);
  if (result === undefined) invalid(field);
  return result;
}

/** Counts bound allocation before rows are decoded. An ordinary value cannot terminate a section. */
export class TableReader {
  private position = 1;
  private readonly lines: readonly string[];

  constructor(text: string, schema: string) {
    if (!text.endsWith('\n') || text.includes('\r')) invalid('line endings');
    this.lines = text.slice(0, -1).split('\n');
    if (this.lines[0] !== schema) invalid('schema');
  }

  count(name: string): number {
    const [label, value] = this.line(2);
    if (label !== name) invalid('section ' + name);
    const count = number(value!, name);
    if (count > this.lines.length - this.position) invalid('count for ' + name);
    return count;
  }

  line(fields?: number): string[] {
    const raw = this.lines[this.position++];
    if (raw === undefined) invalid('row');
    const parts = raw.split('\t');
    if (fields !== undefined && parts.length !== fields) invalid('row width');
    return parts.map(part => !part.includes('\\') ? part : part.replace(/\\(.)|\\$/g, (_, code: string | undefined) => {
      if (code === undefined || !Object.hasOwn(escapes, code)) invalid('escape');
      return escapes[code]!;
    }));
  }

  rows<T>(name: string, read: () => T): T[] {
    return Array.from({ length: this.count(name) }, read);
  }

  has(name: string): boolean {
    return this.lines[this.position]?.startsWith(name + '\t') === true;
  }

  end(): void {
    if (this.position !== this.lines.length) invalid('trailing content');
  }
}

/** The fields whose value is defined, in their order. */
export function known<T extends Record<string, unknown>>(fields: T): { [K in keyof T]?: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as { [K in keyof T]?: Exclude<T[K], undefined> };
}

export function decodeTargets(fields: readonly string[], field: string): string[] {
  if (!fields.length) invalid(field);
  return fields.map(target => target.startsWith(byName) || target.startsWith(byId) ? target : invalid(field));
}
