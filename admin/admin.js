(function () {
  'use strict';

  var ROOT_PREFIX = (document.body && document.body.getAttribute('data-admin-root')) || '';
  var SESSION_AUTH_KEY = 'gp_reels_admin_authenticated_v1';
  var REELS_SYNC_KEY = 'gp_ig_feed_sync_v2';
  var REELS_CACHE_KEY = 'gp_ig_json_cache_v2';
  var GALLERY_SYNC_KEY = 'gp_gallery_sync_v1';
  var GALLERY_CACHE_KEY = 'gp_gallery_cache_v1';
  var GITHUB_CFG_KEY = 'gp_github_sync_cfg_v1';

  var REELS_JSON_SRC = ROOT_PREFIX + 'data/reels.json';
  var GALLERY_JSON_SRC = ROOT_PREFIX + 'data/gallery.json';
  var ACCESS_JSON_SRC = ROOT_PREFIX + 'admin/admin-access.json';
  var DEFAULT_IG_PROFILE = 'https://www.instagram.com/gp_interiors_pondy/';

  var reelsChannel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('gp_ig_feed_channel') : null;
  var galleryChannel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('gp_gallery_channel') : null;

  var state = {
    currentView: 'updates',
    sourceMode: 'url',
    typeChoice: 'auto',
    items: [],
    galleryItems: [],
    reelsBaseHash: null,
    galleryBaseHash: null,
    reelsDirty: false,
    galleryDirty: false,
    githubConfig: null,
    githubSyncing: false,
    adminFilter: 'all',
    updatesSearch: '',
    galleryCategoryFilter: 'all',
    gallerySearch: '',
    stagedUpdatePoster: null,
    editingPosterSrc: '',
    stagedGalleryFiles: [],
    pendingDelete: null,
    dragSource: null,
    currentShareData: null,
    failedAttempts: 0,
    lockUntil: 0
  };

  /* ---------------- Utilities ---------------- */
  function bytesToHex(buf) {
    return Array.from(new Uint8Array(buf)).map(function (b) { return b.toString(16).padStart(2, '0'); }).join('');
  }

  function hexToBytes(hex) {
    var arr = new Uint8Array(hex.length / 2);
    for (var i = 0; i < arr.length; i++) arr[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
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
    var keyMaterial = await window.crypto.subtle.importKey('raw', enc.encode(passcode), { name: 'PBKDF2' }, false, ['deriveBits']);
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
    return ROOT_PREFIX + clean.replace(/^\/+/, '');
  }

  function todayIsoDate() {
    var d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  function cleanFilenameToTitle(name, fallbackCategory) {
    var base = String(name || '').replace(/\.[^.]+$/, '');
    if (/^(whatsapp[\s_-]*image|img[\s_-]*\d|dsc[\s_-]*\d|pxl[\s_-]*\d|screenshot|photo|image|\d+)/i.test(base.trim())) {
      return fallbackCategory || 'GP Interior Design';
    }
    var cleaned = base.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!cleaned) return fallbackCategory || 'GP Interior Design';
    return cleaned.replace(/\b\w/g, function (c) { return c.toUpperCase(); }).slice(0, 80);
  }

  function slugFilename(name, ext) {
    var base = String(name || 'photo').replace(/\.[^.]+$/, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 42) || 'gp-interior';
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
    if (typeof rawUrl !== 'string') return { ok: false, error: 'Enter a URL.' };
    var trimmed = rawUrl.trim();
    if (!trimmed) return { ok: false, error: 'Enter a URL.' };
    if (/^(javascript|data|vbscript):/i.test(trimmed)) return { ok: false, error: 'Unsafe URL scheme.' };

    var normalized = /^https?:\/\//i.test(trimmed) ? trimmed : 'https://' + trimmed;
    var parsed;
    try { parsed = new URL(normalized); } catch (e) { return { ok: false, error: 'Invalid URL format.' }; }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return { ok: false, error: 'Use http:// or https:// URL.' };

    var host = parsed.hostname.toLowerCase();
    var isInstagram = host === 'instagram.com' || host === 'www.instagram.com' || host === 'm.instagram.com';
    var detectedType = 'post';
    var platform = 'Link';
    var shortcode = '';
    var embedPrefix = '';

    if (isInstagram) {
      var segs = parsed.pathname.split('/').filter(Boolean);
      for (var i = 0; i < segs.length; i++) {
        var s = segs[i].toLowerCase();
        if ((s === 'reel' || s === 'reels' || s === 'p' || s === 'tv') && i + 1 < segs.length) {
          var code = segs[i + 1].trim();
          if (/^[A-Za-z0-9_-]{4,40}$/.test(code)) {
            shortcode = code;
            embedPrefix = s === 'p' ? 'p' : 'reel';
            detectedType = s === 'p' ? 'post' : 'reel';
            platform = 'Instagram';
            break;
          }
        }
      }
      if (!shortcode) { platform = 'Instagram'; detectedType = 'post'; }
    } else if (host.includes('youtube.com') || host === 'youtu.be') {
      platform = 'YouTube';
    } else if (host.includes('facebook.com') || host === 'fb.watch' || host.includes('fb.com')) {
      platform = 'Facebook';
    } else {
      platform = host.replace(/^www\./, '');
    }

    var finalType = (forcedType === 'post' || forcedType === 'reel') ? forcedType : detectedType;
    return { ok: true, type: finalType, platform: platform, shortcode: shortcode, embedPrefix: embedPrefix, canonicalUrl: parsed.href };
  }

  function optimizeImageFile(file) {
    return new Promise(function (resolve, reject) {
      if (!file || !file.type || !file.type.startsWith('image/')) {
        reject(new Error('Unsupported file type.'));
        return;
      }
      var reader = new FileReader();
      reader.onerror = function () { reject(new Error('Failed to read file.')); };
      reader.onload = function () {
        var img = new Image();
        img.onerror = function () { reject(new Error('Invalid image file.')); };
        img.onload = function () {
          var maxDim = 1280;
          var w = img.naturalWidth || img.width;
          var h = img.naturalHeight || img.height;
          if (!w || !h) { reject(new Error('Invalid image dimensions.')); return; }
          var scale = Math.min(1, maxDim / Math.max(w, h));
          var canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(w * scale));
          canvas.height = Math.max(1, Math.round(h * scale));
          canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);

          var useWebp = false;
          try { useWebp = canvas.toDataURL('image/webp', 0.84).startsWith('data:image/webp'); } catch (e) {}
          var mime = useWebp ? 'image/webp' : 'image/jpeg';
          var ext = useWebp ? 'webp' : 'jpg';
          var dataUrl = canvas.toDataURL(mime, 0.84);

          canvas.toBlob(function (blob) {
            resolve({ originalName: file.name, blob: blob, ext: ext, dataUrl: dataUrl });
          }, mime, 0.84);
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  function sortItemsCanonical(arr) {
    return arr.map(function (item, idx) { return { item: item, idx: idx }; }).sort(function (a, b) {
      var ao = Number.isFinite(Number(a.item && a.item.sortOrder));
      var bo = Number.isFinite(Number(b.item && b.item.sortOrder));
      if (ao && bo && Number(a.item.sortOrder) !== Number(b.item.sortOrder)) return Number(a.item.sortOrder) - Number(b.item.sortOrder);
      if (ao !== bo) return ao ? -1 : 1;
      var at = Date.parse((a.item && a.item.createdAt) || '');
      var bt = Date.parse((b.item && b.item.createdAt) || '');
      if (Number.isFinite(at) && Number.isFinite(bt) && bt !== at) return bt - at;
      return a.idx - b.idx;
    }).map(function (w) { return w.item; });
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
    if (!Array.isArray(arr)) return [];
    var normalized = [];
    var seen = new Set();

    arr.forEach(function (entry, idx) {
      if (!entry || typeof entry !== 'object') return;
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
      if (!parsedUrl.ok) return;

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
    if (!Array.isArray(arr)) return [];
    var normalized = [];
    var seen = new Set();

    arr.forEach(function (entry, idx) {
      if (!entry || typeof entry !== 'object') return;
      var imgPath = isSafeImagePathOrData(entry.image);
      if (!imgPath) return;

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

  /* ---------------- Elements ---------------- */
  var authScreen = document.getElementById('admin-auth-screen');
  var dashScreen = document.getElementById('admin-dashboard-screen');
  var loginForm = document.getElementById('admin-login-form');
  var emailInput = document.getElementById('admin-email-input');
  var passcodeInput = document.getElementById('admin-passcode-input');
  var togglePassBtn = document.getElementById('toggle-passcode-btn');
  var authAlert = document.getElementById('auth-alert');
  var authSubmitBtn = document.getElementById('auth-submit-btn');

  var sidebar = document.getElementById('admin-sidebar');
  var sidebarBackdrop = document.getElementById('sidebar-backdrop');
  var mobileMenuBtn = document.getElementById('mobile-menu-btn');
  var sidebarCloseBtn = document.getElementById('sidebar-close-btn');
  var navLinks = document.querySelectorAll('button.nav-link[data-view]');
  var navCountUpdates = document.getElementById('nav-count-updates');
  var navCountGallery = document.getElementById('nav-count-gallery');
  var topbarTitle = document.getElementById('topbar-title');
  var topbarSyncPill = document.getElementById('topbar-sync-pill');
  var githubConnectBtn = document.getElementById('github-connect-btn');
  var topbarViewPageLink = document.getElementById('topbar-view-page-link');
  var logoutBtn = document.getElementById('logout-btn');

  var addHeading = document.getElementById('add-heading');
  var detectedTypePill = document.getElementById('detected-type-pill');
  var formAlert = document.getElementById('reel-form-alert');
  var editorForm = document.getElementById('reel-editor-form');
  var editingIdInput = document.getElementById('editing-reel-id');
  var sourceSwitch = document.getElementById('update-source-switch');
  var typeSwitch = document.getElementById('update-type-switch');
  var composerUrlPane = document.getElementById('composer-url-pane');
  var composerPosterPane = document.getElementById('composer-poster-pane');
  var urlInput = document.getElementById('reel-url-input');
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
  var statAllTab = document.getElementById('stat-all-tab');
  var statReels = document.getElementById('stat-reels');
  var statPosts = document.getElementById('stat-posts');
  var statHidden = document.getElementById('stat-hidden');
  var listEl = document.getElementById('admin-reels-list');
  var emptyEl = document.getElementById('admin-reels-empty');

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
  var saveGalleryBtn = document.getElementById('save-gallery-btn');
  var galleryStorageBadge = document.getElementById('gallery-storage-badge');
  var galleryTotalCount = document.getElementById('gallery-total-count');
  var gallerySearchInput = document.getElementById('gallery-search-input');
  var galleryFilterCategory = document.getElementById('gallery-filter-category');
  var adminGalleryGrid = document.getElementById('admin-gallery-grid');
  var adminGalleryEmpty = document.getElementById('admin-gallery-empty');

  var shareModal = document.getElementById('share-social-modal');
  var shareModalCaption = document.getElementById('share-modal-caption');
  var shareModalUrlInput = document.getElementById('share-modal-url-input');
  var shareCopyBtn = document.getElementById('share-copy-btn');
  var shareWaLink = document.getElementById('share-wa-link');
  var shareFbLink = document.getElementById('share-fb-link');
  var shareXLink = document.getElementById('share-x-link');
  var shareLiLink = document.getElementById('share-li-link');
  var shareNativeBtn = document.getElementById('share-native-btn');
  var closeShareModalBtn = document.getElementById('close-share-modal-btn');
  var doneShareBtn = document.getElementById('done-share-btn');

  var logoutModal = document.getElementById('logout-confirm-modal');
  var logoutModalCopy = document.getElementById('logout-modal-copy');
  var cancelLogoutBtn = document.getElementById('cancel-logout-btn');
  var confirmLogoutBtn = document.getElementById('confirm-logout-btn');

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

  var githubSyncModal = document.getElementById('github-sync-modal');
  var closeGhModalBtn = document.getElementById('close-gh-modal-btn');
  var ghModalAlert = document.getElementById('gh-modal-alert');
  var githubSyncForm = document.getElementById('github-sync-form');
  var ghRepoInput = document.getElementById('gh-repo-input');
  var ghBranchInput = document.getElementById('gh-branch-input');
  var ghTokenInput = document.getElementById('gh-token-input');
  var ghDisconnectBtn = document.getElementById('gh-disconnect-btn');
  var cancelGhBtn = document.getElementById('cancel-gh-btn');
  var saveGhBtn = document.getElementById('save-gh-btn');

  var toastEl = document.getElementById('admin-toast');
  var toastTimer = null;

  function showToast(msg, isError) {
    clearTimeout(toastTimer);
    toastEl.textContent = msg;
    toastEl.className = 'admin-toast' + (isError ? ' admin-toast--error' : '');
    toastEl.hidden = false;
    toastTimer = setTimeout(function () { toastEl.hidden = true; }, 3000);
  }

  /* ---------------- Share Reel / Post Link Modal ---------------- */
  function openShareModal(title, socialUrl) {
    var cleanTitle = sanitizePlainText(title, 'GP Interior Pondicherry');
    var targetUrl = sanitizePlainText(socialUrl, DEFAULT_IG_PROFILE);
    state.currentShareData = { title: cleanTitle, url: targetUrl };

    shareModalCaption.textContent = cleanTitle;
    shareModalUrlInput.value = targetUrl;

    var encodedUrl = encodeURIComponent(targetUrl);
    var encodedText = encodeURIComponent(cleanTitle + ' - GP Interior Pondy');
    var encodedFull = encodeURIComponent(cleanTitle + ' - ' + targetUrl);

    shareWaLink.href = 'https://wa.me/?text=' + encodedFull;
    shareFbLink.href = 'https://www.facebook.com/sharer/sharer.php?u=' + encodedUrl;
    shareXLink.href = 'https://twitter.com/intent/tweet?text=' + encodedText + '&url=' + encodedUrl;
    shareLiLink.href = 'https://www.linkedin.com/sharing/share-offsite/?url=' + encodedUrl;

    shareNativeBtn.hidden = !(typeof navigator !== 'undefined' && typeof navigator.share === 'function');
    shareModal.hidden = false;
  }

  function closeShareModal() { shareModal.hidden = true; }
  closeShareModalBtn.addEventListener('click', closeShareModal);
  doneShareBtn.addEventListener('click', closeShareModal);

  shareCopyBtn.addEventListener('click', async function () {
    var val = shareModalUrlInput.value;
    try {
      await navigator.clipboard.writeText(val);
      showToast('Post/Reel link copied!');
    } catch (e) {
      shareModalUrlInput.select();
      showToast('Link selected — copy & paste to share.');
    }
  });

  shareNativeBtn.addEventListener('click', async function () {
    if (!state.currentShareData || !navigator.share) return;
    try {
      await navigator.share({ title: state.currentShareData.title, text: state.currentShareData.title + ' - GP Interior Pondy', url: state.currentShareData.url });
    } catch (e) {}
  });

  /* ---------------- Auth & Logout Popup ---------------- */
  togglePassBtn.addEventListener('click', function () {
    var show = passcodeInput.type === 'password';
    passcodeInput.type = show ? 'text' : 'password';
    togglePassBtn.textContent = show ? 'Hide' : 'Show';
  });

  async function verifyCredentials(email, passcode) {
    var resp = await fetch(ACCESS_JSON_SRC + '?v=' + Date.now(), { cache: 'no-store' });
    if (!resp.ok) throw new Error('Could not load access config.');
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
      authAlert.textContent = 'Too many attempts. Try again shortly.';
      authAlert.hidden = false;
      return;
    }

    var email = emailInput.value.trim();
    var pass = passcodeInput.value;
    if (!email || !pass) {
      authAlert.textContent = 'Enter email and password.';
      authAlert.hidden = false;
      return;
    }

    authSubmitBtn.disabled = true;
    authSubmitBtn.textContent = 'Signing in...';
    try {
      var ok = await verifyCredentials(email, pass);
      if (!ok) {
        state.failedAttempts += 1;
        if (state.failedAttempts >= 5) { state.lockUntil = Date.now() + 60000; state.failedAttempts = 0; }
        authAlert.textContent = 'Invalid email or password.';
        authAlert.hidden = false;
        authSubmitBtn.disabled = false;
        authSubmitBtn.textContent = 'Sign In';
        return;
      }
      sessionStorage.setItem(SESSION_AUTH_KEY, '1');
      passcodeInput.value = '';
      unlockDashboard();
    } catch (err) {
      authAlert.textContent = err.message || 'Sign in failed.';
      authAlert.hidden = false;
      authSubmitBtn.disabled = false;
      authSubmitBtn.textContent = 'Sign In';
    }
  });

  function performLogout() {
    logoutModal.hidden = true;
    closeMobileSidebar();
    sessionStorage.removeItem(SESSION_AUTH_KEY);
    dashScreen.hidden = true;
    authScreen.hidden = false;
    authSubmitBtn.disabled = false;
    authSubmitBtn.textContent = 'Sign In';
  }

  logoutBtn.addEventListener('click', function () {
    closeMobileSidebar();
    logoutModalCopy.textContent = 'Are you sure you want to log out?';
    logoutModal.hidden = false;
  });

  cancelLogoutBtn.addEventListener('click', function () { logoutModal.hidden = true; });
  confirmLogoutBtn.addEventListener('click', performLogout);

  [shareModal, logoutModal, deleteModal, galleryEditModal, githubSyncModal].forEach(function (modal) {
    if (!modal) return;
    modal.addEventListener('click', function (e) {
      if (e.target === modal) modal.hidden = true;
    });
  });

  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape') return;
    shareModal.hidden = true;
    logoutModal.hidden = true;
    deleteModal.hidden = true;
    galleryEditModal.hidden = true;
    if (githubSyncModal) githubSyncModal.hidden = true;
    closeMobileSidebar();
  });

  /* ---------------- Sidebar Navigation ---------------- */
  var VIEW_CONFIG = {
    updates: { title: 'Updates', pageText: 'Open Updates \u2197', pageHref: 'update.html' },
    gallery: { title: 'Gallery', pageText: 'Open Gallery \u2197', pageHref: 'gallery.html' }
  };

  function closeMobileSidebar() {
    sidebar.classList.remove('is-open');
    sidebarBackdrop.hidden = true;
  }

  function switchView(viewName) {
    if (!VIEW_CONFIG[viewName]) viewName = 'updates';
    state.currentView = viewName;
    document.querySelectorAll('.view-section').forEach(function (v) { v.hidden = true; });
    var target = document.getElementById('view-' + viewName);
    if (target) target.hidden = false;

    navLinks.forEach(function (btn) {
      var active = btn.getAttribute('data-view') === viewName;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });

    topbarTitle.textContent = VIEW_CONFIG[viewName].title;
    topbarViewPageLink.textContent = VIEW_CONFIG[viewName].pageText;
    topbarViewPageLink.setAttribute('href', VIEW_CONFIG[viewName].pageHref);
    closeMobileSidebar();
  }

  navLinks.forEach(function (btn) {
    btn.addEventListener('click', function () { switchView(btn.getAttribute('data-view')); });
  });

  mobileMenuBtn.addEventListener('click', function () {
    sidebar.classList.add('is-open');
    sidebarBackdrop.hidden = false;
  });
  sidebarCloseBtn.addEventListener('click', closeMobileSidebar);
  sidebarBackdrop.addEventListener('click', closeMobileSidebar);

  /* ---------------- Sync & GitHub Live Publishing ---------------- */
  var githubQueue = Promise.resolve();

  function detectDefaultGithubRepo() {
    var host = (window.location.hostname || '').toLowerCase();
    if (!host.endsWith('.github.io')) return '';
    var owner = host.split('.')[0];
    var segments = (window.location.pathname || '').split('/').filter(Boolean);
    var repo = segments.length > 0 && !segments[0].endsWith('.html') ? segments[0] : host;
    return owner ? (owner + '/' + repo) : '';
  }

  function normalizeGithubRepo(raw) {
    var s = String(raw || '').trim();
    s = s.replace(/^https?:\/\/(www\.)?github\.com\//i, '');
    s = s.replace(/\.git$/i, '').replace(/^\/+|\/+$/g, '');
    var parts = s.split('/').filter(Boolean);
    if (parts.length >= 2) return parts[0] + '/' + parts[1];
    return s;
  }

  function loadGithubConfig() {
    try {
      var raw = localStorage.getItem(GITHUB_CFG_KEY);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (parsed && parsed.repo && parsed.token) {
        return {
          repo: normalizeGithubRepo(parsed.repo),
          branch: String(parsed.branch || 'main').trim() || 'main',
          token: String(parsed.token).trim()
        };
      }
    } catch (e) {}
    return null;
  }

  state.githubConfig = loadGithubConfig();

  function isGithubConnected() {
    return Boolean(state.githubConfig && state.githubConfig.repo && state.githubConfig.token);
  }

  function utf8ToBase64(str) {
    return btoa(unescape(encodeURIComponent(str)));
  }

  function blobToBase64(blob) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () {
        var res = String(reader.result || '');
        var idx = res.indexOf(',');
        resolve(idx >= 0 ? res.slice(idx + 1) : res);
      };
      reader.onerror = function () { reject(new Error('Could not read image data.')); };
      reader.readAsDataURL(blob);
    });
  }

  function githubHeaders(token) {
    return {
      'Authorization': 'Bearer ' + token,
      'Accept': 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'Content-Type': 'application/json'
    };
  }

  async function githubApiGet(cfg, path) {
    var url = 'https://api.github.com/repos/' + cfg.repo + '/contents/' + path + '?ref=' + encodeURIComponent(cfg.branch) + '&t=' + Date.now();
    var res = await fetch(url, { headers: githubHeaders(cfg.token) });
    if (res.status === 404) return { exists: false, sha: null };
    if (!res.ok) {
      var errBody = await res.json().catch(function () { return {}; });
      throw new Error(errBody.message || ('GitHub GET failed (' + res.status + ')'));
    }
    var data = await res.json();
    return { exists: true, sha: data.sha || null };
  }

  async function githubApiPutBase64(cfg, path, base64Content, commitMsg) {
    var url = 'https://api.github.com/repos/' + cfg.repo + '/contents/' + path;
    for (var attempt = 0; attempt < 2; attempt++) {
      var info = await githubApiGet(cfg, path);
      var payload = {
        message: commitMsg,
        content: base64Content,
        branch: cfg.branch
      };
      if (info.exists && info.sha) payload.sha = info.sha;

      var res = await fetch(url, {
        method: 'PUT',
        headers: githubHeaders(cfg.token),
        body: JSON.stringify(payload)
      });
      if (res.ok) return await res.json();
      if ((res.status === 409 || res.status === 422) && attempt === 0) continue;
      var errBody = await res.json().catch(function () { return {}; });
      throw new Error(errBody.message || ('GitHub save failed (' + res.status + ')'));
    }
  }

  function enqueueGithubSync(taskFn) {
    var run = githubQueue.then(async function () {
      state.githubSyncing = true;
      updatePersistenceUi();
      try {
        return await taskFn();
      } finally {
        state.githubSyncing = false;
        updatePersistenceUi();
      }
    });
    githubQueue = run.catch(function () {});
    return run;
  }

  function syncUpdatesBrowser() {
    state.reelsDirty = true;
    try {
      sessionStorage.setItem(REELS_CACHE_KEY, JSON.stringify(state.items));
      localStorage.setItem(REELS_SYNC_KEY, JSON.stringify({ baseHash: state.reelsBaseHash, items: state.items, ts: Date.now() }));
      if (reelsChannel) reelsChannel.postMessage({ items: state.items, ts: Date.now() });
    } catch (e) {}
  }

  function syncGalleryBrowser() {
    state.galleryDirty = true;
    try {
      sessionStorage.setItem(GALLERY_CACHE_KEY, JSON.stringify(state.galleryItems));
      localStorage.setItem(GALLERY_SYNC_KEY, JSON.stringify({ baseHash: state.galleryBaseHash, items: state.galleryItems, ts: Date.now() }));
      if (galleryChannel) galleryChannel.postMessage({ items: state.galleryItems, ts: Date.now() });
    } catch (err) {
      if (err && err.name === 'QuotaExceededError') showToast('Storage limit reached.', true);
    }
  }

  function updatePersistenceUi() {
    if (state.githubSyncing) {
      galleryStorageBadge.textContent = 'Syncing...';
      galleryStorageBadge.className = 'mini-tag mini-tag--warn';
      topbarSyncPill.textContent = 'Syncing...';
      topbarSyncPill.className = 'sync-badge sync-badge--warn';
      return;
    }
    if (isGithubConnected()) {
      galleryStorageBadge.textContent = 'GitHub Synced';
      galleryStorageBadge.className = 'mini-tag mini-tag--ok';
      topbarSyncPill.textContent = 'GitHub Synced';
      topbarSyncPill.className = 'sync-badge';
      if (githubConnectBtn) {
        githubConnectBtn.textContent = 'GitHub Connected';
        githubConnectBtn.classList.add('is-connected');
      }
    } else {
      galleryStorageBadge.textContent = 'Browser Only';
      galleryStorageBadge.className = 'mini-tag mini-tag--warn';
      topbarSyncPill.textContent = 'Browser Only';
      topbarSyncPill.className = 'sync-badge sync-badge--warn';
      if (githubConnectBtn) {
        githubConnectBtn.textContent = 'Connect GitHub';
        githubConnectBtn.classList.remove('is-connected');
      }
    }
  }

  async function writeReelsToDisk() {
    if (!isGithubConnected()) return false;
    var cfg = state.githubConfig;
    var jsonStr = JSON.stringify(state.items, null, 2) + '\n';
    try {
      await enqueueGithubSync(function () {
        return githubApiPutBase64(cfg, 'data/reels.json', utf8ToBase64(jsonStr), 'Admin: update data/reels.json');
      });
      state.reelsDirty = false;
      return true;
    } catch (err) {
      showToast('GitHub sync failed: ' + (err.message || 'Check token'), true);
      return false;
    }
  }

  async function writeGalleryToDisk() {
    if (!isGithubConnected()) return false;
    var cfg = state.githubConfig;
    var jsonStr = JSON.stringify(state.galleryItems, null, 2) + '\n';
    try {
      await enqueueGithubSync(function () {
        return githubApiPutBase64(cfg, 'data/gallery.json', utf8ToBase64(jsonStr), 'Admin: update data/gallery.json');
      });
      state.galleryDirty = false;
      return true;
    } catch (err) {
      showToast('GitHub sync failed: ' + (err.message || 'Check token'), true);
      return false;
    }
  }

  async function saveImageAssetToFolder(pathParts, filename, blob) {
    if (!isGithubConnected() || !blob) return '';
    var cfg = state.githubConfig;
    var relPath = pathParts.concat([filename]).join('/');
    try {
      var b64 = await blobToBase64(blob);
      await enqueueGithubSync(function () {
        return githubApiPutBase64(cfg, relPath, b64, 'Admin: upload ' + relPath);
      });
      return relPath;
    } catch (err) {
      showToast('Image upload to GitHub failed: ' + (err.message || 'Check token'), true);
      return '';
    }
  }

  function openGithubModal() {
    if (!githubSyncModal) return;
    ghModalAlert.hidden = true;
    var cfg = state.githubConfig;
    ghRepoInput.value = (cfg && cfg.repo) || detectDefaultGithubRepo() || '';
    ghBranchInput.value = (cfg && cfg.branch) || 'main';
    ghTokenInput.value = (cfg && cfg.token) || '';
    ghDisconnectBtn.hidden = !isGithubConnected();
    githubSyncModal.hidden = false;
  }

  if (githubConnectBtn) githubConnectBtn.addEventListener('click', openGithubModal);
  if (closeGhModalBtn) closeGhModalBtn.addEventListener('click', function () { githubSyncModal.hidden = true; });
  if (cancelGhBtn) cancelGhBtn.addEventListener('click', function () { githubSyncModal.hidden = true; });

  if (ghDisconnectBtn) {
    ghDisconnectBtn.addEventListener('click', function () {
      try { localStorage.removeItem(GITHUB_CFG_KEY); } catch (e) {}
      state.githubConfig = null;
      updatePersistenceUi();
      githubSyncModal.hidden = true;
      showToast('GitHub disconnected. Saving to browser only.');
    });
  }

  if (githubSyncForm) {
    githubSyncForm.addEventListener('submit', async function (e) {
      e.preventDefault();
      ghModalAlert.hidden = true;
      var repo = normalizeGithubRepo(ghRepoInput.value);
      var branch = (ghBranchInput.value || '').trim() || 'main';
      var token = (ghTokenInput.value || '').trim();

      if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
        ghModalAlert.textContent = 'Enter repository in owner/repo format (e.g. username/gp_interior).';
        ghModalAlert.hidden = false;
        return;
      }
      if (!token) {
        ghModalAlert.textContent = 'Paste a GitHub Fine-grained Personal Access Token.';
        ghModalAlert.hidden = false;
        return;
      }

      saveGhBtn.disabled = true;
      saveGhBtn.textContent = 'Verifying...';
      try {
        var checkRes = await fetch('https://api.github.com/repos/' + repo, { headers: githubHeaders(token) });
        if (!checkRes.ok) {
          var errData = await checkRes.json().catch(function () { return {}; });
          throw new Error(checkRes.status === 401 ? 'Invalid or expired GitHub token.' : (errData.message || 'Repository not found or token lacks access.'));
        }
        var cfg = { repo: repo, branch: branch, token: token };
        state.githubConfig = cfg;
        try { localStorage.setItem(GITHUB_CFG_KEY, JSON.stringify(cfg)); } catch (err) {}
        updatePersistenceUi();
        githubSyncModal.hidden = true;
        showToast('GitHub connected! Live for all devices.');
        if (state.reelsDirty) await writeReelsToDisk();
        if (state.galleryDirty) await writeGalleryToDisk();
      } catch (err) {
        ghModalAlert.textContent = err.message || 'Could not verify GitHub repository.';
        ghModalAlert.hidden = false;
      } finally {
        saveGhBtn.disabled = false;
        saveGhBtn.textContent = 'Connect & Sync';
      }
    });
  }

  function syncCounts() {
    var reelsCount = state.items.filter(function (i) { return i.type === 'reel'; }).length;
    var postsCount = state.items.filter(function (i) { return i.type === 'post'; }).length;
    var hiddenCount = state.items.filter(function (i) { return !i.published; }).length;

    navCountUpdates.textContent = String(state.items.length);
    navCountGallery.textContent = String(state.galleryItems.length);
    statAllTab.textContent = String(state.items.length);
    statReels.textContent = String(reelsCount);
    statPosts.textContent = String(postsCount);
    statHidden.textContent = String(hiddenCount);
    galleryTotalCount.textContent = String(state.galleryItems.length);
    updatePersistenceUi();
  }

  function syncUpdatesAll() { renderUpdatesList(); syncCounts(); syncUpdatesBrowser(); }
  function syncGalleryAll() { renderGalleryGrid(); syncCounts(); syncGalleryBrowser(); }

  /* ---------------- Updates Composer & List ---------------- */
  function setSourceMode(mode) {
    state.sourceMode = mode === 'poster' ? 'poster' : 'url';
    formAlert.hidden = true;
    sourceSwitch.querySelectorAll('.seg-btn').forEach(function (b) {
      b.classList.toggle('is-active', b.getAttribute('data-source') === state.sourceMode);
    });
    composerUrlPane.hidden = state.sourceMode === 'poster';
    composerPosterPane.hidden = state.sourceMode !== 'poster';
    if (state.sourceMode === 'poster') {
      setTypeChoice('post', true);
      detectedTypePill.className = 'mini-tag mini-tag--post';
      detectedTypePill.textContent = 'Post (8x10)';
    } else {
      updateUrlPill();
    }
  }

  function setTypeChoice(choice, skipHint) {
    state.typeChoice = choice === 'post' || choice === 'reel' ? choice : 'auto';
    typeSwitch.querySelectorAll('.seg-btn').forEach(function (b) {
      b.classList.toggle('is-active', b.getAttribute('data-type-choice') === state.typeChoice);
    });
    if (!skipHint && state.sourceMode === 'url') updateUrlPill();
  }

  sourceSwitch.addEventListener('click', function (e) { var b = e.target.closest('.seg-btn'); if (b) setSourceMode(b.getAttribute('data-source')); });
  typeSwitch.addEventListener('click', function (e) { var b = e.target.closest('.seg-btn'); if (b) setTypeChoice(b.getAttribute('data-type-choice')); });

  function updateUrlPill() {
    var val = urlInput.value.trim();
    var forced = state.typeChoice === 'auto' ? null : state.typeChoice;
    if (!val) {
      detectedTypePill.className = 'mini-tag';
      detectedTypePill.textContent = forced ? (forced === 'reel' ? 'Reel' : 'Post') : 'Ready';
      return;
    }
    var parsed = parseSocialUrl(val, forced);
    if (parsed.ok) {
      detectedTypePill.className = 'mini-tag ' + (parsed.type === 'reel' ? 'mini-tag--reel' : 'mini-tag--post');
      detectedTypePill.textContent = parsed.platform + ' \u2022 ' + (parsed.type === 'reel' ? 'Reel' : 'Post');
    } else {
      detectedTypePill.className = 'mini-tag';
      detectedTypePill.textContent = 'Invalid URL';
    }
  }

  urlInput.addEventListener('input', updateUrlPill);
  publishedInput.addEventListener('change', function () { publishedLabelText.textContent = publishedInput.checked ? 'Published' : 'Hidden'; });

  function clearStagedPoster() {
    state.stagedUpdatePoster = null;
    state.editingPosterSrc = '';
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
      state.editingPosterSrc = '';
      updatePosterPreviewImg.src = opt.dataUrl;
      updatePosterEmpty.hidden = true;
      updatePosterPreviewWrap.hidden = false;
      if (!posterTitleInput.value.trim()) posterTitleInput.value = cleanFilenameToTitle(opt.originalName, 'GP Interior Design');
      setTypeChoice('post', true);
    } catch (err) {
      formAlert.textContent = err.message || 'Image error.';
      formAlert.hidden = false;
    }
  }

  updatePosterDropzone.addEventListener('click', function (e) { if (!e.target.closest('#clear-update-poster-btn')) updatePosterFileInput.click(); });
  updatePosterDropzone.addEventListener('dragover', function (e) { e.preventDefault(); updatePosterDropzone.classList.add('is-dragover'); });
  updatePosterDropzone.addEventListener('dragleave', function () { updatePosterDropzone.classList.remove('is-dragover'); });
  updatePosterDropzone.addEventListener('drop', function (e) { e.preventDefault(); updatePosterDropzone.classList.remove('is-dragover'); handleUpdatePosterFiles(e.dataTransfer.files); });
  updatePosterFileInput.addEventListener('change', function () {
    var picked = Array.from(updatePosterFileInput.files || []);
    updatePosterFileInput.value = '';
    if (picked.length) handleUpdatePosterFiles(picked);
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
      var previewSrc = state.stagedUpdatePoster ? state.stagedUpdatePoster.dataUrl : resolveAdminAssetPreview(state.editingPosterSrc);
      if (!previewSrc) { formAlert.textContent = 'Select a poster image first.'; formAlert.hidden = false; return; }
      previewStage.hidden = false;
      previewStage.textContent = '';
      var img = document.createElement('img');
      img.src = previewSrc;
      img.className = 'preview-poster-8x10';
      img.alt = '8x10 Poster Preview';
      previewStage.appendChild(img);
      return;
    }

    var forced = state.typeChoice === 'auto' ? null : state.typeChoice;
    var parsed = parseSocialUrl(urlInput.value, forced);
    if (!parsed.ok) { formAlert.textContent = parsed.error; formAlert.hidden = false; return; }

    previewStage.hidden = false;
    previewStage.textContent = '';

    var tag = document.createElement('span');
    tag.className = 'mini-tag ' + (parsed.type === 'reel' ? 'mini-tag--reel' : 'mini-tag--post');
    tag.textContent = parsed.platform + ' (' + parsed.type.toUpperCase() + ')';
    previewStage.appendChild(tag);

    if (parsed.shortcode && parsed.embedPrefix) {
      var bq = document.createElement('blockquote');
      bq.className = 'instagram-media';
      bq.setAttribute('data-instgrm-permalink', 'https://www.instagram.com/' + parsed.embedPrefix + '/' + parsed.shortcode + '/?utm_source=ig_embed');
      bq.setAttribute('data-instgrm-version', '14');
      var a = document.createElement('a');
      a.href = parsed.canonicalUrl; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.textContent = parsed.canonicalUrl;
      bq.appendChild(a);
      previewStage.appendChild(bq);
      loadInstagramEmbedScriptOnce(function (ok) { if (ok && window.instgrm && window.instgrm.Embeds) window.instgrm.Embeds.process(previewStage); });
    } else {
      var extLink = document.createElement('a');
      extLink.href = parsed.canonicalUrl; extLink.target = '_blank'; extLink.rel = 'noopener noreferrer';
      extLink.className = 'btn btn-outline btn-xs'; extLink.style.marginLeft = '10px'; extLink.textContent = 'Open Link \u2197';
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
    publishedLabelText.textContent = 'Published';
    addHeading.textContent = 'Add Update';
    saveEntryBtn.textContent = 'Save & Publish';
    resetFormBtn.hidden = true;
    previewStage.hidden = true;
    previewStage.textContent = '';
    formAlert.hidden = true;
    updateUrlPill();
  }

  resetFormBtn.addEventListener('click', resetUpdatesForm);

  editorForm.addEventListener('submit', async function (e) {
    e.preventDefault();
    formAlert.hidden = true;
    var editingId = editingIdInput.value;
    var isPublished = publishedInput.checked;

    saveEntryBtn.disabled = true;
    try {
      if (state.sourceMode === 'poster') {
        var pTitle = sanitizePlainText(posterTitleInput.value, 'GP Interiors Update');
        var linkTarget = DEFAULT_IG_PROFILE;
        var rawLink = posterLinkInput.value.trim();
        if (rawLink) {
          var check = parseSocialUrl(rawLink, 'post');
          if (!check.ok) { formAlert.textContent = check.error; formAlert.hidden = false; return; }
          linkTarget = check.canonicalUrl;
        }

        if (editingId) {
          var ep = state.items.find(function (i) { return i.id === editingId; });
          if (ep) {
            ep.title = pTitle;
            ep.url = linkTarget;
            ep.published = isPublished;
            ep.type = 'post';
            if (state.stagedUpdatePoster) {
              var np = await saveImageAssetToFolder(['images', 'update_post'], slugFilename(state.stagedUpdatePoster.originalName, state.stagedUpdatePoster.ext), state.stagedUpdatePoster.blob);
              ep.image = np || state.stagedUpdatePoster.dataUrl;
            }
            state.reelsDirty = true;
            resetUpdatesForm();
            syncUpdatesAll();
            await writeReelsToDisk();
            showToast('Updated.');
            return;
          }
        }

        if (!state.stagedUpdatePoster) { formAlert.textContent = 'Select a poster image.'; formAlert.hidden = false; return; }
        var sp = await saveImageAssetToFolder(['images', 'update_post'], slugFilename(state.stagedUpdatePoster.originalName, state.stagedUpdatePoster.ext), state.stagedUpdatePoster.blob);
        state.items.unshift({
          id: nextPrefixedId(state.items, 'ig'),
          url: linkTarget,
          image: sp || state.stagedUpdatePoster.dataUrl,
          type: 'post',
          title: pTitle,
          date: todayIsoDate(),
          published: isPublished,
          sortOrder: 1,
          createdAt: new Date().toISOString()
        });
        normalizeSortOrder(state.items);
        state.reelsDirty = true;
        resetUpdatesForm();
        syncUpdatesAll();
        await writeReelsToDisk();
        showToast('Added Post.');
        return;
      }

      var title = sanitizePlainText(titleInput.value, '');
      var forcedType = state.typeChoice === 'auto' ? null : state.typeChoice;
      var parsed = parseSocialUrl(urlInput.value, forcedType);
      if (!parsed.ok) { formAlert.textContent = parsed.error; formAlert.hidden = false; return; }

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
        await writeReelsToDisk();
        showToast('Updated.');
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
      await writeReelsToDisk();
      showToast('Added ' + (parsed.type === 'reel' ? 'Reel' : 'Post') + '.');
    } finally {
      saveEntryBtn.disabled = false;
    }
  });

  async function commitUpdatesMutation(msg) {
    normalizeSortOrder(state.items);
    state.reelsDirty = true;
    syncUpdatesAll();
    await writeReelsToDisk();
    if (msg) showToast(msg);
  }

  function moveUpdatesItem(id, delta) {
    var idx = state.items.findIndex(function (i) { return i.id === id; });
    if (idx === -1) return;
    var nextIdx = idx + delta;
    if (nextIdx < 0 || nextIdx >= state.items.length) return;
    var moved = state.items.splice(idx, 1)[0];
    state.items.splice(nextIdx, 0, moved);
    commitUpdatesMutation('Moved #' + (nextIdx + 1));
  }

  adminFilterTabs.addEventListener('click', function (e) {
    var btn = e.target.closest('.pill');
    if (!btn) return;
    state.adminFilter = btn.getAttribute('data-filter') || 'all';
    adminFilterTabs.querySelectorAll('.pill').forEach(function (el) { el.classList.toggle('is-active', el === btn); });
    renderUpdatesList();
  });

  updatesSearchInput.addEventListener('input', function () {
    state.updatesSearch = updatesSearchInput.value.trim().toLowerCase();
    renderUpdatesList();
  });

  function createRowThumb(item) {
    var box = document.createElement('div');
    box.className = 'row-thumb' + (item.image ? ' row-thumb--poster' : '');
    if (item.image) {
      var img = document.createElement('img');
      img.src = resolveAdminAssetPreview(item.image);
      img.alt = '';
      img.loading = 'lazy';
      box.appendChild(img);
      return box;
    }
    var ytId = extractYouTubeId(item.url);
    if (ytId) {
      var yt = document.createElement('img');
      yt.src = 'https://i.ytimg.com/vi/' + ytId + '/mqdefault.jpg';
      yt.alt = '';
      yt.loading = 'lazy';
      box.appendChild(yt);
      return box;
    }
    box.textContent = item.type === 'reel' ? '▶' : '❐';
    return box;
  }

  function renderUpdatesList() {
    listEl.textContent = '';
    var visible = state.items.filter(function (item) {
      if (state.adminFilter === 'reel' && item.type !== 'reel') return false;
      if (state.adminFilter === 'post' && item.type !== 'post') return false;
      if (state.adminFilter === 'hidden' && item.published) return false;
      if (state.updatesSearch) {
        var hay = ((item.title || '') + ' ' + (item.url || '')).toLowerCase();
        if (!hay.includes(state.updatesSearch)) return false;
      }
      return true;
    });

    if (visible.length === 0) { emptyEl.hidden = false; return; }
    emptyEl.hidden = true;

    visible.forEach(function (item) {
      var globalIndex = state.items.indexOf(item);
      var row = document.createElement('article');
      row.className = 'item-row';
      row.setAttribute('draggable', 'true');

      row.addEventListener('dragstart', function (e) {
        state.dragSource = { kind: 'reels', id: item.id };
        row.classList.add('is-dragging');
        if (e.dataTransfer) e.dataTransfer.setData('text/plain', item.id);
      });
      row.addEventListener('dragend', function () {
        state.dragSource = null;
        listEl.querySelectorAll('.item-row').forEach(function (el) { el.classList.remove('is-dragging', 'is-drag-over'); });
      });
      row.addEventListener('dragover', function (e) {
        e.preventDefault();
        if (state.dragSource && state.dragSource.kind === 'reels' && state.dragSource.id !== item.id) row.classList.add('is-drag-over');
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
        commitUpdatesMutation('Moved #' + (toIdx + 1));
      });

      var orderCol = document.createElement('div');
      orderCol.className = 'row-order';
      var grip = document.createElement('span'); grip.className = 'drag-grip'; grip.textContent = '::';
      var num = document.createElement('span'); num.className = 'order-num'; num.textContent = '#' + (globalIndex + 1);
      var movePair = document.createElement('div'); movePair.className = 'move-pair';
      var up = document.createElement('button'); up.type = 'button'; up.className = 'mini-btn'; up.textContent = '▲'; up.disabled = globalIndex === 0;
      up.addEventListener('click', function () { moveUpdatesItem(item.id, -1); });
      var down = document.createElement('button'); down.type = 'button'; down.className = 'mini-btn'; down.textContent = '▼'; down.disabled = globalIndex === state.items.length - 1;
      down.addEventListener('click', function () { moveUpdatesItem(item.id, 1); });
      movePair.appendChild(up); movePair.appendChild(down);
      orderCol.appendChild(grip); orderCol.appendChild(num); orderCol.appendChild(movePair);

      var thumbCol = createRowThumb(item);

      var bodyCol = document.createElement('div');
      bodyCol.className = 'row-body';
      var topRow = document.createElement('div'); topRow.className = 'row-top';
      var typePill = document.createElement('span');
      typePill.className = 'mini-tag ' + (item.type === 'reel' ? 'mini-tag--reel' : 'mini-tag--post');
      typePill.textContent = item.type === 'reel' ? 'Reel' : 'Post';
      var titleEl = document.createElement('span'); titleEl.className = 'row-title';
      titleEl.textContent = item.title || (item.type === 'reel' ? 'Untitled Reel' : 'Untitled Post');
      topRow.appendChild(typePill);
      if (!item.published) {
        var hiddenPill = document.createElement('span'); hiddenPill.className = 'mini-tag'; hiddenPill.textContent = 'Hidden';
        topRow.appendChild(hiddenPill);
      }
      topRow.appendChild(titleEl);
      bodyCol.appendChild(topRow);

      var link = document.createElement('a');
      link.className = 'row-url'; link.href = item.url; link.target = '_blank'; link.rel = 'noopener noreferrer';
      link.textContent = item.url;
      bodyCol.appendChild(link);

      var btns = document.createElement('div'); btns.className = 'btn-row';
      var shareBtn = document.createElement('button'); shareBtn.type = 'button'; shareBtn.className = 'btn btn-outline btn-xs';
      shareBtn.textContent = 'Share';
      shareBtn.addEventListener('click', function () {
        // Share this Reel / Post / Social link directly (never the live website page)
        openShareModal(item.title || 'GP Interior ' + (item.type === 'reel' ? 'Reel' : 'Post'), item.url || DEFAULT_IG_PROFILE);
      });

      var pubBtn = document.createElement('button'); pubBtn.type = 'button'; pubBtn.className = 'btn btn-outline btn-xs';
      pubBtn.textContent = item.published ? 'Hide' : 'Publish';
      pubBtn.addEventListener('click', function () {
        item.published = !item.published;
        commitUpdatesMutation(item.published ? 'Published' : 'Hidden');
      });

      var editBtn = document.createElement('button'); editBtn.type = 'button'; editBtn.className = 'btn btn-outline btn-xs'; editBtn.textContent = 'Edit';
      editBtn.addEventListener('click', function () {
        editingIdInput.value = item.id;
        publishedInput.checked = Boolean(item.published);
        publishedLabelText.textContent = item.published ? 'Published' : 'Hidden';
        if (item.image) {
          setSourceMode('poster');
          state.stagedUpdatePoster = null;
          state.editingPosterSrc = item.image;
          posterTitleInput.value = item.title || '';
          posterLinkInput.value = item.url || DEFAULT_IG_PROFILE;
          updatePosterPreviewImg.src = resolveAdminAssetPreview(item.image);
          updatePosterEmpty.hidden = true;
          updatePosterPreviewWrap.hidden = false;
        } else {
          setSourceMode('url');
          state.editingPosterSrc = '';
          urlInput.value = item.url;
          titleInput.value = item.title || '';
          setTypeChoice(item.type === 'post' || item.type === 'reel' ? item.type : 'auto', false);
        }
        addHeading.textContent = 'Edit #' + (globalIndex + 1);
        saveEntryBtn.textContent = 'Update';
        resetFormBtn.hidden = false;
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });

      var delBtn = document.createElement('button'); delBtn.type = 'button'; delBtn.className = 'btn btn-danger-ghost btn-xs'; delBtn.textContent = 'Delete';
      delBtn.addEventListener('click', function () {
        state.pendingDelete = { kind: 'reels', id: item.id };
        deleteCopy.textContent = 'Remove #' + (globalIndex + 1) + ' (' + (item.title || item.url) + ')?';
        deleteModal.hidden = false;
      });

      btns.appendChild(shareBtn); btns.appendChild(pubBtn); btns.appendChild(editBtn); btns.appendChild(delBtn);
      row.appendChild(orderCol); row.appendChild(thumbCol); row.appendChild(bodyCol); row.appendChild(btns);
      listEl.appendChild(row);
    });
  }

  /* ---------------- Gallery Uploader & Grid ---------------- */
  function renderStagedGalleryQueue() {
    galleryStagedGrid.textContent = '';
    if (state.stagedGalleryFiles.length === 0) { galleryStagedWrap.hidden = true; return; }
    galleryStagedWrap.hidden = false;
    galleryStagedSummary.textContent = state.stagedGalleryFiles.length + ' photo(s) ready';
    var cat = galleryCategoryInput.value || 'GP Interior';
    state.stagedGalleryFiles.forEach(function (f) {
      var card = document.createElement('div'); card.className = 'staged-thumb-card';
      var img = document.createElement('img'); img.src = f.dataUrl; img.alt = '';
      var info = document.createElement('div'); info.className = 'staged-thumb-info';
      info.textContent = cleanFilenameToTitle(f.originalName, cat);
      card.appendChild(img); card.appendChild(info);
      galleryStagedGrid.appendChild(card);
    });
  }

  async function queueGalleryFiles(fileList) {
    galleryFormAlert.hidden = true;
    var files = Array.from(fileList || []).filter(function (f) { return f.type && f.type.startsWith('image/'); });
    if (files.length === 0) { galleryFormAlert.textContent = 'Select image files.'; galleryFormAlert.hidden = false; return; }
    for (var i = 0; i < files.length; i++) {
      try { state.stagedGalleryFiles.push(await optimizeImageFile(files[i])); } catch (err) {
        galleryFormAlert.textContent = err.message || 'Image error.'; galleryFormAlert.hidden = false;
      }
    }
    renderStagedGalleryQueue();
  }

  galleryDropzone.addEventListener('click', function () { galleryFileInput.click(); });
  galleryDropzone.addEventListener('dragover', function (e) { e.preventDefault(); galleryDropzone.classList.add('is-dragover'); });
  galleryDropzone.addEventListener('dragleave', function () { galleryDropzone.classList.remove('is-dragover'); });
  galleryDropzone.addEventListener('drop', function (e) { e.preventDefault(); galleryDropzone.classList.remove('is-dragover'); queueGalleryFiles(e.dataTransfer.files); });
  galleryFileInput.addEventListener('change', async function () {
    var picked = Array.from(galleryFileInput.files || []);
    galleryFileInput.value = '';
    if (picked.length > 0) await queueGalleryFiles(picked);
  });
  clearGalleryStagedBtn.addEventListener('click', function () { state.stagedGalleryFiles = []; renderStagedGalleryQueue(); });
  galleryPublishedInput.addEventListener('change', function () { galleryPubLabel.textContent = galleryPublishedInput.checked ? 'Published' : 'Hidden'; });

  galleryForm.addEventListener('submit', async function (e) {
    e.preventDefault();
    galleryFormAlert.hidden = true;
    var category = sanitizePlainText(galleryCategoryInput.value, 'Interior Showcase');
    var customTitle = sanitizePlainText(galleryTitleInput.value, '');
    var manualPath = isSafeImagePathOrData(galleryPathInput.value);
    var isPublished = galleryPublishedInput.checked;

    if (state.stagedGalleryFiles.length === 0 && !manualPath) {
      galleryFormAlert.textContent = 'Select photo(s) or enter an image path.';
      galleryFormAlert.hidden = false;
      return;
    }

    saveGalleryBtn.disabled = true;
    try {
      var count = 0;
      for (var i = state.stagedGalleryFiles.length - 1; i >= 0; i--) {
        var f = state.stagedGalleryFiles[i];
        var fTitle = customTitle
          ? (state.stagedGalleryFiles.length > 1 ? customTitle + ' #' + (i + 1) : customTitle)
          : cleanFilenameToTitle(f.originalName, category);
        var diskPath = await saveImageAssetToFolder(['images', 'gallery'], slugFilename(f.originalName, f.ext), f.blob);
        state.galleryItems.unshift({
          id: nextPrefixedId(state.galleryItems, 'gal'),
          image: diskPath || f.dataUrl,
          title: fTitle,
          category: category,
          date: todayIsoDate(),
          published: isPublished,
          sortOrder: 1,
          createdAt: new Date().toISOString()
        });
        count += 1;
      }

      if (manualPath) {
        state.galleryItems.unshift({
          id: nextPrefixedId(state.galleryItems, 'gal'),
          image: manualPath,
          title: customTitle || category,
          category: category,
          date: todayIsoDate(),
          published: isPublished,
          sortOrder: 1,
          createdAt: new Date().toISOString()
        });
        count += 1;
      }

      normalizeSortOrder(state.galleryItems);
      state.stagedGalleryFiles = [];
      galleryForm.reset();
      galleryPublishedInput.checked = true;
      galleryPubLabel.textContent = 'Published';
      renderStagedGalleryQueue();
      state.galleryDirty = true;
      syncGalleryAll();
      await writeGalleryToDisk();
      showToast('Uploaded ' + count + ' photo(s).');
    } finally {
      saveGalleryBtn.disabled = false;
    }
  });

  async function commitGalleryMutation(msg) {
    normalizeSortOrder(state.galleryItems);
    state.galleryDirty = true;
    syncGalleryAll();
    await writeGalleryToDisk();
    if (msg) showToast(msg);
  }

  function moveGalleryItem(id, delta) {
    var idx = state.galleryItems.findIndex(function (i) { return i.id === id; });
    if (idx === -1) return;
    var nextIdx = idx + delta;
    if (nextIdx < 0 || nextIdx >= state.galleryItems.length) return;
    var moved = state.galleryItems.splice(idx, 1)[0];
    state.galleryItems.splice(nextIdx, 0, moved);
    commitGalleryMutation('Moved #' + (nextIdx + 1));
  }

  gallerySearchInput.addEventListener('input', function () { state.gallerySearch = gallerySearchInput.value.trim().toLowerCase(); renderGalleryGrid(); });
  galleryFilterCategory.addEventListener('change', function () { state.galleryCategoryFilter = galleryFilterCategory.value || 'all'; renderGalleryGrid(); });

  function openGalleryEditModal(item) {
    modalGalleryId.value = item.id;
    modalGalleryImg.src = resolveAdminAssetPreview(item.image);
    modalGalleryTitle.value = item.title || '';
    modalGalleryCategory.value = item.category || 'Interior Showcase';
    modalGalleryPublished.checked = Boolean(item.published);
    galleryEditModal.hidden = false;
  }

  function renderGalleryGrid() {
    adminGalleryGrid.textContent = '';
    var visible = state.galleryItems.filter(function (item) {
      if (state.galleryCategoryFilter !== 'all' && item.category !== state.galleryCategoryFilter) return false;
      if (state.gallerySearch) {
        var hay = ((item.title || '') + ' ' + (item.category || '')).toLowerCase();
        if (!hay.includes(state.gallerySearch)) return false;
      }
      return true;
    });

    if (visible.length === 0) { adminGalleryEmpty.hidden = false; return; }
    adminGalleryEmpty.hidden = true;

    visible.forEach(function (item) {
      var globalIndex = state.galleryItems.indexOf(item);
      var card = document.createElement('article');
      card.className = 'gal-card';
      card.setAttribute('draggable', 'true');

      card.addEventListener('dragstart', function (e) {
        state.dragSource = { kind: 'gallery', id: item.id };
        card.classList.add('is-dragging');
        if (e.dataTransfer) e.dataTransfer.setData('text/plain', item.id);
      });
      card.addEventListener('dragend', function () {
        state.dragSource = null;
        adminGalleryGrid.querySelectorAll('.gal-card').forEach(function (el) { el.classList.remove('is-dragging', 'is-drag-over'); });
      });
      card.addEventListener('dragover', function (e) {
        e.preventDefault();
        if (state.dragSource && state.dragSource.kind === 'gallery' && state.dragSource.id !== item.id) card.classList.add('is-drag-over');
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
        commitGalleryMutation('Moved #' + (toIdx + 1));
      });

      var media = document.createElement('div'); media.className = 'gal-media';
      media.addEventListener('click', function () { openGalleryEditModal(item); });
      var img = document.createElement('img'); img.src = resolveAdminAssetPreview(item.image); img.alt = item.title || ''; img.loading = 'lazy';
      var num = document.createElement('span'); num.className = 'gal-num'; num.textContent = '#' + (globalIndex + 1);
      media.appendChild(img); media.appendChild(num);

      var info = document.createElement('div'); info.className = 'gal-info';
      var title = document.createElement('div'); title.className = 'gal-title'; title.textContent = item.title || 'Photo';
      var meta = document.createElement('div'); meta.className = 'gal-meta';
      var cat = document.createElement('span'); cat.className = 'mini-tag'; cat.textContent = item.category || 'Showcase';
      meta.appendChild(cat);
      if (!item.published) {
        var hid = document.createElement('span'); hid.className = 'mini-tag mini-tag--reel'; hid.textContent = 'Hidden';
        meta.appendChild(hid);
      }
      info.appendChild(title); info.appendChild(meta);

      var foot = document.createElement('div'); foot.className = 'gal-foot';
      var moveGrp = document.createElement('div'); moveGrp.className = 'btn-row';
      var pBtn = document.createElement('button'); pBtn.type = 'button'; pBtn.className = 'mini-btn'; pBtn.textContent = '◀'; pBtn.disabled = globalIndex === 0;
      pBtn.addEventListener('click', function () { moveGalleryItem(item.id, -1); });
      var nBtn = document.createElement('button'); nBtn.type = 'button'; nBtn.className = 'mini-btn'; nBtn.textContent = '▶'; nBtn.disabled = globalIndex === state.galleryItems.length - 1;
      nBtn.addEventListener('click', function () { moveGalleryItem(item.id, 1); });
      moveGrp.appendChild(pBtn); moveGrp.appendChild(nBtn);

      var actGrp = document.createElement('div'); actGrp.className = 'btn-row';
      var vis = document.createElement('button'); vis.type = 'button'; vis.className = 'btn btn-outline btn-xs';
      vis.textContent = item.published ? 'Hide' : 'Show';
      vis.addEventListener('click', function () { item.published = !item.published; commitGalleryMutation(item.published ? 'Published' : 'Hidden'); });
      var edt = document.createElement('button'); edt.type = 'button'; edt.className = 'btn btn-outline btn-xs'; edt.textContent = 'Edit';
      edt.addEventListener('click', function () { openGalleryEditModal(item); });
      var del = document.createElement('button'); del.type = 'button'; del.className = 'btn btn-danger-ghost btn-xs'; del.textContent = 'Delete';
      del.addEventListener('click', function () {
        state.pendingDelete = { kind: 'gallery', id: item.id };
        deleteCopy.textContent = 'Delete gallery photo #' + (globalIndex + 1) + '?';
        deleteModal.hidden = false;
      });
      actGrp.appendChild(vis); actGrp.appendChild(edt); actGrp.appendChild(del);

      foot.appendChild(moveGrp); foot.appendChild(actGrp);
      card.appendChild(media); card.appendChild(info); card.appendChild(foot);
      adminGalleryGrid.appendChild(card);
    });
  }

  cancelGalleryEditBtn.addEventListener('click', function () { galleryEditModal.hidden = true; });
  galleryEditModalForm.addEventListener('submit', function (e) {
    e.preventDefault();
    var item = state.galleryItems.find(function (x) { return x.id === modalGalleryId.value; });
    if (item) {
      item.title = sanitizePlainText(modalGalleryTitle.value, item.title);
      item.category = sanitizePlainText(modalGalleryCategory.value, 'Interior Showcase');
      item.published = Boolean(modalGalleryPublished.checked);
      galleryEditModal.hidden = true;
      commitGalleryMutation('Saved');
    }
  });

  cancelDeleteBtn.addEventListener('click', function () { state.pendingDelete = null; deleteModal.hidden = true; });
  confirmDeleteBtn.addEventListener('click', function () {
    var pending = state.pendingDelete;
    state.pendingDelete = null;
    deleteModal.hidden = true;
    if (!pending) return;
    if (pending.kind === 'gallery') {
      state.galleryItems = state.galleryItems.filter(function (i) { return i.id !== pending.id; });
      commitGalleryMutation('Deleted');
    } else {
      state.items = state.items.filter(function (i) { return i.id !== pending.id; });
      if (editingIdInput.value === pending.id) resetUpdatesForm();
      commitUpdatesMutation('Deleted');
    }
  });

  /* ---------------- Init ---------------- */
  async function initReelsData() {
    var repoJson = null;
    try { var r = await fetch(REELS_JSON_SRC + '?v=' + Date.now(), { cache: 'no-store' }); if (r.ok) repoJson = await r.json(); } catch (e) {}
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
    try { var r = await fetch(GALLERY_JSON_SRC + '?v=' + Date.now(), { cache: 'no-store' }); if (r.ok) repoJson = await r.json(); } catch (e) {}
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
