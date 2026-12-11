import { ruleFor } from './language.js';
import type { Node, TreeCursor } from 'web-tree-sitter';
import type { Grammar, NodeRule } from './language.js';
import type { SourceLines } from '@repometry/core/internal/model/source-lines.js';

export class Flow {
  cyclomatic = 1;
  cognitive = 0;
  returns = 0;
  depth = 0;
  deepest?: Node;

  block(node: Node, depth: number, chained = false): void {
    this.cognitive += chained ? 1 : 1 + depth;
    if (depth + 1 <= this.depth) return;
    this.depth = depth + 1;
    this.deepest = node;
  }
}

export interface Visit {
  readonly node: Node;
  readonly type?: string;
  readonly flow: Flow;
  readonly depth: number;
  readonly parent?: NodeRule['flow'];
  readonly logical?: string;
  readonly chained?: boolean;
}

export type Work = Visit | (() => void);

const childBatchSize = 128;

export class Traversal {
  private readonly pending: Work[] = [];
  private readonly cursors = new Set<TreeCursor>();
  private readonly batchChildren: boolean;

  constructor(readonly grammar: Grammar, private readonly source: SourceLines) {
    this.batchChildren = source.text.length >= 256 * 1024;
  }

  run(root: Node, module: Flow, visit: (task: Visit) => void): void {
    this.runWork(() => this.children(root, module, 0), visit);
  }

  runScope(node: Node, visit: (task: Visit) => void): void {
    this.runWork(() => this.next([{ node, flow: new Flow(), depth: 0 }]), visit);
  }

  private runWork(schedule: () => void, visit: (task: Visit) => void): void {
    try {
      schedule();
      while (this.pending.length) {
        const item = this.pending.pop()!;
        if (typeof item === 'function') item();
        else visit(item);
      }
    } finally {
      for (const cursor of this.cursors) cursor.delete();
      this.cursors.clear();
    }
  }

  next(items: readonly Work[]): void {
    for (let index = items.length - 1; index >= 0; index--) this.pending.push(items[index]!);
  }

  named(node: Node): Node[] {
    const excluded = this.excludedChild(node, node.type);
    return node.namedChildren.filter(child => child.id !== excluded && !this.ignored(child.type));
  }

  ignored(type: string): boolean {
    return this.grammar.comments.has(type) || this.grammar.extras.has(type);
  }

  private excludedChild(node: Node, type: string): number | undefined {
    const field = this.grammar.ignoredFields?.[type];
    return field === undefined ? undefined : node.childForFieldName(field)?.id;
  }

  children(node: Node, flow: Flow, depth: number, parent?: NodeRule['flow'], logical?: string, type = node.type): void {
    const ordered = ruleFor(this.grammar, node, type)?.order;
    const prepare = (child: Node, childType: string): Work => {
      if (ruleFor(this.grammar, child, childType)?.flow !== 'filter') return { node: child, type: childType, flow, depth, parent, logical };
      const at = depth++;
      return () => {
        flow.block(this.condition(child), at);
        this.children(child, flow, at + 1);
      };
    };
    if (this.batchChildren && !ordered && !this.grammar.ignoredFields?.[type] && node.namedChildCount > childBatchSize) {
      return this.batches(node, prepare);
    }
    const work: Work[] = [];
    if (ordered) {
      const names = this.named(node);
      for (const index of ordered) {
        const child = names[index];
        if (child) work.push(prepare(child, child.type));
      }
    } else {
      const excluded = this.excludedChild(node, type);
      for (const child of node.namedChildren) {
        const childType = child.type;
        if (child.id !== excluded && !this.ignored(childType)) work.push(prepare(child, childType));
      }
    }
    if (!work.length) this.checkEmptyBlock(node);
    this.next(work);
  }

  private checkEmptyBlock(node: Node): void {
    if (node.type === this.grammar.requireNonemptyBlock) {
      throw new SyntaxError('Expected a statement in the block at ' + this.source.location(node.startIndex, this.grammar.columns));
    }
  }

  /** Wide subtrees are visited in source order without caching an array of all child wrappers on their parent. */
  private batches(node: Node, prepare: (child: Node, type: string) => Work): void {
    const cursor = node.walk();
    this.cursors.add(cursor);
    cursor.gotoFirstChild();
    let hasChildren = false;
    const resume = () => {
      const work: Work[] = [];
      do {
        if (cursor.nodeIsNamed) {
          const type = cursor.nodeType;
          if (!this.ignored(type)) work.push(prepare(cursor.currentNode, type));
        }
        if (cursor.gotoNextSibling()) continue;
        this.cursors.delete(cursor);
        cursor.delete();
        if (!hasChildren && !work.length) this.checkEmptyBlock(node);
        this.next(work);
        return;
      } while (work.length < childBatchSize);
      hasChildren = true;
      this.pending.push(resume);
      this.next(work);
    };
    resume();
  }

  condition(node: Node): Node {
    let expression = this.named(node)[0] ?? node;
    while (this.grammar.parens.has(expression.type)) {
      const child = this.named(expression)[0];
      if (!child) break;
      expression = child;
    }
    return expression;
  }
}
