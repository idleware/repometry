import assert from 'node:assert/strict';
import { test } from 'node:test';
import manifest from '@repometry/language-php';
import { fileMetrics } from '@repometry/report/internal/json/projections/file-metrics.js';
import { fileTypesById } from '@repometry/report/internal/json/projections/file-types.js';
import type { Case } from './helpers/language.js';
import { cases, parser } from './helpers/language.js';
import { analyzeSnapshot } from './helpers/analysis.js';
import { bundledLanguages } from './helpers/wasm-plugin.js';
import { detectMissingLanguages } from '../../main/ts/compose/language-discovery.js';

test('Blade templates stay in the inventory as unmeasured files without taking PHP metrics', async () => {
  const template = 'resources/views/Report.blade.php';
  const php = 'src/Report.php';
  const source = Buffer.from('<?php function report() { return 1; }\n');
  const snapshot = { subject: { kind: 'commit', id: 'a'.repeat(40) } as const,
    files: [template, php].map(path => ({ path, bytes: source })) };
  const report = await analyzeSnapshot({ snapshot, excludedOutput: null }, [], undefined, bundledLanguages);
  assert.deepEqual(report.scope, { files: 1, parsed: 1 });
  assert.ok(report.measurements.some(measurement => measurement.path === php));
  assert.ok(report.measurements.every(measurement => measurement.path !== template));
  const metrics = fileMetrics(report);
  const blade = metrics.files.find(file => file.path === template);
  assert.ok(blade);
  assert.equal(blade.analysed, false);
  assert.equal(blade.lines, 1);
  assert.equal(blade.provider, undefined);
  assert.deepEqual(metrics.languages?.[blade.language!], { id: 'blade', label: 'Blade', color: '#f7523f', analysed: false });
  assert.equal(bundledLanguages.id('index.BLADE.PHP'), 'blade');
  assert.equal(bundledLanguages.id('Dockerfile.blade.php'), 'blade');
  assert.equal(detectMissingLanguages([]).candidate(template), false);
  assert.equal(detectMissingLanguages([]).candidate(php), true);
});

const phpSyntax = fileTypesById.get('php')!.syntax!;

const parse = parser(manifest, 'fixture.php');

test('PHP shorthand fallback keeps the path without scoring a conditional', async () => {
  const result = await parse(`<?php function fallback($a, $b, $c) { return ($a ?: $b) ?? $c; }
function choose($a, $b, $c) { return $a ? $b : $c; }`);
  assert.deepEqual(result.cognitiveFunctions?.map(row => row.value), [0, 1]);
  assert.deepEqual(result.cyclomaticFunctions?.map(row => row.value), [3, 2]);
  assert.deepEqual(result.observations?.filter(row => row.check === 'nested-control-flow').map(row => row.anchor), ['choose']);
});


const branch = (alternative: string) => `<?php
function branch($first, $second) {
    if ($first) {
        return 1;
    } ${alternative}
}
`;
const alternatives = [
  ['counts an elseif branch', 'elseif ($second) { return 2; } else { return 3; }', 3, 1, 3],
  ['counts else if like elseif', 'else if ($second) { return 2; } else { return 3; }', 3, 1, 3],
  ['keeps an if inside an else block nested', 'else {\n        if ($second) { return 2; } else { return 3; }\n    }', 5, 2, 6],
] as const;

test('the fallback catalogue uses syntax from the PHP package', () => assert.deepEqual(manifest.languages?.[0]?.syntax, phpSyntax));

