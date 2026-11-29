import { isSymbol, tomlRecords } from './toml-statements.js';
import type { TomlStatement, TomlToken } from './toml-statements.js';
import type { LockFormat, LockGraph, LockInput, LockPackage, Loss } from '../model.js';

export const terraform: LockFormat = { id: 'terraform', ecosystem: 'terraform', files: ['.terraform.lock.hcl'],
  edges: false, direct: false, licenses: false, integrity: true };

const providerAddress = /^(?:[A-Za-z0-9.-]+(?::\d+)?\/)?[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+$/;

function stringList(tokens: readonly TomlToken[], position: number): [string[], number] {
  const values: string[] = [];
  let expected = true;
  for (let index = position + 1; index < tokens.length; index++) {
    const token = tokens[index]!;
    if (isSymbol(token, ']')) return [values, index + 1];
    if (expected && token.kind === 'text') values.push(token.value);
    else if (expected || !isSymbol(token, ',')) throw new Error('Invalid Terraform provider hashes');
    expected = !expected;
  }
  throw new Error('Unclosed Terraform provider hashes');
}

function providerFields(tokens: readonly TomlToken[]): ReadonlyMap<string, string | readonly string[]> {
  const fields = new Map<string, string | readonly string[]>();
  for (let index = 0; index < tokens.length;) {
    const key = tokens[index];
    const separator = tokens[index + 1];
    const value = tokens[index + 2];
    if (key?.kind !== 'bare' || !isSymbol(separator, '=') || fields.has(key.value)) {
      throw new Error('Invalid Terraform provider field');
    }
    if (value?.kind === 'text') {
      fields.set(key.value, value.value);
      index += 3;
    } else if (isSymbol(value, '[')) {
      const [items, end] = stringList(tokens, index + 2);
      fields.set(key.value, items);
      index = end;
    } else throw new Error('Invalid Terraform provider field value');
  }
  return fields;
}

function readProvider({ tokens, line, endLine }: TomlStatement): { row: LockPackage; multipleDigests: boolean } {
  const [type, address, bracket] = tokens;
  if (type?.kind !== 'bare' || type.value !== 'provider' || address?.kind !== 'text' || !providerAddress.test(address.value)
    || !isSymbol(bracket, '{') || !isSymbol(tokens.at(-1), '}')) throw new Error('Invalid Terraform lock provider block');
  const fields = providerFields(tokens.slice(3, -1));
  const version = fields.get('version');
  const hashes = fields.get('hashes');
  if (typeof version !== 'string' || version === '' || (hashes !== undefined && !Array.isArray(hashes))) {
    throw new Error('Invalid Terraform provider version or hashes');
  }
  const pieces = address.value.split('/');
  if (pieces.length === 2) pieces.unshift('registry.terraform.io');
  const name = pieces.at(-1)!;
  const id = 'pkg:terraform/' + pieces.map(encodeURIComponent).join('/') + '@' + encodeURIComponent(version);
  const recorded = new Set(hashes ?? []);
  for (const digest of recorded) {
    if (!/^[a-z][a-z0-9-]*:[A-Za-z0-9+/]+={0,2}$/i.test(digest)) throw new Error('Invalid Terraform provider checksum');
  }
  return { row: { id, name, version, source: 'registry', groups: [], direct: 'unknown', line, endLine,
    ...(recorded.size === 1 ? { integrity: recorded.values().next().value } : {}) }, multipleDigests: recorded.size > 1 };
}

export function readTerraform({ text }: LockInput): LockGraph {
  const packages: LockPackage[] = [];
  const seen = new Set<string>();
  let integrityLoss = false;
  for (const statement of tomlRecords(text)) {
    const { row, multipleDigests } = readProvider(statement);
    const identity = row.id.slice(0, row.id.lastIndexOf('@'));
    if (seen.has(identity)) throw new Error('Duplicate Terraform provider address');
    seen.add(identity);
    packages.push(row);
    integrityLoss ||= multipleDigests;
  }
  const losses: Loss[] = ['edges', 'roots', 'direct', 'groups', 'licenses'];
  if (integrityLoss) losses.push('integrity');
  return { format: 'terraform', ecosystem: 'terraform', packages, edges: [], roots: [], losses };
}
