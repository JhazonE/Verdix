import assert from 'node:assert/strict';
import {
    LOGO_MAX_DATA_URL_LENGTH,
    appLogoPath,
    fitWithin,
    getAppLogoVersion,
    normalizeLogoVersion,
    parseLogoDataUrl,
    setAppLogoVersion,
} from '../../lib/app-logo';

// 1x1 transparent PNG
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

// ── only a bounded PNG data URL is ever stored ──
assert.equal(parseLogoDataUrl(`data:image/png;base64,${PNG}`), PNG);
for (const value of [
    undefined,
    null,
    42,
    '',
    PNG,
    `data:image/svg+xml;base64,${PNG}`,
    'data:image/png;base64,PHNjcmlwdD4=', // says PNG, is not
    `data:image/png;base64,${PNG}"><script>`,
    `data:image/png;base64,${PNG}${'A'.repeat(LOGO_MAX_DATA_URL_LENGTH)}`,
]) {
    assert.equal(parseLogoDataUrl(value), null, `rejected: ${String(value).slice(0, 50)}`);
}

// ── any shape is centred inside the square without stretching ──
assert.deepEqual(fitWithin(512, 512, 256), { x: 0, y: 0, width: 256, height: 256 });
assert.deepEqual(fitWithin(400, 100, 256), { x: 0, y: 96, width: 256, height: 64 });
assert.deepEqual(fitWithin(100, 200, 256), { x: 64, y: 0, width: 128, height: 256 });

// ── versions ──
assert.equal(normalizeLogoVersion('0123456789abcdef'), '0123456789abcdef');
for (const value of [null, undefined, '', 'abc', '0123456789abcdeg', '../../etc']) {
    assert.equal(normalizeLogoVersion(value), null, `not a version: ${value}`);
}
assert.equal(appLogoPath('0123456789abcdef'), '/app-logo?v=0123456789abcdef');

// ── the client store ──
assert.equal(getAppLogoVersion(), null);
setAppLogoVersion('0123456789abcdef');
assert.equal(getAppLogoVersion(), '0123456789abcdef');
setAppLogoVersion(null);
assert.equal(getAppLogoVersion(), null);

console.log('✓ app-logo');
