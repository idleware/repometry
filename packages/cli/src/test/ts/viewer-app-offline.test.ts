import { loadShell, resetDom } from './helpers/viewer-dom.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { InspectionAsset } from '@repometry/report/internal/json/wire/inspection-details-model.js';
import { localInspectionFile } from '@repometry/report/internal/json/wire/inspection-delta.js';
import type { RepositorySummary } from '@repometry/report/internal/json/wire/summary-model.js';

// A report whose package list is missing from the export.
const sha = 'f'.repeat(40);
const detail = `inspection/${sha}-${'0'.repeat(64)}.json`;

const summary: RepositorySummary = {
  schema: 'urn:repometry:schema:repository-summary:1',
  commits: [{
    sha, generatedAt: '2026-02-01T08:00:00.000Z', committedAt: '2026-02-01T08:00:00.000Z', status: 'complete', files: 1, parsed: 1,
    lines: 10, functions: 1, maxComplexity: 1, lineCoverage: null, detail,
    quality: { codeLines: 8, comments: 0, classes: 0, cognitiveComplexity: 0, duplication: null, maintainability: null },
  }],
};

const asset: InspectionAsset = {
  schema: 'urn:repometry:schema:viewer-inspection:1', sha,
  inspection: {
    metrics: {
      schema: 'urn:repometry:schema:file-metrics:1', subject: { kind: 'commit', id: sha }, generatedAt: '2026-02-01T08:00:00.000Z',
      status: 'complete', scope: { files: 1, parsed: 1 }, unassignedDiagnostics: 0, hotspots: { complexity: [], missedLines: [] },
      files: [{ path: 'main.go', lines: 10, functions: 1, complexity: { sum: 1, maximum: 1, measuredFunctions: 1 }, lineCoverage: null,
        diagnosticCount: 0, quality: { codeLines: 8 } }],
      directories: [{ path: '', files: 1, lines: 10, functions: 1, complexity: { sum: 1, maximum: 1, measuredFunctions: 1 }, lineCoverage: null,
        diagnosticCount: 0, sizeMeasuredFiles: 1, coverageMeasuredFiles: 0, quality: { codeLines: 8 } }],
    },
    functions: [], diagnostics: [], findings: [], dependencyAsset: 'dependencies/go.json',
  },
};

const requested: string[] = [];
const settle = () => new Promise(resolve => setTimeout(resolve, 20));
const squash = (value: string | null | undefined) => (value ?? '').replace(/\s+/g, ' ').trim();

async function go(hash: string): Promise<void> {
  location.hash = hash;
  await settle();
}

test('a report missing its package list says so', async t => {
  resetDom('http://localhost/report/#dependencies');
  loadShell();
  document.querySelector('meta[name="repometry-view"]')!.setAttribute('content', 'local');
  document.querySelector('meta[name="repometry-project"]')!.setAttribute('content', 'Gopher');
  globalThis.fetch = (async (input: string) => {
    requested.push(input);
    if (input === './summary.json') return Response.json(summary);
    if (input === `./${detail}`) return new Response(localInspectionFile(asset));
    return new Response('Not found', { status: 404 });
  }) as typeof fetch;
  await import('@repometry/report/internal/html/app/viewer.js');
  await settle();

  await t.test('the project name titles the report', () => {
    assert.equal(document.title, 'Gopher · Repometry');
    assert.equal(document.getElementById('project-name')?.textContent, 'Gopher');
  });

  await t.test('Dependencies says the package list could not load', () => {
    assert.equal(squash(document.getElementById('dependencies-content')?.textContent), 'Could not load the dependency list.');
    assert.ok(requested.includes('./dependencies/go.json'));
  });

  await t.test('a commit without findings or diagnostics keeps the Diagnostics tab out of the bar', async () => {
    await go('#issues');
    assert.equal(document.getElementById('issues-count')?.textContent, '0');
    assert.equal(document.querySelector<HTMLElement>('#navigation a[data-page="diagnostics"]')?.hidden, true);
  });
});
