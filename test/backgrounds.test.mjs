// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BACKGROUND_DEFAULT_MODES, defaultBackgroundModes, validateBackgroundInput,
  MAX_CUSTOM_CHARS, MAX_BLUR_CHARS,
} from '../lib/backgrounds.mjs';

const jpeg = length => 'data:image/jpeg;base64,' + 'A'.repeat(length);
test('per-page background modes default to default and preserve valid values', () => {
  assert.deepEqual(defaultBackgroundModes(), BACKGROUND_DEFAULT_MODES);
  assert.deepEqual(defaultBackgroundModes({ home: 'custom', hsr: 'nope' }), { home: 'custom', genshin: 'default', hsr: 'default', zzz: 'default' });
});
test('default mode clears the image and custom mode requires bounded JPEG data URLs', () => {
  assert.deepEqual(validateBackgroundInput({ page: 'genshin', mode: 'default' }), { page: 'genshin', mode: 'default', value: null });
  const custom = jpeg(2048), customBlur = jpeg(512);
  const saved = validateBackgroundInput({ page: 'zzz', mode: 'custom', custom, customBlur, width: 912, height: 596 });
  assert.equal(saved.value.custom, custom);
  assert.equal(saved.value.customBlur, customBlur);
  assert.equal(saved.value.width, 912);
  for (const bad of [
    { page: 'other', mode: 'default' },
    { page: 'home', mode: 'auto' },
    { page: 'home', mode: 'custom', custom: 'https://evil.test/a.jpg', customBlur, width: 912, height: 596 },
    { page: 'home', mode: 'custom', custom: jpeg(MAX_CUSTOM_CHARS), customBlur, width: 912, height: 596 },
    { page: 'home', mode: 'custom', custom, customBlur: jpeg(MAX_BLUR_CHARS), width: 912, height: 596 },
    { page: 'home', mode: 'custom', custom, customBlur, width: 0, height: 596 },
  ]) {
    assert.throws(() => validateBackgroundInput(bad));
  }
});
test('snapshot background selection keeps the active page first inside the size limit', async () => {
  const { selectSnapshotBackgrounds, SNAPSHOT_BACKGROUND_LIMIT } = await import('../lib/backgrounds.mjs');
  const image = (fill, size) => ({ custom: 'data:image/jpeg;base64,' + fill.repeat(size), customBlur: 'data:image/jpeg;base64,' + fill.repeat(16), updatedAt: '2026-12-22T00:00:00Z' });
  const all = { home: image('H', 1000), genshin: image('G', 1000), hsr: image('S', 1000), zzz: image('Z', 1000) };
  assert.deepEqual(Object.keys(selectSnapshotBackgrounds(all, { page: 2 })).sort(), ['genshin', 'home', 'hsr', 'zzz']);
  const big = { home: image('H', 90000), genshin: image('G', 90000), hsr: image('S', 90000), zzz: image('Z', 90000) };
  const selected = selectSnapshotBackgrounds(big, { page: 3, preferred: ['zzz'], limit: 190 * 1024 });
  assert.deepEqual(Object.keys(selected), ['hsr', 'zzz']);
  assert.ok(JSON.stringify(selected).length <= 190 * 1024);
  assert.equal(SNAPSHOT_BACKGROUND_LIMIT, 336 * 1024);
  const four = { home: image('H', 66000), genshin: image('G', 66000), hsr: image('S', 66000), zzz: image('Z', 66000) };
  const fourSelected = selectSnapshotBackgrounds(four, { page: 3 });
  assert.deepEqual(Object.keys(fourSelected).sort(), ['genshin', 'home', 'hsr', 'zzz']);
  assert.ok(JSON.stringify(fourSelected).length <= SNAPSHOT_BACKGROUND_LIMIT);
});