cases('PHP', parse, [{
  name: 'measures class-like declarations, functions and closures in a mixed template',
  source: `<section>
<?php
// First comment.
/*
 * Second comment.
 */
interface Contract { public function run(int $n): int; }
trait Defaults { public function reset(): void {} }
enum Mode { case Ready; }
class Worker implements Contract {
    public function run(int $n = 0, ...$flags): int {
        // A comment inside the method body.
        function increment($n) { return $n + 1; }
        $f = function ($x) use ($n) { return $x + $n; };
        $g = fn ($x) => $x ? 1 : 0;
        return $g($f(increment($n))); // Code with a comment.
    }
}
function café($a) { return $a; } $a = /* π */ fn ($a) => $a;
$worker = new class { public function render() {} };
?>
</section>
`,
  expect: {
    lines: 22, classes: 5, functions: 8, commentLines: 5,
    codeLines: [1, 2, 7, 8, 9, 10, 11, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22], cognitiveComplexity: 1,
    'cyclomaticFunctions:name,line,column,value': [
      ['Defaults.reset', 8, 18, 1], ['Worker.run', 11, 5, 1],
      ['Worker.run.increment', 13, 9, 1], [undefined, 14, 14, 1], [undefined, 15, 14, 2],
      ['café', 19, 1, 1], [undefined, 19, 49, 1], ['render', 20, 23, 1],
    ],
    'function-parameters': [
      ['Defaults.reset', 8, 8, 0], ['Worker.run.increment', 13, 13, 1],
      ['Worker.run.(anonymous)', 14, 14, 1], ['Worker.run.(anonymous)', 15, 15, 1], ['Worker.run', 11, 17, 2],
      ['café', 19, 19, 1], ['(anonymous)', 19, 19, 1], ['render', 20, 20, 0],
    ],
    'return-statements': [
      ['Defaults.reset', 8, 8, 0], ['Worker.run.increment', 13, 13, 1],
      ['Worker.run.(anonymous)', 14, 14, 1], ['Worker.run.(anonymous)', 15, 15, 0], ['Worker.run', 11, 17, 1],
      ['café', 19, 19, 1], ['(anonymous)', 19, 19, 0], ['render', 20, 20, 0],
    ],
  },
  then: facts => assert.deepEqual(facts.cognitiveFunctions?.filter(row => row.value > 0), [{ line: 15, column: 14, value: 1 }]),
}, {
  name: 'measures concrete methods and skips signatures in classes, interfaces and traits',
  source: `<?php
interface Reader { public function read(int $count): string; }
abstract class Source {
    abstract protected function reset(bool $force): void;
    public function close(): void {}
}
trait Buffered { abstract protected function flush(): void; }
`,
  expect: {
    classes: 3, functions: 1, cyclomaticFunctions: [{ name: 'Source.close', line: 5, column: 5, value: 1 }],
    'function-parameters:anchor,value': [['Source.close', 0]],
  },
}, {
  name: 'counts loop decisions, sibling elseif branches and runs of boolean operators',
  source: `<?php
function flow($a, $b, $c, $d, $items) {
    if ($a && ($b || $c) && $d) {
        for (;;) {
            if ($a) { break; }
        }
    } elseif ($c OR ($a and $b)) {
        foreach ($items as $item) { continue; }
    } else {
        while ($c) { do { break 2; } while ($d); }
    }
}
`,
  expect: {
    cyclomaticFunctions: [{ name: 'flow', line: 2, column: 1, value: 13 }],
    cognitiveFunctions: [{ name: 'flow', line: 2, column: 1, value: 21 }],
    'boolean-logic:anchor,line,value': [['flow', 3, 3], ['flow', 7, 2]],
    'nested-control-flow:*': [{
      check: 'nested-control-flow', anchor: 'flow', line: 5, endLine: 5, label: 'flow · Control-flow depth', value: 3,
    }],
  },
},
...alternatives.map(([name, alternative, cognitive, depth, deepestLine]): Case => ({
  name, source: branch(alternative),
  expect: {
    cyclomaticFunctions: [{ name: 'branch', line: 2, column: 1, value: 3 }],
    cognitiveFunctions: [{ name: 'branch', line: 2, column: 1, value: cognitive }],
    'nested-control-flow:value,line': [[depth, deepestLine]],
  },
})), {
  name: 'counts nondefault switch and match arms, ternaries, catch and null-aware expressions',
  source: `<?php
function dispatch($value) {
    switch ($value) {
        case 1:
        case 2:
            return 1;
        default:
            goto done;
    }
    done:
    try {
        return match ($value) {
            1, 2 => 10,
            3 => $value ? 11 : 12,
            default => $value ?: 0,
        };
    } catch (LogicException|RuntimeException $error) {
        return 20;
    } finally {
        $result ??= $value?->method() ?? $value?->property;
    }
}
`,
  expect: {
    cyclomaticFunctions: [{ name: 'dispatch', line: 2, column: 1, value: 12 }],
    cognitiveFunctions: [{ name: 'dispatch', line: 2, column: 1, value: 6 }],
    'nested-control-flow:*': [{
      check: 'nested-control-flow', anchor: 'dispatch', line: 14, endLine: 14, label: 'dispatch · Control-flow depth', value: 2,
    }],
    'return-statements:value': [3],
  },
}, {
  name: 'accepts colon-delimited control flow across embedded markup',
  source: `<?php if ($ready): ?>
    <p>Ready</p>
<?php elseif ($loading): ?>
    <?= "Loading" ?>
<?php else: ?>
    <?php # Waiting. ?>
    <p>Waiting</p>
<?php endif ?>
`,
  expect: { functions: 0, cognitiveComplexity: 3, commentLines: 0, codeLines: [1, 2, 3, 4, 5, 6, 7, 8], 'nested-control-flow:value': [1] },
}, {
  name: 'recovery keeps intact neighboring methods and their enclosing name',
  source: `<?php
class Worker {
    public function broken() { return 1 }
    public function good($flag) { return $flag ? 1 : 2; }
}
`,
  expect: {
    recovery: { omitted: 2, reason: 'Expected ";"', location: 'line 3, column 40' },
    classes: 0, functions: 1, cyclomaticFunctions: [{ name: 'Worker.good', line: 4, column: 5, value: 2 }],
  },
}]);

test('PHP clone candidates retain definitions and body blocks while ignoring layout', async () => {
  const source = (name: string, start: number, markup = '') =>
    ['<?php', `function ${name}($input)`, '{', '    $total = 0;', markup,
      ...Array.from({ length: 15 }, (_, index) => `    $total += $input * ${start + index};`), '    return $total;', '}', ''].join('\n');
  const original = (await parse(source('first', 10))).clones;
  const formatted = (await parse(source('first', 10, '// Layout only.\n?>\n<p>Markup between statements.</p>\n<?php'))).clones;
  const renamed = (await parse(source('second', 20))).clones;
  assert.equal(original?.scheme, 'php-tokens/v1');
  assert.deepEqual(original?.candidates.map(({ line, endLine, codeLines, nodes }) => [line, endLine, codeLines, nodes]),
    [[2, 22, 20, 104], [3, 22, 19, 99]]);
  assert.deepEqual(original?.candidates.map(row => row.exact), formatted?.candidates.map(row => row.exact));
  assert.deepEqual(original?.candidates.map(row => row.similar), renamed?.candidates.map(row => row.similar));
  assert.notDeepEqual(original?.candidates.map(row => row.exact), renamed?.candidates.map(row => row.exact));
});
