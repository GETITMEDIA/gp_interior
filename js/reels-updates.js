/**
 * GP Interiors - Public Updates Instagram Reels Showcase
 * Reads reels JSON from data/reels.json, validates Instagram Reel URLs,
 * lazy-loads official https://www.instagram.com/embed.js once via IntersectionObserver,
 * renders Featured + Latest Reels grid with pagination and safe fallback cards.
 */
(function () {
  'use strict';

  var PROFILE_URL = 'https://www.instagram.com/gp_interiors_pondy/';
  var PAGE_SIZE = 6;
  var OPTIONAL_DRAFT_STORAGE_KEY = 'gp_reels_optional_draft_preview_v1';

  var rootEl = document.getElementById('gp-updates-reels-root');
  if (!rootEl) return;

  var dataSrc = rootEl.getAttribute('data-reels-src') || 'data/reels.json';
  var stateEl = document.getElementById('gp-reels-global-state');
  var featuredWrap = document.getElementById('gp-featured-reel-wrap');
  var featuredSlot = document.getElementById('gp-featured-reel-slot');
  var latestWrap = document.getElementById('gp-latest-reels-wrap');
  var latestGrid = document.getElementById('gp-latest-reels-grid');
  var latestCountEl = document.getElementById('gp-latest-reels-count');
  var loadMoreWrap = document.getElementById('gp-reels-loadmore-wrap');
  var loadMoreBtn = document.getElementById('gp-reels-loadmore-btn');

  var latestReelsAll = [];
  var renderedLatestCount = 0;
  var embedScriptPromise = null;
  var lazyObserver = null;

  function parseValidInstagramReelUrl(rawUrl) {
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
        if ((s === 'reel' || s === 'reels') && i + 1 < segs.length) {
          var reelId = segs[i + 1].trim();
          if (/^[A-Za-z0-9_-]{5,35}$/.test(reelId)) {
            return {
              reelId: reelId,
              canonicalUrl: 'https://www.instagram.com/reel/' + reelId + '/',
              embedPermalink: 'https://www.instagram.com/reel/' + reelId + '/?utm_source=ig_embed'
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

  function formatDisplayDate(dateStr) {
    if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
      return dateStr || '';
    }
    try {
      var dt = new Date(dateStr + 'T00:00:00');
      return dt.toLocaleDateString('en-IN', {
        day: '2-digit',
        month: 'short',
        year: 'numeric'
      });
    } catch (e) {
      return dateStr;
    }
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

  function createFallbackCard(reel, parsedUrl, message) {
    var box = document.createElement('div');
    box.className = 'gp-reel-fallback-state';

    var iconWrap = document.createElement('div');
    iconWrap.className = 'gp-reel-fallback-badge';
    var icon = document.createElement('i');
    icon.className = 'fa fa-instagram';
    icon.setAttribute('aria-hidden', 'true');
    iconWrap.appendChild(icon);

    var h = document.createElement('h4');
    h.className = 'gp-reel-fallback-title';
    h.textContent = reel.title;

    var p = document.createElement('p');
    p.className = 'gp-reel-fallback-msg';
    p.textContent = message || 'Watch this interior Reel directly on Instagram.';

    var btn = document.createElement('a');
    btn.className = 'gp-reel-view-btn';
    btn.href = parsedUrl.canonicalUrl;
    btn.target = '_blank';
    btn.rel = 'noopener noreferrer';
    btn.setAttribute('aria-label', 'View ' + reel.title + ' on Instagram');
    var btnIcon = document.createElement('i');
    btnIcon.className = 'fa fa-instagram';
    btnIcon.setAttribute('aria-hidden', 'true');
    var btnText = document.createElement('span');
    btnText.textContent = 'View on Instagram';
    btn.appendChild(btnIcon);
    btn.appendChild(btnText);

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
    txt.textContent = 'Loading Instagram Reel...';

    box.appendChild(spinner);
    box.appendChild(txt);
    return box;
  }

  function hydrateEmbedStage(stageEl, reel, parsedUrl) {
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
    blockquote.setAttribute('data-instgrm-captioned', '');

    // Official fallback link inside blockquote required by Instagram embed specification
    var innerAnchor = document.createElement('a');
    innerAnchor.href = parsedUrl.canonicalUrl;
    innerAnchor.target = '_blank';
    innerAnchor.rel = 'noopener noreferrer';
    innerAnchor.textContent = 'View this Reel on Instagram';
    blockquote.appendChild(innerAnchor);

    hostEl.appendChild(blockquote);

    function revealFallback(msg) {
      if (loadingEl) loadingEl.remove();
      hostEl.classList.remove('is-pending-embed');
      hostEl.textContent = '';
      hostEl.appendChild(createFallbackCard(reel, parsedUrl, msg));
    }

    loadInstagramEmbedScriptOnce().then(function (scriptOk) {
      if (!scriptOk) {
        revealFallback('Instagram embed could not be loaded here. Open the Reel directly on Instagram.');
        return;
      }

      try {
        window.instgrm.Embeds.process(hostEl);
      } catch (err) {
        revealFallback('Unable to render embedded player right now. Open directly on Instagram.');
        return;
      }

      // Reveal smoothly once Instagram renders playable iframe, or fallback cleanly
      var attempts = 0;
      var checkTimer = setInterval(function () {
        attempts += 1;
        var iframeRendered = hostEl.querySelector('iframe.instagram-media-rendered, iframe[src*="instagram.com"]');
        if (iframeRendered && iframeRendered.getBoundingClientRect().height > 120) {
          clearInterval(checkTimer);
          iframeRendered.setAttribute('title', reel.title);
          hostEl.classList.remove('is-pending-embed');
          if (loadingEl) loadingEl.remove();
          return;
        }
        if (attempts >= 22) {
          clearInterval(checkTimer);
          revealFallback('This Reel may be private, deleted, or embedding restricted by Instagram.');
        }
      }, 250);
    });
  }

  function observeStageForLazyLoad(stageEl, reel, parsedUrl) {
    if (!('IntersectionObserver' in window)) {
      hydrateEmbedStage(stageEl, reel, parsedUrl);
      return;
    }

    if (!lazyObserver) {
      lazyObserver = new IntersectionObserver(
        function (entries) {
          entries.forEach(function (entry) {
            if (!entry.isIntersecting) return;
            var target = entry.target;
            lazyObserver.unobserve(target);
            if (target._gpHydrateFn) {
              target._gpHydrateFn();
            }
          });
        },
        { rootMargin: '260px 0px' }
      );
    }

    stageEl._gpHydrateFn = function () {
      hydrateEmbedStage(stageEl, reel, parsedUrl);
    };
    lazyObserver.observe(stageEl);
  }

  function createMediaStage(reel, parsedUrl) {
    var stage = document.createElement('div');
    stage.className = 'gp-reel-media-stage';

    stage.appendChild(createLoadingBox());

    var host = document.createElement('div');
    host.className = 'gp-reel-embed-host';
    stage.appendChild(host);

    observeStageForLazyLoad(stage, reel, parsedUrl);
    return stage;
  }

  function renderFeaturedCard(reel, parsedUrl) {
    featuredSlot.textContent = '';

    var card = document.createElement('article');
    card.className = 'gp-featured-card';
    card.setAttribute('aria-label', 'Featured Reel: ' + reel.title);

    var stage = createMediaStage(reel, parsedUrl);
    card.appendChild(stage);

    var info = document.createElement('div');
    info.className = 'gp-featured-info';

    var badgeRow = document.createElement('div');
    badgeRow.className = 'gp-featured-badge-row';

    var fBadge = document.createElement('span');
    fBadge.className = 'gp-reel-featured-badge';
    fBadge.textContent = 'Featured Reel';
    badgeRow.appendChild(fBadge);

    if (reel.date) {
      var timeEl = document.createElement('time');
      timeEl.className = 'gp-reel-date';
      timeEl.setAttribute('datetime', reel.date);
      timeEl.textContent = formatDisplayDate(reel.date);
      badgeRow.appendChild(timeEl);
    }

    var titleEl = document.createElement('h4');
    titleEl.className = 'gp-featured-title';
    titleEl.textContent = reel.title;

    var descEl = document.createElement('p');
    descEl.className = 'gp-featured-desc';
    descEl.textContent = reel.description;

    var btn = document.createElement('a');
    btn.className = 'gp-reel-view-btn';
    btn.href = parsedUrl.canonicalUrl;
    btn.target = '_blank';
    btn.rel = 'noopener noreferrer';
    var btnIcon = document.createElement('i');
    btnIcon.className = 'fa fa-instagram';
    btnIcon.setAttribute('aria-hidden', 'true');
    var btnSpan = document.createElement('span');
    btnSpan.textContent = 'View on Instagram';
    btn.appendChild(btnIcon);
    btn.appendChild(btnSpan);

    info.appendChild(badgeRow);
    info.appendChild(titleEl);
    info.appendChild(descEl);
    info.appendChild(btn);

    card.appendChild(info);
    featuredSlot.appendChild(card);
    featuredWrap.hidden = false;
  }

  function buildGridReelCard(item) {
    var reel = item.reel;
    var parsedUrl = item.parsedUrl;

    var card = document.createElement('article');
    card.className = 'gp-reel-card';
    card.setAttribute('data-reel-id', reel.id);

    card.appendChild(createMediaStage(reel, parsedUrl));

    var body = document.createElement('div');
    body.className = 'gp-reel-card-body';

    var meta = document.createElement('div');
    meta.className = 'gp-reel-card-meta';

    var pill = document.createElement('span');
    pill.className = 'gp-reel-type-pill';
    var ig = document.createElement('i');
    ig.className = 'fa fa-instagram';
    ig.setAttribute('aria-hidden', 'true');
    var pillLabel = document.createElement('span');
    pillLabel.textContent = reel.featured ? 'Featured Reel' : 'Instagram Reel';
    pill.appendChild(ig);
    pill.appendChild(pillLabel);
    meta.appendChild(pill);

    if (reel.date) {
      var timeEl = document.createElement('time');
      timeEl.className = 'gp-reel-date';
      timeEl.setAttribute('datetime', reel.date);
      timeEl.textContent = formatDisplayDate(reel.date);
      meta.appendChild(timeEl);
    }

    var title = document.createElement('h4');
    title.className = 'gp-reel-card-title';
    title.textContent = reel.title;

    var desc = document.createElement('p');
    desc.className = 'gp-reel-card-desc';
    desc.textContent = reel.description;

    var cta = document.createElement('a');
    cta.className = 'gp-reel-view-btn';
    cta.href = parsedUrl.canonicalUrl;
    cta.target = '_blank';
    cta.rel = 'noopener noreferrer';
    cta.setAttribute('aria-label', 'View ' + reel.title + ' on Instagram');
    var ctaIcon = document.createElement('i');
    ctaIcon.className = 'fa fa-instagram';
    ctaIcon.setAttribute('aria-hidden', 'true');
    var ctaText = document.createElement('span');
    ctaText.textContent = 'View on Instagram';
    cta.appendChild(ctaIcon);
    cta.appendChild(ctaText);

    body.appendChild(meta);
    body.appendChild(title);
    body.appendChild(desc);
    body.appendChild(cta);
    card.appendChild(body);
    return card;
  }

  function renderNextLatestBatch() {
    var slice = latestReelsAll.slice(renderedLatestCount, renderedLatestCount + PAGE_SIZE);
    slice.forEach(function (item) {
      latestGrid.appendChild(buildGridReelCard(item));
    });
    renderedLatestCount += slice.length;

    var remaining = latestReelsAll.length - renderedLatestCount;
    if (remaining > 0) {
      loadMoreWrap.hidden = false;
      loadMoreBtn.textContent = 'Load More Reels (' + remaining + ' remaining)';
    } else {
      loadMoreWrap.hidden = true;
    }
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

  function normalizeList(rawArray) {
    if (!Array.isArray(rawArray)) return [];
    var items = [];
    rawArray.forEach(function (entry, idx) {
      if (!entry || entry.published !== true) return;
      var parsedUrl = parseValidInstagramReelUrl(entry.url);
      if (!parsedUrl) return;
      items.push({
        reel: {
          id: sanitizeText(entry.id, 'reel-' + String(idx + 1).padStart(3, '0')),
          url: parsedUrl.canonicalUrl,
          title: sanitizeText(entry.title, 'GP Interiors Design Update'),
          description: sanitizeText(entry.description, 'Custom UPVC, PVC and WPC interior transformation by GP Interiors Pondy.'),
          date: sanitizeText(entry.date, ''),
          featured: Boolean(entry.featured),
          published: true
        },
        parsedUrl: parsedUrl
      });
    });
    return items;
  }

  function readOptionalDraftOverride() {
    try {
      var raw = localStorage.getItem(OPTIONAL_DRAFT_STORAGE_KEY);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : null;
    } catch (e) {
      return null;
    }
  }

  function renderAll(rawReels) {
    var publishedItems = normalizeList(rawReels);

    featuredWrap.hidden = true;
    latestWrap.hidden = true;
    loadMoreWrap.hidden = true;
    latestGrid.textContent = '';
    latestReelsAll = [];
    renderedLatestCount = 0;

    if (publishedItems.length === 0) {
      showGlobalMessage(
        'No Instagram Reels Published Yet',
        'Our studio team will publish new Pondicherry UPVC & PVC interior Reels soon. Follow @gp_interiors_pondy on Instagram to stay updated.'
      );
      return;
    }

    if (stateEl) stateEl.hidden = true;

    var featuredItem = publishedItems.find(function (item) {
      return item.reel.featured;
    });

    if (featuredItem) {
      renderFeaturedCard(featuredItem.reel, featuredItem.parsedUrl);
      latestReelsAll = publishedItems.filter(function (item) {
        return item.reel.id !== featuredItem.reel.id;
      });
    } else {
      latestReelsAll = publishedItems;
    }

    if (latestReelsAll.length > 0) {
      latestWrap.hidden = false;
      if (latestCountEl) {
        latestCountEl.textContent = latestReelsAll.length + (latestReelsAll.length === 1 ? ' Reel' : ' Reels');
      }
      renderNextLatestBatch();
    }
  }

  if (loadMoreBtn) {
    loadMoreBtn.addEventListener('click', renderNextLatestBatch);
  }

  async function init() {
    var draftOverride = readOptionalDraftOverride();
    if (draftOverride) {
      renderAll(draftOverride);
      return;
    }

    try {
      var resp = await fetch(dataSrc + '?v=' + Date.now(), { cache: 'no-store' });
      if (!resp.ok) {
        throw new Error('HTTP ' + resp.status);
      }
      var json = await resp.json();
      renderAll(json);
    } catch (err) {
      showGlobalMessage(
        'Unable to Load Reels JSON Feed',
        'Please serve this website over HTTP/HTTPS (or local web server) so data/reels.json can load cleanly. Meanwhile, view our Reels directly on Instagram.'
      );
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
