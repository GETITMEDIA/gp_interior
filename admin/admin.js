(function () {
  'use strict';

  var SESSION_AUTH_KEY = 'gp_reels_admin_authenticated_v1';
  var REELS_SYNC_KEY = 'gp_ig_feed_sync_v2';
  var REELS_CACHE_KEY = 'gp_ig_json_cache_v2';
  var GALLERY_SYNC_KEY = 'gp_gallery_sync_v1';
  var GALLERY_CACHE_KEY = 'gp_gallery_cache_v1';

  var REELS_JSON_SRC = '../data/reels.json';
  var GALLERY_JSON_SRC = '../data/gallery.json';
  var ACCESS_JSON_SRC = 'admin-access.json';
  var DEFAULT_IG_PROFILE = 'https://www.instagram.com/gp_interiors_pondy/';

  var reelsChannel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('gp_ig_feed_channel') : null;
  var galleryChannel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('gp_gallery_channel') : null;

  var state = {
    currentView: 'updates',
    sourceMode: 'url',
    typeChoice: 'auto',
    rawTarget: 'reels',
    items: [],
    galleryItems: [],
    reelsBaseHash: null,
    galleryBaseHash: null,
    reelsDirty: false,
    galleryDirty: false,
    folderHandle: null,
    reelsFileHandle: null,
    galleryFileHandle: null,
    adminFilter: 'all',
    updatesSearch: '',
    galleryCategoryFilter: 'all',
    gallerySearch: '',
    stagedUpdatePoster: null,
    stagedGalleryFiles: [],
    pendingDelete: null, // { kind: 'reels'|'gallery', id: string }
    dragSource: null,    // { kind: 'reels'|'gallery', id: string }
    failedAttempts: 0,
    lockUntil: 0
  };

  /* ==========================================================================
     UTILITIES & SECURITY
     ========================================================================== */
  function bytesToHex(buf) {
    return Array.from(new Uint8Array(buf))
      .map(function (b) { return b.toString(16).padStart(2, '0'); })
      .join('');
  }

  function hexToBytes(hex) {
    var arr = new Uint8Array(hex.length / 2);
    for (var i = 0; i < arr.length; i++) {
      arr[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    }
    return arr;
  }

  function simpleStringHash(str) {
    var h = 2166136261;
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return String(h >>> 0);
  }

  async function derivePbkdf2Hex(passcode, saltHex, iterations) {
    var enc = new TextEncoder();
    var keyMaterial = await window.crypto.subtle.importKey(
      'raw',
      enc.encode(passcode),
      { name: 'PBKDF2' },
      false,
      ['deriveBits']
    );
    var derived = await window.crypto.subtle.deriveBits(
      { name: 'PBKDF2', salt: hexToBytes(saltHex), iterations: iterations || 100000, hash: 'SHA-256' },
      keyMaterial,
      256
    );
    return bytesToHex(derived);
  }

  function constantTimeEqualHex(a, b) {
    if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
    var diff = 0;
    for (var i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return diff === 0;
  }

  function sanitizePlainText(val, fallback) {
    if (typeof val !== 'string') return fallback || '';
    return val.replace(/[\u0000-\u001F\u007F]/g, '').trim() || (fallback || '');
  }

  function isSafeImagePathOrData(src) {
    if (typeof src !== 'string') return '';
    var trimmed = src.trim();
    if (!trimmed || /^(javascript|vbscript):/i.test(trimmed)) return '';
    if (/^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(trimmed)) return trimmed;
    if (/^data:/i.test(trimmed)) return '';
    return trimmed;
  }

  function resolveAdminAssetPreview(src) {
    var clean = isSafeImagePathOrData(src);
    if (!clean) return '';
    if (clean.startsWith('data:') || clean.startsWith('http://') || clean.startsWith('https://')) return clean;
    return '../' + clean.replace(/^\/+/, '');
  }

  function todayIsoDate() {
    var d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  function formatBytes(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1048576) return Math.round(bytes / 1024) + ' KB';
    return (bytes / 1048576).toFixed(1) + ' MB';
  }

  function cleanFilenameToTitle(name) {
    return String(name || '')
      .replace(/\.[^.]+$/, '')
      .replace(/[_-]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 80);
  }

  function slugFilename(name, ext) {
    var base = String(name || 'photo')
      .replace(/\.[^.]+$/, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 42) || 'gp-interior';
    return base + '-' + Date.now().toString(36) + '.' + ext;
  }

  function extractYouTubeId(urlStr) {
    try {
      var u = new URL(urlStr);
      var host = u.hostname.toLowerCase();
      if (host === 'youtu.be') return u.pathname.split('/').filter(Boolean)[0] || '';
      if (host.includes('youtube.com')) {
        var v = u.searchParams.get('v');
        if (v) return v;
        var parts = u.pathname.split('/').filter(Boolean);
        if ((parts[0] === 'shorts' || parts[0] === 'embed') && parts[1]) return parts[1];
      }
    } catch (e) {}
    return '';
  }

  function parseSocialUrl(rawUrl, forcedType) {
    if (typeof rawUrl !== 'string') return { ok: false, error: 'Please paste a URL.' };
    var trimmed = rawUrl.trim();
    if (!trimmed) return { ok: false, error: 'Please enter a valid link or URL.' };
    if (/^(javascript|data|vbscript):/i.test(trimmed)) {
      return { ok: false, error: 'Unsafe URL scheme is not allowed.' };
    }

    var normalizedInput = /^https?:\/\//i.test(trimmed) ? trimmed : 'https://' + trimmed;
    var parsed;
    try {
      parsed = new URL(normalizedInput);
    } catch (e) {
      return { ok: false, error: 'Invalid URL. Example: https://www.instagram.com/reel/... or https://youtube.com/...' };
    }

    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return { ok: false, error: 'Only HTTP/HTTPS links are supported.' };
    }

    var host = parsed.hostname.toLowerCase();
    var isInstagram = host === 'instagram.com' || host === 'www.instagram.com' || host === 'm.instagram.com';

    var detectedType = 'post';
    var platform = 'Website Link';
    var shortcode = '';
    var embedPrefix = '';

    if (isInstagram) {
      var segs = parsed.pathname.split('/').filter(Boolean);
      for (var i = 0; i < segs.length; i++) {
        var s = segs[i].toLowerCase();
        if ((s === 'reel' || s === 'reels' || s === 'p') && i + 1 < segs.length) {
          var code = segs[i + 1].trim();
          if (/^[A-Za-z0-9_-]{4,40}$/.test(code)) {
            shortcode = code;
            embedPrefix = s === 'p' ? 'p' : 'reel';
            detectedType = s === 'p' ? 'post' : 'reel';
            platform = detectedType === 'reel' ? 'Instagram Reel' : 'Instagram Post';
            break;
          }
        }
      }
      if (!shortcode) {
        platform = 'Instagram Link';
        detectedType = 'post';
      }
    } else if (host.includes('youtube.com') || host === 'youtu.be') {
      platform = 'YouTube';
      detectedType = 'post';
    } else if (host.includes('facebook.com') || host === 'fb.watch' || host.includes('fb.com')) {
      platform = 'Facebook';
      detectedType = 'post';
    } else {
      platform = host.replace(/^www\./, '');
      detectedType = 'post';
    }

    var finalType = (forcedType === 'post' || forcedType === 'reel') ? forcedType : detectedType;

    return {
      ok: true,
      type: finalType,
      detectedType: detectedType,
      platform: platform,
      shortcode: shortcode,
      embedPrefix: embedPrefix,
      canonicalUrl: parsed.href
    };
  }

  function optimizeImageFile(file) {
    return new Promise(function (resolve, reject) {
      if (!file || !file.type || !file.type.startsWith('image/')) {
        reject(new Error('Unsupported file: ' + (file ? file.name : 'unknown')));
        return;
      }

      var reader = new FileReader();
      reader.onerror = function () { reject(new Error('Failed to read ' + file.name)); };
      reader.onload = function () {
        var img = new Image();
        img.onerror = function () { reject(new Error('Invalid image file: ' + file.name)); };
        img.onload = function () {
          var maxDim = 1280;
          var w = img.naturalWidth || img.width;
          var h = img.naturalHeight || img.height;
          if (!w || !h) {
            reject(new Error('Could not read dimensions of ' + file.name));
            return;
          }
          var scale = Math.min(1, maxDim / Math.max(w, h));
          var targetW = Math.max(1, Math.round(w * scale));
          var targetH = Math.max(1, Math.round(h * scale));

          var canvas = document.createElement('canvas');
          canvas.width = targetW;
          canvas.height = targetH;
          var ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, targetW, targetH);

          var useWebp = false;
          try {
            useWebp = canvas.toDataURL('image/webp', 0.84).startsWith('data:image/webp');
          } catch (e) {}

          var mime = useWebp ? 'image/webp' : 'image/jpeg';
          var ext = useWebp ? 'webp' : 'jpg';
          var dataUrl = canvas.toDataURL(mime, 0.84);

          canvas.toBlob(function (blob) {
            resolve({
              originalName: file.name,
              originalSize: file.size,
              compressedSize: blob ? blob.size : dataUrl.length,
              blob: blob,
              ext: ext,
              mime: mime,
              dataUrl: dataUrl,
              suggestedTitle: cleanFilenameToTitle(file.name) || 'GP Interior Work'
            });
          }, mime, 0.84);
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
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

  function normalizeSortOrder(arr) {
    arr.forEach(function (item, idx) {
      item.sortOrder = idx + 1;
      if (!item.createdAt) item.createdAt = new Date().toISOString();
    });
    return arr;
  }

  function nextPrefixedId(arr, prefix) {
    var maxNum = 0;
    var re = new RegExp('^' + prefix + '-(\\d+)$', 'i');
    arr.forEach(function (item) {
      var m = re.exec(String(item.id || ''));
      if (m) maxNum = Math.max(maxNum, Number(m[1]));
    });
    return prefix + '-' + String(maxNum + 1).padStart(3, '0');
  }

  function validateAndNormalizeReelsArray(arr) {
    if (!Array.isArray(arr)) throw new Error('Updates JSON must be an array.');
    var normalized = [];
    var seen = new Set();

    arr.forEach(function (entry, idx) {
      if (!entry || typeof entry !== 'object') throw new Error('Update item #' + (idx + 1) + ' must be an object.');

      var imgPath = isSafeImagePathOrData(entry.image);
      var id = sanitizePlainText(entry.id, 'ig-' + String(idx + 1).padStart(3, '0'));
      if (seen.has(id)) id = id + '-' + (idx + 1);
      seen.add(id);

      var sortOrderVal = Number.isFinite(Number(entry.sortOrder)) ? Number(entry.sortOrder) : null;
      var createdAtVal = sanitizePlainText(entry.createdAt, '');

      if (imgPath) {
        normalized.push({
          id: id,
          url: sanitizePlainText(entry.url, DEFAULT_IG_PROFILE),
          image: imgPath,
          type: 'post',
          title: sanitizePlainText(entry.title, '').slice(0, 120),
          date: sanitizePlainText(entry.date, todayIsoDate()),
          published: entry.published === undefined ? true : Boolean(entry.published),
          sortOrder: sortOrderVal,
          createdAt: createdAtVal
        });
        return;
      }

      var explicitType = (entry.type === 'post' || entry.type === 'reel') ? entry.type : null;
      var parsedUrl = parseSocialUrl(entry.url, explicitType);
      if (!parsedUrl.ok) throw new Error('Update item #' + (idx + 1) + ': ' + parsedUrl.error);

      normalized.push({
        id: id,
        url: parsedUrl.canonicalUrl,
        type: explicitType || parsedUrl.type,
        title: sanitizePlainText(entry.title, '').slice(0, 120),
        date: sanitizePlainText(entry.date, todayIsoDate()),
        published: entry.published === undefined ? true : Boolean(entry.published),
        sortOrder: sortOrderVal,
        createdAt: createdAtVal
      });
    });

    return normalizeSortOrder(sortItemsCanonical(normalized));
  }

  function validateAndNormalizeGalleryArray(arr) {
    if (!Array.isArray(arr)) throw new Error('Gallery JSON must be an array.');
    var normalized = [];
    var seen = new Set();

    arr.forEach(function (entry, idx) {
      if (!entry || typeof entry !== 'object') throw new Error('Gallery item #' + (idx + 1) + ' must be an object.');
      var imgPath = isSafeImagePathOrData(entry.image);
      if (!imgPath) throw new Error('Gallery item #' + (idx + 1) + ' is missing a valid image.');

      var id = sanitizePlainText(entry.id, 'gal-' + String(idx + 1).padStart(3, '0'));
      if (seen.has(id)) id = id + '-' + (idx + 1);
      seen.add(id);

      normalized.push({
        id: id,
        image: imgPath,
        title: sanitizePlainText(entry.title, 'GP Interior Design').slice(0, 120),
        category: sanitizePlainText(entry.category, 'Interior Showcase').slice(0, 60),
        date: sanitizePlainText(entry.date, todayIsoDate()),
        published: entry.published === undefined ? true : Boolean(entry.published),
        sortOrder: Number.isFinite(Number(entry.sortOrder)) ? Number(entry.sortOrder) : null,
        createdAt: sanitizePlainText(entry.createdAt, '')
      });
    });

    return normalizeSortOrder(sortItemsCanonical(normalized));
  }

  /* ==========================================================================
     DOM REFERENCES
     ========================================================================== */
  var authScreen = document.getElementById('admin-auth-screen');
  var dashScreen = document.getElementById('admin-dashboard-screen');
  var loginForm = document.getElementById('admin-login-form');
  var emailInput = document.getElementById('admin-email-input');
  var passcodeInput = document.getElementById('admin-passcode-input');
  var togglePassBtn = document.getElementById('toggle-passcode-btn');
  var authAlert = document.getElementById('auth-alert');
  var authSubmitBtn = document.getElementById('auth-submit-btn');

  var sidebar = document.getElementById('studio-sidebar');
  var mobileNavBackdrop = document.getElementById('mobile-nav-backdrop');
  var mobileMenuBtn = document.getElementById('mobile-menu-btn');
  var sidebarCloseBtn = document.getElementById('sidebar-close-btn');
  var navItems = document.querySelectorAll('.nav-item[data-view]');
  var navCountUpdates = document.getElementById('nav-count-updates');
  var navCountGallery = document.getElementById('nav-count-gallery');
  var navSyncDot = document.getElementById('nav-sync-dot');
  var sidebarStorageStatus = document.getElementById('sidebar-storage-status');
  var logoutBtn = document.getElementById('logout-btn');

  var topbarEyebrow = document.getElementById('topbar-eyebrow');
  var topbarTitle = document.getElementById('topbar-title');
  var topbarSyncPill = document.getElementById('topbar-sync-pill');
  var topbarQuickSaveBtn = document.getElementById('topbar-quick-save-btn');
  var topbarConnectFolderBtn = document.getElementById('topbar-connect-folder-btn');

  var kpiReels = document.getElementById('kpi-reels');
  var kpiPosts = document.getElementById('kpi-posts');
  var kpiHidden = document.getElementById('kpi-hidden');
  var kpiGallery = document.getElementById('kpi-gallery');

  // Updates Composer & List
  var formModeEyebrow = document.getElementById('form-mode-eyebrow');
  var detectedTypePill = document.getElementById('detected-type-pill');
  var formAlert = document.getElementById('reel-form-alert');
  var editorForm = document.getElementById('reel-editor-form');
  var editingIdInput = document.getElementById('editing-reel-id');
  var sourceSwitch = document.getElementById('update-source-switch');
  var typeSwitch = document.getElementById('update-type-switch');
  var composerUrlPane = document.getElementById('composer-url-pane');
  var composerPosterPane = document.getElementById('composer-poster-pane');
  var urlInput = document.getElementById('reel-url-input');
  var urlHint = document.getElementById('url-validation-hint');
  var titleInput = document.getElementById('reel-title-input');
  var updatePosterDropzone = document.getElementById('update-poster-dropzone');
  var updatePosterFileInput = document.getElementById('update-poster-file-input');
  var updatePosterEmpty = document.getElementById('update-poster-empty');
  var updatePosterPreviewWrap = document.getElementById('update-poster-preview-wrap');
  var updatePosterPreviewImg = document.getElementById('update-poster-preview-img');
  var clearUpdatePosterBtn = document.getElementById('clear-update-poster-btn');
  var posterTitleInput = document.getElementById('poster-title-input');
  var posterLinkInput = document.getElementById('poster-link-input');
  var publishedInput = document.getElementById('reel-published-input');
  var publishedLabelText = document.getElementById('published-label-text');
  var previewBtn = document.getElementById('preview-before-save-btn');
  var saveEntryBtn = document.getElementById('save-reel-entry-btn');
  var resetFormBtn = document.getElementById('reset-form-btn');
  var previewStage = document.getElementById('pre-save-preview-stage');

  var updatesSearchInput = document.getElementById('updates-search-input');
  var adminFilterTabs = document.getElementById('admin-filter-tabs');
  var statTotal = document.getElementById('stat-total');
  var statAllTab = document.getElementById('stat-all-tab');
  var statReels = document.getElementById('stat-reels');
  var statPosts = document.getElementById('stat-posts');
  var statHidden = document.getElementById('stat-hidden');
  var listEl = document.getElementById('admin-reels-list');
  var emptyEl = document.getElementById('admin-reels-empty');

  // Gallery Uploader & Grid
  var galleryFormAlert = document.getElementById('gallery-form-alert');
  var galleryForm = document.getElementById('gallery-upload-form');
  var galleryDropzone = document.getElementById('gallery-dropzone');
  var galleryFileInput = document.getElementById('gallery-file-input');
  var galleryCategoryInput = document.getElementById('gallery-category-input');
  var galleryTitleInput = document.getElementById('gallery-title-input');
  var galleryPathInput = document.getElementById('gallery-path-input');
  var galleryPublishedInput = document.getElementById('gallery-published-input');
  var galleryPubLabel = document.getElementById('gallery-pub-label');
  var galleryStagedWrap = document.getElementById('gallery-staged-wrap');
  var galleryStagedSummary = document.getElementById('gallery-staged-summary');
  var galleryStagedGrid = document.getElementById('gallery-staged-grid');
  var clearGalleryStagedBtn = document.getElementById('clear-gallery-staged-btn');
  var galleryStorageBadge = document.getElementById('gallery-storage-badge');
  var galleryTotalCount = document.getElementById('gallery-total-count');
  var gallerySearchInput = document.getElementById('gallery-search-input');
  var galleryFilterCategory = document.getElementById('gallery-filter-category');
  var adminGalleryGrid = document.getElementById('admin-gallery-grid');
  var adminGalleryEmpty = document.getElementById('admin-gallery-empty');

  // Sync & Export
  var connectFolderBtn = document.getElementById('connect-folder-btn');
  var saveAllConnectedBtn = document.getElementById('save-all-connected-btn');
  var folderConnectionBanner = document.getElementById('folder-connection-banner');
  var folderStatusText = document.getElementById('folder-status-text');
  var unsavedReelsPill = document.getElementById('unsaved-reels-pill');
  var unsavedGalleryPill = document.getElementById('unsaved-gallery-pill');
  var connectFileBtn = document.getElementById('connect-file-btn');
  var saveFileBtn = document.getElementById('save-file-btn');
  var downloadJsonBtn = document.getElementById('download-json-btn');
  var copyJsonBtn = document.getElementById('copy-json-btn');
  var resetSourceBtn = document.getElementById('reset-source-btn');

  var connectGalleryFileBtn = document.getElementById('connect-gallery-file-btn');
  var saveGalleryFileBtn = document.getElementById('save-gallery-file-btn');
  var downloadGalleryJsonBtn = document.getElementById('download-gallery-json-btn');
  var copyGalleryJsonBtn = document.getElementById('copy-gallery-json-btn');
  var resetGallerySourceBtn = document.getElementById('reset-gallery-source-btn');

  // Security & Raw Inspector
  var adminCredEmailInput = document.getElementById('admin-cred-email-input');
  var newPasscodeInput = document.getElementById('new-passcode-input');
  var genHashBtn = document.getElementById('generate-hash-btn');
  var rawTargetSwitch = document.getElementById('raw-target-switch');
  var rawTextarea = document.getElementById('raw-json-textarea');
  var applyRawBtn = document.getElementById('apply-raw-json-btn');
  var rawAlert = document.getElementById('raw-json-alert');

  // Modals & Toast
  var deleteModal = document.getElementById('delete-confirm-modal');
  var deleteCopy = document.getElementById('delete-modal-copy');
  var cancelDeleteBtn = document.getElementById('cancel-delete-btn');
  var confirmDeleteBtn = document.getElementById('confirm-delete-btn');

  var galleryEditModal = document.getElementById('gallery-edit-modal');
  var galleryEditModalForm = document.getElementById('gallery-edit-modal-form');
  var modalGalleryId = document.getElementById('modal-gallery-id');
  var modalGalleryImg = document.getElementById('modal-gallery-img');
  var modalGalleryTitle = document.getElementById('modal-gallery-title');
  var modalGalleryCategory = document.getElementById('modal-gallery-category');
  var modalGalleryPublished = document.getElementById('modal-gallery-published');
  var cancelGalleryEditBtn = document.getElementById('cancel-gallery-edit-btn');

  var toastEl = document.getElementById('admin-toast');
  var toastTimer = null;

  function showToast(msg, isError) {
    clearTimeout(toastTimer);
    toastEl.textContent = msg;
    toastEl.className = 'admin-toast' + (isError ? ' admin-toast--error' : '');
    toastEl.hidden = false;
    toastTimer = setTimeout(function () { toastEl.hidden = true; }, 3400);
  }

  /* ==========================================================================
     AUTHENTICATION
     ========================================================================== */
  togglePassBtn.addEventListener('click', function () {
    var show = passcodeInput.type === 'password';
    passcodeInput.type = show ? 'text' : 'password';
    togglePassBtn.textContent = show ? 'Hide' : 'Show';
  });

  async function verifyCredentials(email, passcode) {
    var resp = await fetch(ACCESS_JSON_SRC + '?v=' + Date.now(), { cache: 'no-store' });
    if (!resp.ok) throw new Error('Could not load admin-access.json.');
    var cfg = await resp.json();
    var expectedEmail = String(cfg.email || 'gpinterior@admin.com').trim().toLowerCase();
    if (String(email || '').trim().toLowerCase() !== expectedEmail) return false;
    var derivedHex = await derivePbkdf2Hex(passcode, cfg.salt, cfg.iterations || 100000);
    return constantTimeEqualHex(derivedHex, cfg.hash.toLowerCase());
  }

  function unlockDashboard() {
    authScreen.hidden = true;
    dashScreen.hidden = false;
    initAllDashboardData();
  }

  loginForm.addEventListener('submit', async function (e) {
    e.preventDefault();
    authAlert.hidden = true;

    if (Date.now() < state.lockUntil) {
      authAlert.textContent = 'Too many sign-in attempts. Please wait a minute.';
      authAlert.hidden = false;
      return;
    }

    var email = emailInput.value.trim();
    var pass = passcodeInput.value;
    if (!email || !pass) {
      authAlert.textContent = 'Please enter both administrator email and password.';
      authAlert.hidden = false;
      return;
    }

    authSubmitBtn.disabled = true;
    authSubmitBtn.textContent = 'Verifying...';
    try {
      var ok = await verifyCredentials(email, pass);
      if (!ok) {
        state.failedAttempts += 1;
        if (state.failedAttempts >= 5) {
          state.lockUntil = Date.now() + 60000;
          state.failedAttempts = 0;
        }
        authAlert.textContent = 'Incorrect email or password.';
        authAlert.hidden = false;
        authSubmitBtn.disabled = false;
        authSubmitBtn.textContent = 'Sign In to Studio Admin';
        return;
      }

      sessionStorage.setItem(SESSION_AUTH_KEY, '1');
      passcodeInput.value = '';
      unlockDashboard();
    } catch (err) {
      authAlert.textContent = err.message || 'Authentication failed.';
      authAlert.hidden = false;
      authSubmitBtn.disabled = false;
      authSubmitBtn.textContent = 'Sign In to Studio Admin';
    }
  });

  logoutBtn.addEventListener('click', function () {
    sessionStorage.removeItem(SESSION_AUTH_KEY);
    dashScreen.hidden = true;
    authScreen.hidden = false;
    authSubmitBtn.disabled = false;
    authSubmitBtn.textContent = 'Sign In to Studio Admin';
    closeMobileSidebar();
  });

  /* ==========================================================================
     NAVIGATION & SHELL
     ========================================================================== */
  var VIEW_META = {
    updates: { eyebrow: 'INSTAGRAM • SOCIAL UPDATES', title: 'Updates Feed Manager' },
    gallery: { eyebrow: 'DESIGN GALLERY • PORTFOLIO PHOTOS', title: 'Gallery Upload & Curation' },
    sync: { eyebrow: 'PROJECT FILES • BACKUP & EXPORT', title: 'Publish & Export Center' },
    security: { eyebrow: 'SETTINGS • ACCESS CONTROL', title: 'Security & Advanced Tools' }
  };

  function closeMobileSidebar() {
    sidebar.classList.remove('is-open');
    mobileNavBackdrop.hidden = true;
  }

  function switchView(viewName) {
    if (!VIEW_META[viewName]) viewName = 'updates';
    state.currentView = viewName;

    document.querySelectorAll('.workspace-view').forEach(function (v) { v.hidden = true; });
    var targetEl = document.getElementById('view-' + viewName);
    if (targetEl) targetEl.hidden = false;

    navItems.forEach(function (btn) {
      var match = btn.getAttribute('data-view') === viewName;
      btn.classList.toggle('is-active', match);
      btn.setAttribute('aria-selected', match ? 'true' : 'false');
    });

    topbarEyebrow.textContent = VIEW_META[viewName].eyebrow;
    topbarTitle.textContent = VIEW_META[viewName].title;
    closeMobileSidebar();
  }

  navItems.forEach(function (btn) {
    btn.addEventListener('click', function () {
      switchView(btn.getAttribute('data-view'));
    });
  });

  mobileMenuBtn.addEventListener('click', function () {
    sidebar.classList.add('is-open');
    mobileNavBackdrop.hidden = false;
  });
  sidebarCloseBtn.addEventListener('click', closeMobileSidebar);
  mobileNavBackdrop.addEventListener('click', closeMobileSidebar);

  document.querySelectorAll('.kpi-card[data-kpi-jump]').forEach(function (card) {
    card.addEventListener('click', function () {
      var spec = (card.getAttribute('data-kpi-jump') || '').split(':');
      var view = spec[0];
      var sub = spec[1];
      switchView(view);
      if (view === 'updates' && sub) {
        state.adminFilter = sub;
        adminFilterTabs.querySelectorAll('.filter-pill').forEach(function (el) {
          el.classList.toggle('is-active', el.getAttribute('data-filter') === sub);
        });
        renderUpdatesList();
      }
    });
  });

  /* ==========================================================================
     SYNC, FILE SYSTEM ACCESS & PERSISTENCE
     ========================================================================== */
  function syncUpdatesBrowser() {
    try {
      sessionStorage.setItem(REELS_CACHE_KEY, JSON.stringify(state.items));
      localStorage.setItem(
        REELS_SYNC_KEY,
        JSON.stringify({ baseHash: state.reelsBaseHash, items: state.items, ts: Date.now() })
      );
      if (reelsChannel) reelsChannel.postMessage({ items: state.items, ts: Date.now() });
    } catch (e) {}
  }

  function syncGalleryBrowser() {
    try {
      sessionStorage.setItem(GALLERY_CACHE_KEY, JSON.stringify(state.galleryItems));
      localStorage.setItem(
        GALLERY_SYNC_KEY,
        JSON.stringify({ baseHash: state.galleryBaseHash, items: state.galleryItems, ts: Date.now() })
      );
      if (galleryChannel) galleryChannel.postMessage({ items: state.galleryItems, ts: Date.now() });
    } catch (err) {
      if (err && err.name === 'QuotaExceededError') {
        showToast('Browser storage full — connect site folder or download gallery.json.', true);
      }
    }
  }

  function updatePersistenceUi() {
    var anyDirty = state.reelsDirty || state.galleryDirty;
    var hasDirectTarget = Boolean(state.folderHandle || state.reelsFileHandle || state.galleryFileHandle);

    navSyncDot.hidden = !anyDirty;
    unsavedReelsPill.hidden = !state.reelsDirty;
    unsavedGalleryPill.hidden = !state.galleryDirty;
    resetSourceBtn.hidden = !state.reelsDirty;
    resetGallerySourceBtn.hidden = !state.galleryDirty;
    saveFileBtn.hidden = !state.reelsFileHandle;
    saveGalleryFileBtn.hidden = !state.galleryFileHandle;
    saveAllConnectedBtn.hidden = !state.folderHandle;

    if (state.folderHandle) {
      sidebarStorageStatus.textContent = 'Folder: ' + state.folderHandle.name;
      folderStatusText.textContent = 'Connected to "' + state.folderHandle.name + '" — JSON files and uploaded photos auto-save directly to disk.';
      folderConnectionBanner.classList.add('is-connected');
      galleryStorageBadge.textContent = 'Auto-saving to images/gallery';
      galleryStorageBadge.className = 'badge-pill badge-pill--pub';
      topbarConnectFolderBtn.textContent = 'Folder: ' + state.folderHandle.name;
    } else {
      sidebarStorageStatus.textContent = anyDirty ? 'Browser Live Sync (Export Needed)' : 'Synced with Website Data';
      folderStatusText.textContent = 'Not connected to a local folder yet — changes live-preview immediately in this browser.';
      folderConnectionBanner.classList.remove('is-connected');
      galleryStorageBadge.textContent = 'Browser Live Sync';
      galleryStorageBadge.className = 'badge-pill badge-pill--post';
      topbarConnectFolderBtn.textContent = 'Connect Site Folder';
    }

    if (anyDirty) {
      topbarSyncPill.textContent = hasDirectTarget ? 'Auto-Save Ready' : 'Unsaved File Changes';
      topbarSyncPill.className = 'status-pill ' + (hasDirectTarget ? 'status-pill--ready' : 'status-pill--dirty');
      topbarQuickSaveBtn.hidden = false;
      topbarQuickSaveBtn.textContent = hasDirectTarget ? 'Save to Disk Now' : 'Export / Save Files';
    } else {
      topbarSyncPill.textContent = 'All Changes Synced';
      topbarSyncPill.className = 'status-pill status-pill--ready';
      topbarQuickSaveBtn.hidden = true;
    }
  }

  async function ensureSubDir(rootDir, segments) {
    var cur = rootDir;
    for (var i = 0; i < segments.length; i++) {
      cur = await cur.getDirectoryHandle(segments[i], { create: true });
    }
    return cur;
  }

  async function writeJsonToHandle(fileHandle, data) {
    var writable = await fileHandle.createWritable();
    await writable.write(JSON.stringify(data, null, 2) + '\n');
    await writable.close();
  }

  async function saveImageAssetToFolder(subfolders, fileName, blob) {
    if (!state.folderHandle || !blob) return '';
    var targetDir = await ensureSubDir(state.folderHandle, subfolders);
    var fileHandle = await targetDir.getFileHandle(fileName, { create: true });
    var writable = await fileHandle.createWritable();
    await writable.write(blob);
    await writable.close();
    return subfolders.join('/') + '/' + fileName;
  }

  async function writeReelsToDiskIfConnected() {
    var target = state.reelsFileHandle;
    if (!target && state.folderHandle) {
      var dataDir = await ensureSubDir(state.folderHandle, ['data']);
      target = await dataDir.getFileHandle('reels.json', { create: true });
    }
    if (!target) return false;
    await writeJsonToHandle(target, state.items);
    state.reelsBaseHash = simpleStringHash(JSON.stringify(state.items));
    state.reelsDirty = false;
    syncUpdatesBrowser();
    updatePersistenceUi();
    return true;
  }

  async function writeGalleryToDiskIfConnected() {
    var target = state.galleryFileHandle;
    if (!target && state.folderHandle) {
      var dataDir = await ensureSubDir(state.folderHandle, ['data']);
      target = await dataDir.getFileHandle('gallery.json', { create: true });
    }
    if (!target) return false;
    await writeJsonToHandle(target, state.galleryItems);
    state.galleryBaseHash = simpleStringHash(JSON.stringify(state.galleryItems));
    state.galleryDirty = false;
    syncGalleryBrowser();
    updatePersistenceUi();
    return true;
  }

  async function connectWebsiteFolder() {
    if (!window.showDirectoryPicker) {
      showToast('Use Chrome or Edge desktop to connect a local folder, or use Download buttons in Publish & Export.', true);
      switchView('sync');
      return;
    }
    try {
      var dir = await window.showDirectoryPicker({ mode: 'readwrite' });
      if (!dir) return;
      state.folderHandle = dir;
      await writeReelsToDiskIfConnected();
      await writeGalleryToDiskIfConnected();
      updatePersistenceUi();
      showToast('Connected to "' + dir.name + '" — files auto-save directly to disk!');
    } catch (err) {
      if (err && err.name !== 'AbortError') showToast(err.message || 'Could not access folder.', true);
    }
  }

  connectFolderBtn.addEventListener('click', connectWebsiteFolder);
  topbarConnectFolderBtn.addEventListener('click', connectWebsiteFolder);

  topbarQuickSaveBtn.addEventListener('click', async function () {
    if (state.folderHandle || state.reelsFileHandle || state.galleryFileHandle) {
      try {
        if (state.reelsDirty) await writeReelsToDiskIfConnected();
        if (state.galleryDirty) await writeGalleryToDiskIfConnected();
        showToast('Saved all changes directly to connected disk files!');
      } catch (err) {
        showToast(err.message || 'Save failed.', true);
      }
    } else {
      switchView('sync');
    }
  });

  saveAllConnectedBtn.addEventListener('click', async function () {
    try {
      await writeReelsToDiskIfConnected();
      await writeGalleryToDiskIfConnected();
      showToast('Both data/reels.json and data/gallery.json saved to folder!');
    } catch (err) {
      showToast(err.message || 'Save failed.', true);
    }
  });

  connectFileBtn.addEventListener('click', async function () {
    if (!window.showOpenFilePicker) {
      showToast('Use Chrome/Edge desktop or click Download Reels JSON.', true);
      return;
    }
    try {
      var handles = await window.showOpenFilePicker({
        types: [{ description: 'JSON file', accept: { 'application/json': ['.json'] } }],
        multiple: false
      });
      if (!handles || !handles[0]) return;
      state.reelsFileHandle = handles[0];
      await writeReelsToDiskIfConnected();
      showToast('Saved straight to ' + handles[0].name + '.');
    } catch (err) {
      if (err && err.name !== 'AbortError') showToast(err.message || 'Could not open file.', true);
    }
  });

  connectGalleryFileBtn.addEventListener('click', async function () {
    if (!window.showOpenFilePicker) {
      showToast('Use Chrome/Edge desktop or click Download Gallery JSON.', true);
      return;
    }
    try {
      var handles = await window.showOpenFilePicker({
        types: [{ description: 'JSON file', accept: { 'application/json': ['.json'] } }],
        multiple: false
      });
      if (!handles || !handles[0]) return;
      state.galleryFileHandle = handles[0];
      await writeGalleryToDiskIfConnected();
      showToast('Saved straight to ' + handles[0].name + '.');
    } catch (err) {
      if (err && err.name !== 'AbortError') showToast(err.message || 'Could not open file.', true);
    }
  });

  saveFileBtn.addEventListener('click', async function () {
    try {
      await writeReelsToDiskIfConnected();
      showToast('Saved Reels file!');
    } catch (err) { showToast(err.message || 'Save failed.', true); }
  });

  saveGalleryFileBtn.addEventListener('click', async function () {
    try {
      await writeGalleryToDiskIfConnected();
      showToast('Saved Gallery file!');
    } catch (err) { showToast(err.message || 'Save failed.', true); }
  });

  function downloadJsonFile(filename, data) {
    var blob = new Blob([JSON.stringify(data, null, 2) + '\n'], { type: 'application/json' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  downloadJsonBtn.addEventListener('click', function () {
    downloadJsonFile('reels.json', state.items);
    showToast('Downloaded reels.json — upload/replace data/reels.json on hosting.');
  });

  downloadGalleryJsonBtn.addEventListener('click', function () {
    downloadJsonFile('gallery.json', state.galleryItems);
    showToast('Downloaded gallery.json — upload/replace data/gallery.json on hosting.');
  });

  copyJsonBtn.addEventListener('click', async function () {
    try {
      await navigator.clipboard.writeText(JSON.stringify(state.items, null, 2));
      showToast('Copied Reels JSON to clipboard.');
    } catch (e) { showToast('Copy failed — use Advanced Inspector.', true); }
  });

  copyGalleryJsonBtn.addEventListener('click', async function () {
    try {
      await navigator.clipboard.writeText(JSON.stringify(state.galleryItems, null, 2));
      showToast('Copied Gallery JSON to clipboard.');
    } catch (e) { showToast('Copy failed — use Advanced Inspector.', true); }
  });

  resetSourceBtn.addEventListener('click', function () {
    localStorage.removeItem(REELS_SYNC_KEY);
    initReelsData();
    showToast('Reverted Updates Feed to data/reels.json.');
  });

  resetGallerySourceBtn.addEventListener('click', function () {
    localStorage.removeItem(GALLERY_SYNC_KEY);
    initGalleryData();
    showToast('Reverted Gallery to data/gallery.json.');
  });

  /* ==========================================================================
     GLOBAL UI SYNC
     ========================================================================== */
  function syncKpisAndRaw() {
    var pubReels = state.items.filter(function (i) { return i.type === 'reel' && i.published; }).length;
    var pubPosts = state.items.filter(function (i) { return i.type === 'post' && i.published; }).length;
    var hiddenUpdates = state.items.filter(function (i) { return !i.published; }).length;
    var reelsTotal = state.items.filter(function (i) { return i.type === 'reel'; }).length;
    var postsTotal = state.items.filter(function (i) { return i.type === 'post'; }).length;

    kpiReels.textContent = String(pubReels);
    kpiPosts.textContent = String(pubPosts);
    kpiHidden.textContent = String(hiddenUpdates);
    kpiGallery.textContent = String(state.galleryItems.length);

    navCountUpdates.textContent = String(state.items.length);
    navCountGallery.textContent = String(state.galleryItems.length);

    statTotal.textContent = String(state.items.length);
    statAllTab.textContent = String(state.items.length);
    statReels.textContent = String(reelsTotal);
    statPosts.textContent = String(postsTotal);
    statHidden.textContent = String(hiddenUpdates);

    galleryTotalCount.textContent = String(state.galleryItems.length);

    rawTextarea.value = JSON.stringify(
      state.rawTarget === 'gallery' ? state.galleryItems : state.items,
      null,
      2
    );

    updatePersistenceUi();
  }

  function syncUpdatesAll() {
    renderUpdatesList();
    syncKpisAndRaw();
    syncUpdatesBrowser();
  }

  function syncGalleryAll() {
    renderGalleryGrid();
    syncKpisAndRaw();
    syncGalleryBrowser();
  }

  /* ==========================================================================
     UPDATES MANAGER: COMPOSER, POST/REEL TYPE LOCK, & LIST
     ========================================================================== */
  function setSourceMode(mode) {
    state.sourceMode = mode === 'poster' ? 'poster' : 'url';
    sourceSwitch.querySelectorAll('.seg-btn').forEach(function (b) {
      b.classList.toggle('is-active', b.getAttribute('data-source') === state.sourceMode);
    });
    composerUrlPane.hidden = state.sourceMode === 'poster';
    composerPosterPane.hidden = state.sourceMode !== 'poster';

    if (state.sourceMode === 'poster') {
      // Posters strictly belong to Posts
      setTypeChoice('post', true);
      detectedTypePill.className = 'badge-pill badge-pill--post';
      detectedTypePill.textContent = 'Poster Photo -> Post';
    } else {
      updateUrlHintDisplay();
    }
  }

  function setTypeChoice(choice, skipHint) {
    state.typeChoice = choice === 'post' || choice === 'reel' ? choice : 'auto';
    typeSwitch.querySelectorAll('.seg-btn').forEach(function (b) {
      b.classList.toggle('is-active', b.getAttribute('data-type-choice') === state.typeChoice);
    });
    if (!skipHint && state.sourceMode === 'url') updateUrlHintDisplay();
  }

  sourceSwitch.addEventListener('click', function (e) {
    var btn = e.target.closest('.seg-btn');
    if (btn) setSourceMode(btn.getAttribute('data-source'));
  });

  typeSwitch.addEventListener('click', function (e) {
    var btn = e.target.closest('.seg-btn');
    if (btn) setTypeChoice(btn.getAttribute('data-type-choice'));
  });

  function updateUrlHintDisplay() {
    var val = urlInput.value.trim();
    var forced = state.typeChoice === 'auto' ? null : state.typeChoice;

    if (!val) {
      detectedTypePill.className = 'badge-pill badge-pill--neutral';
      detectedTypePill.textContent = forced
        ? 'Section Locked: ' + forced.toUpperCase() + ' ONLY'
        : 'Waiting for URL';
      urlHint.className = 'field-hint';
      urlHint.textContent = 'Tip: Select Post Only if your post shares an Instagram Reel link with audio.';
      return;
    }

    var parsed = parseSocialUrl(val, forced);
    if (parsed.ok) {
      detectedTypePill.className = 'badge-pill ' + (parsed.type === 'reel' ? 'badge-pill--reel' : 'badge-pill--post');
      detectedTypePill.textContent = parsed.platform + ' -> ' + parsed.type.toUpperCase() + ' TAB';
      urlHint.className = 'field-hint field-hint--ok';
      urlHint.textContent = 'Exact URL preserved — saves strictly to ' + (parsed.type === 'reel' ? 'Reels' : 'Posts') + ' tab.';
    } else {
      detectedTypePill.className = 'badge-pill badge-pill--neutral';
      detectedTypePill.textContent = 'Invalid URL';
      urlHint.className = 'field-hint field-hint--err';
      urlHint.textContent = parsed.error;
    }
  }

  urlInput.addEventListener('input', updateUrlHintDisplay);

  publishedInput.addEventListener('change', function () {
    publishedLabelText.textContent = publishedInput.checked
      ? 'Published (Visible on Updates page)'
      : 'Unpublished Draft (Hidden from Updates page)';
  });

  // Poster photo upload inside Updates
  function clearStagedPoster() {
    state.stagedUpdatePoster = null;
    updatePosterFileInput.value = '';
    updatePosterEmpty.hidden = false;
    updatePosterPreviewWrap.hidden = true;
    updatePosterPreviewImg.removeAttribute('src');
  }

  async function handleUpdatePosterFiles(files) {
    if (!files || !files[0]) return;
    formAlert.hidden = true;
    try {
      var opt = await optimizeImageFile(files[0]);
      state.stagedUpdatePoster = opt;
      updatePosterPreviewImg.src = opt.dataUrl;
      updatePosterEmpty.hidden = true;
      updatePosterPreviewWrap.hidden = false;
      if (!posterTitleInput.value.trim()) posterTitleInput.value = opt.suggestedTitle;
      setTypeChoice('post', true);
      detectedTypePill.className = 'badge-pill badge-pill--post';
      detectedTypePill.textContent = 'Poster (' + formatBytes(opt.compressedSize) + ') -> POST TAB';
    } catch (err) {
      formAlert.textContent = err.message || 'Could not process poster image.';
      formAlert.hidden = false;
    }
  }

  updatePosterDropzone.addEventListener('click', function (e) {
    if (e.target.closest('#clear-update-poster-btn')) return;
    updatePosterFileInput.click();
  });
  updatePosterDropzone.addEventListener('dragover', function (e) { e.preventDefault(); updatePosterDropzone.classList.add('is-dragover'); });
  updatePosterDropzone.addEventListener('dragleave', function () { updatePosterDropzone.classList.remove('is-dragover'); });
  updatePosterDropzone.addEventListener('drop', function (e) {
    e.preventDefault();
    updatePosterDropzone.classList.remove('is-dragover');
    handleUpdatePosterFiles(e.dataTransfer.files);
  });
  updatePosterFileInput.addEventListener('change', function () {
    handleUpdatePosterFiles(updatePosterFileInput.files);
  });
  clearUpdatePosterBtn.addEventListener('click', clearStagedPoster);

  function loadInstagramEmbedScriptOnce(cb) {
    if (window.instgrm && window.instgrm.Embeds) { cb(true); return; }
    var s = document.getElementById('gp-admin-ig-embed-js');
    if (s) { s.addEventListener('load', function () { cb(true); }, { once: true }); return; }
    s = document.createElement('script');
    s.id = 'gp-admin-ig-embed-js';
    s.async = true;
    s.src = 'https://www.instagram.com/embed.js';
    s.onload = function () { cb(Boolean(window.instgrm)); };
    s.onerror = function () { cb(false); };
    document.body.appendChild(s);
  }

  previewBtn.addEventListener('click', function () {
    formAlert.hidden = true;
    if (state.sourceMode === 'poster') {
      if (!state.stagedUpdatePoster) {
        formAlert.textContent = 'Please select or drop a poster photo first.';
        formAlert.hidden = false;
        return;
      }
      previewStage.hidden = false;
      previewStage.textContent = '';
      var img = document.createElement('img');
      img.src = state.stagedUpdatePoster.dataUrl;
      img.alt = 'Poster Preview';
      img.style.maxWidth = '320px';
      img.style.borderRadius = '12px';
      img.style.display = 'block';
      img.style.margin = '0 auto';
      previewStage.appendChild(img);
      return;
    }

    var forced = state.typeChoice === 'auto' ? null : state.typeChoice;
    var parsed = parseSocialUrl(urlInput.value, forced);
    if (!parsed.ok) {
      formAlert.textContent = parsed.error;
      formAlert.hidden = false;
      return;
    }

    previewStage.hidden = false;
    previewStage.textContent = '';

    var label = document.createElement('div');
    label.className = 'row-badges';
    var pill = document.createElement('span');
    pill.className = 'badge-pill ' + (parsed.type === 'reel' ? 'badge-pill--reel' : 'badge-pill--post');
    pill.textContent = parsed.platform + ' (' + parsed.type.toUpperCase() + ' TAB)';
    var urlTxt = document.createElement('a');
    urlTxt.className = 'field-hint';
    urlTxt.href = parsed.canonicalUrl;
    urlTxt.target = '_blank';
    urlTxt.rel = 'noopener noreferrer';
    urlTxt.textContent = parsed.canonicalUrl;
    label.appendChild(pill);
    label.appendChild(urlTxt);
    previewStage.appendChild(label);

    if (parsed.shortcode && parsed.embedPrefix) {
      var bq = document.createElement('blockquote');
      bq.className = 'instagram-media';
      bq.setAttribute('data-instgrm-permalink', 'https://www.instagram.com/' + parsed.embedPrefix + '/' + parsed.shortcode + '/?utm_source=ig_embed');
      bq.setAttribute('data-instgrm-version', '14');
      var a = document.createElement('a');
      a.href = parsed.canonicalUrl;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = 'Open on Instagram (' + parsed.shortcode + ')';
      bq.appendChild(a);
      previewStage.appendChild(bq);

      loadInstagramEmbedScriptOnce(function (ok) {
        if (ok && window.instgrm && window.instgrm.Embeds) {
          window.instgrm.Embeds.process(previewStage);
        }
      });
    } else {
      var extLink = document.createElement('a');
      extLink.href = parsed.canonicalUrl;
      extLink.target = '_blank';
      extLink.rel = 'noopener noreferrer';
      extLink.className = 'btn-primary btn-sm';
      extLink.style.marginTop = '12px';
      extLink.textContent = 'Test Link in New Tab \u2197';
      previewStage.appendChild(extLink);
    }
  });

  function resetUpdatesForm() {
    editingIdInput.value = '';
    editorForm.reset();
    clearStagedPoster();
    setSourceMode('url');
    setTypeChoice('auto', true);
    publishedInput.checked = true;
    publishedLabelText.textContent = 'Published (Visible on Updates page)';
    formModeEyebrow.textContent = 'PUBLISH NEW UPDATE';
    saveEntryBtn.textContent = 'Save & Publish';
    resetFormBtn.hidden = true;
    previewStage.hidden = true;
    previewStage.textContent = '';
    formAlert.hidden = true;
    updateUrlHintDisplay();
  }

  resetFormBtn.addEventListener('click', resetUpdatesForm);

  editorForm.addEventListener('submit', async function (e) {
    e.preventDefault();
    formAlert.hidden = true;

    var editingId = editingIdInput.value;
    var isPublished = publishedInput.checked;

    if (state.sourceMode === 'poster') {
      var posterTitle = sanitizePlainText(posterTitleInput.value, 'GP Interiors Design Update');
      var linkTarget = DEFAULT_IG_PROFILE;
      var rawLink = posterLinkInput.value.trim();
      if (rawLink) {
        var check = parseSocialUrl(rawLink, 'post');
        if (!check.ok) {
          formAlert.textContent = check.error;
          formAlert.hidden = false;
          return;
        }
        linkTarget = check.canonicalUrl;
      }

      if (editingId) {
        var existingPoster = state.items.find(function (i) { return i.id === editingId; });
        if (existingPoster) {
          existingPoster.title = posterTitle;
          existingPoster.url = linkTarget;
          existingPoster.published = isPublished;
          existingPoster.type = 'post';
          if (state.stagedUpdatePoster) {
            var newPath = await saveImageAssetToFolder(
              ['images', 'update_post'],
              slugFilename(state.stagedUpdatePoster.originalName, state.stagedUpdatePoster.ext),
              state.stagedUpdatePoster.blob
            );
            existingPoster.image = newPath || state.stagedUpdatePoster.dataUrl;
          }
          state.reelsDirty = true;
          resetUpdatesForm();
          syncUpdatesAll();
          await writeReelsToDiskIfConnected();
          showToast('Updated poster inside Posts section!');
          return;
        }
      }

      if (!state.stagedUpdatePoster) {
        formAlert.textContent = 'Please select or drop a poster photo to upload.';
        formAlert.hidden = false;
        return;
      }

      var savedPath = await saveImageAssetToFolder(
        ['images', 'update_post'],
        slugFilename(state.stagedUpdatePoster.originalName, state.stagedUpdatePoster.ext),
        state.stagedUpdatePoster.blob
      );

      state.items.unshift({
        id: nextPrefixedId(state.items, 'ig'),
        url: linkTarget,
        image: savedPath || state.stagedUpdatePoster.dataUrl,
        type: 'post',
        title: posterTitle,
        date: todayIsoDate(),
        published: isPublished,
        sortOrder: 1,
        createdAt: new Date().toISOString()
      });
      normalizeSortOrder(state.items);
      state.reelsDirty = true;
      resetUpdatesForm();
      syncUpdatesAll();
      await writeReelsToDiskIfConnected();
      showToast('Uploaded Poster to Posts tab at #1!');
      return;
    }

    var title = sanitizePlainText(titleInput.value, '');
    var forcedType = state.typeChoice === 'auto' ? null : state.typeChoice;
    var parsed = parseSocialUrl(urlInput.value, forcedType);
    if (!parsed.ok) {
      formAlert.textContent = parsed.error;
      formAlert.hidden = false;
      return;
    }

    if (editingId) {
      var target = state.items.find(function (i) { return i.id === editingId; });
      if (target) {
        delete target.image;
        target.url = parsed.canonicalUrl;
        target.type = parsed.type;
        target.title = title;
        target.published = isPublished;
      }
      state.reelsDirty = true;
      resetUpdatesForm();
      syncUpdatesAll();
      await writeReelsToDiskIfConnected();
      showToast('Updated item (' + parsed.type.toUpperCase() + ' tab)!');
      return;
    }

    state.items.unshift({
      id: nextPrefixedId(state.items, 'ig'),
      url: parsed.canonicalUrl,
      type: parsed.type,
      title: title,
      date: todayIsoDate(),
      published: isPublished,
      sortOrder: 1,
      createdAt: new Date().toISOString()
    });
    normalizeSortOrder(state.items);
    state.reelsDirty = true;
    resetUpdatesForm();
    syncUpdatesAll();
    await writeReelsToDiskIfConnected();
    showToast('Published to ' + (parsed.type === 'reel' ? 'Reels' : 'Posts') + ' tab at #1!');
  });

  async function commitUpdatesMutation(toastText) {
    normalizeSortOrder(state.items);
    state.reelsDirty = true;
    syncUpdatesAll();
    await writeReelsToDiskIfConnected();
    if (toastText) showToast(toastText);
  }

  function moveUpdatesItem(id, delta) {
    var idx = state.items.findIndex(function (i) { return i.id === id; });
    if (idx === -1) return;
    var nextIdx = idx + delta;
    if (nextIdx < 0 || nextIdx >= state.items.length) return;
    var moved = state.items.splice(idx, 1)[0];
    state.items.splice(nextIdx, 0, moved);
    commitUpdatesMutation('Moved item to #' + (nextIdx + 1) + '.');
  }

  adminFilterTabs.addEventListener('click', function (e) {
    var btn = e.target.closest('.filter-pill');
    if (!btn) return;
    state.adminFilter = btn.getAttribute('data-filter') || 'all';
    adminFilterTabs.querySelectorAll('.filter-pill').forEach(function (el) {
      el.classList.toggle('is-active', el === btn);
    });
    renderUpdatesList();
  });

  updatesSearchInput.addEventListener('input', function () {
    state.updatesSearch = updatesSearchInput.value.trim().toLowerCase();
    renderUpdatesList();
  });

  function createRowThumbnail(item) {
    var box = document.createElement('div');
    box.className = 'row-thumb' + (item.type === 'reel' && !item.image ? ' row-thumb--reel' : '');

    if (item.image) {
      var img = document.createElement('img');
      img.src = resolveAdminAssetPreview(item.image);
      img.alt = item.title || 'Poster thumbnail';
      img.loading = 'lazy';
      box.appendChild(img);
      return box;
    }

    var ytId = extractYouTubeId(item.url);
    if (ytId) {
      var ytImg = document.createElement('img');
      ytImg.src = 'https://i.ytimg.com/vi/' + ytId + '/mqdefault.jpg';
      ytImg.alt = 'YouTube thumbnail';
      ytImg.loading = 'lazy';
      box.appendChild(ytImg);
      return box;
    }

    var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '22');
    svg.setAttribute('height', '22');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');

    var path = document.createElementNS('http://www.w3.org/2000/svg', item.type === 'reel' ? 'polygon' : 'rect');
    if (item.type === 'reel') {
      path.setAttribute('points', '6 4 20 12 6 20 6 4');
    } else {
      path.setAttribute('x', '3');
      path.setAttribute('y', '3');
      path.setAttribute('width', '18');
      path.setAttribute('height', '18');
      path.setAttribute('rx', '3');
    }
    svg.appendChild(path);
    box.appendChild(svg);
    return box;
  }

  function renderUpdatesList() {
    listEl.textContent = '';

    var visible = state.items.filter(function (item) {
      if (state.adminFilter === 'reel' && item.type !== 'reel') return false;
      if (state.adminFilter === 'post' && item.type !== 'post') return false;
      if (state.adminFilter === 'hidden' && item.published) return false;
      if (state.updatesSearch) {
        var haystack = ((item.title || '') + ' ' + (item.url || '') + ' ' + (item.type || '')).toLowerCase();
        if (!haystack.includes(state.updatesSearch)) return false;
      }
      return true;
    });

    if (visible.length === 0) {
      emptyEl.hidden = false;
      return;
    }
    emptyEl.hidden = true;

    visible.forEach(function (item) {
      var globalIndex = state.items.indexOf(item);
      var parsedMeta = item.image ? { platform: 'Poster Image' } : parseSocialUrl(item.url, item.type);
      var row = document.createElement('article');
      row.className = 'reel-admin-row';
      row.setAttribute('draggable', 'true');

      row.addEventListener('dragstart', function (e) {
        state.dragSource = { kind: 'reels', id: item.id };
        row.classList.add('is-dragging');
        if (e.dataTransfer) e.dataTransfer.setData('text/plain', item.id);
      });
      row.addEventListener('dragend', function () {
        state.dragSource = null;
        listEl.querySelectorAll('.reel-admin-row').forEach(function (el) { el.classList.remove('is-dragging', 'is-drag-over'); });
      });
      row.addEventListener('dragover', function (e) {
        e.preventDefault();
        if (state.dragSource && state.dragSource.kind === 'reels' && state.dragSource.id !== item.id) {
          row.classList.add('is-drag-over');
        }
      });
      row.addEventListener('dragleave', function () { row.classList.remove('is-drag-over'); });
      row.addEventListener('drop', function (e) {
        e.preventDefault();
        row.classList.remove('is-drag-over');
        if (!state.dragSource || state.dragSource.kind !== 'reels' || state.dragSource.id === item.id) return;
        var fromIdx = state.items.findIndex(function (x) { return x.id === state.dragSource.id; });
        var toIdx = state.items.findIndex(function (x) { return x.id === item.id; });
        if (fromIdx === -1 || toIdx === -1) return;
        var moved = state.items.splice(fromIdx, 1)[0];
        state.items.splice(toIdx, 0, moved);
        commitUpdatesMutation('Moved item to #' + (toIdx + 1) + '.');
      });

      var orderCol = document.createElement('div');
      orderCol.className = 'row-order-col';
      var grip = document.createElement('span');
      grip.className = 'drag-grip';
      grip.textContent = '::';
      var num = document.createElement('span');
      num.className = 'order-num';
      num.textContent = '#' + (globalIndex + 1);
      var movePair = document.createElement('div');
      movePair.className = 'move-pair';
      var up = document.createElement('button');
      up.type = 'button';
      up.className = 'mini-btn';
      up.textContent = '▲';
      up.disabled = globalIndex === 0;
      up.setAttribute('aria-label', 'Move up');
      up.addEventListener('click', function () { moveUpdatesItem(item.id, -1); });
      var down = document.createElement('button');
      down.type = 'button';
      down.className = 'mini-btn';
      down.textContent = '▼';
      down.disabled = globalIndex === state.items.length - 1;
      down.setAttribute('aria-label', 'Move down');
      down.addEventListener('click', function () { moveUpdatesItem(item.id, 1); });
      movePair.appendChild(up);
      movePair.appendChild(down);
      orderCol.appendChild(grip);
      orderCol.appendChild(num);
      orderCol.appendChild(movePair);

      var thumbCol = createRowThumbnail(item);

      var mainCol = document.createElement('div');
      mainCol.className = 'row-main-col';
      var badges = document.createElement('div');
      badges.className = 'row-badges';

      var typePill = document.createElement('span');
      typePill.className = 'badge-pill ' + (item.type === 'reel' ? 'badge-pill--reel' : 'badge-pill--post');
      typePill.textContent = item.type === 'reel' ? 'Reel' : 'Post';

      var platPill = document.createElement('span');
      platPill.className = 'badge-pill badge-pill--neutral';
      platPill.textContent = parsedMeta.platform || 'Link';

      var pubPill = document.createElement('span');
      pubPill.className = 'badge-pill ' + (item.published ? 'badge-pill--pub' : 'badge-pill--draft');
      pubPill.textContent = item.published ? 'Published' : 'Hidden';

      badges.appendChild(typePill);
      badges.appendChild(platPill);
      badges.appendChild(pubPill);
      mainCol.appendChild(badges);

      var t = document.createElement('h3');
      t.className = 'row-title';
      t.textContent = item.title || (item.type === 'reel' ? 'Untitled Reel' : 'Untitled Post');
      mainCol.appendChild(t);

      var link = document.createElement('a');
      link.className = 'row-url';
      link.href = item.url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = item.image && !item.image.startsWith('data:') ? item.image + ' -> ' + item.url : item.url;
      mainCol.appendChild(link);

      var controlsCol = document.createElement('div');
      controlsCol.className = 'row-controls-col';

      var pubBtn = document.createElement('button');
      pubBtn.type = 'button';
      pubBtn.className = 'btn-outline btn-xs';
      pubBtn.textContent = item.published ? 'Hide' : 'Publish';
      pubBtn.addEventListener('click', function () {
        item.published = !item.published;
        commitUpdatesMutation(item.published ? 'Published item.' : 'Hidden from public Updates page.');
      });

      var editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'btn-outline btn-xs';
      editBtn.textContent = 'Edit';
      editBtn.addEventListener('click', function () {
        editingIdInput.value = item.id;
        publishedInput.checked = Boolean(item.published);
        publishedLabelText.textContent = item.published
          ? 'Published (Visible on Updates page)'
          : 'Unpublished Draft (Hidden from Updates page)';

        if (item.image) {
          setSourceMode('poster');
          posterTitleInput.value = item.title || '';
          posterLinkInput.value = item.url || DEFAULT_IG_PROFILE;
          updatePosterPreviewImg.src = resolveAdminAssetPreview(item.image);
          updatePosterEmpty.hidden = true;
          updatePosterPreviewWrap.hidden = false;
        } else {
          setSourceMode('url');
          urlInput.value = item.url;
          titleInput.value = item.title || '';
          setTypeChoice(item.type === 'post' || item.type === 'reel' ? item.type : 'auto', false);
        }

        formModeEyebrow.textContent = 'EDITING #' + (globalIndex + 1);
        saveEntryBtn.textContent = 'Update & Save';
        resetFormBtn.hidden = false;
        editorForm.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });

      var delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn-danger btn-xs';
      delBtn.textContent = 'Delete';
      delBtn.addEventListener('click', function () {
        state.pendingDelete = { kind: 'reels', id: item.id };
        deleteCopy.textContent = 'Delete #' + (globalIndex + 1) + ' (' + (item.title || item.url) + ')?';
        deleteModal.hidden = false;
      });

      controlsCol.appendChild(pubBtn);
      controlsCol.appendChild(editBtn);
      controlsCol.appendChild(delBtn);

      row.appendChild(orderCol);
      row.appendChild(thumbCol);
      row.appendChild(mainCol);
      row.appendChild(controlsCol);
      listEl.appendChild(row);
    });
  }

  /* ==========================================================================
     GALLERY UPLOADER & CURATION
     ========================================================================== */
  function renderStagedGalleryQueue() {
    galleryStagedGrid.textContent = '';
    if (state.stagedGalleryFiles.length === 0) {
      galleryStagedWrap.hidden = true;
      return;
    }
    galleryStagedWrap.hidden = false;
    var totalCompressed = state.stagedGalleryFiles.reduce(function (acc, f) { return acc + f.compressedSize; }, 0);
    galleryStagedSummary.textContent = state.stagedGalleryFiles.length + ' photo(s) optimized (' + formatBytes(totalCompressed) + ') — ready to upload';

    state.stagedGalleryFiles.forEach(function (fileObj) {
      var card = document.createElement('div');
      card.className = 'staged-thumb-card';
      var img = document.createElement('img');
      img.src = fileObj.dataUrl;
      img.alt = fileObj.suggestedTitle;
      var info = document.createElement('div');
      info.className = 'staged-thumb-info';
      info.textContent = fileObj.suggestedTitle + ' (' + formatBytes(fileObj.compressedSize) + ')';
      card.appendChild(img);
      card.appendChild(info);
      galleryStagedGrid.appendChild(card);
    });
  }

  async function queueGalleryFiles(fileList) {
    galleryFormAlert.hidden = true;
    var files = Array.from(fileList || []).filter(function (f) { return f.type && f.type.startsWith('image/'); });
    if (files.length === 0) {
      galleryFormAlert.textContent = 'Please select valid JPG, PNG, or WebP image files.';
      galleryFormAlert.hidden = false;
      return;
    }

    galleryStagedSummary.textContent = 'Optimizing ' + files.length + ' photo(s)...';
    galleryStagedWrap.hidden = false;

    for (var i = 0; i < files.length; i++) {
      try {
        var opt = await optimizeImageFile(files[i]);
        state.stagedGalleryFiles.push(opt);
      } catch (err) {
        galleryFormAlert.textContent = err.message || 'Image optimization failed.';
        galleryFormAlert.hidden = false;
      }
    }
    renderStagedGalleryQueue();
  }

  galleryDropzone.addEventListener('click', function () { galleryFileInput.click(); });
  galleryDropzone.addEventListener('dragover', function (e) { e.preventDefault(); galleryDropzone.classList.add('is-dragover'); });
  galleryDropzone.addEventListener('dragleave', function () { galleryDropzone.classList.remove('is-dragover'); });
  galleryDropzone.addEventListener('drop', function (e) {
    e.preventDefault();
    galleryDropzone.classList.remove('is-dragover');
    queueGalleryFiles(e.dataTransfer.files);
  });
  galleryFileInput.addEventListener('change', async function () {
    var picked = Array.from(galleryFileInput.files || []);
    galleryFileInput.value = '';
    if (picked.length > 0) await queueGalleryFiles(picked);
  });
  clearGalleryStagedBtn.addEventListener('click', function () {
    state.stagedGalleryFiles = [];
    renderStagedGalleryQueue();
  });

  galleryPublishedInput.addEventListener('change', function () {
    galleryPubLabel.textContent = galleryPublishedInput.checked
      ? 'Published on Gallery Page'
      : 'Hidden Draft (Not visible publicly)';
  });

  galleryForm.addEventListener('submit', async function (e) {
    e.preventDefault();
    galleryFormAlert.hidden = true;

    var category = sanitizePlainText(galleryCategoryInput.value, 'Interior Showcase');
    var customTitle = sanitizePlainText(galleryTitleInput.value, '');
    var manualPath = isSafeImagePathOrData(galleryPathInput.value);
    var isPublished = galleryPublishedInput.checked;

    if (state.stagedGalleryFiles.length === 0 && !manualPath) {
      galleryFormAlert.textContent = 'Drop or browse one or more photos, or enter an image path/URL.';
      galleryFormAlert.hidden = false;
      return;
    }

    var addedCount = 0;
    for (var i = state.stagedGalleryFiles.length - 1; i >= 0; i--) {
      var f = state.stagedGalleryFiles[i];
      var fileTitle = customTitle
        ? (state.stagedGalleryFiles.length > 1 ? customTitle + ' #' + (i + 1) : customTitle)
        : (f.suggestedTitle || category + ' Design');

      var diskPath = await saveImageAssetToFolder(
        ['images', 'gallery'],
        slugFilename(f.originalName, f.ext),
        f.blob
      );

      state.galleryItems.unshift({
        id: nextPrefixedId(state.galleryItems, 'gal'),
        image: diskPath || f.dataUrl,
        title: fileTitle,
        category: category,
        date: todayIsoDate(),
        published: isPublished,
        sortOrder: 1,
        createdAt: new Date().toISOString()
      });
      addedCount += 1;
    }

    if (manualPath) {
      state.galleryItems.unshift({
        id: nextPrefixedId(state.galleryItems, 'gal'),
        image: manualPath,
        title: customTitle || category + ' Design',
        category: category,
        date: todayIsoDate(),
        published: isPublished,
        sortOrder: 1,
        createdAt: new Date().toISOString()
      });
      addedCount += 1;
    }

    normalizeSortOrder(state.galleryItems);
    state.stagedGalleryFiles = [];
    galleryForm.reset();
    galleryPublishedInput.checked = true;
    galleryPubLabel.textContent = 'Published on Gallery Page';
    renderStagedGalleryQueue();
    state.galleryDirty = true;
    syncGalleryAll();
    await writeGalleryToDiskIfConnected();
    showToast('Uploaded ' + addedCount + ' photo(s) to Design Gallery!');
  });

  async function commitGalleryMutation(toastText) {
    normalizeSortOrder(state.galleryItems);
    state.galleryDirty = true;
    syncGalleryAll();
    await writeGalleryToDiskIfConnected();
    if (toastText) showToast(toastText);
  }

  function moveGalleryItem(id, delta) {
    var idx = state.galleryItems.findIndex(function (i) { return i.id === id; });
    if (idx === -1) return;
    var nextIdx = idx + delta;
    if (nextIdx < 0 || nextIdx >= state.galleryItems.length) return;
    var moved = state.galleryItems.splice(idx, 1)[0];
    state.galleryItems.splice(nextIdx, 0, moved);
    commitGalleryMutation('Moved gallery photo to #' + (nextIdx + 1) + '.');
  }

  gallerySearchInput.addEventListener('input', function () {
    state.gallerySearch = gallerySearchInput.value.trim().toLowerCase();
    renderGalleryGrid();
  });
  galleryFilterCategory.addEventListener('change', function () {
    state.galleryCategoryFilter = galleryFilterCategory.value || 'all';
    renderGalleryGrid();
  });

  function renderGalleryGrid() {
    adminGalleryGrid.textContent = '';

    var visible = state.galleryItems.filter(function (item) {
      if (state.galleryCategoryFilter !== 'all' && item.category !== state.galleryCategoryFilter) return false;
      if (state.gallerySearch) {
        var hay = ((item.title || '') + ' ' + (item.category || '') + ' ' + (item.image || '')).toLowerCase();
        if (!hay.includes(state.gallerySearch)) return false;
      }
      return true;
    });

    if (visible.length === 0) {
      adminGalleryEmpty.hidden = false;
      return;
    }
    adminGalleryEmpty.hidden = true;

    visible.forEach(function (item) {
      var globalIndex = state.galleryItems.indexOf(item);
      var card = document.createElement('article');
      card.className = 'gal-admin-card';
      card.setAttribute('draggable', 'true');

      card.addEventListener('dragstart', function (e) {
        state.dragSource = { kind: 'gallery', id: item.id };
        card.classList.add('is-dragging');
        if (e.dataTransfer) e.dataTransfer.setData('text/plain', item.id);
      });
      card.addEventListener('dragend', function () {
        state.dragSource = null;
        adminGalleryGrid.querySelectorAll('.gal-admin-card').forEach(function (el) { el.classList.remove('is-dragging', 'is-drag-over'); });
      });
      card.addEventListener('dragover', function (e) {
        e.preventDefault();
        if (state.dragSource && state.dragSource.kind === 'gallery' && state.dragSource.id !== item.id) {
          card.classList.add('is-drag-over');
        }
      });
      card.addEventListener('dragleave', function () { card.classList.remove('is-drag-over'); });
      card.addEventListener('drop', function (e) {
        e.preventDefault();
        card.classList.remove('is-drag-over');
        if (!state.dragSource || state.dragSource.kind !== 'gallery' || state.dragSource.id === item.id) return;
        var fromIdx = state.galleryItems.findIndex(function (x) { return x.id === state.dragSource.id; });
        var toIdx = state.galleryItems.findIndex(function (x) { return x.id === item.id; });
        if (fromIdx === -1 || toIdx === -1) return;
        var moved = state.galleryItems.splice(fromIdx, 1)[0];
        state.galleryItems.splice(toIdx, 0, moved);
        commitGalleryMutation('Reordered photo to #' + (toIdx + 1) + '.');
      });

      var media = document.createElement('div');
      media.className = 'gal-card-media';
      var img = document.createElement('img');
      img.src = resolveAdminAssetPreview(item.image);
      img.alt = item.title || 'Gallery photo';
      img.loading = 'lazy';
      var orderBadge = document.createElement('span');
      orderBadge.className = 'gal-card-order';
      orderBadge.textContent = '#' + (globalIndex + 1);
      media.appendChild(img);
      media.appendChild(orderBadge);

      var body = document.createElement('div');
      body.className = 'gal-card-body';
      var badges = document.createElement('div');
      badges.className = 'gal-card-badges';
      var catBadge = document.createElement('span');
      catBadge.className = 'badge-pill badge-pill--reel';
      catBadge.textContent = item.category || 'Interior Showcase';
      var statusBadge = document.createElement('span');
      statusBadge.className = 'badge-pill ' + (item.published ? 'badge-pill--pub' : 'badge-pill--draft');
      statusBadge.textContent = item.published ? 'Published' : 'Hidden';
      badges.appendChild(catBadge);
      badges.appendChild(statusBadge);

      var title = document.createElement('h3');
      title.className = 'gal-card-title';
      title.textContent = item.title || 'GP Interior Work';
      body.appendChild(badges);
      body.appendChild(title);

      var actions = document.createElement('div');
      actions.className = 'gal-card-actions';

      var moveGroup = document.createElement('div');
      moveGroup.className = 'gal-move-group';
      var prevBtn = document.createElement('button');
      prevBtn.type = 'button';
      prevBtn.className = 'mini-btn';
      prevBtn.textContent = '◀';
      prevBtn.disabled = globalIndex === 0;
      prevBtn.setAttribute('aria-label', 'Move photo earlier');
      prevBtn.addEventListener('click', function () { moveGalleryItem(item.id, -1); });
      var nextBtn = document.createElement('button');
      nextBtn.type = 'button';
      nextBtn.className = 'mini-btn';
      nextBtn.textContent = '▶';
      nextBtn.disabled = globalIndex === state.galleryItems.length - 1;
      nextBtn.setAttribute('aria-label', 'Move photo later');
      nextBtn.addEventListener('click', function () { moveGalleryItem(item.id, 1); });
      moveGroup.appendChild(prevBtn);
      moveGroup.appendChild(nextBtn);

      var btnGroup = document.createElement('div');
      btnGroup.className = 'gal-btn-group';
      var visBtn = document.createElement('button');
      visBtn.type = 'button';
      visBtn.className = 'btn-outline btn-xs';
      visBtn.textContent = item.published ? 'Hide' : 'Publish';
      visBtn.addEventListener('click', function () {
        item.published = !item.published;
        commitGalleryMutation(item.published ? 'Photo published.' : 'Photo hidden.');
      });

      var editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'btn-outline btn-xs';
      editBtn.textContent = 'Edit';
      editBtn.addEventListener('click', function () {
        modalGalleryId.value = item.id;
        modalGalleryImg.src = resolveAdminAssetPreview(item.image);
        modalGalleryTitle.value = item.title || '';
        modalGalleryCategory.value = item.category || 'Interior Showcase';
        modalGalleryPublished.checked = Boolean(item.published);
        galleryEditModal.hidden = false;
      });

      var delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn-danger btn-xs';
      delBtn.textContent = 'Delete';
      delBtn.addEventListener('click', function () {
        state.pendingDelete = { kind: 'gallery', id: item.id };
        deleteCopy.textContent = 'Delete gallery photo #' + (globalIndex + 1) + ' (' + (item.title || 'Photo') + ')?';
        deleteModal.hidden = false;
      });

      btnGroup.appendChild(visBtn);
      btnGroup.appendChild(editBtn);
      btnGroup.appendChild(delBtn);

      actions.appendChild(moveGroup);
      actions.appendChild(btnGroup);

      card.appendChild(media);
      card.appendChild(body);
      card.appendChild(actions);
      adminGalleryGrid.appendChild(card);
    });
  }

  cancelGalleryEditBtn.addEventListener('click', function () {
    galleryEditModal.hidden = true;
  });

  galleryEditModalForm.addEventListener('submit', function (e) {
    e.preventDefault();
    var targetId = modalGalleryId.value;
    var item = state.galleryItems.find(function (x) { return x.id === targetId; });
    if (item) {
      item.title = sanitizePlainText(modalGalleryTitle.value, item.title);
      item.category = sanitizePlainText(modalGalleryCategory.value, 'Interior Showcase');
      item.published = Boolean(modalGalleryPublished.checked);
      galleryEditModal.hidden = true;
      commitGalleryMutation('Updated gallery photo details.');
    }
  });

  /* ==========================================================================
     MODALS, RAW INSPECTOR & SECURITY
     ========================================================================== */
  cancelDeleteBtn.addEventListener('click', function () {
    state.pendingDelete = null;
    deleteModal.hidden = true;
  });

  confirmDeleteBtn.addEventListener('click', function () {
    var pending = state.pendingDelete;
    state.pendingDelete = null;
    deleteModal.hidden = true;
    if (!pending) return;

    if (pending.kind === 'gallery') {
      state.galleryItems = state.galleryItems.filter(function (i) { return i.id !== pending.id; });
      commitGalleryMutation('Deleted gallery photo.');
    } else {
      state.items = state.items.filter(function (i) { return i.id !== pending.id; });
      if (editingIdInput.value === pending.id) resetUpdatesForm();
      commitUpdatesMutation('Deleted update item.');
    }
  });

  rawTargetSwitch.addEventListener('click', function (e) {
    var btn = e.target.closest('.seg-btn');
    if (!btn) return;
    state.rawTarget = btn.getAttribute('data-raw-target') === 'gallery' ? 'gallery' : 'reels';
    rawTargetSwitch.querySelectorAll('.seg-btn').forEach(function (el) {
      el.classList.toggle('is-active', el === btn);
    });
    rawAlert.hidden = true;
    rawTextarea.value = JSON.stringify(state.rawTarget === 'gallery' ? state.galleryItems : state.items, null, 2);
  });

  applyRawBtn.addEventListener('click', function () {
    rawAlert.hidden = true;
    try {
      var parsed = JSON.parse(rawTextarea.value);
      if (state.rawTarget === 'gallery') {
        state.galleryItems = validateAndNormalizeGalleryArray(parsed);
        commitGalleryMutation('Applied raw Gallery JSON edits.');
      } else {
        state.items = validateAndNormalizeReelsArray(parsed);
        commitUpdatesMutation('Applied raw Updates JSON edits.');
      }
    } catch (err) {
      rawAlert.textContent = err.message || 'Invalid JSON array.';
      rawAlert.hidden = false;
    }
  });

  genHashBtn.addEventListener('click', async function () {
    var credEmail = (adminCredEmailInput.value || 'gpinterior@admin.com').trim();
    var rawPass = newPasscodeInput.value;
    if (!credEmail || !credEmail.includes('@')) {
      showToast('Enter a valid administrator email.', true);
      return;
    }
    if (!rawPass || rawPass.length < 8) {
      showToast('Enter a password of at least 8 characters.', true);
      return;
    }
    var saltBytes = window.crypto.getRandomValues(new Uint8Array(16));
    var saltHex = bytesToHex(saltBytes.buffer);
    var hashHex = await derivePbkdf2Hex(rawPass, saltHex, 100000);
    var payload = {
      algorithm: 'PBKDF2-SHA256',
      email: credEmail,
      iterations: 100000,
      salt: saltHex,
      hash: hashHex
    };

    if (state.folderHandle) {
      try {
        var adminDir = await ensureSubDir(state.folderHandle, ['admin']);
        var fh = await adminDir.getFileHandle('admin-access.json', { create: true });
        await writeJsonToHandle(fh, payload);
        newPasscodeInput.value = '';
        showToast('Saved new credentials straight into admin/admin-access.json!');
        return;
      } catch (e) {}
    }

    downloadJsonFile('admin-access.json', payload);
    newPasscodeInput.value = '';
    showToast('Downloaded admin-access.json — place inside admin/ folder.');
  });

  /* ==========================================================================
     DATA INITIALIZATION
     ========================================================================== */
  async function initReelsData() {
    var repoJson = null;
    try {
      var r = await fetch(REELS_JSON_SRC + '?v=' + Date.now(), { cache: 'no-store' });
      if (r.ok) repoJson = await r.json();
    } catch (e) {}

    var repoHash = repoJson ? simpleStringHash(JSON.stringify(repoJson)) : null;
    state.reelsBaseHash = repoHash;

    try {
      var saved = localStorage.getItem(REELS_SYNC_KEY);
      if (saved) {
        var obj = JSON.parse(saved);
        if (obj && Array.isArray(obj.items) && (!repoHash || obj.baseHash === repoHash)) {
          state.items = validateAndNormalizeReelsArray(obj.items);
          state.reelsDirty = JSON.stringify(state.items) !== JSON.stringify(repoJson ? validateAndNormalizeReelsArray(repoJson) : []);
          syncUpdatesAll();
          return;
        }
      }
    } catch (e2) {}

    state.items = repoJson ? validateAndNormalizeReelsArray(repoJson) : [];
    state.reelsDirty = false;
    syncUpdatesAll();
  }

  async function initGalleryData() {
    var repoJson = null;
    try {
      var r = await fetch(GALLERY_JSON_SRC + '?v=' + Date.now(), { cache: 'no-store' });
      if (r.ok) repoJson = await r.json();
    } catch (e) {}

    var repoHash = repoJson ? simpleStringHash(JSON.stringify(repoJson)) : null;
    state.galleryBaseHash = repoHash;

    try {
      var saved = localStorage.getItem(GALLERY_SYNC_KEY);
      if (saved) {
        var obj = JSON.parse(saved);
        if (obj && Array.isArray(obj.items) && (!repoHash || obj.baseHash === repoHash)) {
          state.galleryItems = validateAndNormalizeGalleryArray(obj.items);
          state.galleryDirty = JSON.stringify(state.galleryItems) !== JSON.stringify(repoJson ? validateAndNormalizeGalleryArray(repoJson) : []);
          syncGalleryAll();
          return;
        }
      }
    } catch (e2) {}

    state.galleryItems = repoJson ? validateAndNormalizeGalleryArray(repoJson) : [];
    state.galleryDirty = false;
    syncGalleryAll();
  }

  function initAllDashboardData() {
    initReelsData();
    initGalleryData();
  }

  if (sessionStorage.getItem(SESSION_AUTH_KEY) === '1') {
    unlockDashboard();
  }
})();
