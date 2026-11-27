/**
 * GP Interiors - Dynamic Gallery Synchronizer
 * Renders published gallery photographs from data/gallery.json or live Admin browser sync
 * while preserving the exact existing .services-block grid layout and Fancybox zoom lightbox.
 */
(function () {
  'use strict';

  var GALLERY_JSON_SRC = 'data/gallery.json';
  var GALLERY_SYNC_KEY = 'gp_gallery_sync_v1';
  var GALLERY_CACHE_KEY = 'gp_gallery_cache_v1';
  var lastRenderedSig = '';

  var gridEl = document.getElementById('gp-dynamic-gallery-grid');
  if (!gridEl) return;

  function simpleStringHash(str) {
    var h = 2166136261;
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return String(h >>> 0);
  }

  function sanitizeImageSource(src) {
    if (typeof src !== 'string') return '';
    var trimmed = src.trim();
    if (!trimmed || /^(javascript|vbscript):/i.test(trimmed)) return '';
    if (/^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(trimmed)) return trimmed;
    if (/^data:/i.test(trimmed)) return '';
    if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) return trimmed;
    return trimmed.replace(/^\/+/, '');
  }

  function sanitizeText(val, fallback) {
    if (typeof val !== 'string') return fallback || '';
    return val.replace(/[\u0000-\u001F\u007F]/g, '').trim() || (fallback || '');
  }

  function sortItemsCanonical(arr) {
    return arr
      .map(function (item, idx) { return { item: item, idx: idx }; })
      .sort(function (a, b) {
        var aHasOrder = Number.isFinite(Number(a.item && a.item.sortOrder));
        var bHasOrder = Number.isFinite(Number(b.item && b.item.sortOrder));
        if (aHasOrder && bHasOrder && Number(a.item.sortOrder) !== Number(b.item.sortOrder)) {
          return Number(a.item.sortOrder) - Number(b.item.sortOrder);
        }
        if (aHasOrder !== bHasOrder) {
          return aHasOrder ? -1 : 1;
        }
        var aTs = Date.parse((a.item && a.item.createdAt) || '');
        var bTs = Date.parse((b.item && b.item.createdAt) || '');
        if (Number.isFinite(aTs) && Number.isFinite(bTs) && bTs !== aTs) {
          return bTs - aTs;
        }
        return a.idx - b.idx;
      })
      .map(function (wrap) { return wrap.item; });
  }

  function buildGalleryBlock(entry, index) {
    var src = sanitizeImageSource(entry && entry.image);
    if (!src) return null;

    var title = sanitizeText(entry.title, 'GP Interior Completed Interior Design Gallery Puducherry');

    var col = document.createElement('div');
    col.className = 'services-block col-lg-4 col-md-6 col-sm-12 is-revealed';
    col.setAttribute('data-gp-reveal', '');

    var inner = document.createElement('div');
    inner.className = 'inner-box';

    var imageWrap = document.createElement('div');
    imageWrap.className = 'image';

    var link = document.createElement('a');
    link.href = src;
    link.className = 'gp-lightbox-trigger lightbox-image';
    link.setAttribute('data-fancybox', 'gp-portfolio');
    link.setAttribute('data-caption', title);
    link.setAttribute('aria-label', title);

    var img = document.createElement('img');
    img.src = src;
    img.alt = title;
    img.loading = index < 6 ? 'eager' : 'lazy';

    var badge = document.createElement('span');
    badge.className = 'gp-lightbox-badge';
    var icon = document.createElement('i');
    icon.className = 'fa fa-expand';
    icon.setAttribute('aria-hidden', 'true');
    badge.appendChild(icon);

    link.appendChild(img);
    link.appendChild(badge);
    imageWrap.appendChild(link);
    inner.appendChild(imageWrap);
    col.appendChild(inner);
    return col;
  }

  function renderGallery(rawArray) {
    if (!Array.isArray(rawArray)) return;
    var sorted = sortItemsCanonical(rawArray).filter(function (item) {
      return item && item.published !== false && sanitizeImageSource(item.image);
    });

    var sig = JSON.stringify(sorted.map(function (i) {
      return [i.id, i.image, i.title, i.sortOrder, i.createdAt];
    }));
    if (sig === lastRenderedSig) return;
    lastRenderedSig = sig;

    var frag = document.createDocumentFragment();
    sorted.forEach(function (entry, idx) {
      var node = buildGalleryBlock(entry, idx);
      if (node) frag.appendChild(node);
    });

    gridEl.textContent = '';
    gridEl.appendChild(frag);

    if (window.jQuery && window.jQuery.fn && window.jQuery.fn.fancybox) {
      try {
        window.jQuery(gridEl).find('.lightbox-image').fancybox({
          openEffect: 'fade',
          closeEffect: 'fade',
          helpers: { media: {} }
        });
      } catch (e) {}
    }
  }

  async function init() {
    var fetchedJson = null;
    try {
      var resp = await fetch(GALLERY_JSON_SRC + '?v=' + Date.now(), { cache: 'no-store' });
      if (resp.ok) fetchedJson = await resp.json();
    } catch (e) {
      fetchedJson = null;
    }

    try {
      var rawSync = localStorage.getItem(GALLERY_SYNC_KEY);
      if (rawSync) {
        var syncObj = JSON.parse(rawSync);
        var currentHash = fetchedJson ? simpleStringHash(JSON.stringify(fetchedJson)) : null;
        if (syncObj && Array.isArray(syncObj.items)) {
          if (!fetchedJson || !syncObj.baseHash || syncObj.baseHash === currentHash) {
            try { sessionStorage.setItem(GALLERY_CACHE_KEY, JSON.stringify(syncObj.items)); } catch (e2) {}
            renderGallery(syncObj.items);
            return;
          } else {
            localStorage.removeItem(GALLERY_SYNC_KEY);
          }
        }
      }
    } catch (e3) {}

    if (Array.isArray(fetchedJson)) {
      try { sessionStorage.setItem(GALLERY_CACHE_KEY, JSON.stringify(fetchedJson)); } catch (e4) {}
      renderGallery(fetchedJson);
      return;
    }

    try {
      var cached = sessionStorage.getItem(GALLERY_CACHE_KEY);
      if (cached) {
        var parsedCache = JSON.parse(cached);
        if (Array.isArray(parsedCache)) {
          renderGallery(parsedCache);
        }
      }
    } catch (e5) {}
  }

  if (typeof BroadcastChannel !== 'undefined') {
    try {
      var bc = new BroadcastChannel('gp_gallery_channel');
      bc.addEventListener('message', function (e) {
        if (e && e.data && Array.isArray(e.data.items)) {
          try { sessionStorage.setItem(GALLERY_CACHE_KEY, JSON.stringify(e.data.items)); } catch (err) {}
          renderGallery(e.data.items);
        }
      });
    } catch (e6) {}
  }

  window.addEventListener('storage', function (e) {
    if (e && e.key === GALLERY_SYNC_KEY && e.newValue) {
      try {
        var syncObj = JSON.parse(e.newValue);
        if (syncObj && Array.isArray(syncObj.items)) {
          renderGallery(syncObj.items);
        }
      } catch (err) {}
    }
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
