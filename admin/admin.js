(function () {
  'use strict';

  var SESSION_AUTH_KEY = 'gp_reels_admin_authenticated_v1';
  var OPTIONAL_DRAFT_STORAGE_KEY = 'gp_reels_optional_draft_preview_v1';
  var REELS_JSON_SRC = '../data/reels.json';
  var ACCESS_JSON_SRC = 'admin-access.json';

  var state = {
    reels: [],
    dirty: false,
    fileHandle: null,
    pendingDeleteId: null,
    dragSourceId: null,
    failedAttempts: 0,
    lockUntil: 0,
    previewModalUrl: ''
  };

  /* ---------------- Utilities & Validation ---------------- */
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
      {
        name: 'PBKDF2',
        salt: hexToBytes(saltHex),
        iterations: iterations || 100000,
        hash: 'SHA-256'
      },
      keyMaterial,
      256
    );
    return bytesToHex(derived);
  }

  function constantTimeEqualHex(a, b) {
    if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
    var diff = 0;
    for (var i = 0; i < a.length; i++) {
      diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    }
    return diff === 0;
  }

  function parseInstagramReelUrl(rawUrl) {
    if (typeof rawUrl !== 'string') return { ok: false, error: 'Reel URL is required.' };
    var trimmed = rawUrl.trim();
    if (!trimmed) return { ok: false, error: 'Please paste an Instagram Reel URL.' };

    var parsed;
    try {
      parsed = new URL(trimmed);
    } catch (e) {
      return { ok: false, error: 'Invalid URL. Example: https://www.instagram.com/reel/REEL_ID/' };
    }

    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return { ok: false, error: 'Only HTTPS/HTTP Instagram URLs are allowed.' };
    }

    var host = parsed.hostname.toLowerCase();
    if (host !== 'instagram.com' && host !== 'www.instagram.com' && host !== 'm.instagram.com') {
      return { ok: false, error: 'URL must belong to instagram.com.' };
    }

    var segs = parsed.pathname.split('/').filter(Boolean);
    for (var i = 0; i < segs.length; i++) {
      var s = segs[i].toLowerCase();
      if ((s === 'reel' || s === 'reels') && i + 1 < segs.length) {
        var reelId = segs[i + 1].trim();
        if (/^[A-Za-z0-9_-]{5,35}$/.test(reelId)) {
          return {
            ok: true,
            reelId: reelId,
            canonicalUrl: 'https://www.instagram.com/reel/' + reelId + '/'
          };
        }
      }
    }

    return { ok: false, error: 'URL must be an Instagram Reel link containing /reel/REEL_ID/.' };
  }

  function sanitizePlainText(val, fallback) {
    if (typeof val !== 'string') return fallback || '';
    return val.replace(/[\u0000-\u001F\u007F]/g, '').trim() || (fallback || '');
  }

  function todayIsoDate() {
    var d = new Date();
    var m = String(d.getMonth() + 1).padStart(2, '0');
    var day = String(d.getDate()).padStart(2, '0');
    return d.getFullYear() + '-' + m + '-' + day;
  }

  function nextReelId() {
    var maxNum = 0;
    state.reels.forEach(function (r) {
      var match = /^reel-(\d+)$/i.exec(String(r.id || ''));
      if (match) {
        maxNum = Math.max(maxNum, Number(match[1]));
      }
    });
    return 'reel-' + String(maxNum + 1).padStart(3, '0');
  }

  function validateAndNormalizeReelsArray(arr) {
    if (!Array.isArray(arr)) throw new Error('JSON root must be an array of reel objects.');
    var normalized = [];
    var seenIds = new Set();

    arr.forEach(function (item, idx) {
      if (!item || typeof item !== 'object') {
        throw new Error('Item #' + (idx + 1) + ' must be an object.');
      }
      var parsedUrl = parseInstagramReelUrl(item.url);
      if (!parsedUrl.ok) {
        throw new Error('Item #' + (idx + 1) + ': ' + parsedUrl.error);
      }
      var id = sanitizePlainText(item.id, 'reel-' + String(idx + 1).padStart(3, '0'));
      if (seenIds.has(id)) {
        id = id + '-' + (idx + 1);
      }
      seenIds.add(id);

      var dateStr = sanitizePlainText(item.date, todayIsoDate());
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
        dateStr = todayIsoDate();
      }

      normalized.push({
        id: id,
        url: parsedUrl.canonicalUrl,
        title: sanitizePlainText(item.title, 'Interior Design Update').slice(0, 140),
        description: sanitizePlainText(item.description, 'Latest interior update from GP Interiors Pondy.').slice(0, 400),
        date: dateStr,
        featured: Boolean(item.featured),
        published: item.published === undefined ? true : Boolean(item.published)
      });
    });

    return normalized;
  }

  /* ---------------- DOM References ---------------- */
  var authScreen = document.getElementById('admin-auth-screen');
  var dashScreen = document.getElementById('admin-dashboard-screen');
  var loginForm = document.getElementById('admin-login-form');
  var passcodeInput = document.getElementById('admin-passcode-input');
  var togglePassBtn = document.getElementById('toggle-passcode-btn');
  var authAlert = document.getElementById('auth-alert');
  var authSubmitBtn = document.getElementById('auth-submit-btn');

  var saveStatusPill = document.getElementById('save-status-pill');
  var unsavedPill = document.getElementById('unsaved-pill');
  var connectFileBtn = document.getElementById('connect-file-btn');
  var saveFileBtn = document.getElementById('save-file-btn');
  var downloadJsonBtn = document.getElementById('download-json-btn');
  var copyJsonBtn = document.getElementById('copy-json-btn');
  var optionalDraftToggle = document.getElementById('optional-draft-toggle');
  var clearDraftBtn = document.getElementById('clear-draft-btn');
  var logoutBtn = document.getElementById('logout-btn');

  var statTotal = document.getElementById('stat-total');
  var statPublished = document.getElementById('stat-published');
  var statUnpublished = document.getElementById('stat-unpublished');
  var statFeatured = document.getElementById('stat-featured');

  var formModeEyebrow = document.getElementById('form-mode-eyebrow');
  var formModeTitle = document.getElementById('form-mode-title');
  var resetFormBtn = document.getElementById('reset-form-btn');
  var formAlert = document.getElementById('reel-form-alert');
  var editorForm = document.getElementById('reel-editor-form');
  var editingIdInput = document.getElementById('editing-reel-id');
  var urlInput = document.getElementById('reel-url-input');
  var urlHint = document.getElementById('url-validation-hint');
  var titleInput = document.getElementById('reel-title-input');
  var descInput = document.getElementById('reel-desc-input');
  var dateInput = document.getElementById('reel-date-input');
  var publishedInput = document.getElementById('reel-published-input');
  var publishedLabelText = document.getElementById('published-label-text');
  var featuredInput = document.getElementById('reel-featured-input');
  var previewBtn = document.getElementById('preview-before-save-btn');
  var saveEntryBtn = document.getElementById('save-reel-entry-btn');

  var previewStage = document.getElementById('pre-save-preview-stage');
  var loadLiveEmbedBtn = document.getElementById('load-live-embed-preview-btn');

  var listEl = document.getElementById('admin-reels-list');
  var emptyEl = document.getElementById('admin-reels-empty');
  var reloadSourceBtn = document.getElementById('reload-source-json-btn');

  var rawTextarea = document.getElementById('raw-json-textarea');
  var applyRawBtn = document.getElementById('apply-raw-json-btn');
  var rawAlert = document.getElementById('raw-json-alert');

  var newPasscodeInput = document.getElementById('new-passcode-input');
  var genHashBtn = document.getElementById('generate-hash-btn');
  var genHashOut = document.getElementById('generated-hash-output');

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
    toastTimer = setTimeout(function () {
      toastEl.hidden = true;
    }, 3200);
  }

  /* ---------------- Auth Flow ---------------- */
  togglePassBtn.addEventListener('click', function () {
    var show = passcodeInput.type === 'password';
    passcodeInput.type = show ? 'text' : 'password';
    togglePassBtn.textContent = show ? 'Hide' : 'Show';
  });

  async function verifyPasscodeAgainstJson(passcode) {
    var resp = await fetch(ACCESS_JSON_SRC + '?v=' + Date.now(), { cache: 'no-store' });
    if (!resp.ok) {
      throw new Error('Could not load admin-access.json configuration.');
    }
    var cfg = await resp.json();
    if (!cfg || !cfg.salt || !cfg.hash) {
      throw new Error('Invalid admin-access.json structure.');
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
      var secs = Math.ceil((state.lockUntil - Date.now()) / 1000);
      authAlert.textContent = 'Too many attempts. Wait ' + secs + ' seconds before retrying.';
      authAlert.hidden = false;
      return;
    }

    var pass = passcodeInput.value;
    if (!pass) {
      authAlert.textContent = 'Please enter your admin passcode.';
      authAlert.hidden = false;
      return;
    }

    authSubmitBtn.disabled = true;
    authSubmitBtn.textContent = 'Verifying...';
    try {
      var ok = await verifyPasscodeAgainstJson(pass);
      if (!ok) {
        state.failedAttempts += 1;
        if (state.failedAttempts >= 5) {
          state.lockUntil = Date.now() + 60000;
          state.failedAttempts = 0;
        }
        authAlert.textContent = 'Incorrect admin passcode.';
        authAlert.hidden = false;
        authSubmitBtn.disabled = false;
        authSubmitBtn.textContent = 'Unlock Admin Panel';
        return;
      }

      state.failedAttempts = 0;
      sessionStorage.setItem(SESSION_AUTH_KEY, '1');
      passcodeInput.value = '';
      unlockDashboard();
    } catch (err) {
      authAlert.textContent = err.message || 'Authentication error.';
      authAlert.hidden = false;
      authSubmitBtn.disabled = false;
      authSubmitBtn.textContent = 'Unlock Admin Panel';
    }
  });

  logoutBtn.addEventListener('click', function () {
    sessionStorage.removeItem(SESSION_AUTH_KEY);
    dashScreen.hidden = true;
    authScreen.hidden = false;
    authSubmitBtn.disabled = false;
    authSubmitBtn.textContent = 'Unlock Admin Panel';
  });

  /* ---------------- JSON Loading & Saving ---------------- */
  function syncDraftStorageIfEnabled() {
    if (optionalDraftToggle.checked) {
      try {
        localStorage.setItem(OPTIONAL_DRAFT_STORAGE_KEY, JSON.stringify(state.reels, null, 2));
        clearDraftBtn.hidden = false;
      } catch (e) {}
    }
  }

  function updatePersistenceIndicators() {
    unsavedPill.hidden = !state.dirty;
    saveFileBtn.disabled = !state.fileHandle;
    if (state.fileHandle) {
      saveStatusPill.textContent = 'Connected directly to: ' + state.fileHandle.name;
    }
  }

  function syncUiFromState() {
    var pubCount = 0;
    var featCount = 0;
    state.reels.forEach(function (r) {
      if (r.published) pubCount += 1;
      if (r.featured) featCount += 1;
    });

    statTotal.textContent = String(state.reels.length);
    statPublished.textContent = String(pubCount);
    statUnpublished.textContent = String(state.reels.length - pubCount);
    statFeatured.textContent = String(featCount);

    rawTextarea.value = JSON.stringify(state.reels, null, 2);
    renderReelsList();
    updatePersistenceIndicators();
    syncDraftStorageIfEnabled();
  }

  async function writeToConnectedFile() {
    if (!state.fileHandle) return false;
    var writable = await state.fileHandle.createWritable();
    await writable.write(JSON.stringify(state.reels, null, 2) + '\n');
    await writable.close();
    state.dirty = false;
    updatePersistenceIndicators();
    showToast('Saved changes directly to ' + state.fileHandle.name + '!');
    return true;
  }

  connectFileBtn.addEventListener('click', async function () {
    if (!window.showOpenFilePicker) {
      showToast('Direct file access requires Chrome/Edge on desktop. Use Download reels.json instead.', true);
      return;
    }
    try {
      var handles = await window.showOpenFilePicker({
        types: [{ description: 'JSON files', accept: { 'application/json': ['.json'] } }],
        multiple: false
      });
      if (!handles || !handles[0]) return;
      state.fileHandle = handles[0];
      var file = await state.fileHandle.getFile();
      var text = await file.text();
      state.reels = validateAndNormalizeReelsArray(JSON.parse(text));
      state.dirty = false;
      syncUiFromState();
      showToast('Connected directly to ' + state.fileHandle.name + '.');
    } catch (err) {
      if (err && err.name !== 'AbortError') {
        showToast(err.message || 'Could not open selected JSON file.', true);
      }
    }
  });

  saveFileBtn.addEventListener('click', async function () {
    try {
      await writeToConnectedFile();
    } catch (err) {
      showToast(err.message || 'Failed writing file.', true);
    }
  });

  downloadJsonBtn.addEventListener('click', function () {
    var jsonStr = JSON.stringify(state.reels, null, 2) + '\n';
    var blob = new Blob([jsonStr], { type: 'application/json' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = 'reels.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    state.dirty = false;
    updatePersistenceIndicators();
    showToast('Downloaded reels.json — upload it to data/reels.json to go live.');
  });

  copyJsonBtn.addEventListener('click', async function () {
    try {
      await navigator.clipboard.writeText(JSON.stringify(state.reels, null, 2));
      showToast('Copied formatted reels.json to clipboard.');
    } catch (e) {
      rawTextarea.select();
      showToast('Selected raw JSON box — press Ctrl+C to copy.');
    }
  });

  optionalDraftToggle.addEventListener('change', function () {
    if (optionalDraftToggle.checked) {
      syncDraftStorageIfEnabled();
      showToast('Browser draft preview enabled for /updates in this browser.');
    } else {
      localStorage.removeItem(OPTIONAL_DRAFT_STORAGE_KEY);
      clearDraftBtn.hidden = true;
      showToast('Browser draft preview disabled — /updates reads live data/reels.json.');
    }
  });

  clearDraftBtn.addEventListener('click', function () {
    localStorage.removeItem(OPTIONAL_DRAFT_STORAGE_KEY);
    optionalDraftToggle.checked = false;
    clearDraftBtn.hidden = true;
    showToast('Cleared browser preview draft.');
  });

  /* ---------------- Editor & Pre-Save Preview ---------------- */
  function loadInstagramEmbedScriptOnce(cb) {
    if (window.instgrm && window.instgrm.Embeds && typeof window.instgrm.Embeds.process === 'function') {
      cb(true);
      return;
    }
    var existing = document.getElementById('gp-admin-ig-embed-js');
    if (existing) {
      existing.addEventListener('load', function () { cb(Boolean(window.instgrm)); }, { once: true });
      existing.addEventListener('error', function () { cb(false); }, { once: true });
      return;
    }
    var s = document.createElement('script');
    s.id = 'gp-admin-ig-embed-js';
    s.async = true;
    s.src = 'https://www.instagram.com/embed.js';
    s.onload = function () { cb(Boolean(window.instgrm)); };
    s.onerror = function () { cb(false); };
    document.body.appendChild(s);
  }

  function renderPreSavePreview({ mountLiveEmbed = false } = {}) {
    var parsed = parseInstagramReelUrl(urlInput.value);
    var title = sanitizePlainText(titleInput.value, 'Interior Design Update');
    var desc = sanitizePlainText(descInput.value, 'Latest interior update from GP Interiors Pondy.');
    var dateVal = dateInput.value || todayIsoDate();
    var isFeat = featuredInput.checked;
    var isPub = publishedInput.checked;

    previewStage.textContent = '';

    if (!parsed.ok) {
      loadLiveEmbedBtn.disabled = true;
      state.previewModalUrl = '';
      var placeholder = document.createElement('div');
      placeholder.className = 'preview-placeholder';
      var p = document.createElement('p');
      p.textContent = parsed.error || 'Enter a valid Instagram Reel URL to preview.';
      placeholder.appendChild(p);
      previewStage.appendChild(placeholder);
      return;
    }

    state.previewModalUrl = parsed.canonicalUrl;
    loadLiveEmbedBtn.disabled = false;

    var card = document.createElement('div');
    card.className = 'preview-card-mock';

    var badges = document.createElement('div');
    badges.className = 'row-badges';

    var pubBadge = document.createElement('span');
    pubBadge.className = 'badge-pill ' + (isPub ? 'badge-pill--pub' : 'badge-pill--draft');
    pubBadge.textContent = isPub ? 'Published' : 'Unpublished Draft';
    badges.appendChild(pubBadge);

    if (isFeat) {
      var featBadge = document.createElement('span');
      featBadge.className = 'badge-pill badge-pill--featured';
      featBadge.textContent = 'Featured';
      badges.appendChild(featBadge);
    }

    var dateBadge = document.createElement('span');
    dateBadge.className = 'field-hint';
    dateBadge.textContent = dateVal;
    badges.appendChild(dateBadge);

    var h = document.createElement('h3');
    h.className = 'row-title';
    h.textContent = title;

    var d = document.createElement('p');
    d.className = 'row-desc';
    d.textContent = desc;

    var embedBox = document.createElement('div');
    embedBox.className = 'preview-embed-box';

    if (mountLiveEmbed) {
      var bq = document.createElement('blockquote');
      bq.className = 'instagram-media';
      bq.setAttribute('data-instgrm-permalink', parsed.canonicalUrl + '?utm_source=ig_embed');
      bq.setAttribute('data-instgrm-version', '14');
      var link = document.createElement('a');
      link.href = parsed.canonicalUrl;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = 'View on Instagram (' + parsed.reelId + ')';
      bq.appendChild(link);
      embedBox.appendChild(bq);

      loadInstagramEmbedScriptOnce(function (ok) {
        if (ok && window.instgrm && window.instgrm.Embeds) {
          window.instgrm.Embeds.process(embedBox);
        }
      });
    } else {
      var summary = document.createElement('p');
      summary.className = 'row-desc';
      summary.textContent = 'Validated Reel ID: ' + parsed.reelId;
      var ext = document.createElement('a');
      ext.href = parsed.canonicalUrl;
      ext.target = '_blank';
      ext.rel = 'noopener noreferrer';
      ext.className = 'row-url';
      ext.textContent = parsed.canonicalUrl + ' \u2197';
      embedBox.appendChild(summary);
      embedBox.appendChild(ext);
    }

    card.appendChild(badges);
    card.appendChild(h);
    card.appendChild(d);
    card.appendChild(embedBox);
    previewStage.appendChild(card);
  }

  function resetEditorForm() {
    editingIdInput.value = '';
    editorForm.reset();
    dateInput.value = todayIsoDate();
    publishedInput.checked = true;
    publishedLabelText.textContent = 'Published';
    featuredInput.checked = false;
    formModeEyebrow.textContent = 'NEW ENTRY';
    formModeTitle.textContent = 'Add Instagram Reel';
    saveEntryBtn.textContent = 'Add Reel to JSON';
    resetFormBtn.hidden = true;
    formAlert.hidden = true;
    urlHint.className = 'field-hint';
    urlHint.textContent = 'Only valid Instagram Reel URLs (https://www.instagram.com/reel/...) are accepted.';
    renderPreSavePreview();
  }

  urlInput.addEventListener('input', function () {
    var val = urlInput.value.trim();
    if (!val) {
      urlHint.className = 'field-hint';
      urlHint.textContent = 'Paste an Instagram Reel URL.';
      renderPreSavePreview();
      return;
    }
    var parsed = parseInstagramReelUrl(val);
    if (parsed.ok) {
      urlHint.className = 'field-hint field-hint--ok';
      urlHint.textContent = 'Valid Instagram Reel detected (ID: ' + parsed.reelId + ').';
    } else {
      urlHint.className = 'field-hint field-hint--err';
      urlHint.textContent = parsed.error;
    }
    renderPreSavePreview();
  });

  [titleInput, descInput, dateInput, publishedInput, featuredInput].forEach(function (el) {
    el.addEventListener('input', function () { renderPreSavePreview(); });
    el.addEventListener('change', function () {
      publishedLabelText.textContent = publishedInput.checked ? 'Published' : 'Unpublished';
      renderPreSavePreview();
    });
  });

  previewBtn.addEventListener('click', function () {
    renderPreSavePreview({ mountLiveEmbed: false });
  });

  loadLiveEmbedBtn.addEventListener('click', function () {
    renderPreSavePreview({ mountLiveEmbed: true });
  });

  resetFormBtn.addEventListener('click', resetEditorForm);

  editorForm.addEventListener('submit', async function (e) {
    e.preventDefault();
    formAlert.hidden = true;

    var parsedUrl = parseInstagramReelUrl(urlInput.value);
    if (!parsedUrl.ok) {
      formAlert.textContent = parsedUrl.error;
      formAlert.hidden = false;
      return;
    }

    var title = sanitizePlainText(titleInput.value, '');
    if (!title) {
      formAlert.textContent = 'Please enter a Reel title.';
      formAlert.hidden = false;
      return;
    }

    var description = sanitizePlainText(descInput.value, 'Latest interior update from GP Interiors Pondy.');
    var dateVal = dateInput.value || todayIsoDate();
    var isFeatured = featuredInput.checked;
    var isPublished = publishedInput.checked;
    var editingId = editingIdInput.value;

    // Ensure at most one featured spotlight reel cleanly
    if (isFeatured) {
      state.reels.forEach(function (r) {
        if (r.id !== editingId) r.featured = false;
      });
    }

    if (editingId) {
      var target = state.reels.find(function (r) { return r.id === editingId; });
      if (target) {
        target.url = parsedUrl.canonicalUrl;
        target.title = title;
        target.description = description;
        target.date = dateVal;
        target.featured = isFeatured;
        target.published = isPublished;
      }
      showToast('Updated "' + title + '".');
    } else {
      state.reels.unshift({
        id: nextReelId(),
        url: parsedUrl.canonicalUrl,
        title: title,
        description: description,
        date: dateVal,
        featured: isFeatured,
        published: isPublished
      });
      showToast('Added "' + title + '" to JSON list.');
    }

    state.dirty = true;
    resetEditorForm();
    syncUiFromState();

    if (state.fileHandle) {
      try {
        await writeToConnectedFile();
      } catch (err) {
        showToast('Updated list in editor — click Download reels.json if file save failed.', true);
      }
    }
  });

  /* ---------------- Manage & Reorder Reels List ---------------- */
  async function commitListMutation(toastMessage) {
    state.dirty = true;
    syncUiFromState();
    if (state.fileHandle) {
      try {
        await writeToConnectedFile();
        return;
      } catch (e) {}
    }
    if (toastMessage) showToast(toastMessage);
  }

  function moveReel(id, delta) {
    var idx = state.reels.findIndex(function (r) { return r.id === id; });
    if (idx === -1) return;
    var nextIdx = idx + delta;
    if (nextIdx < 0 || nextIdx >= state.reels.length) return;
    var item = state.reels.splice(idx, 1)[0];
    state.reels.splice(nextIdx, 0, item);
    commitListMutation('Reordered Reel #' + (nextIdx + 1) + '.');
  }

  function renderReelsList() {
    listEl.textContent = '';
    if (state.reels.length === 0) {
      emptyEl.hidden = false;
      return;
    }
    emptyEl.hidden = true;

    state.reels.forEach(function (reel, idx) {
      var row = document.createElement('article');
      row.className = 'reel-admin-row';
      row.setAttribute('draggable', 'true');
      row.dataset.id = reel.id;

      row.addEventListener('dragstart', function (e) {
        state.dragSourceId = reel.id;
        row.classList.add('is-dragging');
        if (e.dataTransfer) e.dataTransfer.setData('text/plain', reel.id);
      });
      row.addEventListener('dragend', function () {
        state.dragSourceId = null;
        document.querySelectorAll('.reel-admin-row').forEach(function (el) {
          el.classList.remove('is-dragging', 'is-drag-over');
        });
      });
      row.addEventListener('dragover', function (e) {
        e.preventDefault();
        if (state.dragSourceId && state.dragSourceId !== reel.id) row.classList.add('is-drag-over');
      });
      row.addEventListener('dragleave', function () {
        row.classList.remove('is-drag-over');
      });
      row.addEventListener('drop', function (e) {
        e.preventDefault();
        row.classList.remove('is-drag-over');
        if (!state.dragSourceId || state.dragSourceId === reel.id) return;
        var fromIdx = state.reels.findIndex(function (r) { return r.id === state.dragSourceId; });
        var toIdx = state.reels.findIndex(function (r) { return r.id === reel.id; });
        if (fromIdx === -1 || toIdx === -1) return;
        var moved = state.reels.splice(fromIdx, 1)[0];
        state.reels.splice(toIdx, 0, moved);
        commitListMutation('Updated Reel display order.');
      });

      // Order + Drag Col
      var orderCol = document.createElement('div');
      orderCol.className = 'row-order-col';
      var grip = document.createElement('span');
      grip.className = 'drag-grip';
      grip.textContent = '::';
      grip.title = 'Drag to reorder';
      var num = document.createElement('span');
      num.className = 'order-num';
      num.textContent = '#' + (idx + 1);
      var movePair = document.createElement('div');
      movePair.className = 'move-pair';

      var upBtn = document.createElement('button');
      upBtn.type = 'button';
      upBtn.className = 'mini-btn';
      upBtn.textContent = '▲';
      upBtn.disabled = idx === 0;
      upBtn.setAttribute('aria-label', 'Move ' + reel.title + ' up');
      upBtn.addEventListener('click', function () { moveReel(reel.id, -1); });

      var downBtn = document.createElement('button');
      downBtn.type = 'button';
      downBtn.className = 'mini-btn';
      downBtn.textContent = '▼';
      downBtn.disabled = idx === state.reels.length - 1;
      downBtn.setAttribute('aria-label', 'Move ' + reel.title + ' down');
      downBtn.addEventListener('click', function () { moveReel(reel.id, 1); });

      movePair.appendChild(upBtn);
      movePair.appendChild(downBtn);
      orderCol.appendChild(grip);
      orderCol.appendChild(num);
      orderCol.appendChild(movePair);

      // Main Details Col
      var mainCol = document.createElement('div');
      mainCol.className = 'row-main-col';

      var badges = document.createElement('div');
      badges.className = 'row-badges';

      var idTag = document.createElement('code');
      idTag.textContent = reel.id;
      badges.appendChild(idTag);

      var pubPill = document.createElement('span');
      pubPill.className = 'badge-pill ' + (reel.published ? 'badge-pill--pub' : 'badge-pill--draft');
      pubPill.textContent = reel.published ? 'Published' : 'Unpublished';
      badges.appendChild(pubPill);

      if (reel.featured) {
        var featPill = document.createElement('span');
        featPill.className = 'badge-pill badge-pill--featured';
        featPill.textContent = 'Featured';
        badges.appendChild(featPill);
      }

      var dateSpan = document.createElement('span');
      dateSpan.className = 'field-hint';
      dateSpan.textContent = reel.date;
      badges.appendChild(dateSpan);

      var titleH = document.createElement('h3');
      titleH.className = 'row-title';
      titleH.textContent = reel.title;

      var descP = document.createElement('p');
      descP.className = 'row-desc';
      descP.textContent = reel.description;

      var urlLink = document.createElement('a');
      urlLink.className = 'row-url';
      urlLink.href = reel.url;
      urlLink.target = '_blank';
      urlLink.rel = 'noopener noreferrer';
      urlLink.textContent = reel.url;

      mainCol.appendChild(badges);
      mainCol.appendChild(titleH);
      mainCol.appendChild(descP);
      mainCol.appendChild(urlLink);

      // Controls Col
      var controlsCol = document.createElement('div');
      controlsCol.className = 'row-controls-col';

      var pubBtn = document.createElement('button');
      pubBtn.type = 'button';
      pubBtn.className = 'btn-outline';
      pubBtn.textContent = reel.published ? 'Unpublish' : 'Publish';
      pubBtn.addEventListener('click', function () {
        reel.published = !reel.published;
        commitListMutation(reel.published ? 'Published Reel.' : 'Moved Reel to Unpublished draft.');
      });

      var featBtn = document.createElement('button');
      featBtn.type = 'button';
      featBtn.className = reel.featured ? 'btn-dark' : 'btn-outline';
      featBtn.textContent = reel.featured ? '★ Featured' : '☆ Feature';
      featBtn.addEventListener('click', function () {
        var next = !reel.featured;
        state.reels.forEach(function (r) { r.featured = false; });
        reel.featured = next;
        commitListMutation(next ? 'Marked as Featured Reel.' : 'Removed Featured mark.');
      });

      var editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'btn-outline';
      editBtn.textContent = 'Edit';
      editBtn.addEventListener('click', function () {
        editingIdInput.value = reel.id;
        urlInput.value = reel.url;
        titleInput.value = reel.title;
        descInput.value = reel.description;
        dateInput.value = reel.date || todayIsoDate();
        publishedInput.checked = Boolean(reel.published);
        publishedLabelText.textContent = reel.published ? 'Published' : 'Unpublished';
        featuredInput.checked = Boolean(reel.featured);
        formModeEyebrow.textContent = 'EDITING ' + reel.id.toUpperCase();
        formModeTitle.textContent = 'Edit Reel Details';
        saveEntryBtn.textContent = 'Save Changes to Entry';
        resetFormBtn.hidden = false;
        urlInput.dispatchEvent(new Event('input'));
        editorForm.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });

      var delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn-danger';
      delBtn.textContent = 'Delete';
      delBtn.addEventListener('click', function () {
        state.pendingDeleteId = reel.id;
        deleteCopy.textContent = 'Delete "' + reel.title + '" (' + reel.id + ')?';
        deleteModal.hidden = false;
      });

      controlsCol.appendChild(pubBtn);
      controlsCol.appendChild(featBtn);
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
    state.reels = state.reels.filter(function (r) { return r.id !== targetId; });
    if (editingIdInput.value === targetId) resetEditorForm();
    commitListMutation('Deleted Reel from JSON list.');
  });

  /* ---------------- Raw JSON Apply & Passcode Hash Generator ---------------- */
  applyRawBtn.addEventListener('click', function () {
    rawAlert.hidden = true;
    try {
      var parsed = JSON.parse(rawTextarea.value);
      state.reels = validateAndNormalizeReelsArray(parsed);
      commitListMutation('Applied validated raw JSON changes.');
    } catch (err) {
      rawAlert.textContent = err.message || 'Invalid JSON array.';
      rawAlert.hidden = false;
    }
  });

  genHashBtn.addEventListener('click', async function () {
    var rawPass = newPasscodeInput.value;
    if (!rawPass || rawPass.length < 8) {
      showToast('Enter at least 8 characters for a new admin passcode.', true);
      return;
    }
    var saltBytes = window.crypto.getRandomValues(new Uint8Array(16));
    var saltHex = bytesToHex(saltBytes.buffer);
    var hashHex = await derivePbkdf2Hex(rawPass, saltHex, 100000);
    var cfgText = JSON.stringify({
      algorithm: 'PBKDF2-SHA256',
      iterations: 100000,
      salt: saltHex,
      hash: hashHex
    }, null, 2) + '\n';

    genHashOut.value = cfgText;
    genHashOut.hidden = false;

    var blob = new Blob([cfgText], { type: 'application/json' });
    var u = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = u;
    a.download = 'admin-access.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(u);
    newPasscodeInput.value = '';
    showToast('Downloaded updated admin-access.json — upload to admin/ folder.');
  });

  async function loadInitialJsonFromRepo() {
    try {
      var r = await fetch(REELS_JSON_SRC + '?v=' + Date.now(), { cache: 'no-store' });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      var json = await r.json();
      state.reels = validateAndNormalizeReelsArray(json);
      state.dirty = false;
      saveStatusPill.textContent = 'Loaded from data/reels.json';
    } catch (err) {
      state.reels = [];
      saveStatusPill.textContent = 'Could not fetch data/reels.json — connect file manually';
      showToast('Serve via HTTP or click "Connect data/reels.json" to load file.', true);
    }
    syncUiFromState();
  }

  reloadSourceBtn.addEventListener('click', loadInitialJsonFromRepo);

  async function initDashboardData() {
    dateInput.value = todayIsoDate();
    var hasDraft = Boolean(localStorage.getItem(OPTIONAL_DRAFT_STORAGE_KEY));
    optionalDraftToggle.checked = hasDraft;
    clearDraftBtn.hidden = !hasDraft;

    if (hasDraft) {
      try {
        state.reels = validateAndNormalizeReelsArray(
          JSON.parse(localStorage.getItem(OPTIONAL_DRAFT_STORAGE_KEY))
        );
        state.dirty = true;
        saveStatusPill.textContent = 'Loaded from optional local browser preview';
        syncUiFromState();
        resetEditorForm();
        return;
      } catch (e) {}
    }

    await loadInitialJsonFromRepo();
    resetEditorForm();
  }

  if (sessionStorage.getItem(SESSION_AUTH_KEY) === '1') {
    unlockDashboard();
  }
})();
