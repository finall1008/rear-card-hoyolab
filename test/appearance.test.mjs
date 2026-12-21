// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeAppearance, limitAppearancePages, MAX_APPEARANCE_CHARS } from '../lib/appearance.mjs';

const jpeg = fill => 'data:image/jpeg;base64,' + fill.repeat(1024);
test('appearance normalization and bounded pages keep all fitting pages', () => {
  const pages = { home: { custom: jpeg('A'), customBlur: jpeg('B'), width: 912, height: 596 }, genshin: { custom: jpeg('C'), customBlur: jpeg('D') } };
  const normalized = normalizeAppearance({ revision: 7, pages });
  assert.equal(normalized.revision, 7);
  assert.equal(Object.keys(normalized.pages).length, 2);
  assert.deepEqual(limitAppearancePages(pages, 7), normalized.pages);
  const big = { home: { custom: 'x'.repeat(200 * 1024), customBlur: 'y'.repeat(20 * 1024) }, genshin: { custom: 'a'.repeat(200 * 1024), customBlur: 'b'.repeat(20 * 1024) } };
  const limited = limitAppearancePages(big, 8, { page: 2 });
  assert.ok(JSON.stringify({ revision: 8, pages: limited }).length <= MAX_APPEARANCE_CHARS);
  assert.ok(limited.genshin);
});
