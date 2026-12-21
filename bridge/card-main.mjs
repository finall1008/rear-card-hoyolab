/**
 * 背屏模块入口：与 tools/card-build 打包约定一致的经典脚本入口。
 * 宿主运行时以 (function(Promise){ ... }) 形式执行本文件，并把兼容的 Promise
 * 作为参数注入；文件内不得使用顶层 await，异步启动走 Promise 链。
 *
 * 注意：本文件经 esbuild 打包成 iife 后交给 card-build 编译 async→generator，
 * 因此这里可以正常写 async/await，但不要引入 ESM 语法残留到产物里。
 */
import '../card/card.js';
import '../card/home-assets.js';
import { BACKGROUND_PAGES, selectSnapshotBackgrounds } from '../lib/backgrounds.mjs';
import { bridgeCardProvider } from './card-provider.mjs';

(function () {
  'use strict';

  var PAGE_BACKGROUND_KEYS = ['home', 'home', 'genshin', 'hsr', 'zzz'];
  var CARD_PAGE_KEY = 'hoyolab.card.page';
  var REFRESH_TIMEOUT_MS = 30000;

  function fail(message) {
    if (typeof bridge !== 'undefined' && bridge.log) {
      try { bridge.log.error(message); return; } catch (_) { /* fallthrough */ }
    }
    try { console.log('[hoyolab] ' + message); } catch (_) { /* ignore */ }
  }

  function main() {
    var canvas = null;
    if (typeof document !== 'undefined') {
      canvas = document.getElementById('rear');
      // 活体载体的 canvas 名由目标卡片 id 映射而来；getElementById 兜底为唯一 canvas。
      if (!canvas && document.getElementsByTagName) {
        var list = document.getElementsByTagName('canvas');
        if (list && list.length) canvas = list[0];
      }
    }
    if (!canvas || !globalThis.HoyoCard || typeof globalThis.HoyoCard.mount !== 'function') {
      fail('卡片宿主缺少 canvas 或 HoyoCard，未挂载');
      return;
    }
    if (typeof bridge === 'undefined' || !bridge.card) {
      // 没有模块载体的桥时仍然挂载，显示空态而不是白屏。
      globalThis.HoyoCard.mount({
        canvas: canvas,
        initialSnapshot: null,
        refresh: function () { return null; },
        onStatus: function () {},
      });
      return;
    }
    var provider = bridgeCardProvider(bridge);
    var cachedSnapshot = typeof bridge.card.readSnapshot === 'function' ? bridge.card.readSnapshot() : null;
    var loadedBackgrounds = {};
    var currentPage = 1;
    var pageRevision = 0;
    var backgroundReadTokens = {};
    var backgroundsRevision = 0;
    var backgroundsSignature = '';
    var dataSignature = '';

    function pageKey(pageIndex) {
      return PAGE_BACKGROUND_KEYS[pageIndex] || 'home';
    }

    function validBackground(value) {
      if (!value || typeof value !== 'object') return null;
      return typeof value.custom === 'string' && value.custom ? value : null;
    }

    function snapshotRevision(snapshot) {
      var value = snapshot && Number(snapshot.backgroundsRevision);
      return typeof value === 'number' && isFinite(value) ? value : 0;
    }

    function snapshotDataSignature(snapshot) {
      if (!snapshot || typeof snapshot !== 'object') return '';
      return JSON.stringify([
        snapshot.owner === undefined ? null : snapshot.owner,
        snapshot.updatedAt === undefined ? null : snapshot.updatedAt,
        snapshot.games || null,
      ]);
    }

    // Compare image descriptors instead of stringifying the base64 payload every frame.
    function snapshotAppearanceSignature(snapshot) {
      if (!snapshot || typeof snapshot !== 'object') return '';
      var modes = snapshot.backgroundModes && typeof snapshot.backgroundModes === 'object' ? snapshot.backgroundModes : null;
      var raw = snapshot.backgrounds && typeof snapshot.backgrounds === 'object' ? snapshot.backgrounds : null;
      var text = snapshotRevision(snapshot) + '|';
      for (var mi = 0; mi < BACKGROUND_PAGES.length; mi++) {
        var modeKey = BACKGROUND_PAGES[mi];
        var mode = modes && (modes[modeKey] === 'custom' || modes[modeKey] === 'default') ? modes[modeKey] : '?';
        text += modeKey + ':' + mode + ',';
      }
      text += '|';
      for (var bi = 0; bi < BACKGROUND_PAGES.length; bi++) {
        var key = BACKGROUND_PAGES[bi];
        var value = validBackground(raw && raw[key]);
        if (!value) continue;
        text += key + ':' + value.custom.length + ':'
          + (typeof value.customBlur === 'string' ? value.customBlur.length : 0) + ':'
          + (typeof value.updatedAt === 'string' ? value.updatedAt : '') + ';';
      }
      return text;
    }

    function adoptSnapshotBackgrounds(snapshot) {
      var raw = snapshot && snapshot.backgrounds && typeof snapshot.backgrounds === 'object' ? snapshot.backgrounds : {};
      var modes = snapshot && snapshot.backgroundModes && typeof snapshot.backgroundModes === 'object' ? snapshot.backgroundModes : null;
      for (var i = 0; i < BACKGROUND_PAGES.length; i++) {
        var key = BACKGROUND_PAGES[i];
        var value = modes && modes[key] === 'default' ? null : validBackground(raw[key]);
        if (value) loadedBackgrounds[key] = value;
        else delete loadedBackgrounds[key];
      }
    }

    adoptSnapshotBackgrounds(cachedSnapshot);
    backgroundsRevision = snapshotRevision(cachedSnapshot);
    backgroundsSignature = snapshotAppearanceSignature(cachedSnapshot);
    dataSignature = snapshotDataSignature(cachedSnapshot);

    // Read one page per bridge batch; four large values in one batch can be dropped.
    function refreshBackgrounds(pageIndex) {
      var page = pageKey(pageIndex);
      var token = (backgroundReadTokens[page] || 0) + 1;
      backgroundReadTokens[page] = token;
      return bridge.storage.get('hoyolab.background.' + page).then(function (value) {
        if (backgroundReadTokens[page] !== token) return;
        var normalized = validBackground(value);
        if (normalized) loadedBackgrounds[page] = normalized;
        else delete loadedBackgrounds[page];
        controller.setBackgrounds(loadedBackgrounds);
        persistPageBackground(page);
      }).catch(function (error) {
        if (backgroundReadTokens[page] === token) fail('背景读取失败: ' + error);
      });
    }

    // Keep the shared snapshot's first-frame cache in sync with the active page's
    // freshly read background. Skip writes when a newer appearance revision landed
    // while this storage read was in flight.
    function persistPageBackground(page) {
      if (typeof bridge.card.readSnapshot !== 'function' || typeof bridge.card.saveSnapshot !== 'function') return;
      var latest = bridge.card.readSnapshot();
      if (!latest || typeof latest !== 'object') return;
      if (snapshotRevision(latest) !== backgroundsRevision) {
        applySharedSnapshot(false);
        return;
      }
      var latestBackgrounds = latest.backgrounds && typeof latest.backgrounds === 'object' ? latest.backgrounds : {};
      var merged = {};
      for (var i = 0; i < BACKGROUND_PAGES.length; i++) {
        var existing = validBackground(latestBackgrounds[BACKGROUND_PAGES[i]]);
        if (existing) merged[BACKGROUND_PAGES[i]] = existing;
      }
      var readValue = validBackground(loadedBackgrounds[page]);
      var mergedValue = validBackground(merged[page]);
      var changed = readValue
        ? !mergedValue || mergedValue.custom !== readValue.custom || mergedValue.customBlur !== readValue.customBlur
        : !!mergedValue;
      if (readValue) merged[page] = readValue;
      else delete merged[page];
      if (!changed) {
        backgroundsSignature = snapshotAppearanceSignature(latest);
        backgroundsRevision = snapshotRevision(latest);
        return;
      }
      var next = {};
      for (var key in latest) {
        if (Object.prototype.hasOwnProperty.call(latest, key)) next[key] = latest[key];
      }
      var selected = selectSnapshotBackgrounds(merged, { page: currentPage, preferred: [page] });
      if (Object.keys(selected).length) next.backgrounds = selected;
      else delete next.backgrounds;
      next.backgroundsRevision = snapshotRevision(latest);
      backgroundsSignature = snapshotAppearanceSignature(next);
      backgroundsRevision = snapshotRevision(next);
      var pending = bridge.card.saveSnapshot(next);
      if (pending && pending.catch) pending.catch(function (error) { fail('背景快照保存失败: ' + error); });
    }

    function savePage() {
      if (bridge.card.saveSnapshot) {
        var base = typeof bridge.card.readSnapshot === 'function' ? bridge.card.readSnapshot() : null;
        var next = {};
        if (base && typeof base === 'object') {
          for (var key in base) {
            if (Object.prototype.hasOwnProperty.call(base, key)) next[key] = base[key];
          }
        }
        next.page = currentPage;
        // The host updates its local snapshot synchronously, before sleep.
        var pending = bridge.card.saveSnapshot(next);
        if (pending && pending.catch) pending.catch(function (error) { fail('页码快照保存失败: ' + error); });
      }
      bridge.storage.set(CARD_PAGE_KEY, currentPage).catch(function (error) { fail('页码保存失败: ' + error); });
    }

    function refreshWithTimeout(promise, ms) {
      return new Promise(function (resolve, reject) {
        var timer = setTimeout(function () {
          reject(new Error('刷新超时，请检查网络后重试'));
        }, ms);
        promise.then(function (value) {
          clearTimeout(timer);
          resolve(value);
        }, function (error) {
          clearTimeout(timer);
          reject(error);
        });
      });
    }

    function applyRefreshedSnapshot(snapshot) {
      if (snapshot && typeof snapshot === 'object') {
        dataSignature = snapshotDataSignature(snapshot);
        var nextAppearance = snapshotAppearanceSignature(snapshot);
        if (nextAppearance !== backgroundsSignature) {
          backgroundsSignature = nextAppearance;
          backgroundsRevision = snapshotRevision(snapshot);
          adoptSnapshotBackgrounds(snapshot);
          controller.setBackgrounds(loadedBackgrounds);
        }
      }
      refreshBackgrounds(currentPage);
      return snapshot;
    }

    var controller = globalThis.HoyoCard.mount({
      canvas: canvas,
      initialSnapshot: provider.initialSnapshot,
      initialPage: cachedSnapshot && cachedSnapshot.page,
      backgrounds: loadedBackgrounds,
      refresh: function (scope) {
        return refreshWithTimeout(provider.refresh(scope), REFRESH_TIMEOUT_MS).then(applyRefreshedSnapshot);
      },
      onPageChange: function (page) {
        currentPage = page;
        pageRevision++;
        savePage();
        refreshBackgrounds(page);
      },
      onStatus: function () {},
    });
    try {
      var initialPage = controller.getState().page;
      if (typeof initialPage === 'number' && initialPage >= 0) currentPage = initialPage;
    } catch (_) { /* keep home */ }
    refreshBackgrounds(currentPage);
    if (currentPage !== 0 && !loadedBackgrounds.home) refreshBackgrounds(0);
    if (!cachedSnapshot || cachedSnapshot.page === undefined) {
      var initialPageRevision = pageRevision;
      bridge.storage.get(CARD_PAGE_KEY).then(function (value) {
        if (pageRevision !== initialPageRevision || typeof value !== 'number') return;
        controller.goTo(value);
      }).catch(function (error) { fail('页码读取失败: ' + error); });
    }

    // Shared snapshot updates arrive synchronously in localStorage from the host.
    // Read them on refresh notifications, visible-frame polling and AOD resume so
    // settings-page background changes apply without re-running the card script.
    function applySharedSnapshot(force) {
      if (typeof bridge.card.readSnapshot !== 'function') return;
      var next = bridge.card.readSnapshot();
      if (!next || typeof next !== 'object') return;
      var nextData = snapshotDataSignature(next);
      if (nextData !== dataSignature) {
        dataSignature = nextData;
        controller.setSnapshot(next);
      }
      var nextAppearance = snapshotAppearanceSignature(next);
      var appearanceChanged = nextAppearance !== backgroundsSignature;
      if (appearanceChanged) {
        backgroundsSignature = nextAppearance;
        backgroundsRevision = snapshotRevision(next);
        adoptSnapshotBackgrounds(next);
        controller.setBackgrounds(loadedBackgrounds);
      }
      if (appearanceChanged || force) refreshBackgrounds(currentPage);
    }

    if (typeof bridge.card.onRefresh === 'function') {
      bridge.card.onRefresh(function () {
        try { applySharedSnapshot(true); } catch (error) { fail('快照重读失败: ' + error); }
      });
    }

    var hostWindow = typeof window !== 'undefined' ? window : globalThis;
    var hostDocument = typeof document !== 'undefined' ? document : null;
    var wasHidden = !!(hostDocument && (hostDocument.hidden === true || hostDocument.visibilityState === 'hidden'));
    var lastFrame = null;
    var resumePending = false;
    var snapshotCheckedAt = 0;
    function isHidden() {
      return !!(hostDocument && (hostDocument.hidden === true || hostDocument.visibilityState === 'hidden'));
    }
    function resume() {
      wasHidden = false;
      resumePending = false;
      lastFrame = Date.now();
      snapshotCheckedAt = lastFrame;
      applySharedSnapshot(true);
    }
    function observeFrame() {
      var time = Date.now();
      if (!isHidden() && (resumePending || (lastFrame !== null && time - lastFrame > 1000))) {
        resume();
      } else if (!isHidden() && time - snapshotCheckedAt >= 1000) {
        snapshotCheckedAt = time;
        applySharedSnapshot(false);
      }
      lastFrame = time;
      if (typeof hostWindow.requestAnimationFrame === 'function') hostWindow.requestAnimationFrame(observeFrame);
    }
    if (hostDocument && typeof hostDocument.addEventListener === 'function') {
      hostDocument.addEventListener('visibilitychange', function () {
        if (isHidden()) wasHidden = true;
        else if (wasHidden) resumePending = true;
      });
    }
    if (typeof hostWindow.requestAnimationFrame === 'function') hostWindow.requestAnimationFrame(observeFrame);
  }

  main();
})();
