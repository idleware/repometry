import { readLines } from './lines.js';

export interface Distribution {
  readonly heading: string;
  readonly line: number;
  endLine: number;
  pathname?: string;
  provides?: string[];
  requirements?: string[];
}

const distributionName = /^[A-Za-z0-9_+.][A-Za-z0-9_.+-]*$/;

interface Reader {
  body: boolean;
  current?: Distribution;
  section?: string[];
}

/** Read the distributions of a `cpanfile.snapshot`, each with its fields. */
export function* distributions(text: string): Generator<Distribution> {
  const reader: Reader = { body: false };
  let header = false;
  for (const { text: row, offset } of readLines(text)) {
    if (offset === 0) {
      header = /^# carton snapshot format: version 1\.0[ \t]*$/i.test(row);
      if (!header) throw new Error('Invalid or unsupported Carton snapshot header');
      continue;
    }
    const closed = readRow(reader, row, offset + 1);
    if (closed) yield closed;
  }
  if (!header || !reader.body) throw new Error('Missing Carton distributions section');
  if (reader.current) yield reader.current;
}

/** Apply one row; return the distribution that a new heading closes. */
function readRow(reader: Reader, row: string, line: number): Distribution | undefined {
  if (!row.trim()) return undefined;
  if (!reader.body && row === 'DISTRIBUTIONS') {
    reader.body = true;
    return undefined;
  }
  const heading = /^ {2}(\S+)$/.exec(row)?.[1];
  const closed = reader.current;
  if (reader.body && heading && distributionName.test(heading)) {
    reader.current = { heading, line, endLine: line };
    reader.section = undefined;
    return closed;
  }
  if (!closed) throw new Error('Missing Carton distribution heading');
  readField(reader, closed, row);
  closed.endLine = line;
  return undefined;
}

function readField(reader: Reader, current: Distribution, row: string): void {
  const pathname = /^ {4}pathname: (.*)$/.exec(row)?.[1];
  if (pathname !== undefined && current.pathname === undefined) {
    current.pathname = pathname;
    reader.section = undefined;
  } else if (row === '    provides:' && current.provides === undefined) {
    reader.section = current.provides = [];
  } else if (row === '    requirements:' && current.requirements === undefined) {
    reader.section = current.requirements = [];
  } else {
    const module = /^ {6}([A-Za-z0-9_:]+) +(?:[v0-9._,=!<> \t]+|undef)$/.exec(row)?.[1];
    if (!reader.section || !module) throw new Error('Invalid Carton distribution field');
    reader.section.push(module);
  }
}
