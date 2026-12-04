import { NODE_FIELDS, VISITOR_KEYS, isFunction, isStatement } from '@babel/types';
import type { Node } from '@babel/types';
import { createHash } from 'node:crypto';
import type { InspectionInputs } from '@repometry/core/internal/engine/plugin.js';
import type { Candidate, CloneSource } from '@repometry/core/internal/model/clone-source.js';
import { lowerBound } from '@repometry/core/internal/model/source-lines.js';
import type { SourceLines } from '@repometry/core/internal/model/source-lines.js';
import { duplicationSettings } from '@repometry/core/internal/profile/maintainability.js';

export function cloneCandidates(path: string, ast: Node, codeLines: readonly number[], source: SourceLines,
  { minCodeLines, minNodes }: NonNullable<InspectionInputs['duplication']> = duplicationSettings): CloneSource {
  const candidates: Candidate[] = [];
  if (codeLines.length >= minCodeLines) walk(ast);
  return { path, codeLines, candidates };

  function walk(node: Node): { exact: string; similar: string; nodes: number } {
    let nodes = 1;
    const exact: unknown[] = [node.type];
    const similar: unknown[] = [node.type];
    const properties = node as unknown as Record<string, unknown>;
    const keys = VISITOR_KEYS[node.type] ?? [];
    for (const key of keys) {
      const value = properties[key];
      const descendants = (Array.isArray(value) ? value : [value]).map((child: Node | null | undefined) => child ? walk(child) : null);
      for (const descendant of descendants) nodes += descendant?.nodes ?? 0;
      exact.push(descendants.map(descendant => descendant?.exact ?? null));
      similar.push(descendants.map(descendant => descendant?.similar ?? null));
    }
    for (const key of Object.keys(NODE_FIELDS[node.type] ?? {})) {
      if (keys.includes(key)) continue;
      const value = properties[key] ?? null;
      exact.push(value);
      similar.push(normalized(node.type, key) ? null : value);
    }
    const fingerprint = { exact: hash(exact), similar: hash(similar), nodes };
    const { start, end } = node;
    const eligible = (isFunction(node) || isStatement(node) || node.type === 'SwitchCase') && node.type !== 'EmptyStatement';
    if (eligible && nodes >= minNodes && start != null && end != null) {
      const { line, endLine } = source.position({ start, end });
      const codeCount = lowerBound(codeLines, endLine + 1) - lowerBound(codeLines, line);
      if (codeCount >= minCodeLines) {
        candidates.push({ ...fingerprint, start, end, line, endLine, codeLines: codeCount });
      }
    }
    return fingerprint;
  }
}

function normalized(type: Node['type'], property: string): boolean {
  if ((type === 'Identifier' || type === 'JSXIdentifier') && property === 'name') return true;
  if (type === 'RegExpLiteral' && property === 'pattern') return true;
  return property === 'value' && (type.endsWith('Literal') || type === 'TemplateElement');
}

function hash(parts: readonly unknown[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('base64url');
}
