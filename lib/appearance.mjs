// SPDX-License-Identifier: AGPL-3.0-or-later
// Shared card appearance format, adapted from the t3code appearance/snapshot
// implementation: revision + full page images in the shared display snapshot.
import { BACKGROUND_PAGES, BACKGROUND_REVISION_KEY, backgroundStorageKey } from './backgrounds.mjs';

export const MAX_APPEARANCE_CHARS = 400 * 1024;
export const APPEARANCE_PAGE_KEYS = BACKGROUND_PAGES;

export function revisionOf(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
}

export function normalizePage(value) {
  if (!value || typeof value !== 'object') return null;
  if (typeof value.custom !== 'string' || !value.custom) return null;
  if (typeof value.customBlur !== 'string' || !value.customBlur) return null;
  return {
    custom: value.custom,
    customBlur: value.customBlur,
    width: Number(value.width) || 912,
    height: Number(value.height) || 596,
    ...(typeof value.updatedAt === 'string' ? { updatedAt: value.updatedAt } : {}),
  };
}

export function normalizeAppearance(value) {
  const source = value && typeof value === 'object' ? value : {};
  const rawPages = source.pages && typeof source.pages === 'object' ? source.pages : {};
  const pages = {};
  for (const key of APPEARANCE_PAGE_KEYS) {
    const page = normalizePage(rawPages[key]);
    if (page) pages[key] = page;
  }
  return { revision: revisionOf(source.revision), pages };
}

export function appearanceChars(revision, pages) {
  return JSON.stringify({ revision: revisionOf(revision), pages }).length;
}

// The card script plus the shared snapshot travel in one live payload. Keep
// the appearance budget below the measured host limit; older/large images are
// reduced further by the settings page before this point.
export function limitAppearancePages(pages, revision, options = {}) {
  const normalized = normalizeAppearance({ revision, pages });
  if (appearanceChars(normalized.revision, normalized.pages) <= MAX_APPEARANCE_CHARS) return normalized.pages;
  const order = [];
  const add = key => {
    if (APPEARANCE_PAGE_KEYS.includes(key) && !order.includes(key)) order.push(key);
  };
  if (Number.isInteger(options.page)) {
    add(options.page <= 1 ? 'home' : options.page === 2 ? 'genshin' : options.page === 3 ? 'hsr' : options.page === 4 ? 'zzz' : 'home');
  }
  for (const key of Array.isArray(options.preferred) ? options.preferred : []) add(key);
  for (const key of APPEARANCE_PAGE_KEYS) add(key);
  const selected = {};
  for (const key of order) {
    if (!normalized.pages[key]) continue;
    const candidate = { ...selected, [key]: normalized.pages[key] };
    if (appearanceChars(normalized.revision, candidate) <= MAX_APPEARANCE_CHARS) selected[key] = normalized.pages[key];
  }
  return selected;
}

export async function readStoredAppearance(bridge, settings, options = {}) {
  const modes = settings?.backgrounds && typeof settings.backgrounds === 'object' ? settings.backgrounds : {};
  const pages = {};
  for (const key of APPEARANCE_PAGE_KEYS) {
    if (modes[key] !== 'custom') continue;
    const value = normalizePage(await bridge.storage.get(backgroundStorageKey(key)));
    if (value) pages[key] = value;
  }
  const revision = revisionOf(await bridge.storage.get(BACKGROUND_REVISION_KEY));
  return {
    revision,
    pages: limitAppearancePages(pages, revision, options),
  };
}
