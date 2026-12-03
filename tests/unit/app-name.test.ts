import assert from 'node:assert/strict';
import {
    APP_NAME_MAX_LENGTH,
    DEFAULT_APP_NAME,
    DEFAULT_DOCUMENT_TITLE,
    documentTitleFor,
    getAppName,
    getAppNameHtml,
    normalizeAppName,
    setAppName,
    withPosSuffix,
} from '../../lib/app-name';

// ── what gets stored: null means "the original name" ──
for (const value of [undefined, null, 42, '', '   ', 'Vendix', 'VENDIX', ' vendix ']) {
    assert.equal(normalizeAppName(value), null, `default: ${JSON.stringify(value)}`);
}
assert.equal(normalizeAppName('  Blush   Mart  '), 'Blush Mart');
assert.equal(normalizeAppName('Blush\n\tMart'), 'Blush Mart');
assert.equal(normalizeAppName('x'.repeat(100))?.length, APP_NAME_MAX_LENGTH);

// ── "POS" is appended once, never twice ──
assert.equal(withPosSuffix('Blush'), 'Blush POS');
assert.equal(withPosSuffix('Blush POS'), 'Blush POS');
assert.equal(withPosSuffix('blush pos system'), 'blush pos system');
assert.equal(withPosSuffix('Posada'), 'Posada POS');

// ── browser tab title ──
assert.equal(documentTitleFor(null), DEFAULT_DOCUMENT_TITLE);
assert.equal(documentTitleFor('Blush'), 'Blush POS');

// ── the client store (no window here, so nothing persists) ──
assert.equal(getAppName(), DEFAULT_APP_NAME);
setAppName('A&B <Store>');
assert.equal(getAppName(), 'A&B <Store>');
assert.equal(getAppNameHtml(), 'A&amp;B &lt;Store&gt;');
setAppName(null);
assert.equal(getAppName(), DEFAULT_APP_NAME);

console.log('✓ app-name');
