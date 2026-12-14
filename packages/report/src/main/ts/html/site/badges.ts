import { coverageGrade, lowestGrade, securityGrade } from '@repometry/core/internal/model/quality-summary.js';
import type { Grade, QualitySummary } from '@repometry/core/internal/model/quality-summary.js';
import type { PublicHistoryEntry } from '../../json/wire/public-history-model.js';

const colors: Record<Grade, string> = { A: '#5ec269', B: '#74a83a', C: '#f3b01d', D: '#ec8a2c', F: '#db4a3f' };
const unavailable = '#6b7684';

interface SecurityCounts { readonly critical?: number; readonly high: number; readonly medium: number; readonly low: number; readonly unknown: number }

/**
 * The README badges, all always written. A category is measured when its input exists: coverage lines,
 * a maintainability grade, scanner counts (zero findings grade A) and a Legal summary (checked dependencies).
 * The repometry badge shows the lowest measured grade.
 */
export function badges(report: PublicHistoryEntry | undefined, quality: QualitySummary | undefined,
  security?: SecurityCounts): Map<string, Buffer> {
  const lines = report?.lineCoverage;
  const ratio = lines && lines.total > 0 ? lines.covered / lines.total : null;
  const maintainability = quality?.maintainability?.grade ?? null;
  const coverage = lines && lines.total > 0 ? `${BigInt(lines.covered) * 100n / BigInt(lines.total)}%` : '—';
  const coverageLetter = ratio === null ? null : coverageGrade(ratio);
  const securityLetter = security ? securityGrade(security) : null;
  const legalLetter = quality?.legal?.grade ?? null;
  const overall = lowestGrade([maintainability, coverageLetter, securityLetter, legalLetter]);
  return new Map([
    ['coverage.svg', badge('coverage', coverage, coverageLetter)],
    ['legal.svg', badge('legal', legalLetter ?? '—', legalLetter)],
    ['maintainability.svg', badge('maintainability', maintainability ?? '—', maintainability)],
    ['repometry.svg', badge('repometry', overall ?? '—', overall)],
    ['security.svg', badge('security', securityLetter ?? '—', securityLetter)],
  ]);
}

function badge(name: string, value: string, grade: Grade | null): Buffer {
  const fill = grade ? colors[grade] : unavailable;
  const labelTextWidth = Math.round(textWidth(name));
  const valueTextWidth = Math.round(textWidth(value) * 1.12);
  const padding = 7;
  const labelWidth = labelTextWidth + 2 * padding;
  const valueWidth = valueTextWidth + 2 * padding;
  const width = labelWidth + valueWidth;
  const clipId = `${name}-clip`;
  const labelId = `${name}-label`;
  const valueId = `${name}-value`;
  // The letters are drawn twice: a dark copy a pixel lower is their shadow, as on the badges a README sets them beside.
  const texts = (y: number) => `
    <text x="${padding}" y="${y}" font-weight="400" textLength="${labelTextWidth}" lengthAdjust="spacingAndGlyphs">${name}</text>
    <text x="${labelWidth + padding}" y="${y}" font-weight="700" textLength="${valueTextWidth}" lengthAdjust="spacingAndGlyphs">${value}</text>\n    `;
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="20" viewBox="0 0 ${width} 20" role="img" aria-label="${name}: ${value}">
  <defs>
    <clipPath id="${clipId}"><rect width="${width}" height="20" rx="3"/></clipPath>
    <linearGradient id="${labelId}" x2="0" y2="100%">
      <stop stop-color="#475265"/>
      <stop offset="1" stop-color="#3a4557"/>
    </linearGradient>
    <linearGradient id="${valueId}" x2="0" y2="100%">
      <stop stop-color="#fff" stop-opacity=".06"/>
      <stop offset="1" stop-color="#000" stop-opacity=".06"/>
    </linearGradient>
  </defs>
  <g clip-path="url(#${clipId})">
    <rect width="${labelWidth}" height="20" fill="url(#${labelId})"/>
    <rect x="${labelWidth}" width="${valueWidth}" height="20" fill="${fill}"/>
    <rect x="${labelWidth}" width="${valueWidth}" height="20" fill="url(#${valueId})"/>
  </g>
  <g aria-hidden="true" font-family="-apple-system,BlinkMacSystemFont,'Segoe UI','Noto Sans',Helvetica,Arial,sans-serif" font-size="11">
    <g fill="#010101" fill-opacity=".22">${texts(15)}</g>
    <g fill="#fff">${texts(14)}</g>
  </g>
</svg>\n`);
}

function textWidth(text: string): number {
  let width = 0;
  for (const character of text) {
    if (/[ijl]/.test(character)) width += 3.4;
    else if (/[mwMW]/.test(character)) width += 7.6;
    else if (/[A-Z]/.test(character)) width += 7.4;
    else if (/[0-9%]/.test(character)) width += 6.6;
    else if (character === '—') width += 11;
    else width += 6.2;
  }
  return width;
}
