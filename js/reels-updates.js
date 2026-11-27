/**
 * GP Interiors - Public Updates Instagram Grid (Reels + Posts Mixed Feed)
 * Supports filtering (All / Reels / Posts), preserves exact admin upload order,
 * lazy-loads official https://www.instagram.com/embed.js once via IntersectionObserver,
 * and falls back gracefully when an item is private, restricted, or offline.
 */
(function () {
  'use strict';

  var PROFILE_URL = 'https://www.instagram.com/gp_interiors_pondy/';
  var PAGE_SIZE = 9;
  var ADMIN_SYNC_KEY = 'gp_ig_feed_sync_v2';

  var rootEl = document.getElementById('gp-updates-reels-root');
  if (!rootEl) return;

  var dataSrc = rootEl.getAttribute('data-reels-src') || 'data/reels.json';
  var stateEl = document.getElementById('gp-reels-global-state');
  var gridWrapEl = document.getElementById('gp-latest-reels-wrap');
  var gridEl = document.getElementById('gp-latest-reels-grid');
  var filterTabsEl = document.getElementById('gp-ig-filter-tabs');
  var countAllEl = document.getElementById('gp-count-all');
  var countReelsEl = document.getElementById('gp-count-reels');
  var countPostsEl = document.getElementById('gp-count-posts');
  var orderNoteEl = document.getElementById('gp-ig-order-note');
  var loadMoreWrap = document.getElementById('gp-reels-loadmore-wrap');
  var loadMoreBtn = document.getElementById('gp-reels-loadmore-btn');

  var allPublishedItems = [];
  var filteredItems = [];
  var activeFilter = 'all';
  var renderedCount = 0;
  var embedScriptPromise = null;
  var lazyObserver = null;

  function parseInstagramUrl(rawUrl) {
    if (typeof rawUrl !== 'string') return null;
    try {
      var parsed = new URL(rawUrl.trim());
      var host = parsed.hostname.toLowerCase();
      if (host !== 'instagram.com' && host !== 'www.instagram.com' && host !== 'm.instagram.com') {
        return null;
      }
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        return null;
      }
      var segs = parsed.pathname.split('/').filter(Boolean);
      for (var i = 0; i < segs.length; i++) {
        var s = segs[i].toLowerCase();
        if ((s === 'reel' || s === 'reels' || s === 'p') && i + 1 < segs.length) {
          var shortcode = segs[i + 1].trim();
          if (/^[A-Za-z0-9_-]{4,40}$/.test(shortcode)) {
            var type = s === 'p' ? 'post' : 'reel';
            var pathPrefix = type === 'reel' ? 'reel' : 'p';
            return {
              type: type,
              shortcode: shortcode,
              canonicalUrl: 'https://www.instagram.com/' + pathPrefix + '/' + shortcode + '/',
              embedPermalink: 'https://www.instagram.com/' + pathPrefix + '/' + shortcode + '/?utm_source=ig_embed'
            };
          }
        }
      }
      return null;
    } catch (e) {
      return null;
    }
  }

  function sanitizeText(val, fallback) {
    if (typeof val !== 'string') return fallback || '';
    return val.replace(/[\u0000-\u001F\u007F]/g, '').trim() || (fallback || '');
  }

  function simpleStringHash(str) {
    var h = 2166136261;
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return String(h >>> 0);
  }

  function loadInstagramEmbedScriptOnce() {
    if (window.instgrm && window.instgrm.Embeds && typeof window.instgrm.Embeds.process === 'function') {
      return Promise.resolve(true);
    }
    if (embedScriptPromise) {
      return embedScriptPromise;
    }

    embedScriptPromise = new Promise(function (resolve) {
      var existing = document.getElementById('gp-instagram-embed-script');
      if (existing) {
        existing.addEventListener('load', function () {
          resolve(Boolean(window.instgrm && window.instgrm.Embeds));
        }, { once: true });
        existing.addEventListener('error', function () { resolve(false); }, { once: true });
        return;
      }

      var script = document.createElement('script');
      script.id = 'gp-instagram-embed-script';
      script.async = true;
      script.src = 'https://www.instagram.com/embed.js';
      script.onload = function () {
        resolve(Boolean(window.instgrm && window.instgrm.Embeds));
      };
      script.onerror = function () {
        resolve(false);
      };
      document.body.appendChild(script);
    });

    return embedScriptPromise;
  }

  function createFallbackCard(entry, parsedUrl, message) {
    var box = document.createElement('div');
    box.className = 'gp-reel-fallback-state';

    var iconWrap = document.createElement('div');
    iconWrap.className = 'gp-reel-fallback-badge';
    var icon = document.createElement('i');
    icon.className = 'fa fa-instagram';
    icon.setAttribute('aria-hidden', 'true');
    iconWrap.appendChild(icon);

    var h = document.createElement('h3');
    h.className = 'gp-reel-fallback-title';
    h.textContent = entry.title || (parsedUrl.type === 'reel' ? 'GP Interiors Reel' : 'GP Interiors Post');

    var p = document.createElement('p');
    p.className = 'gp-reel-fallback-msg';
    p.textContent = message || 'Open directly on @gp_interiors_pondy to view this update.';

    var btn = document.createElement('a');
    btn.className = 'gp-reel-view-btn';
    btn.href = parsedUrl.canonicalUrl;
    btn.target = '_blank';
    btn.rel = 'noopener noreferrer';
    var bi = document.createElement('i');
    bi.className = 'fa fa-instagram';
    bi.setAttribute('aria-hidden', 'true');
    var bs = document.createElement('span');
    bs.textContent = 'View on Instagram';
    btn.appendChild(bi);
    btn.appendChild(bs);

    box.appendChild(iconWrap);
    box.appendChild(h);
    box.appendChild(p);
    box.appendChild(btn);
    return box;
  }

  function createLoadingBox() {
    var box = document.createElement('div');
    box.className = 'gp-reel-loading-state';
    box.setAttribute('aria-busy', 'true');

    var spinner = document.createElement('div');
    spinner.className = 'gp-reel-spinner';
    spinner.setAttribute('aria-hidden', 'true');

    var txt = document.createElement('span');
    txt.className = 'gp-reel-loading-text';
    txt.textContent = 'Loading Instagram embed...';

    box.appendChild(spinner);
    box.appendChild(txt);
    return box;
  }

  function hydrateEmbedStage(stageEl, entry, parsedUrl) {
    if (stageEl.dataset.hydrated === '1') return;
    stageEl.dataset.hydrated = '1';

    var hostEl = stageEl.querySelector('.gp-reel-embed-host');
    var loadingEl = stageEl.querySelector('.gp-reel-loading-state');
    if (!hostEl) return;

    hostEl.classList.add('is-pending-embed');

    var blockquote = document.createElement('blockquote');
    blockquote.className = 'instagram-media';
    blockquote.setAttribute('data-instgrm-permalink', parsedUrl.embedPermalink);
    blockquote.setAttribute('data-instgrm-version', '14');
    // Intentionally omit data-instgrm-captioned so cards maintain compact Instagram grid height

    var anchor = document.createElement('a');
    anchor.href = parsedUrl.canonicalUrl;
    anchor.target = '_blank';
    anchor.rel = 'noopener noreferrer';
    anchor.textContent = 'View on Instagram';
    blockquote.appendChild(anchor);
    hostEl.appendChild(blockquote);

    function revealFallback(msg) {
      if (loadingEl) loadingEl.remove();
      hostEl.classList.remove('is-pending-embed');
      hostEl.textContent = '';
      hostEl.appendChild(createFallbackCard(entry, parsedUrl, msg));
    }

    loadInstagramEmbedScriptOnce().then(function (scriptOk) {
      if (!scriptOk) {
        revealFallback('Instagram embed could not load in this browser.');
        return;
      }

      try {
        window.instgrm.Embeds.process(hostEl);
      } catch (err) {
        revealFallback('Open directly on Instagram to view.');
        return;
      }

      var attempts = 0;
      var timer = setInterval(function () {
        attempts += 1;
        var iframeRendered = hostEl.querySelector('iframe.instagram-media-rendered, iframe[src*="instagram.com"]');
        if (iframeRendered && iframeRendered.getBoundingClientRect().height > 120) {
          clearInterval(timer);
          iframeRendered.setAttribute('title', entry.title || 'GP Interiors ' + parsedUrl.type);
          hostEl.classList.remove('is-pending-embed');
          if (loadingEl) loadingEl.remove();
          return;
        }
        if (attempts >= 22) {
          clearInterval(timer);
          revealFallback('This post/reel may be private or embedding disabled — open on Instagram.');
        }
      }, 250);
    });
  }

  function observeStage(stageEl, entry, parsedUrl) {
    if (!('IntersectionObserver' in window)) {
      hydrateEmbedStage(stageEl, entry, parsedUrl);
      return;
    }

    if (!lazyObserver) {
      lazyObserver = new IntersectionObserver(
        function (entries) {
          entries.forEach(function (ev) {
            if (!ev.isIntersecting) return;
            var el = ev.target;
            lazyObserver.unobserve(el);
            if (el._gpHydrateFn) el._gpHydrateFn();
          });
        },
        { rootMargin: '280px 0px' }
      );
    }

    stageEl._gpHydrateFn = function () {
      hydrateEmbedStage(stageEl, entry, parsedUrl);
    };
    lazyObserver.observe(stageEl);
  }

  function buildInstagramCard(item) {
    var entry = item.entry;
    var parsedUrl = item.parsedUrl;

    var card = document.createElement('article');
    card.className = 'gp-reel-card';
    card.setAttribute('data-type', parsedUrl.type);
    card.setAttribute('data-id', entry.id);

    // Top Header Bar inside card
    var head = document.createElement('div');
    head.className = 'gp-reel-card-head';

    var badge = document.createElement('span');
    badge.className = 'gp-reel-type-pill ' + (parsedUrl.type === 'reel' ? 'gp-reel-type-pill--reel' : 'gp-reel-type-pill--post');
    var bi = document.createElement('i');
    bi.className = parsedUrl.type === 'reel' ? 'fa fa-play-circle' : 'fa fa-camera';
    bi.setAttribute('aria-hidden', 'true');
    var bt = document.createElement('span');
    bt.textContent = parsedUrl.type === 'reel' ? 'Reel' : 'Post';
    badge.appendChild(bi);
    badge.appendChild(bt);

    var orderNum = document.createElement('span');
    orderNum.className = 'gp-reel-order-tag';
    orderNum.textContent = '#' + item.uploadOrder;

    head.appendChild(badge);
    head.appendChild(orderNum);
    card.appendChild(head);

    // Media Stage
    var stage = document.createElement('div');
    stage.className = 'gp-reel-media-stage';
    stage.appendChild(createLoadingBox());
    var host = document.createElement('div');
    host.className = 'gp-reel-embed-host';
    stage.appendChild(host);
    observeStage(stage, entry, parsedUrl);
    card.appendChild(stage);

    // Compact Footer Strip
    var footer = document.createElement('div');
    footer.className = 'gp-reel-card-footer';

    var caption = document.createElement('span');
    caption.className = 'gp-reel-caption-mini';
    caption.textContent = entry.title || '@gp_interiors_pondy';

    var viewBtn = document.createElement('a');
    viewBtn.className = 'gp-reel-view-btn';
    viewBtn.href = parsedUrl.canonicalUrl;
    viewBtn.target = '_blank';
    viewBtn.rel = 'noopener noreferrer';
    viewBtn.textContent = 'View on Instagram \u2197';

    footer.appendChild(caption);
    footer.appendChild(viewBtn);
    card.appendChild(footer);

    return card;
  }

  function showGlobalMessage(title, text) {
    if (!stateEl) return;
    stateEl.textContent = '';

    var box = document.createElement('div');
    box.className = 'gp-reels-empty-box';

    var h = document.createElement('h3');
    h.textContent = title;

    var p = document.createElement('p');
    p.textContent = text;

    var a = document.createElement('a');
    a.className = 'gp-reels-follow-btn';
    a.href = PROFILE_URL;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    var ic = document.createElement('i');
    ic.className = 'fa fa-instagram';
    ic.setAttribute('aria-hidden', 'true');
    var sp = document.createElement('span');
    sp.textContent = 'Visit @gp_interiors_pondy';
    a.appendChild(ic);
    a.appendChild(sp);

    box.appendChild(h);
    box.appendChild(p);
    box.appendChild(a);
    stateEl.appendChild(box);
    stateEl.hidden = false;
  }

  function renderNextBatch() {
    var slice = filteredItems.slice(renderedCount, renderedCount + PAGE_SIZE);
    slice.forEach(function (item) {
      gridEl.appendChild(buildInstagramCard(item));
    });
    renderedCount += slice.length;

    var remaining = filteredItems.length - renderedCount;
    if (remaining > 0) {
      loadMoreWrap.hidden = false;
      loadMoreBtn.textContent = 'Load More (' + remaining + ' remaining)';
    } else {
      loadMoreWrap.hidden = true;
    }
  }

  function applyFilter(filterName) {
    activeFilter = filterName;

    if (filterTabsEl) {
      filterTabsEl.querySelectorAll('.gp-ig-filter-btn').forEach(function (btn) {
        var match = btn.getAttribute('data-filter') === filterName;
        btn.classList.toggle('is-active', match);
        btn.setAttribute('aria-pressed', match ? 'true' : 'false');
      });
    }

    if (filterName === 'reel') {
      filteredItems = allPublishedItems.filter(function (i) { return i.parsedUrl.type === 'reel'; });
    } else if (filterName === 'post') {
      filteredItems = allPublishedItems.filter(function (i) { return i.parsedUrl.type === 'post'; });
    } else {
      filteredItems = allPublishedItems.slice();
    }

    gridEl.textContent = '';
    renderedCount = 0;
    loadMoreWrap.hidden = true;

    if (filteredItems.length === 0) {
      gridWrapEl.hidden = true;
      var msgTitle =
        filterName === 'reel'
          ? 'No Reels Published Yet'
          : filterName === 'post'
          ? 'No Posts Published Yet'
          : 'No Instagram Updates Published Yet';
      showGlobalMessage(
        msgTitle,
        'Add or publish items from the Admin Panel or follow @gp_interiors_pondy directly on Instagram.'
      );
      return;
    }

    if (stateEl) stateEl.hidden = true;
    gridWrapEl.hidden = false;
    if (orderNoteEl) {
      orderNoteEl.textContent =
        filterName === 'all'
          ? 'Showing ' + filteredItems.length + ' mixed Reels & Posts in upload order'
          : 'Showing ' + filteredItems.length + ' ' + (filterName === 'reel' ? 'Reels' : 'Posts');
    }

    renderNextBatch();
  }

  function normalizeData(rawArray) {
    if (!Array.isArray(rawArray)) return [];
    var items = [];
    rawArray.forEach(function (entry, idx) {
      if (!entry || entry.published === false) return;
      var parsedUrl = parseInstagramUrl(entry.url);
      if (!parsedUrl) return;
      items.push({
        uploadOrder: items.length + 1,
        entry: {
          id: sanitizeText(entry.id, 'ig-' + String(idx + 1).padStart(3, '0')),
          url: parsedUrl.canonicalUrl,
          type: parsedUrl.type,
          title: sanitizeText(entry.title, ''),
          date: sanitizeText(entry.date, ''),
          published: true
        },
        parsedUrl: parsedUrl
      });
    });
    return items;
  }

  function updateFilterCounters() {
    var reelsTotal = allPublishedItems.filter(function (i) { return i.parsedUrl.type === 'reel'; }).length;
    var postsTotal = allPublishedItems.filter(function (i) { return i.parsedUrl.type === 'post'; }).length;
    if (countAllEl) countAllEl.textContent = String(allPublishedItems.length);
    if (countReelsEl) countReelsEl.textContent = String(reelsTotal);
    if (countPostsEl) countPostsEl.textContent = String(postsTotal);
  }

  function loadDataArray(rawArray) {
    allPublishedItems = normalizeData(rawArray);
    updateFilterCounters();
    applyFilter(activeFilter);
  }

  if (filterTabsEl) {
    filterTabsEl.addEventListener('click', function (e) {
      var btn = e.target.closest('.gp-ig-filter-btn');
      if (!btn) return;
      var filter = btn.getAttribute('data-filter') || 'all';
      applyFilter(filter);
    });
  }

  if (loadMoreBtn) {
    loadMoreBtn.addEventListener('click', renderNextBatch);
  }

  async function init() {
    var fetchedText = '';
    var fetchedJson = null;

    try {
      var resp = await fetch(dataSrc + '?v=' + Date.now(), { cache: 'no-store' });
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      fetchedText = await resp.text();
      fetchedJson = JSON.parse(fetchedText);
    } catch (err) {
      fetchedJson = null;
    }

    // Check if Admin panel saved newer items locally whose baseHash still matches current data/reels.json
    try {
      var rawSync = localStorage.getItem(ADMIN_SYNC_KEY);
      if (rawSync) {
        var syncObj = JSON.parse(rawSync);
        var currentHash = fetchedJson ? simpleStringHash(JSON.stringify(fetchedJson)) : null;
        if (syncObj && Array.isArray(syncObj.items)) {
          if (!fetchedJson || !syncObj.baseHash || syncObj.baseHash === currentHash) {
            loadDataArray(syncObj.items);
            return;
          } else {
            // data/reels.json changed externally on disk/server -> clear stale browser draft
            localStorage.removeItem(ADMIN_SYNC_KEY);
          }
        }
      }
    } catch (e) {}

    if (fetchedJson) {
      loadDataArray(fetchedJson);
    } else {
      showGlobalMessage(
        'Unable to Load Updates Feed',
        'Open this site over HTTP/HTTPS (or local web server) so data/reels.json can load.'
      );
    }
  }

  if (typeof BroadcastChannel !== 'undefined') {
    try {
      var bc = new BroadcastChannel('gp_ig_feed_channel');
      bc.addEventListener('message', function (e) {
        if (e && e.data && Array.isArray(e.data.items)) {
          loadDataArray(e.data.items);
        }
      });
    } catch (e) {}
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
