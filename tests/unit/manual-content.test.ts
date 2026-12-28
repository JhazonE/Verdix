import assert from 'node:assert/strict';
import { CHAPTERS } from '../../scripts/manual/content';
import { SCREENS } from '../../scripts/manual/screens';

const allBlocks = CHAPTERS.flatMap((c) => c.sections.flatMap((s) => s.blocks));

// slug is the join key between SCREENS, the PNG filenames, and figure blocks.
// A typo here silently yields a [SCREENSHOT MISSING] box in the built manual.
const knownSlugs = new Set(SCREENS.map((s) => s.slug));
const badRefs = allBlocks
  .filter((b) => b.kind === 'figure')
  .map((b) => (b as { kind: 'figure'; slug: string }).slug)
  .filter((slug) => !knownSlugs.has(slug));
assert.deepEqual(badRefs, [], `content references unknown screen slugs: ${badRefs.join(', ')}`);

// Reverse direction: a screen registered in SCREENS with no figure block ever
// referencing it gets captured (~45s wasted) and produces a PNG that never
// appears in the manual.
const referencedSlugs = new Set(
  allBlocks
    .filter((b) => b.kind === 'figure')
    .map((b) => (b as { kind: 'figure'; slug: string }).slug),
);
const unusedScreens = SCREENS.map((s) => s.slug).filter((slug) => !referencedSlugs.has(slug));
assert.deepEqual(unusedScreens, [], `screens have no figure block referencing them: ${unusedScreens.join(', ')}`);

assert.deepEqual(CHAPTERS.map((c) => c.number), [1, 2, 3, 4, 5, 6, 7, 8], 'chapters 1-8');

for (const c of CHAPTERS) {
  assert.ok(c.sections.length > 0, `chapter ${c.number} has no sections`);
  for (const s of c.sections) {
    assert.ok(s.blocks.length > 0, `section "${s.heading}" is empty`);
  }
}

const serialized = JSON.stringify(CHAPTERS);
for (const marker of ['TODO', 'TBD', 'Lorem ipsum', 'FIXME']) {
  assert.ok(!serialized.includes(marker), `content still contains "${marker}"`);
}

// The Reports chapter indexes the report pages that get no procedure of their own.
const reports = CHAPTERS.find((c) => c.title === 'Reports');
assert.ok(reports, 'the Reports chapter exists');
const reportRows = reports.sections
  .flatMap((s) => s.blocks)
  .filter((b) => b.kind === 'table')
  .reduce((n, t) => n + (t as { kind: 'table'; rows: string[][] }).rows.length, 0);
// 16, not 23: Top Sales, Top Volume and Profit Margin were merged into Sales by
// Product (its Rank by selector), Cost vs Retail into Inventory, and Split
// Payments into Sales Summary, so they no longer have rows of their own; and the
// manual leaves out the purchase reports along with the Purchasing chapter.
assert.ok(reportRows >= 16, `report index lists ${reportRows} reports, expected at least 16`);

console.log('manual-content: all assertions passed');
