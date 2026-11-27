/**
 * GP Interiors - Cached Uniform Updates Grid + Clickable External Link Support
 * - Preserves EXACT URLs saved from /admin/ (Instagram, Facebook, YouTube, websites) without stripping or breaking redirects.
 * - Keeps rendered Instagram embeds cached across filter switches (All / Reels / Posts) with 0ms switch time.
 * - Ensures every newly added card, poster, fallback card, and action bar opens its exact destination cleanly.
 */
(function () {
  'use strict';

  var PROFILE_URL = 'https://www.instagram.com/gp_interiors_pondy/';
  var PAGE_SIZE = 9;
  var ADMIN_SYNC_KEY = 'gp_ig_feed_sync_v2';
  var JSON_CACHE_KEY = 'gp_ig_json_cache_v2';

  var rootEl = document.getElementById('gp-updates-reels-root');
  if (!rootEl) return;

  var dataSrc = rootEl.getAttribute('data-reels-src') || 'data/reels.json';
  var assetPrefix = rootEl.getAttribute('data-asset-prefix') || '';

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

  // Unified Full-View Lightbox Modal
  var lightboxEl = document.getElementById('gp-ig-lightbox');
  var lbMediaWrap = lightboxEl ? lightboxEl.querySelector('.gp-ig-lightbox-media') : null;
  var lbTitleEl = document.getElementById('gp-ig-lb-title');
  var lbImgEl = document.getElementById('gp-ig-lb-img');
  var lbCounterEl = document.getElementById('gp-ig-lb-counter');
  var lbIgLinkEl = document.getElementById('gp-ig-lb-link');
  var lbCloseBtn = document.getElementById('gp-ig-lb-close');
  var lbPrevBtn = document.getElementById('gp-ig-lb-prev');
  var lbNextBtn = document.getElementById('gp-ig-lb-next');

  var allPublishedItems = [];
  var mountedCardMap = new Map();
  var visibleLimitByFilter = { all: PAGE_SIZE, reel: PAGE_SIZE, post: PAGE_SIZE };
  var currentLightboxList = [];
  var currentLightboxIndex = 0;
  var activeFilter = 'all';
  var lastDataSignature = '';
  var embedScriptPromise = null;
  var lazyObserver = null;
  var activeLightboxNode = null;

  function sanitizeRelativeImage(imgPath) {
    if (typeof imgPath !== 'string') return '';
    var trimmed = imgPath.trim();
    if (!trimmed || /^(javascript|vbscript):/i.test(trimmed)) return '';
    if (/^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(trimmed)) return trimmed;
    if (/^data:/i.test(trimmed)) return '';
    if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) return trimmed;
    return assetPrefix + trimmed.replace(/^\/+/, '');
  }

  function extractYouTubeVideoId(urlObj) {
    var host = urlObj.hostname.toLowerCase();
    if (host === 'youtu.be') {
      return urlObj.pathname.split('/').filter(Boolean)[0] || '';
    }
    if (host.includes('youtube.com')) {
      var vParam = urlObj.searchParams.get('v');
      if (vParam) return vParam;
      var parts = urlObj.pathname.split('/').filter(Boolean);
      if ((parts[0] === 'shorts' || parts[0] === 'embed') && parts[1]) {
        return parts[1];
      }
    }
    return '';
  }

  function parseEntryUrl(entry) {
    var imgSrc = sanitizeRelativeImage(entry && entry.image);
    if (imgSrc) {
      var extUrl = PROFILE_URL;
      if (typeof entry.url === 'string' && /^https?:\/\//i.test(entry.url.trim())) {
        extUrl = entry.url.trim();
      }
      return {
        kind: 'poster',
        type: 'post',
        platform: 'Instagram',
        imageSrc: imgSrc,
        canonicalUrl: extUrl
      };
    }

    if (!entry || typeof entry.url !== 'string') return null;
    var raw = entry.url.trim();
    if (!raw || /^(javascript|data|vbscript):/i.test(raw)) return null;

    var normalized = /^https?:\/\//i.test(raw) ? raw : 'https://' + raw;
    var parsed;
    try {
      parsed = new URL(normalized);
    } catch (e) {
      return null;
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;

    var exactUrl = parsed.href;
    var host = parsed.hostname.toLowerCase();
    var isInstagram = host === 'instagram.com' || host === 'www.instagram.com' || host === 'm.instagram.com';

    if (isInstagram) {
      var segs = parsed.pathname.split('/').filter(Boolean);
      for (var i = 0; i < segs.length; i++) {
        var s = segs[i].toLowerCase();
        if ((s === 'reel' || s === 'reels' || s === 'p') && i + 1 < segs.length) {
          var shortcode = segs[i + 1].trim();
          if (/^[A-Za-z0-9_-]{4,40}$/.test(shortcode)) {
            var detectedType = s === 'p' ? 'post' : 'reel';
            var type = (entry.type === 'post' || entry.type === 'reel') ? entry.type : detectedType;
            var prefix = s === 'p' ? 'p' : 'reel';
            return {
              kind: 'embed',
              type: type,
              platform: 'Instagram',
              shortcode: shortcode,
              canonicalUrl: exactUrl,
              embedPermalink: 'https://www.instagram.com/' + prefix + '/' + shortcode + '/?utm_source=ig_embed'
            };
          }
        }
      }
      return {
        kind: 'external',
        type: entry.type === 'reel' ? 'reel' : 'post',
        platform: 'Instagram',
        domain: 'instagram.com',
        iconClass: 'fa fa-instagram',
        canonicalUrl: exactUrl
      };
    }

    if (host.includes('youtube.com') || host === 'youtu.be') {
      var ytId = extractYouTubeVideoId(parsed);
      return {
        kind: 'external',
        type: entry.type === 'reel' ? 'reel' : 'post',
        platform: 'YouTube',
        domain: host.replace(/^www\./, ''),
        iconClass: 'fa fa-youtube-play',
        thumbUrl: ytId ? 'https://i.ytimg.com/vi/' + ytId + '/hqdefault.jpg' : '',
        canonicalUrl: exactUrl
      };
    }

    if (host.includes('facebook.com') || host === 'fb.watch' || host.includes('fb.com')) {
      return {
        kind: 'external',
        type: entry.type === 'reel' ? 'reel' : 'post',
        platform: 'Facebook',
        domain: host.replace(/^www\./, ''),
        iconClass: 'fa fa-facebook-official',
        canonicalUrl: exactUrl
      };
    }

    return {
      kind: 'external',
      type: entry.type === 'reel' ? 'reel' : 'post',
      platform: 'Website',
      domain: host.replace(/^www\./, ''),
      iconClass: 'fa fa-external-link',
      canonicalUrl: exactUrl
    };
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

  function createSvgIcon(paths, size) {
    var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('width', String(size || 22));
    svg.setAttribute('height', String(size || 22));
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.8');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    paths.forEach(function (cfg) {
      var el = document.createElementNS('http://www.w3.org/2000/svg', cfg.tag);
      Object.keys(cfg.attrs).forEach(function (k) { el.setAttribute(k, cfg.attrs[k]); });
      svg.appendChild(el);
    });
    return svg;
  }

  /* ---------------- Lightbox / In-Site Player Modal ---------------- */
  function clearModalEmbed() {
    if (activeLightboxNode) {
      activeLightboxNode.remove();
      activeLightboxNode = null;
    }
  }

  function openModalForItem(targetItem) {
    if (!lightboxEl) return;
    currentLightboxList = getMatchingItems(activeFilter);
    var idx = currentLightboxList.indexOf(targetItem);
    showLightboxAt(idx >= 0 ? idx : 0);
  }

  function showLightboxAt(index) {
    if (!lightboxEl || currentLightboxList.length === 0) return;
    currentLightboxIndex = (index + currentLightboxList.length) % currentLightboxList.length;
    var item = currentLightboxList[currentLightboxIndex];

    clearModalEmbed();

    lbTitleEl.textContent =
      item.entry.title || (item.parsed.platform + ' ' + (item.parsed.type === 'reel' ? 'Reel' : 'Update'));
    lbCounterEl.textContent = (currentLightboxIndex + 1) + ' of ' + currentLightboxList.length + ' Updates';
    if (lbIgLinkEl) {
      lbIgLinkEl.href = item.parsed.canonicalUrl || PROFILE_URL;
      var span = lbIgLinkEl.querySelector('span');
      if (span) {
        span.textContent = 'Open on ' + item.parsed.platform;
      }
    }

    if (item.parsed.kind === 'poster') {
      lbImgEl.hidden = false;
      lbImgEl.src = item.parsed.imageSrc;
      lbImgEl.alt = item.entry.title || 'GP Interiors Design Update';
    } else if (item.parsed.kind === 'embed') {
      lbImgEl.hidden = true;
      lbImgEl.removeAttribute('src');
      if (lbMediaWrap) {
        var wrap = document.createElement('div');
        wrap.className = 'gp-ig-lightbox-embed-wrap';
        var bq = document.createElement('blockquote');
        bq.className = 'instagram-media';
        bq.setAttribute('data-instgrm-permalink', item.parsed.embedPermalink);
        bq.setAttribute('data-instgrm-version', '14');
        var link = document.createElement('a');
        link.href = item.parsed.canonicalUrl;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.textContent = 'Open on Instagram';
        bq.appendChild(link);
        wrap.appendChild(bq);
        lbMediaWrap.insertBefore(wrap, lbNextBtn || null);
        activeLightboxNode = wrap;
        loadInstagramEmbedScriptOnce().then(function (ok) {
          if (ok && window.instgrm && window.instgrm.Embeds) {
            try { window.instgrm.Embeds.process(wrap); } catch (e) {}
          }
        });
      }
    } else {
      lbImgEl.hidden = true;
      lbImgEl.removeAttribute('src');
      if (lbMediaWrap) {
        var extCard = buildExternalStageLink(item);
        extCard.style.maxWidth = '420px';
        extCard.style.height = '380px';
        extCard.style.borderRadius = '12px';
        lbMediaWrap.insertBefore(extCard, lbNextBtn || null);
        activeLightboxNode = extCard;
      }
    }

    var multi = currentLightboxList.length > 1;
    if (lbPrevBtn) lbPrevBtn.hidden = !multi;
    if (lbNextBtn) lbNextBtn.hidden = !multi;

    lightboxEl.hidden = false;
    document.body.style.overflow = 'hidden';
  }

  function closeLightbox() {
    if (!lightboxEl) return;
    lightboxEl.hidden = true;
    clearModalEmbed();
    lbImgEl.hidden = false;
    lbImgEl.removeAttribute('src');
    document.body.style.overflow = '';
  }

  if (lbCloseBtn) lbCloseBtn.addEventListener('click', closeLightbox);
  if (lbPrevBtn) lbPrevBtn.addEventListener('click', function () { showLightboxAt(currentLightboxIndex - 1); });
  if (lbNextBtn) lbNextBtn.addEventListener('click', function () { showLightboxAt(currentLightboxIndex + 1); });

  if (lightboxEl) {
    lightboxEl.addEventListener('click', function (e) {
      if (e.target === lightboxEl) closeLightbox();
    });
  }

  document.addEventListener('keydown', function (e) {
    if (!lightboxEl || lightboxEl.hidden) return;
    if (e.key === 'Escape') closeLightbox();
    if (e.key === 'ArrowLeft') showLightboxAt(currentLightboxIndex - 1);
    if (e.key === 'ArrowRight') showLightboxAt(currentLightboxIndex + 1);
  });

  /* ---------------- Official Instagram Embeds & Clickable Fallback ---------------- */
  function loadInstagramEmbedScriptOnce() {
    if (window.instgrm && window.instgrm.Embeds && typeof window.instgrm.Embeds.process === 'function') {
      return Promise.resolve(true);
    }
    if (embedScriptPromise) return embedScriptPromise;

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
      script.onload = function () { resolve(Boolean(window.instgrm && window.instgrm.Embeds)); };
      script.onerror = function () { resolve(false); };
      document.body.appendChild(script);
    });

    return embedScriptPromise;
  }

  function createFallbackCard(entry, parsed, message) {
    var linkBox = document.createElement('a');
    linkBox.className = 'gp-reel-fallback-state';
    linkBox.href = parsed.canonicalUrl;
    linkBox.target = '_blank';
    linkBox.rel = 'noopener noreferrer';
    linkBox.setAttribute('aria-label', 'Open ' + (entry.title || parsed.platform) + ' in new tab');

    var iconWrap = document.createElement('div');
    iconWrap.className = 'gp-reel-fallback-badge';
    var icon = document.createElement('i');
    icon.className = 'fa fa-instagram';
    icon.setAttribute('aria-hidden', 'true');
    iconWrap.appendChild(icon);

    var h = document.createElement('h3');
    h.className = 'gp-reel-fallback-title';
    h.textContent = entry.title || (parsed.type === 'reel' ? 'GP Interiors Reel' : 'GP Interiors Post');

    var p = document.createElement('p');
    p.className = 'gp-reel-fallback-msg';
    p.textContent = message || 'Click to view directly on ' + parsed.platform + '.';

    var ctaPill = document.createElement('span');
    ctaPill.className = 'gp-reel-fallback-cta';
    ctaPill.textContent = 'Open on Instagram \u2197';

    linkBox.appendChild(iconWrap);
    linkBox.appendChild(h);
    linkBox.appendChild(p);
    linkBox.appendChild(ctaPill);
    return linkBox;
  }

  function createLoadingBox(entry, parsed) {
    var box = document.createElement('a');
    box.className = 'gp-reel-loading-state';
    box.href = parsed.canonicalUrl;
    box.target = '_blank';
    box.rel = 'noopener noreferrer';
    box.setAttribute('aria-busy', 'true');
    box.setAttribute('aria-label', 'Open ' + (entry.title || parsed.platform) + ' while loading preview');

    var spinner = document.createElement('div');
    spinner.className = 'gp-reel-spinner';
    spinner.setAttribute('aria-hidden', 'true');

    var txt = document.createElement('span');
    txt.className = 'gp-reel-loading-text';
    txt.textContent = 'Loading preview... (Click to open)';

    box.appendChild(spinner);
    box.appendChild(txt);
    return box;
  }

  function hydrateEmbedStage(stageEl, entry, parsed) {
    if (stageEl.dataset.hydrated === '1') return;
    stageEl.dataset.hydrated = '1';

    var hostEl = stageEl.querySelector('.gp-reel-embed-host');
    var loadingEl = stageEl.querySelector('.gp-reel-loading-state');
    if (!hostEl) return;

    hostEl.classList.add('is-pending-embed');

    var blockquote = document.createElement('blockquote');
    blockquote.className = 'instagram-media';
    blockquote.setAttribute('data-instgrm-permalink', parsed.embedPermalink);
    blockquote.setAttribute('data-instgrm-version', '14');

    var anchor = document.createElement('a');
    anchor.href = parsed.canonicalUrl;
    anchor.target = '_blank';
    anchor.rel = 'noopener noreferrer';
    anchor.textContent = 'View on Instagram';
    blockquote.appendChild(anchor);
    hostEl.appendChild(blockquote);

    function revealFallback(msg) {
      if (loadingEl) loadingEl.remove();
      hostEl.classList.remove('is-pending-embed');
      hostEl.style.position = 'static';
      hostEl.textContent = '';
      hostEl.appendChild(createFallbackCard(entry, parsed, msg));
    }

    loadInstagramEmbedScriptOnce().then(function (scriptOk) {
      if (!scriptOk) {
        revealFallback('Click anywhere on this card to open directly on Instagram.');
        return;
      }

      try {
        window.instgrm.Embeds.process(hostEl);
      } catch (err) {
        revealFallback('Click anywhere on this card to open directly on Instagram.');
        return;
      }

      var attempts = 0;
      var timer = setInterval(function () {
        attempts += 1;
        var iframeRendered = hostEl.querySelector('iframe.instagram-media-rendered, iframe[src*="instagram.com"]');
        if (iframeRendered && iframeRendered.getBoundingClientRect().height > 120) {
          clearInterval(timer);
          iframeRendered.setAttribute('title', entry.title || 'GP Interiors ' + parsed.type);
          hostEl.classList.remove('is-pending-embed');
          if (loadingEl) loadingEl.remove();
          return;
        }
        if (attempts >= 22) {
          clearInterval(timer);
          revealFallback('Click anywhere on this card to open directly on Instagram.');
        }
      }, 250);
    });
  }

  function observeStage(stageEl, entry, parsed) {
    function triggerHydrate() {
      hydrateEmbedStage(stageEl, entry, parsed);
    }
    stageEl._gpHydrateFn = triggerHydrate;

    if (!('IntersectionObserver' in window)) {
      triggerHydrate();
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

    lazyObserver.observe(stageEl);
  }

  function buildExternalStageLink(item) {
    var entry = item.entry;
    var parsed = item.parsed;

    var anchor = document.createElement('a');
    anchor.className = 'gp-external-stage-link';
    anchor.href = parsed.canonicalUrl;
    anchor.target = '_blank';
    anchor.rel = 'noopener noreferrer';
    anchor.setAttribute('aria-label', 'Open ' + (entry.title || parsed.platform) + ' at ' + parsed.canonicalUrl);

    if (parsed.thumbUrl) {
      var thumb = document.createElement('img');
      thumb.className = 'gp-external-thumb';
      thumb.src = parsed.thumbUrl;
      thumb.alt = entry.title || parsed.platform + ' Preview';
      thumb.loading = 'lazy';
      anchor.appendChild(thumb);
    }

    var overlay = document.createElement('div');
    overlay.className = 'gp-external-overlay';

    var badge = document.createElement('div');
    badge.className = 'gp-reel-fallback-badge';
    var ic = document.createElement('i');
    ic.className = parsed.iconClass || 'fa fa-external-link';
    ic.setAttribute('aria-hidden', 'true');
    badge.appendChild(ic);

    var title = document.createElement('h3');
    title.className = 'gp-reel-fallback-title';
    title.style.color = parsed.thumbUrl ? '#ffffff' : '#1c1915';
    title.textContent = entry.title || parsed.platform + ' Update';

    var domain = document.createElement('span');
    domain.className = 'gp-external-domain';
    domain.textContent = parsed.domain || parsed.platform;

    var cta = document.createElement('span');
    cta.className = 'gp-reel-fallback-cta';
    cta.textContent = 'Open on ' + parsed.platform + ' \u2197';

    overlay.appendChild(badge);
    overlay.appendChild(title);
    overlay.appendChild(domain);
    overlay.appendChild(cta);
    anchor.appendChild(overlay);
    return anchor;
  }

  function createIconActionLink(href, label, svgEl) {
    var a = document.createElement('a');
    a.className = 'gp-ig-icon-link';
    a.href = href;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.setAttribute('aria-label', label);
    a.appendChild(svgEl);
    return a;
  }

  function buildInstagramActionFooter(item) {
    var entry = item.entry;
    var parsed = item.parsed;

    var bar = document.createElement('div');
    bar.className = 'gp-ig-card-bar';

    var viewMore = document.createElement('a');
    viewMore.className = 'gp-ig-viewmore-link';
    if (parsed.kind === 'poster') {
      viewMore.href = '#full-view';
      viewMore.textContent = 'View full poster & details';
      viewMore.addEventListener('click', function (e) {
        e.preventDefault();
        openModalForItem(item);
      });
    } else {
      viewMore.href = parsed.canonicalUrl;
      viewMore.target = '_blank';
      viewMore.rel = 'noopener noreferrer';
      viewMore.textContent = parsed.platform === 'Instagram'
        ? 'View more on Instagram'
        : 'Open link on ' + parsed.platform + ' \u2197';
    }

    var iconsRow = document.createElement('div');
    iconsRow.className = 'gp-ig-icons-row';

    var leftIcons = document.createElement('div');
    leftIcons.className = 'gp-ig-icons-left';

    var heartSvg = createSvgIcon([{ tag: 'path', attrs: { d: 'M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z' } }], 21);
    var commentSvg = createSvgIcon([{ tag: 'path', attrs: { d: 'M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z' } }], 20);
    var shareSvg = createSvgIcon([{ tag: 'path', attrs: { d: 'M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8' } }, { tag: 'polyline', attrs: { points: '16 6 12 2 8 6' } }, { tag: 'line', attrs: { x1: '12', y1: '2', x2: '12', y2: '15' } }], 20);
    var bookmarkSvg = createSvgIcon([{ tag: 'path', attrs: { d: 'M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z' } }], 20);

    leftIcons.appendChild(createIconActionLink(parsed.canonicalUrl, 'Like post', heartSvg));
    leftIcons.appendChild(createIconActionLink(parsed.canonicalUrl, 'Comment on post', commentSvg));
    leftIcons.appendChild(createIconActionLink(parsed.canonicalUrl, 'Share post', shareSvg));

    iconsRow.appendChild(leftIcons);
    iconsRow.appendChild(createIconActionLink(parsed.canonicalUrl, 'Save post', bookmarkSvg));

    var metaRow = document.createElement('div');
    metaRow.className = 'gp-ig-handle-meta';

    var handleLink = document.createElement('a');
    handleLink.className = 'gp-ig-bar-username';
    handleLink.href = parsed.kind === 'poster' ? PROFILE_URL : parsed.canonicalUrl;
    handleLink.target = '_blank';
    handleLink.rel = 'noopener noreferrer';
    handleLink.textContent = parsed.platform === 'Instagram' ? 'gp_interiors_pondy' : parsed.platform;

    var rightLabel = document.createElement('span');
    rightLabel.className = 'gp-ig-bar-caption';
    rightLabel.textContent = entry.title ? entry.title : '#' + item.uploadOrder + ' \u2022 ' + (parsed.type === 'reel' ? 'Reel' : 'Post');

    metaRow.appendChild(handleLink);
    metaRow.appendChild(rightLabel);

    bar.appendChild(viewMore);
    bar.appendChild(iconsRow);
    bar.appendChild(metaRow);
    return bar;
  }

  function buildInstagramCard(item) {
    var entry = item.entry;
    var parsed = item.parsed;

    var card = document.createElement('article');
    card.className = 'gp-reel-card';
    card.setAttribute('data-type', parsed.type);
    card.setAttribute('data-kind', parsed.kind);
    card.setAttribute('data-id', entry.id);

    var stage = document.createElement('div');
    stage.className = 'gp-reel-media-stage';

    var cornerBadge = document.createElement('span');
    cornerBadge.className = 'gp-reel-corner-badge';
    var cornerIcon = document.createElement('i');
    cornerIcon.className = parsed.kind === 'external'
      ? parsed.iconClass || 'fa fa-external-link'
      : parsed.type === 'reel'
      ? 'fa fa-play'
      : 'fa fa-clone';
    cornerIcon.setAttribute('aria-hidden', 'true');
    var cornerLabel = document.createElement('span');
    cornerLabel.textContent = parsed.kind === 'external'
      ? parsed.platform
      : parsed.type === 'reel'
      ? 'Reel'
      : 'Post';
    cornerBadge.appendChild(cornerIcon);
    cornerBadge.appendChild(cornerLabel);
    stage.appendChild(cornerBadge);

    if (parsed.kind === 'poster') {
      var posterBtn = document.createElement('button');
      posterBtn.type = 'button';
      posterBtn.className = 'gp-poster-stage-btn';
      posterBtn.setAttribute('aria-label', 'View full poster: ' + (entry.title || 'GP Interiors'));
      posterBtn.addEventListener('click', function () {
        openModalForItem(item);
      });

      var img = document.createElement('img');
      img.className = 'gp-poster-img';
      img.src = parsed.imageSrc;
      img.alt = entry.title || 'GP Interiors Design Update';
      img.loading = 'lazy';

      var zoomPill = document.createElement('span');
      zoomPill.className = 'gp-poster-zoom-pill';
      zoomPill.textContent = '\u2922 Full View';

      posterBtn.appendChild(img);
      posterBtn.appendChild(zoomPill);
      stage.appendChild(posterBtn);
    } else if (parsed.kind === 'embed') {
      stage.appendChild(createLoadingBox(entry, parsed));
      var host = document.createElement('div');
      host.className = 'gp-reel-embed-host';
      stage.appendChild(host);
      observeStage(stage, entry, parsed);
      card._gpStage = stage;
    } else {
      stage.appendChild(buildExternalStageLink(item));
    }

    card.appendChild(stage);
    card.appendChild(buildInstagramActionFooter(item));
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

  function getMatchingItems(filterName) {
    if (filterName === 'reel') {
      return allPublishedItems.filter(function (i) { return i.parsed.type === 'reel'; });
    }
    if (filterName === 'post') {
      return allPublishedItems.filter(function (i) { return i.parsed.type === 'post'; });
    }
    return allPublishedItems.slice();
  }

  function insertCardSorted(item, card) {
    var itemIdx = allPublishedItems.indexOf(item);
    var nextSibling = null;
    for (var i = itemIdx + 1; i < allPublishedItems.length; i++) {
      var candidate = mountedCardMap.get(allPublishedItems[i].entry.id);
      if (candidate && candidate.card.parentNode === gridEl) {
        nextSibling = candidate.card;
        break;
      }
    }
    if (nextSibling) {
      gridEl.insertBefore(card, nextSibling);
    } else {
      gridEl.appendChild(card);
    }
  }

  function renderCachedView() {
    var matching = getMatchingItems(activeFilter);
    var limit = visibleLimitByFilter[activeFilter] || PAGE_SIZE;
    var visibleSlice = matching.slice(0, limit);
    var visibleIdSet = new Set(visibleSlice.map(function (i) { return i.entry.id; }));

    if (matching.length === 0) {
      gridWrapEl.hidden = true;
      loadMoreWrap.hidden = true;
      var msgTitle =
        activeFilter === 'reel'
          ? 'No Reels Published Yet'
          : activeFilter === 'post'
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

    visibleSlice.forEach(function (item) {
      var existing = mountedCardMap.get(item.entry.id);
      if (!existing) {
        var newCard = buildInstagramCard(item);
        mountedCardMap.set(item.entry.id, { item: item, card: newCard });
        insertCardSorted(item, newCard);
        existing = { item: item, card: newCard };
      }
      existing.card.hidden = false;
      if (existing.card._gpStage && existing.card._gpStage.dataset.hydrated !== '1' && existing.card._gpStage._gpHydrateFn) {
        existing.card._gpStage._gpHydrateFn();
      }
    });

    mountedCardMap.forEach(function (rec, id) {
      if (!visibleIdSet.has(id)) {
        rec.card.hidden = true;
      }
    });

    var remaining = matching.length - visibleSlice.length;
    if (remaining > 0) {
      loadMoreWrap.hidden = false;
      loadMoreBtn.textContent = 'Load More (' + remaining + ' remaining)';
    } else {
      loadMoreWrap.hidden = true;
    }

    if (orderNoteEl) {
      orderNoteEl.textContent =
        activeFilter === 'all'
          ? 'Showing ' + matching.length + ' mixed Reels & Posts (newest first)'
          : 'Showing ' + matching.length + ' ' + (activeFilter === 'reel' ? 'Reels' : 'Posts') + ' (newest first)';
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

    renderCachedView();
  }

  function normalizeData(rawArray) {
    if (!Array.isArray(rawArray)) return [];
    var indexed = rawArray.map(function (entry, idx) {
      return { entry: entry, idx: idx };
    });

    indexed.sort(function (a, b) {
      var aEntry = a.entry || {};
      var bEntry = b.entry || {};
      var aHasOrder = Number.isFinite(Number(aEntry.sortOrder));
      var bHasOrder = Number.isFinite(Number(bEntry.sortOrder));
      if (aHasOrder && bHasOrder && Number(aEntry.sortOrder) !== Number(bEntry.sortOrder)) {
        return Number(aEntry.sortOrder) - Number(bEntry.sortOrder);
      }
      if (aHasOrder !== bHasOrder) {
        return aHasOrder ? -1 : 1;
      }
      var aTs = Date.parse(aEntry.createdAt || '');
      var bTs = Date.parse(bEntry.createdAt || '');
      if (Number.isFinite(aTs) && Number.isFinite(bTs) && bTs !== aTs) {
        return bTs - aTs;
      }
      return a.idx - b.idx;
    });

    var items = [];
    indexed.forEach(function (pair) {
      var entry = pair.entry;
      if (!entry || entry.published === false) return;
      var parsed = parseEntryUrl(entry);
      if (!parsed) return;
      items.push({
        uploadOrder: items.length + 1,
        entry: {
          id: sanitizeText(entry.id, 'ig-' + String(pair.idx + 1).padStart(3, '0')),
          url: parsed.canonicalUrl,
          image: entry.image || '',
          type: parsed.type,
          title: sanitizeText(entry.title, ''),
          date: sanitizeText(entry.date, ''),
          sortOrder: Number.isFinite(Number(entry.sortOrder)) ? Number(entry.sortOrder) : null,
          createdAt: sanitizeText(entry.createdAt, ''),
          published: true
        },
        parsed: parsed
      });
    });
    return items;
  }

  function updateFilterCounters() {
    var reelsTotal = allPublishedItems.filter(function (i) { return i.parsed.type === 'reel'; }).length;
    var postsTotal = allPublishedItems.filter(function (i) { return i.parsed.type === 'post'; }).length;
    if (countAllEl) countAllEl.textContent = String(allPublishedItems.length);
    if (countReelsEl) countReelsEl.textContent = String(reelsTotal);
    if (countPostsEl) countPostsEl.textContent = String(postsTotal);
  }

  function loadDataArray(rawArray) {
    var nextItems = normalizeData(rawArray);
    var nextSig = JSON.stringify(
      nextItems.map(function (i) {
        return [i.entry.id, i.entry.url, i.entry.image, i.entry.title, i.entry.sortOrder, i.entry.createdAt];
      })
    );
    if (nextSig === lastDataSignature) return;
    lastDataSignature = nextSig;

    allPublishedItems = nextItems;
    mountedCardMap.clear();
    gridEl.textContent = '';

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
    loadMoreBtn.addEventListener('click', function () {
      visibleLimitByFilter[activeFilter] = (visibleLimitByFilter[activeFilter] || PAGE_SIZE) + PAGE_SIZE;
      renderCachedView();
    });
  }

  async function init() {
    // Load ADMIN_SYNC_KEY first if present before stale session cache
    var fetchedJson = null;
    try {
      var resp = await fetch(dataSrc + '?v=' + Date.now(), { cache: 'no-store' });
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      fetchedJson = await resp.json();
    } catch (err) {
      fetchedJson = null;
    }

    try {
      var rawSync = localStorage.getItem(ADMIN_SYNC_KEY);
      if (rawSync) {
        var syncObj = JSON.parse(rawSync);
        var currentHash = fetchedJson ? simpleStringHash(JSON.stringify(fetchedJson)) : null;
        if (syncObj && Array.isArray(syncObj.items)) {
          if (!fetchedJson || !syncObj.baseHash || syncObj.baseHash === currentHash) {
            try { sessionStorage.setItem(JSON_CACHE_KEY, JSON.stringify(syncObj.items)); } catch (e2) {}
            loadDataArray(syncObj.items);
            return;
          } else {
            localStorage.removeItem(ADMIN_SYNC_KEY);
          }
        }
      }
    } catch (e) {}

    if (fetchedJson) {
      try { sessionStorage.setItem(JSON_CACHE_KEY, JSON.stringify(fetchedJson)); } catch (e3) {}
      loadDataArray(fetchedJson);
      return;
    }

    try {
      var cachedRaw = sessionStorage.getItem(JSON_CACHE_KEY);
      if (cachedRaw) {
        var cachedJson = JSON.parse(cachedRaw);
        if (Array.isArray(cachedJson)) {
          loadDataArray(cachedJson);
          return;
        }
      }
    } catch (e4) {}

    showGlobalMessage(
      'Unable to Load Updates Feed',
      'Open this site over HTTP/HTTPS (or local web server) so data/reels.json can load.'
    );
  }

  if (typeof BroadcastChannel !== 'undefined') {
    try {
      var bc = new BroadcastChannel('gp_ig_feed_channel');
      bc.addEventListener('message', function (e) {
        if (e && e.data && Array.isArray(e.data.items)) {
          try { sessionStorage.setItem(JSON_CACHE_KEY, JSON.stringify(e.data.items)); } catch (err2) {}
          loadDataArray(e.data.items);
        }
      });
    } catch (e) {}
  }

  window.addEventListener('storage', function (e) {
    if (e && e.key === ADMIN_SYNC_KEY && e.newValue) {
      try {
        var syncObj = JSON.parse(e.newValue);
        if (syncObj && Array.isArray(syncObj.items)) {
          loadDataArray(syncObj.items);
        }
      } catch (err3) {}
    }
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
