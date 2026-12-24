import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { BACKGROUND_PAGES, selectSnapshotBackgrounds } from '../lib/backgrounds.mjs';

const source = (await readFile(new URL('../bridge/card-main.mjs', import.meta.url), 'utf8'))
  .replace(/^import .*;\n/gm, '');

test('card entry restores page from localStorage/snapshot and flips without re-uploading heavy snapshot', async () => {
  let snapshot = { schema: 1, games: {}, page: 0 };
  let saveSnapshotCalls = 0;
  const storage = new Map();
  const local = new Map();
  let options;
  const bridge = {
    storage: {
      get: async key => storage.get(key) ?? null,
      set: async (key, value) => { storage.set(key, value); },
    },
    card: {
      readSnapshot: () => snapshot,
      saveSnapshot: async value => { saveSnapshotCalls++; snapshot = value; },
      onRefresh: () => {},
    },
    log: { error: message => assert.fail(message) },
  };
  const context = {
    bridge, setTimeout, clearTimeout,
    localStorage: { getItem: k => local.get(k) ?? null, setItem: (k, v) => local.set(k, v) },
    BACKGROUND_PAGES, selectSnapshotBackgrounds,
    document: { getElementById: () => ({}) },
    bridgeCardProvider: () => ({ initialSnapshot: snapshot }),
    HoyoCard: {
      mount(value) {
        options = value;
        return { getState: () => ({ page: value.initialPage }), setSnapshot() {}, setBackgrounds() {} };
      },
    },
  };
  vm.runInNewContext(source, context);
  assert.equal(options.initialPage, 0);
  options.onPageChange(4);
  assert.equal(local.get('hoyolab.localPage'), '4', '页码必须立即同步写入轻量 localStorage');
  assert.equal(storage.get('hoyolab.card.page'), 4);
  assert.equal(saveSnapshotCalls, 0, '翻页不重传整份含背景大图快照');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(local.get('hoyolab.localPage'), '4', '异步背景缓存不能重置页码');
});

test('tapping empty space during a page slide does not leave it halfway', async () => {
  let now = 0;
  let frameId = 0;
  const frames = new Map();
  const events = {};
  const noop = () => {};
  const ctx = new Proxy({
    measureText: text => ({ width: String(text).length * 16 }),
    createLinearGradient: () => ({ addColorStop: noop }),
  }, { get: (target, key) => target[key] ?? noop });
  const canvas = {
    width: 912, height: 596, getContext: () => ctx,
    addEventListener: (type, fn) => { events[type] = fn; },
    removeEventListener: noop,
  };
  const context = {
    requestAnimationFrame: fn => { frames.set(++frameId, fn); return frameId; },
    cancelAnimationFrame: id => frames.delete(id),
  };
  vm.runInNewContext(await readFile(new URL('../card/card.js', import.meta.url), 'utf8'), context);
  const card = context.HoyoCard.mount({ canvas, now: () => now });
  function draw(time) {
    now = time;
    const pending = [...frames.values()];
    frames.clear();
    pending.forEach(fn => fn(time));
  }
  draw(0);
  card.goTo(2);
  draw(100);
  const tap = { pointerId: 1, clientX: 100, clientY: 300 };
  events.pointerdown(tap);
  events.pointerup(tap);
  draw(150);
  assert.ok(frames.size > 0, '未完成的滑动应继续申请帧');
  draw(400);
  assert.equal(card.getState().page, 2);
  assert.equal(frames.size, 0, '滑动结束后停止申请帧');
  card.destroy();
});
test('card applies shared snapshot background revisions via onSnapshotChange without per-second polling', async () => {
  const oldBackground = { custom: 'data:image/jpeg;base64,OLD', customBlur: 'data:image/jpeg;base64,OLDB', width: 912, height: 596, updatedAt: '2026-12-22T00:00:00Z' };
  const newBackground = { custom: 'data:image/jpeg;base64,NEW', customBlur: 'data:image/jpeg;base64,NEWB', width: 912, height: 596, updatedAt: '2026-12-22T00:01:00Z' };
  const storage = new Map([['hoyolab.background.genshin', oldBackground]]);
  let snapshot = {
    schema: 1, games: {}, page: 2,
    backgrounds: { genshin: oldBackground },
    backgroundModes: { home: 'default', genshin: 'custom', hsr: 'default', zzz: 'default' },
    backgroundsRevision: 1,
  };
  let options;
  let backgrounds;
  let currentSnapshot;
  let onSnapshotChangeCb = null;
  let readCount = 0;
  let now = 0;
  const frames = [];
  const bridge = {
    storage: {
      get: async key => storage.get(key) ?? null,
      set: async (key, value) => { storage.set(key, value); },
    },
    card: {
      readSnapshot: () => { readCount++; return snapshot; },
      saveSnapshot: async value => { snapshot = value; },
      onRefresh: () => {},
      onSnapshotChange: fn => { onSnapshotChangeCb = fn; },
    },
    log: { error: message => assert.fail(message) },
  };
  const context = {
    bridge, setTimeout, clearTimeout,
    Date: { now: () => now },
    requestAnimationFrame: fn => { frames.push(fn); return frames.length; },
    document: { getElementById: () => ({}), hidden: false, visibilityState: 'visible', addEventListener() {} },
    BACKGROUND_PAGES, selectSnapshotBackgrounds,
    bridgeCardProvider: () => ({ initialSnapshot: snapshot }),
    HoyoCard: {
      mount(value) {
        options = value;
        backgrounds = value.backgrounds;
        return {
          getState: () => ({ page: value.initialPage }),
          setSnapshot(next) { currentSnapshot = next; },
          setBackgrounds(next) { backgrounds = { ...next }; },
          goTo() {},
        };
      },
    },
  };
  vm.runInNewContext(source, context);
  assert.equal(options.initialPage, 2);
  assert.equal(backgrounds.genshin.custom, oldBackground.custom);
  assert.equal(typeof onSnapshotChangeCb, 'function');
  await new Promise(resolve => setImmediate(resolve));

  const readsBeforeFrames = readCount;
  now = 500; frames.shift()(now);
  now = 1000; frames.shift()(now);
  assert.equal(readCount, readsBeforeFrames, '正常运行帧不轮询 readSnapshot');

  storage.set('hoyolab.background.genshin', newBackground);
  snapshot = {
    ...snapshot,
    backgrounds: { genshin: newBackground },
    backgroundsRevision: 2,
  };
  onSnapshotChangeCb(snapshot);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(backgrounds.genshin.custom, newBackground.custom, '背景修订经 onSnapshotChange 立即应用到运行中的卡片');

  storage.delete('hoyolab.background.genshin');
  snapshot = {
    ...snapshot,
    backgrounds: {},
    backgroundModes: { home: 'default', genshin: 'default', hsr: 'default', zzz: 'default' },
    backgroundsRevision: 3,
  };
  onSnapshotChangeCb(snapshot);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(backgrounds.genshin, undefined, '恢复默认背景后立即清除自定义背景');
  assert.equal(currentSnapshot, undefined, '未改变的用量快照不触发重复 setSnapshot');
  assert.equal(snapshot.backgroundsRevision, 3, '快照修订号保持不变');
});
