(function () {
  'use strict';

  var SESSION_AUTH_KEY = 'gp_reels_admin_authenticated_v1';
  var ADMIN_SYNC_KEY = 'gp_ig_feed_sync_v2';
  var REELS_JSON_SRC = '../data/reels.json';
  var ACCESS_JSON_SRC = 'admin-access.json';
  var syncChannel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('gp_ig_feed_channel') : null;

  var state = {
    items: [],
    baseHash: null,
    dirty: false,
    fileHandle: null,
    pendingDeleteId: null,
    dragSourceId: null,
    adminFilter: 'all',
    failedAttempts: 0,
    lockUntil: 0
  };

  /* ---------------- Utilities ---------------- */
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

  function parseInstagramUrl(rawUrl) {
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

    if (isInstagram) {
      var segs = parsed.pathname.split('/').filter(Boolean);
      for (var i = 0; i < segs.length; i++) {
        var s = segs[i].toLowerCase();
        if ((s === 'reel' || s === 'reels' || s === 'p') && i + 1 < segs.length) {
          var shortcode = segs[i + 1].trim();
          if (/^[A-Za-z0-9_-]{4,40}$/.test(shortcode)) {
            var type = s === 'p' ? 'post' : 'reel';
            return {
              ok: true,
              type: type,
              platform: type === 'reel' ? 'Instagram Reel' : 'Instagram Post',
              shortcode: shortcode,
              exactUrl: parsed.href,
              canonicalUrl: parsed.href
            };
          }
        }
      }
      return {
        ok: true,
        type: 'post',
        platform: 'Instagram Link',
        shortcode: host,
        exactUrl: parsed.href,
        canonicalUrl: parsed.href
      };
    }

    var platform = 'External Link';
    if (host.includes('youtube.com') || host === 'youtu.be') platform = 'YouTube';
    else if (host.includes('facebook.com') || host === 'fb.watch' || host.includes('fb.com')) platform = 'Facebook';
    else platform = host.replace(/^www\./, '');

    return {
      ok: true,
      type: 'post',
      platform: platform,
      shortcode: host.replace(/^www\./, ''),
      exactUrl: parsed.href,
      canonicalUrl: parsed.href
    };
  }

  function sanitizePlainText(val, fallback) {
    if (typeof val !== 'string') return fallback || '';
    return val.replace(/[\u0000-\u001F\u007F]/g, '').trim() || (fallback || '');
  }

  function todayIsoDate() {
    var d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  function nextItemId() {
    var maxNum = 0;
    state.items.forEach(function (item) {
      var m = /^ig-(\d+)$/i.exec(String(item.id || ''));
      if (m) maxNum = Math.max(maxNum, Number(m[1]));
    });
    return 'ig-' + String(maxNum + 1).padStart(3, '0');
  }

  function normalizeSortOrder(arr) {
    arr.forEach(function (item, idx) {
      item.sortOrder = idx + 1;
      if (!item.createdAt) {
        item.createdAt = new Date().toISOString();
      }
    });
    return arr;
  }

  function sortItemsCanonical(arr) {
    return arr
      .map(function (item, idx) { return { item: item, idx: idx }; })
      .sort(function (a, b) {
        var aHasOrder = Number.isFinite(Number(a.item.sortOrder));
        var bHasOrder = Number.isFinite(Number(b.item.sortOrder));
        if (aHasOrder && bHasOrder && Number(a.item.sortOrder) !== Number(b.item.sortOrder)) {
          return Number(a.item.sortOrder) - Number(b.item.sortOrder);
        }
        if (aHasOrder !== bHasOrder) {
          return aHasOrder ? -1 : 1;
        }
        var aTs = Date.parse(a.item.createdAt || '');
        var bTs = Date.parse(b.item.createdAt || '');
        if (Number.isFinite(aTs) && Number.isFinite(bTs) && bTs !== aTs) {
          return bTs - aTs;
        }
        return a.idx - b.idx;
      })
      .map(function (wrap) { return wrap.item; });
  }

  function validateAndNormalizeArray(arr) {
    if (!Array.isArray(arr)) throw new Error('JSON must be an array.');
    var normalized = [];
    var seen = new Set();

    arr.forEach(function (entry, idx) {
      if (!entry || typeof entry !== 'object') throw new Error('Item #' + (idx + 1) + ' must be an object.');

      var imgPath = typeof entry.image === 'string' && !/^(javascript|data|vbscript):/i.test(entry.image.trim())
        ? entry.image.trim()
        : '';

      var id = sanitizePlainText(entry.id, 'ig-' + String(idx + 1).padStart(3, '0'));
      if (seen.has(id)) id = id + '-' + (idx + 1);
      seen.add(id);

      var sortOrderVal = Number.isFinite(Number(entry.sortOrder)) ? Number(entry.sortOrder) : null;
      var createdAtVal = sanitizePlainText(entry.createdAt, '');

      if (imgPath) {
        normalized.push({
          id: id,
          url: sanitizePlainText(entry.url, 'https://www.instagram.com/gp_interiors_pondy/'),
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

      var parsedUrl = parseInstagramUrl(entry.url);
      if (!parsedUrl.ok) throw new Error('Item #' + (idx + 1) + ': ' + parsedUrl.error);

      normalized.push({
        id: id,
        url: parsedUrl.canonicalUrl,
        type: parsedUrl.type,
        title: sanitizePlainText(entry.title, '').slice(0, 120),
        date: sanitizePlainText(entry.date, todayIsoDate()),
        published: entry.published === undefined ? true : Boolean(entry.published),
        sortOrder: sortOrderVal,
        createdAt: createdAtVal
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

  var formModeEyebrow = document.getElementById('form-mode-eyebrow');
  var detectedTypePill = document.getElementById('detected-type-pill');
  var formAlert = document.getElementById('reel-form-alert');
  var editorForm = document.getElementById('reel-editor-form');
  var editingIdInput = document.getElementById('editing-reel-id');
  var urlInput = document.getElementById('reel-url-input');
  var urlHint = document.getElementById('url-validation-hint');
  var titleInput = document.getElementById('reel-title-input');
  var publishedInput = document.getElementById('reel-published-input');
  var publishedLabelText = document.getElementById('published-label-text');
  var previewBtn = document.getElementById('preview-before-save-btn');
  var saveEntryBtn = document.getElementById('save-reel-entry-btn');
  var resetFormBtn = document.getElementById('reset-form-btn');
  var previewStage = document.getElementById('pre-save-preview-stage');

  var saveStatusPill = document.getElementById('save-status-pill');
  var unsavedPill = document.getElementById('unsaved-pill');
  var connectFileBtn = document.getElementById('connect-file-btn');
  var saveFileBtn = document.getElementById('save-file-btn');
  var downloadJsonBtn = document.getElementById('download-json-btn');
  var copyJsonBtn = document.getElementById('copy-json-btn');
  var resetSourceBtn = document.getElementById('reset-source-btn');
  var logoutBtn = document.getElementById('logout-btn');

  var statTotal = document.getElementById('stat-total');
  var statAllTab = document.getElementById('stat-all-tab');
  var statReels = document.getElementById('stat-reels');
  var statPosts = document.getElementById('stat-posts');
  var adminFilterTabs = document.getElementById('admin-filter-tabs');
  var listEl = document.getElementById('admin-reels-list');
  var emptyEl = document.getElementById('admin-reels-empty');

  var rawTextarea = document.getElementById('raw-json-textarea');
  var applyRawBtn = document.getElementById('apply-raw-json-btn');
  var rawAlert = document.getElementById('raw-json-alert');
  var newPasscodeInput = document.getElementById('new-passcode-input');
  var genHashBtn = document.getElementById('generate-hash-btn');

  var deleteModal = document.getElementById('delete-confirm-modal');
  var deleteCopy = document.getElementById('delete-modal-copy');
  var cancelDeleteBtn = document.getElementById('cancel-delete-btn');
  var confirmDeleteBtn = document.getElementById('confirm-delete-btn');
  var toastEl = document.getElementById('admin-toast');

  var toastTimer = null;
  function showToast(msg, isError) {
    clearTimeout(toastTimer);
    toastEl.textContent = msg;
    toastEl.className = 'admin-toast' + (isError ? ' admin-toast--error' : '');
    toastEl.hidden = false;
    toastTimer = setTimeout(function () { toastEl.hidden = true; }, 3200);
  }

  /* ---------------- Auth ---------------- */
  togglePassBtn.addEventListener('click', function () {
    var show = passcodeInput.type === 'password';
    passcodeInput.type = show ? 'text' : 'password';
    togglePassBtn.textContent = show ? 'Hide' : 'Show';
  });

  async function verifyPasscodeAgainstJson(email, passcode) {
    var resp = await fetch(ACCESS_JSON_SRC + '?v=' + Date.now(), { cache: 'no-store' });
    if (!resp.ok) throw new Error('Could not load admin-access.json.');
    var cfg = await resp.json();
    var expectedEmail = String(cfg.email || 'gpinterior@admin.com').trim().toLowerCase();
    if (String(email || '').trim().toLowerCase() !== expectedEmail) {
      return false;
    }
    var derivedHex = await derivePbkdf2Hex(passcode, cfg.salt, cfg.iterations || 100000);
    return constantTimeEqualHex(derivedHex, cfg.hash.toLowerCase());
  }

  function unlockDashboard() {
    authScreen.hidden = true;
    dashScreen.hidden = false;
    initDashboardData();
  }

  loginForm.addEventListener('submit', async function (e) {
    e.preventDefault();
    authAlert.hidden = true;

    if (Date.now() < state.lockUntil) {
      authAlert.textContent = 'Too many attempts. Try again shortly.';
      authAlert.hidden = false;
      return;
    }

    var email = emailInput ? emailInput.value.trim() : '';
    var pass = passcodeInput.value;
    if (!email || !pass) {
      authAlert.textContent = 'Please enter both admin email and password.';
      authAlert.hidden = false;
      return;
    }

    authSubmitBtn.disabled = true;
    authSubmitBtn.textContent = 'Signing in...';
    try {
      var ok = await verifyPasscodeAgainstJson(email, pass);
      if (!ok) {
        state.failedAttempts += 1;
        if (state.failedAttempts >= 5) {
          state.lockUntil = Date.now() + 60000;
          state.failedAttempts = 0;
        }
        authAlert.textContent = 'Invalid admin email or password.';
        authAlert.hidden = false;
        authSubmitBtn.disabled = false;
        authSubmitBtn.textContent = 'Sign In to Admin';
        return;
      }

      sessionStorage.setItem(SESSION_AUTH_KEY, '1');
      passcodeInput.value = '';
      unlockDashboard();
    } catch (err) {
      authAlert.textContent = err.message || 'Authentication failed.';
      authAlert.hidden = false;
      authSubmitBtn.disabled = false;
      authSubmitBtn.textContent = 'Sign In to Admin';
    }
  });

  logoutBtn.addEventListener('click', function () {
    sessionStorage.removeItem(SESSION_AUTH_KEY);
    dashScreen.hidden = true;
    authScreen.hidden = false;
    authSubmitBtn.disabled = false;
    authSubmitBtn.textContent = 'Sign In to Admin';
  });

  /* ---------------- Browser Live Sync + Direct File Save ---------------- */
  function syncUpdatesPageImmediately() {
    try {
      sessionStorage.setItem('gp_ig_json_cache_v2', JSON.stringify(state.items));
      localStorage.setItem(
        ADMIN_SYNC_KEY,
        JSON.stringify({ baseHash: state.baseHash, items: state.items, ts: Date.now() })
      );
      if (syncChannel) syncChannel.postMessage({ items: state.items, ts: Date.now() });
    } catch (e) {}
  }

  function updatePersistenceUi() {
    unsavedPill.hidden = !state.dirty;
    resetSourceBtn.hidden = !state.dirty;
    saveFileBtn.hidden = !state.fileHandle;
    if (state.fileHandle) {
      saveStatusPill.textContent = 'Auto-saving to: ' + state.fileHandle.name;
    } else if (state.dirty) {
      saveStatusPill.textContent = 'Published to browser preview';
    } else {
      saveStatusPill.textContent = 'Synced with data/reels.json';
    }
  }

  async function writeToConnectedFile() {
    if (!state.fileHandle) return false;
    var writable = await state.fileHandle.createWritable();
    await writable.write(JSON.stringify(state.items, null, 2) + '\n');
    await writable.close();
    state.baseHash = simpleStringHash(JSON.stringify(state.items));
    state.dirty = false;
    syncUpdatesPageImmediately();
    updatePersistenceUi();
    showToast('Saved straight into ' + state.fileHandle.name + '!');
    return true;
  }

  function syncAllUi() {
    var reelsCount = state.items.filter(function (i) { return i.type === 'reel'; }).length;
    var postsCount = state.items.filter(function (i) { return i.type === 'post'; }).length;

    statTotal.textContent = String(state.items.length);
    statAllTab.textContent = String(state.items.length);
    statReels.textContent = String(reelsCount);
    statPosts.textContent = String(postsCount);

    rawTextarea.value = JSON.stringify(state.items, null, 2);
    renderItemsList();
    updatePersistenceUi();
    syncUpdatesPageImmediately();
  }

  connectFileBtn.addEventListener('click', async function () {
    if (!window.showOpenFilePicker) {
      showToast('Use Chrome/Edge desktop for direct file auto-save, or click Download reels.json.', true);
      return;
    }
    try {
      var handles = await window.showOpenFilePicker({
        types: [{ description: 'JSON file', accept: { 'application/json': ['.json'] } }],
        multiple: false
      });
      if (!handles || !handles[0]) return;
      state.fileHandle = handles[0];
      if (state.dirty) {
        await writeToConnectedFile();
      } else {
        var f = await state.fileHandle.getFile();
        state.items = validateAndNormalizeArray(JSON.parse(await f.text()));
        state.baseHash = simpleStringHash(JSON.stringify(state.items));
        syncAllUi();
        showToast('Connected directly to ' + state.fileHandle.name + '.');
      }
    } catch (err) {
      if (err && err.name !== 'AbortError') showToast(err.message || 'Could not open file.', true);
    }
  });

  saveFileBtn.addEventListener('click', async function () {
    try {
      await writeToConnectedFile();
    } catch (err) {
      showToast(err.message || 'Save failed.', true);
    }
  });

  downloadJsonBtn.addEventListener('click', function () {
    var jsonStr = JSON.stringify(state.items, null, 2) + '\n';
    var blob = new Blob([jsonStr], { type: 'application/json' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = 'reels.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast('Downloaded reels.json — replace data/reels.json to apply globally.');
  });

  copyJsonBtn.addEventListener('click', async function () {
    try {
      await navigator.clipboard.writeText(JSON.stringify(state.items, null, 2));
      showToast('Copied JSON to clipboard.');
    } catch (e) {
      rawTextarea.select();
      showToast('Selected JSON box — press Ctrl+C.');
    }
  });

  resetSourceBtn.addEventListener('click', function () {
    localStorage.removeItem(ADMIN_SYNC_KEY);
    initDashboardData();
    showToast('Restored from data/reels.json.');
  });

  /* ---------------- Quick Form & Preview ---------------- */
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

  urlInput.addEventListener('input', function () {
    var val = urlInput.value.trim();
    if (!val) {
      detectedTypePill.className = 'badge-pill badge-pill--neutral';
      detectedTypePill.textContent = 'Waiting for URL';
      urlHint.className = 'field-hint';
      urlHint.textContent = 'Supports Instagram Reels & Posts, Facebook, YouTube, and external links.';
      return;
    }
    var parsed = parseInstagramUrl(val);
    if (parsed.ok) {
      detectedTypePill.className = 'badge-pill ' + (parsed.type === 'reel' ? 'badge-pill--reel' : 'badge-pill--post');
      detectedTypePill.textContent = parsed.platform;
      urlHint.className = 'field-hint field-hint--ok';
      urlHint.textContent = 'Exact link preserved (' + parsed.platform + ') — ready to publish.';
    } else {
      detectedTypePill.className = 'badge-pill badge-pill--neutral';
      detectedTypePill.textContent = 'Invalid URL';
      urlHint.className = 'field-hint field-hint--err';
      urlHint.textContent = parsed.error;
    }
  });

  publishedInput.addEventListener('change', function () {
    publishedLabelText.textContent = publishedInput.checked
      ? 'Published (Visible on Updates page)'
      : 'Unpublished Draft (Hidden from Updates page)';
  });

  previewBtn.addEventListener('click', function () {
    var parsed = parseInstagramUrl(urlInput.value);
    if (!parsed.ok) {
      formAlert.textContent = parsed.error;
      formAlert.hidden = false;
      return;
    }
    formAlert.hidden = true;
    previewStage.hidden = false;
    previewStage.textContent = '';

    var label = document.createElement('div');
    label.className = 'row-badges';
    var pill = document.createElement('span');
    pill.className = 'badge-pill ' + (parsed.type === 'reel' ? 'badge-pill--reel' : 'badge-pill--post');
    pill.textContent = parsed.platform + ' Preview';
    var urlTxt = document.createElement('a');
    urlTxt.className = 'field-hint';
    urlTxt.href = parsed.canonicalUrl;
    urlTxt.target = '_blank';
    urlTxt.rel = 'noopener noreferrer';
    urlTxt.textContent = parsed.canonicalUrl;
    label.appendChild(pill);
    label.appendChild(urlTxt);

    previewStage.appendChild(label);

    if (parsed.platform === 'Instagram Reel' || parsed.platform === 'Instagram Post') {
      var prefix = parsed.type === 'reel' ? 'reel' : 'p';
      var bq = document.createElement('blockquote');
      bq.className = 'instagram-media';
      bq.setAttribute('data-instgrm-permalink', 'https://www.instagram.com/' + prefix + '/' + parsed.shortcode + '/?utm_source=ig_embed');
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
      extLink.className = 'btn-primary';
      extLink.style.marginTop = '12px';
      extLink.textContent = 'Open ' + parsed.platform + ' Link \u2197';
      previewStage.appendChild(extLink);
    }
  });

  function resetForm() {
    editingIdInput.value = '';
    editorForm.reset();
    publishedInput.checked = true;
    publishedLabelText.textContent = 'Published (Visible on Updates page)';
    formModeEyebrow.textContent = '1-STEP PUBLISH';
    saveEntryBtn.textContent = 'Save & Publish';
    resetFormBtn.hidden = true;
    previewStage.hidden = true;
    previewStage.textContent = '';
    formAlert.hidden = true;
    urlInput.dispatchEvent(new Event('input'));
  }

  resetFormBtn.addEventListener('click', resetForm);

  editorForm.addEventListener('submit', async function (e) {
    e.preventDefault();
    formAlert.hidden = true;

      var editingId = editingIdInput.value;
      var title = sanitizePlainText(titleInput.value, '');
      var isPublished = publishedInput.checked;

      if (editingId) {
        var existingTarget = state.items.find(function (i) { return i.id === editingId; });
        if (existingTarget && existingTarget.image) {
          existingTarget.title = title;
          existingTarget.published = isPublished;
          state.dirty = true;
          resetForm();
          syncAllUi();
          showToast('Updated poster item and synced to Updates page!');
          if (state.fileHandle) { try { await writeToConnectedFile(); } catch (err) {} }
          return;
        }
      }

    var parsed = parseInstagramUrl(urlInput.value);
    if (!parsed.ok) {
      formAlert.textContent = parsed.error;
      formAlert.hidden = false;
      return;
    }

    if (editingId) {
      var target = state.items.find(function (i) { return i.id === editingId; });
      if (target) {
        target.url = parsed.canonicalUrl;
        target.type = parsed.type;
        target.title = title;
        target.published = isPublished;
      }
      showToast('Updated item and synced to Updates page!');
    } else {
      // Insert newest upload at #1 (top of feed & beginning of JSON array)
      state.items.unshift({
        id: nextItemId(),
        url: parsed.canonicalUrl,
        type: parsed.type,
        title: title,
        date: todayIsoDate(),
        published: isPublished,
        sortOrder: 1,
        createdAt: new Date().toISOString()
      });
      normalizeSortOrder(state.items);
      showToast('Added ' + parsed.type.toUpperCase() + ' at #1 (newest first)!');
    }

    state.dirty = true;
    resetForm();
    syncAllUi();

    if (state.fileHandle) {
      try { await writeToConnectedFile(); } catch (err) {}
    }
  });

  /* ---------------- Manage List & Upload Order ---------------- */
  async function commitMutation(toastText) {
    normalizeSortOrder(state.items);
    state.dirty = true;
    syncAllUi();
    if (state.fileHandle) {
      try { await writeToConnectedFile(); return; } catch (e) {}
    }
    if (toastText) showToast(toastText);
  }

  function moveItem(id, delta) {
    var idx = state.items.findIndex(function (i) { return i.id === id; });
    if (idx === -1) return;
    var nextIdx = idx + delta;
    if (nextIdx < 0 || nextIdx >= state.items.length) return;
    var moved = state.items.splice(idx, 1)[0];
    state.items.splice(nextIdx, 0, moved);
    commitMutation('Moved item to #' + (nextIdx + 1) + '.');
  }

  adminFilterTabs.addEventListener('click', function (e) {
    var btn = e.target.closest('.filter-pill');
    if (!btn) return;
    state.adminFilter = btn.getAttribute('data-filter') || 'all';
    adminFilterTabs.querySelectorAll('.filter-pill').forEach(function (el) {
      el.classList.toggle('is-active', el === btn);
    });
    renderItemsList();
  });

  function renderItemsList() {
    listEl.textContent = '';

    var visibleItems = state.items.filter(function (i) {
      if (state.adminFilter === 'reel') return i.type === 'reel';
      if (state.adminFilter === 'post') return i.type === 'post';
      return true;
    });

    if (visibleItems.length === 0) {
      emptyEl.hidden = false;
      return;
    }
    emptyEl.hidden = true;

    visibleItems.forEach(function (item) {
      var globalIndex = state.items.indexOf(item);
      var row = document.createElement('article');
      row.className = 'reel-admin-row';
      row.setAttribute('draggable', 'true');

      row.addEventListener('dragstart', function (e) {
        state.dragSourceId = item.id;
        row.classList.add('is-dragging');
        if (e.dataTransfer) e.dataTransfer.setData('text/plain', item.id);
      });
      row.addEventListener('dragend', function () {
        state.dragSourceId = null;
        document.querySelectorAll('.reel-admin-row').forEach(function (el) {
          el.classList.remove('is-dragging', 'is-drag-over');
        });
      });
      row.addEventListener('dragover', function (e) {
        e.preventDefault();
        if (state.dragSourceId && state.dragSourceId !== item.id) row.classList.add('is-drag-over');
      });
      row.addEventListener('dragleave', function () { row.classList.remove('is-drag-over'); });
      row.addEventListener('drop', function (e) {
        e.preventDefault();
        row.classList.remove('is-drag-over');
        if (!state.dragSourceId || state.dragSourceId === item.id) return;
        var fromIdx = state.items.findIndex(function (x) { return x.id === state.dragSourceId; });
        var toIdx = state.items.findIndex(function (x) { return x.id === item.id; });
        if (fromIdx === -1 || toIdx === -1) return;
        var moved = state.items.splice(fromIdx, 1)[0];
        state.items.splice(toIdx, 0, moved);
        commitMutation('Reordered item #' + (toIdx + 1) + '.');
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
      up.setAttribute('aria-label', 'Move item ' + (globalIndex + 1) + ' up');
      up.addEventListener('click', function () { moveItem(item.id, -1); });
      var down = document.createElement('button');
      down.type = 'button';
      down.className = 'mini-btn';
      down.textContent = '▼';
      down.disabled = globalIndex === state.items.length - 1;
      down.setAttribute('aria-label', 'Move item ' + (globalIndex + 1) + ' down');
      down.addEventListener('click', function () { moveItem(item.id, 1); });
      movePair.appendChild(up);
      movePair.appendChild(down);
      orderCol.appendChild(grip);
      orderCol.appendChild(num);
      orderCol.appendChild(movePair);

      var mainCol = document.createElement('div');
      mainCol.className = 'row-main-col';
      var badges = document.createElement('div');
      badges.className = 'row-badges';
      var typePill = document.createElement('span');
      typePill.className = 'badge-pill ' + (item.type === 'reel' ? 'badge-pill--reel' : 'badge-pill--post');
      typePill.textContent = item.type === 'reel' ? 'Reel' : 'Post';
      var pubPill = document.createElement('span');
      pubPill.className = 'badge-pill ' + (item.published ? 'badge-pill--pub' : 'badge-pill--draft');
      pubPill.textContent = item.published ? 'Published' : 'Hidden';
      badges.appendChild(typePill);
      badges.appendChild(pubPill);

      if (item.title) {
        var t = document.createElement('h3');
        t.className = 'row-title';
        t.textContent = item.title;
        mainCol.appendChild(badges);
        mainCol.appendChild(t);
      } else {
        mainCol.appendChild(badges);
      }

      var link = document.createElement('a');
      link.className = 'row-url';
      link.href = item.url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = item.url;
      mainCol.appendChild(link);

      var controlsCol = document.createElement('div');
      controlsCol.className = 'row-controls-col';

      var pubBtn = document.createElement('button');
      pubBtn.type = 'button';
      pubBtn.className = 'btn-outline';
      pubBtn.textContent = item.published ? 'Hide' : 'Publish';
      pubBtn.addEventListener('click', function () {
        item.published = !item.published;
        commitMutation(item.published ? 'Published to Updates.' : 'Hidden from Updates.');
      });

      var editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'btn-outline';
      editBtn.textContent = 'Edit';
      editBtn.addEventListener('click', function () {
        editingIdInput.value = item.id;
        urlInput.value = item.url;
        titleInput.value = item.title || '';
        publishedInput.checked = Boolean(item.published);
        publishedLabelText.textContent = item.published
          ? 'Published (Visible on Updates page)'
          : 'Unpublished Draft (Hidden from Updates page)';
        formModeEyebrow.textContent = 'EDITING #' + (globalIndex + 1);
        saveEntryBtn.textContent = 'Update & Save';
        resetFormBtn.hidden = false;
        urlInput.dispatchEvent(new Event('input'));
        editorForm.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });

      var delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn-danger';
      delBtn.textContent = 'Delete';
      delBtn.addEventListener('click', function () {
        state.pendingDeleteId = item.id;
        deleteCopy.textContent = 'Delete ' + item.type.toUpperCase() + ' #' + (globalIndex + 1) + ' (' + item.url + ')?';
        deleteModal.hidden = false;
      });

      controlsCol.appendChild(pubBtn);
      controlsCol.appendChild(editBtn);
      controlsCol.appendChild(delBtn);

      row.appendChild(orderCol);
      row.appendChild(mainCol);
      row.appendChild(controlsCol);
      listEl.appendChild(row);
    });
  }

  cancelDeleteBtn.addEventListener('click', function () {
    state.pendingDeleteId = null;
    deleteModal.hidden = true;
  });

  confirmDeleteBtn.addEventListener('click', function () {
    var targetId = state.pendingDeleteId;
    state.pendingDeleteId = null;
    deleteModal.hidden = true;
    if (!targetId) return;
    state.items = state.items.filter(function (i) { return i.id !== targetId; });
    if (editingIdInput.value === targetId) resetForm();
    commitMutation('Deleted item.');
  });

  applyRawBtn.addEventListener('click', function () {
    rawAlert.hidden = true;
    try {
      state.items = validateAndNormalizeArray(JSON.parse(rawTextarea.value));
      commitMutation('Applied raw JSON edits.');
    } catch (err) {
      rawAlert.textContent = err.message || 'Invalid JSON array.';
      rawAlert.hidden = false;
    }
  });

  genHashBtn.addEventListener('click', async function () {
    var rawPass = newPasscodeInput.value;
    if (!rawPass || rawPass.length < 8) {
      showToast('Enter at least 8 characters.', true);
      return;
    }
    var saltBytes = window.crypto.getRandomValues(new Uint8Array(16));
    var saltHex = bytesToHex(saltBytes.buffer);
    var hashHex = await derivePbkdf2Hex(rawPass, saltHex, 100000);
    var cfg = JSON.stringify({ algorithm: 'PBKDF2-SHA256', email: 'gpinterior@admin.com', iterations: 100000, salt: saltHex, hash: hashHex }, null, 2) + '\n';

    var blob = new Blob([cfg], { type: 'application/json' });
    var u = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = u;
    a.download = 'admin-access.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(u);
    newPasscodeInput.value = '';
    showToast('Downloaded admin-access.json — upload into admin/ folder.');
  });

  async function initDashboardData() {
    var repoJson = null;
    try {
      var r = await fetch(REELS_JSON_SRC + '?v=' + Date.now(), { cache: 'no-store' });
      if (r.ok) repoJson = await r.json();
    } catch (e) {}

    var repoHash = repoJson ? simpleStringHash(JSON.stringify(repoJson)) : null;
    state.baseHash = repoHash;

    try {
      var saved = localStorage.getItem(ADMIN_SYNC_KEY);
      if (saved) {
        var obj = JSON.parse(saved);
        if (obj && Array.isArray(obj.items) && (!repoHash || obj.baseHash === repoHash)) {
          state.items = validateAndNormalizeArray(obj.items);
          state.dirty = JSON.stringify(state.items) !== JSON.stringify(repoJson ? validateAndNormalizeArray(repoJson) : []);
          syncAllUi();
          return;
        }
      }
    } catch (e) {}

    state.items = repoJson ? validateAndNormalizeArray(repoJson) : [];
    state.dirty = false;
    syncAllUi();
  }

  if (sessionStorage.getItem(SESSION_AUTH_KEY) === '1') {
    unlockDashboard();
  }
})();
