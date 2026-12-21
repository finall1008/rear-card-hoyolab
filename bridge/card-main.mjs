/**
 * 背屏模块入口：经典脚本，经 esbuild 打包后交给 card-build 编译 async/await。
 * 外观沿用 t3code 的共享快照模式：设置页把完整外观写入快照，卡片只同步快照，
 * 不再从 storage 回读背景图片。
 */
import '../card/card.js';
import '../card/home-assets.js';
import { BACKGROUND_PAGES } from '../lib/backgrounds.mjs';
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
    var appearanceSignature = '';
    var dataSignature = '';

    function pageKey(pageIndex) {
      return PAGE_BACKGROUND_KEYS[pageIndex] || 'home';
    }

    function validBackground(value) {
      if (!value || typeof value !== 'object') return null;
      return typeof value.custom === 'string' && value.custom ? value : null;
    }

    function snapshotDataSignature(snapshot) {
      if (!snapshot || typeof snapshot !== 'object') return '';
      return JSON.stringify([
        snapshot.owner === undefined ? null : snapshot.owner,
        snapshot.updatedAt === undefined ? null : snapshot.updatedAt,
        snapshot.games || null,
      ]);
    }

    function appearanceOf(snapshot) {
      if (!snapshot || typeof snapshot !== 'object') return { revision: 0, pages: {}, signature: '' };
      if (snapshot.appearance && typeof snapshot.appearance === 'object') {
        var raw = snapshot.appearance.pages && typeof snapshot.appearance.pages === 'object' ? snapshot.appearance.pages : {};
        var revision = Number(snapshot.appearance.revision);
        if (!isFinite(revision)) revision = 0;
        var pages = {};
        var signature = revision + '|';
        for (var i = 0; i < BACKGROUND_PAGES.length; i++) {
          var key = BACKGROUND_PAGES[i];
          var value = validBackground(raw[key]);
          if (!value) continue;
          pages[key] = value;
          signature += key + ':' + value.custom.length + ':'
            + (typeof value.customBlur === 'string' ? value.customBlur.length : 0) + ':'
            + (typeof value.updatedAt === 'string' ? value.updatedAt : '') + ';';
        }
        return { revision: revision, pages: pages, signature: signature };
      }
      // Legacy snapshots from older releases: backgrounds map + modes + revision.
      var legacyRaw = snapshot.backgrounds && typeof snapshot.backgrounds === 'object' ? snapshot.backgrounds : {};
      var legacyModes = snapshot.backgroundModes && typeof snapshot.backgroundModes === 'object' ? snapshot.backgroundModes : null;
      var legacyRev = Number(snapshot.backgroundsRevision);
      if (!isFinite(legacyRev)) legacyRev = 0;
      var legacyPages = {};
      var legacySig = legacyRev + '|';
      for (var j = 0; j < BACKGROUND_PAGES.length; j++) {
        var legacyKey = BACKGROUND_PAGES[j];
        if (legacyModes && legacyModes[legacyKey] === 'default') continue;
        var legacyValue = validBackground(legacyRaw[legacyKey]);
        if (!legacyValue) continue;
        legacyPages[legacyKey] = legacyValue;
        legacySig += legacyKey + ':' + legacyValue.custom.length + ':'
          + (typeof legacyValue.customBlur === 'string' ? legacyValue.customBlur.length : 0) + ':'
          + (typeof legacyValue.updatedAt === 'string' ? legacyValue.updatedAt : '') + ';';
      }
      return { revision: legacyRev, pages: legacyPages, signature: legacySig };
    }

    function adoptAppearance(snapshot) {
      var appearance = appearanceOf(snapshot);
      for (var i = 0; i < BACKGROUND_PAGES.length; i++) {
        var key = BACKGROUND_PAGES[i];
        if (appearance.pages[key]) loadedBackgrounds[key] = appearance.pages[key];
        else delete loadedBackgrounds[key];
      }
      appearanceSignature = appearance.signature;
    }

    adoptAppearance(cachedSnapshot);
    dataSignature = snapshotDataSignature(cachedSnapshot);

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
        var appearance = appearanceOf(snapshot);
        if (appearance.signature !== appearanceSignature) {
          adoptAppearance(snapshot);
          controller.setBackgrounds(loadedBackgrounds);
        }
      }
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
      },
      onStatus: function () {},
    });
    try {
      var initialPage = controller.getState().page;
      if (typeof initialPage === 'number' && initialPage >= 0) currentPage = initialPage;
    } catch (_) { /* keep home */ }
    if (!cachedSnapshot || cachedSnapshot.page === undefined) {
      var initialPageRevision = pageRevision;
      bridge.storage.get(CARD_PAGE_KEY).then(function (value) {
        if (pageRevision !== initialPageRevision || typeof value !== 'number') return;
        controller.goTo(value);
      }).catch(function (error) { fail('页码读取失败: ' + error); });
    }

    function applySharedSnapshot(force) {
      if (typeof bridge.card.readSnapshot !== 'function') return;
      var next = bridge.card.readSnapshot();
      if (!next || typeof next !== 'object') return;
      var nextData = snapshotDataSignature(next);
      if (nextData !== dataSignature) {
        dataSignature = nextData;
        controller.setSnapshot(next);
      }
      var appearance = appearanceOf(next);
      if (appearance.signature !== appearanceSignature) {
        adoptAppearance(next);
        controller.setBackgrounds(loadedBackgrounds);
      }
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
