(function () {
  const App = (window.ExpenseApp = window.ExpenseApp || {});

  const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive';
  const DATA_FILENAME = 'expense-notes.json';
  const RECEIPTS_SUBFOLDER = 'receipts';
  const LS_SESSION_KEY = 'expense_notes_gdrive_session_v1';

  const state = {
    localServerAvailable: false,
    localServerDataDir: '',
    fsaHandle: null,
    fsaPermission: 'none', // 'none' | 'prompt' | 'granted'
    gdriveToken: null,
    gdriveTokenExpiry: 0,
    gdriveEmail: '',
    gdriveWasConnected: false,
    gisLoaded: false,
    isSyncing: false,
    lastSyncAt: null,
    lastError: null,
    pendingChanges: false,
    syncTimer: null,
    listeners: new Set()
  };

  function emitStatus() {
    const snapshot = getStatus();
    state.listeners.forEach((fn) => {
      try { fn(snapshot); } catch (_) {}
    });
  }

  function onStatusChange(fn) {
    state.listeners.add(fn);
    return () => state.listeners.delete(fn);
  }

  function getActiveMode() {
    if (isGDriveSignedIn()) return 'gdrive-cloud';
    if (state.localServerAvailable) return 'local-server';
    if (state.fsaHandle && state.fsaPermission === 'granted') return 'fsa-folder';
    return 'local-browser';
  }

  function getStatus() {
    const mode = getActiveMode();
    return {
      mode,
      online: navigator.onLine,
      isSyncing: state.isSyncing,
      lastSyncAt: state.lastSyncAt,
      lastError: state.lastError,
      pendingChanges: state.pendingChanges,
      localServerAvailable: state.localServerAvailable,
      localServerDataDir: state.localServerDataDir,
      fsaSupported: typeof window.showDirectoryPicker === 'function',
      fsaLinked: Boolean(state.fsaHandle),
      fsaFolderName: state.fsaHandle ? state.fsaHandle.name : '',
      fsaPermission: state.fsaPermission,
      gdriveSignedIn: isGDriveSignedIn(),
      gdriveWasConnected: state.gdriveWasConnected,
      gdriveNeedsReconnect: Boolean(state.gdriveWasConnected && !isGDriveSignedIn()),
      gdriveTokenExpiry: state.gdriveTokenExpiry,
      gdriveEmail: state.gdriveEmail
    };
  }

  function isGDriveSignedIn() {
    return Boolean(state.gdriveToken && Date.now() < state.gdriveTokenExpiry - 30000);
  }

  function readLocalStorageSession() {
    try {
      const raw = localStorage.getItem(LS_SESSION_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (_) {
      return null;
    }
  }

  function saveGDriveSessionSync() {
    const payload = {
      accessToken: state.gdriveToken,
      expiry: state.gdriveTokenExpiry,
      email: state.gdriveEmail,
      connected: Boolean(state.gdriveWasConnected)
    };
    try {
      localStorage.setItem(LS_SESSION_KEY, JSON.stringify(payload));
    } catch (_) {}
    return payload;
  }

  async function saveGDriveSession() {
    const payload = saveGDriveSessionSync();
    try {
      await App.DB.setMeta('gdriveSession', payload);
    } catch (_) {}
  }

  async function clearGDriveSession() {
    try {
      localStorage.removeItem(LS_SESSION_KEY);
    } catch (_) {}
    try {
      await App.DB.deleteOne('meta', 'gdriveSession');
    } catch (_) {}
  }

  function applyRestoredSession(savedSession) {
    if (!savedSession || !savedSession.connected) return;
    state.gdriveWasConnected = true;
    if (savedSession.email) state.gdriveEmail = savedSession.email;
    const exp = Number(savedSession.expiry || 0);
    if (savedSession.accessToken && exp > Date.now() + 30000 && exp > state.gdriveTokenExpiry) {
      state.gdriveToken = savedSession.accessToken;
      state.gdriveTokenExpiry = exp;
    }
  }

  // Restore synchronously on script load so the UI never flickers "Not signed in" on refresh
  applyRestoredSession(readLocalStorageSession());

  // ---------- Helpers for Blob <-> DataURL ----------
  function dataUrlToBlob(dataUrl) {
    const parts = String(dataUrl).split(',');
    const mimeMatch = parts[0].match(/:(.*?);/);
    const mime = mimeMatch ? mimeMatch[1] : 'image/jpeg';
    const bstr = atob(parts[1] || '');
    let n = bstr.length;
    const u8 = new Uint8Array(n);
    while (n--) u8[n] = bstr.charCodeAt(n);
    return new Blob([u8], { type: mime });
  }

  function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  }

  // ---------- Initialization ----------
  async function init() {
    // 0. Restore persisted Google Drive session FIRST (localStorage + IndexedDB)
    applyRestoredSession(readLocalStorageSession());
    try {
      const idbSession = await App.DB.getMeta('gdriveSession', null);
      applyRestoredSession(idbSession);
    } catch (_) {}

    const savedLastSync = await App.DB.getMeta('lastSyncAt', null);
    if (savedLastSync) state.lastSyncAt = savedLastSync;
    emitStatus();

    // 1. Probe local companion server (only on localhost to avoid wasted 404 latency on GitHub Pages/Netlify)
    const isLocalHost =
      window.location.hostname === 'localhost' ||
      window.location.hostname === '127.0.0.1';
    if (isLocalHost && (window.location.protocol === 'http:' || window.location.protocol === 'https:')) {
      try {
        const res = await fetch('./api/health', { cache: 'no-store' });
        if (res.ok) {
          const info = await res.json();
          if (info && info.ok) {
            state.localServerAvailable = true;
            state.localServerDataDir = info.dataDir || 'data/';
          }
        }
      } catch (_) {
        state.localServerAvailable = false;
      }
    }

    // 2. Restore saved File System Access folder handle if available
    if (typeof window.showDirectoryPicker === 'function') {
      try {
        const handle = await App.DB.getMeta('fsaDirHandle', null);
        if (handle && typeof handle.queryPermission === 'function') {
          state.fsaHandle = handle;
          state.fsaPermission = await handle.queryPermission({ mode: 'readwrite' });
        }
      } catch (_) {
        state.fsaHandle = null;
        state.fsaPermission = 'none';
      }
    }

    // Auto-sync on coming back online
    window.addEventListener('online', () => {
      emitStatus();
      if (state.pendingChanges && getActiveMode() !== 'local-browser') {
        syncNow({ silent: true });
      }
    });
    window.addEventListener('offline', () => emitStatus());

    emitStatus();

    // Perform initial pull/merge if local server, granted FSA folder, or restored Drive session is ready
    if (
      state.localServerAvailable ||
      (state.fsaHandle && state.fsaPermission === 'granted') ||
      (isGDriveSignedIn() && navigator.onLine)
    ) {
      return syncNow({ silent: true });
    }
    return { merged: false };
  }

  // ---------- Debounced Auto-Sync Scheduler ----------
  async function scheduleAutoSync() {
    state.pendingChanges = true;
    emitStatus();

    const settings = await App.DB.getSettings();
    if (!settings.autoSync) return;

    const mode = getActiveMode();
    if (mode === 'local-browser') return;

    clearTimeout(state.syncTimer);
    const delay = mode === 'gdrive-cloud' ? 2200 : 700;
    state.syncTimer = setTimeout(() => {
      syncNow({ silent: true });
    }, delay);
  }

  // ---------- MODE 1: Local Companion Server (G:\My Drive\...\data\) ----------
  async function syncLocalServer() {
    // 1. Pull remote JSON and merge
    let mergeResult = { merged: false };
    const getResp = await fetch('./api/data', { cache: 'no-store' });
    if (getResp.ok) {
      const text = await getResp.text();
      if (text && text.trim() && text.trim() !== '{}') {
        try {
          const remoteData = JSON.parse(text);
          mergeResult = await App.DB.mergeDataset(remoteData);
        } catch (err) {
          console.warn('Local server data parse warning:', err);
        }
      }
    }

    // 2. Push merged JSON back to local Google Drive folder
    const mergedPayload = await App.DB.exportDataset({ includeReceipts: false });
    const putResp = await fetch('./api/data', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(mergedPayload, null, 2)
    });
    if (!putResp.ok) {
      throw new Error(`Local save failed (HTTP ${putResp.status})`);
    }

    // 3. Sync receipts directory incrementally
    try {
      const listResp = await fetch('./api/receipts', { cache: 'no-store' });
      const serverIds = new Set(listResp.ok ? ((await listResp.json()).ids || []) : []);
      const localReceipts = await App.DB.getAll('receipts');
      const localMap = new Map(localReceipts.map((r) => [r.id, r]));

      // Upload local receipts not yet on disk
      for (const r of localReceipts) {
        if (r.deletedAt) continue;
        if (!serverIds.has(r.id) && r.dataUrl) {
          const blob = dataUrlToBlob(r.dataUrl);
          await fetch(`./api/receipts/${encodeURIComponent(r.id)}`, {
            method: 'PUT',
            headers: { 'Content-Type': blob.type || 'image/jpeg' },
            body: blob
          });
        }
      }

      // Download receipts on disk referenced by active expenses but missing in IndexedDB
      const activeExpenses = (await App.DB.getAll('expenses')).filter((e) => !e.deletedAt);
      const neededIds = new Set();
      activeExpenses.forEach((e) => (e.receiptIds || []).forEach((id) => neededIds.add(id)));

      for (const id of neededIds) {
        if (!localMap.has(id) && serverIds.has(id)) {
          const rResp = await fetch(`./api/receipts/${encodeURIComponent(id)}`, { cache: 'no-store' });
          if (rResp.ok) {
            const blob = await rResp.blob();
            const dataUrl = await blobToDataUrl(blob);
            const thumbUrl = App.Receipts ? await App.Receipts.createThumbFromDataUrl(dataUrl) : dataUrl;
            await App.DB.putOne('receipts', {
              id,
              mimeType: blob.type || 'image/jpeg',
              dataUrl,
              thumbUrl,
              size: blob.size,
              createdAt: Date.now(),
              updatedAt: Date.now()
            });
            mergeResult.merged = true;
          }
        }
      }
    } catch (err) {
      console.warn('Receipt sync warning (local server):', err);
    }

    return mergeResult;
  }

  // ---------- MODE 2: Browser File System Access API (Chrome/Edge G:\My Drive folder) ----------
  async function linkFSAFolder() {
    if (typeof window.showDirectoryPicker !== 'function') {
      throw new Error('Your browser does not support direct folder linking. Use Chrome/Edge on desktop, or use Google Drive Cloud Sync / Local Launcher.');
    }
    const handle = await window.showDirectoryPicker({
      id: 'expense-notes-gdrive',
      mode: 'readwrite'
    });
    state.fsaHandle = handle;
    state.fsaPermission = 'granted';
    await App.DB.setMeta('fsaDirHandle', handle);
    emitStatus();
    return syncNow();
  }

  async function reconnectFSAFolder() {
    if (!state.fsaHandle) return linkFSAFolder();
    const perm = await state.fsaHandle.requestPermission({ mode: 'readwrite' });
    state.fsaPermission = perm;
    emitStatus();
    if (perm === 'granted') {
      return syncNow();
    }
    throw new Error('Folder permission was not granted.');
  }

  async function unlinkFSAFolder() {
    state.fsaHandle = null;
    state.fsaPermission = 'none';
    await App.DB.deleteOne('meta', 'fsaDirHandle');
    emitStatus();
  }

  async function syncFSAFolder() {
    if (!state.fsaHandle) throw new Error('No folder linked');
    const perm = await state.fsaHandle.queryPermission({ mode: 'readwrite' });
    state.fsaPermission = perm;
    if (perm !== 'granted') {
      throw new Error('Click "Reconnect Folder" to resume saving to your Google Drive folder.');
    }

    let mergeResult = { merged: false };

    // 1. Read existing expense-notes.json if present
    try {
      const fileHandle = await state.fsaHandle.getFileHandle(DATA_FILENAME, { create: false });
      const file = await fileHandle.getFile();
      const text = await file.text();
      if (text && text.trim()) {
        mergeResult = await App.DB.mergeDataset(JSON.parse(text));
      }
    } catch (_) {
      // File does not exist yet — will be created below
    }

    // 2. Write merged dataset back
    const mergedPayload = await App.DB.exportDataset({ includeReceipts: false });
    const outHandle = await state.fsaHandle.getFileHandle(DATA_FILENAME, { create: true });
    const writable = await outHandle.createWritable();
    await writable.write(JSON.stringify(mergedPayload, null, 2));
    await writable.close();

    // 3. Sync receipts/ subfolder
    try {
      const receiptsDir = await state.fsaHandle.getDirectoryHandle(RECEIPTS_SUBFOLDER, { create: true });
      const diskFiles = new Map();
      for await (const [name, entry] of receiptsDir.entries()) {
        if (entry.kind === 'file') {
          diskFiles.set(name.replace(/\.[^.]+$/, ''), entry);
        }
      }

      const localReceipts = await App.DB.getAll('receipts');
      const localMap = new Map(localReceipts.map((r) => [r.id, r]));

      for (const r of localReceipts) {
        if (r.deletedAt || !r.dataUrl) continue;
        if (!diskFiles.has(r.id)) {
          const blob = dataUrlToBlob(r.dataUrl);
          const fh = await receiptsDir.getFileHandle(`${r.id}.jpg`, { create: true });
          const w = await fh.createWritable();
          await w.write(blob);
          await w.close();
        }
      }

      const activeExpenses = (await App.DB.getAll('expenses')).filter((e) => !e.deletedAt);
      const neededIds = new Set();
      activeExpenses.forEach((e) => (e.receiptIds || []).forEach((id) => neededIds.add(id)));

      for (const id of neededIds) {
        if (!localMap.has(id) && diskFiles.has(id)) {
          const fh = diskFiles.get(id);
          const file = await fh.getFile();
          const dataUrl = await blobToDataUrl(file);
          const thumbUrl = App.Receipts ? await App.Receipts.createThumbFromDataUrl(dataUrl) : dataUrl;
          await App.DB.putOne('receipts', {
            id,
            mimeType: file.type || 'image/jpeg',
            dataUrl,
            thumbUrl,
            size: file.size,
            createdAt: Date.now(),
            updatedAt: Date.now()
          });
          mergeResult.merged = true;
        }
      }
    } catch (err) {
      console.warn('FSA receipt sync warning:', err);
    }

    return mergeResult;
  }

  // ---------- MODE 3: Google Drive Cloud API v3 (Phone + Desktop) ----------
  function loadGoogleIdentityScript() {
    if (window.google && window.google.accounts && window.google.accounts.oauth2) {
      state.gisLoaded = true;
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const existing = document.querySelector('script[data-gis="true"]');
      if (existing) {
        existing.addEventListener('load', () => { state.gisLoaded = true; resolve(); });
        existing.addEventListener('error', () => reject(new Error('Failed to load Google Sign-In script. Check your internet connection.')));
        return;
      }
      const script = document.createElement('script');
      script.src = 'https://accounts.google.com/gsi/client';
      script.async = true;
      script.defer = true;
      script.dataset.gis = 'true';
      script.onload = () => { state.gisLoaded = true; resolve(); };
      script.onerror = () => reject(new Error('Failed to load Google Identity Services. Are you online?'));
      document.head.appendChild(script);
    });
  }

  async function signInGDrive(clientId, { forceConsent = false } = {}) {
    if (!navigator.onLine) {
      throw new Error('You are currently offline. Connect to the internet to sign in with Google.');
    }
    if (window.location.protocol === 'file:') {
      throw new Error('Google Sign-In requires running over http://localhost (via Start Expense Notes.command / .bat) or https:// hosting.');
    }
    const trimmed = String(clientId || '').trim();
    if (!trimmed || !trimmed.includes('.apps.googleusercontent.com')) {
      throw new Error('Please paste a valid Google OAuth Client ID first (see the 2-Minute Setup Guide below).');
    }

    await loadGoogleIdentityScript();

    const requestToken = (promptMode) =>
      new Promise((resolve, reject) => {
        const config = {
          client_id: trimmed,
          scope: DRIVE_SCOPE,
          callback: async (resp) => {
            if (resp.error) {
              const err = new Error(resp.error_description || resp.error);
              err.oauthError = resp.error;
              reject(err);
              return;
            }
            state.gdriveToken = resp.access_token;
            state.gdriveTokenExpiry = Date.now() + (Number(resp.expires_in) || 3500) * 1000;
            state.gdriveWasConnected = true;
            if (!state.gdriveEmail) state.gdriveEmail = 'Connected to Google Drive';
            // Persist immediately BEFORE fetching user profile so even an instant refresh keeps the session
            saveGDriveSessionSync();
            emitStatus();
            try {
              const about = await gdriveFetch('https://www.googleapis.com/drive/v3/about?fields=user(emailAddress,displayName)');
              if (about && about.user && about.user.emailAddress) {
                state.gdriveEmail = about.user.emailAddress;
              }
            } catch (_) {}
            await saveGDriveSession();
            emitStatus();
            resolve();
          },
          error_callback: (err) => {
            reject(new Error((err && err.message) || 'Google Sign-In popup was closed or blocked.'));
          }
        };
        if (state.gdriveEmail && state.gdriveEmail.includes('@')) {
          config.hint = state.gdriveEmail;
        }
        const tokenClient = window.google.accounts.oauth2.initTokenClient(config);
        tokenClient.requestAccessToken({ prompt: promptMode });
      });

    // If user already signed in before, use prompt:'' (quick refresh without repeating consent screen)
    const initialPrompt = forceConsent || !state.gdriveWasConnected ? 'consent' : '';
    try {
      return await requestToken(initialPrompt);
    } catch (err) {
      if (
        initialPrompt === '' &&
        ['consent_required', 'interaction_required', 'login_required'].includes(err.oauthError)
      ) {
        state.gdriveWasConnected = false;
        return await requestToken('consent');
      }
      throw err;
    }
  }

  async function signOutGDrive() {
    if (state.gdriveToken && window.google && window.google.accounts && window.google.accounts.oauth2) {
      try {
        window.google.accounts.oauth2.revoke(state.gdriveToken);
      } catch (_) {}
    }
    state.gdriveToken = null;
    state.gdriveTokenExpiry = 0;
    state.gdriveEmail = '';
    state.gdriveWasConnected = false;
    await clearGDriveSession();
    emitStatus();
  }

  async function gdriveFetch(url, options = {}) {
    if (!isGDriveSignedIn()) {
      throw new Error('Google Drive session expired — tap "Reconnect Drive" (1 tap) to resume syncing.');
    }
    const headers = Object.assign({ Authorization: `Bearer ${state.gdriveToken}` }, options.headers || {});
    const resp = await fetch(url, Object.assign({}, options, { headers }));
    if (resp.status === 401) {
      state.gdriveToken = null;
      state.gdriveTokenExpiry = 0;
      await saveGDriveSession();
      emitStatus();
      throw new Error('Google Drive session expired — tap "Reconnect Drive" (1 tap) to resume syncing.');
    }
    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      throw new Error(`Google Drive API error (${resp.status}): ${errText.slice(0, 140)}`);
    }
    if (options.rawResponse) return resp;
    return resp.json();
  }

  async function gdriveFindOrCreateFolder(name, parentId = 'root') {
    const safeName = name.replace(/'/g, "\\'");
    let q = `name='${safeName}' and mimeType='application/vnd.google-apps.folder' and trashed=false`;
    if (parentId) q += ` and '${parentId}' in parents`;
    const listUrl = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id,name)&spaces=drive`;
    const res = await gdriveFetch(listUrl);
    if (res.files && res.files.length > 0) {
      return res.files[0].id;
    }

    const meta = {
      name,
      mimeType: 'application/vnd.google-apps.folder'
    };
    if (parentId && parentId !== 'root') meta.parents = [parentId];

    const created = await gdriveFetch('https://www.googleapis.com/drive/v3/files?fields=id,name', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(meta)
    });
    return created.id;
  }

  async function listGDriveFolders(parentId = 'root', searchQuery = '') {
    const trimmed = String(searchQuery || '').trim();
    let q;
    let orderBy;
    if (trimmed) {
      const safe = trimmed.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
      q = `name contains '${safe}' and mimeType='application/vnd.google-apps.folder' and trashed=false`;
      orderBy = 'modifiedTime desc';
    } else {
      const pid = parentId || 'root';
      q = `'${pid}' in parents and mimeType='application/vnd.google-apps.folder' and trashed=false`;
      orderBy = 'name';
    }
    const url =
      `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}` +
      `&fields=files(id,name,parents)&orderBy=${encodeURIComponent(orderBy)}&pageSize=100&spaces=drive`;
    const res = await gdriveFetch(url);
    return res.files || [];
  }

  async function createGDriveFolder(name, parentId = 'root') {
    const cleanName = String(name || '').trim();
    if (!cleanName) throw new Error('Please enter a folder name.');
    const meta = {
      name: cleanName,
      mimeType: 'application/vnd.google-apps.folder'
    };
    if (parentId && parentId !== 'root') {
      meta.parents = [parentId];
    }
    return gdriveFetch('https://www.googleapis.com/drive/v3/files?fields=id,name,parents', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(meta)
    });
  }

  async function resolveGDriveFolderPath(folderId) {
    if (!folderId || folderId === 'root') return 'My Drive';
    const names = [];
    let currentId = folderId;
    for (let depth = 0; depth < 8; depth++) {
      try {
        const info = await gdriveFetch(
          `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(currentId)}?fields=id,name,parents`
        );
        if (!info || !info.name) break;
        names.unshift(info.name);
        if (!info.parents || !info.parents.length) break;
        currentId = info.parents[0];
        if (currentId === 'root') break;
      } catch (_) {
        break;
      }
    }
    if (!names.length) return 'My Drive';
    if (names[0] === 'My Drive') return names.join(' / ');
    return `My Drive / ${names.join(' / ')}`;
  }

  async function resolveGDriveFolderByInput(rawInput) {
    const trimmed = String(rawInput || '').trim();
    if (!trimmed) throw new Error('Paste a Google Drive folder link or ID.');

    let folderId = '';
    const urlMatch = trimmed.match(/\/folders\/([a-zA-Z0-9_-]+)/);
    const idParamMatch = trimmed.match(/[?&]id=([a-zA-Z0-9_-]+)/);
    if (urlMatch) {
      folderId = urlMatch[1];
    } else if (idParamMatch) {
      folderId = idParamMatch[1];
    } else if (trimmed === 'root' || /^[a-zA-Z0-9_-]{10,}$/.test(trimmed)) {
      folderId = trimmed;
    } else {
      throw new Error('Could not find a Google Drive folder ID in that link.');
    }

    if (folderId === 'root') {
      return { id: 'root', name: 'My Drive', path: 'My Drive' };
    }

    const info = await gdriveFetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(folderId)}?fields=id,name,mimeType,trashed`
    );
    if (!info || info.trashed) {
      throw new Error('That Google Drive folder is in Trash or unavailable.');
    }
    if (info.mimeType !== 'application/vnd.google-apps.folder') {
      throw new Error('That link points to a file, not a folder. Please paste a folder link.');
    }
    const path = await resolveGDriveFolderPath(info.id);
    return { id: info.id, name: info.name, path };
  }

  async function gdriveFindFile(name, parentId) {
    const safeName = name.replace(/'/g, "\\'");
    const q = `name='${safeName}' and '${parentId}' in parents and trashed=false`;
    const res = await gdriveFetch(
      `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id,name,modifiedTime)&spaces=drive`
    );
    return res.files && res.files.length ? res.files[0] : null;
  }

  async function gdriveUploadMultipart(metadata, blob, fileId = null) {
    const boundary = 'expense_notes_boundary_' + Date.now();
    const metaPart =
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n` +
      JSON.stringify(metadata) +
      `\r\n--${boundary}\r\nContent-Type: ${blob.type || 'application/octet-stream'}\r\n\r\n`;
    const closePart = `\r\n--${boundary}--`;
    const body = new Blob([metaPart, blob, closePart], { type: `multipart/related; boundary=${boundary}` });

    const url = fileId
      ? `https://www.googleapis.com/upload/drive/v3/files/${fileId}?uploadType=multipart&fields=id`
      : `https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id`;

    return gdriveFetch(url, {
      method: fileId ? 'PATCH' : 'POST',
      headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
      body
    });
  }

  async function syncGDriveCloud() {
    if (!navigator.onLine) {
      throw new Error('Offline — changes saved locally and will sync when back online.');
    }
    const settings = await App.DB.getSettings();
    const folderName = (settings.gdriveFolderName || 'ExpenseNotes').trim() || 'ExpenseNotes';

    // 1. Use the user's picked Google Drive folder (or create default ExpenseNotes folder in My Drive)
    let folderId = settings.gdriveFolderId || '';
    if (folderId && folderId !== 'root') {
      try {
        const meta = await gdriveFetch(
          `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(folderId)}?fields=id,name,trashed`
        );
        if (!meta || meta.trashed) {
          throw new Error('trashed');
        }
      } catch (_) {
        throw new Error('Your selected Google Drive folder could not be found. Tap "Pick Folder" to choose a folder.');
      }
    } else if (!folderId) {
      folderId = await gdriveFindOrCreateFolder(folderName, 'root');
      await App.DB.saveSettings({
        gdriveFolderId: folderId,
        gdriveFolderPath: `My Drive / ${folderName}`
      });
    }

    // 2. Download & merge existing expense-notes.json
    let mergeResult = { merged: false };
    const existingFile = await gdriveFindFile(DATA_FILENAME, folderId);
    if (existingFile) {
      const resp = await gdriveFetch(
        `https://www.googleapis.com/drive/v3/files/${existingFile.id}?alt=media`,
        { rawResponse: true }
      );
      const text = await resp.text();
      if (text && text.trim()) {
        try {
          mergeResult = await App.DB.mergeDataset(JSON.parse(text));
        } catch (err) {
          console.warn('Cloud JSON parse warning:', err);
        }
      }
    }

    // 3. Upload merged dataset back to Google Drive
    const mergedPayload = await App.DB.exportDataset({ includeReceipts: false });
    const jsonBlob = new Blob([JSON.stringify(mergedPayload, null, 2)], { type: 'application/json' });
    if (existingFile) {
      await gdriveFetch(
        `https://www.googleapis.com/upload/drive/v3/files/${existingFile.id}?uploadType=media`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: jsonBlob
        }
      );
    } else {
      await gdriveUploadMultipart(
        { name: DATA_FILENAME, mimeType: 'application/json', parents: [folderId] },
        jsonBlob
      );
    }

    // 4. Sync receipts subfolder incrementally
    try {
      const receiptsFolderId = await gdriveFindOrCreateFolder(RECEIPTS_SUBFOLDER, folderId);
      const q = `'${receiptsFolderId}' in parents and trashed=false`;
      const listRes = await gdriveFetch(
        `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id,name)&pageSize=500`
      );
      const remoteReceipts = new Map();
      (listRes.files || []).forEach((f) => {
        remoteReceipts.set(f.name.replace(/\.[^.]+$/, ''), f.id);
      });

      const localReceipts = await App.DB.getAll('receipts');
      const localMap = new Map(localReceipts.map((r) => [r.id, r]));

      for (const r of localReceipts) {
        if (r.deletedAt || !r.dataUrl) continue;
        if (!remoteReceipts.has(r.id)) {
          const blob = dataUrlToBlob(r.dataUrl);
          await gdriveUploadMultipart(
            { name: `${r.id}.jpg`, mimeType: blob.type || 'image/jpeg', parents: [receiptsFolderId] },
            blob
          );
        }
      }

      const activeExpenses = (await App.DB.getAll('expenses')).filter((e) => !e.deletedAt);
      const neededIds = new Set();
      activeExpenses.forEach((e) => (e.receiptIds || []).forEach((id) => neededIds.add(id)));

      for (const id of neededIds) {
        if (!localMap.has(id) && remoteReceipts.has(id)) {
          const fileId = remoteReceipts.get(id);
          const rResp = await gdriveFetch(
            `https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`,
            { rawResponse: true }
          );
          const blob = await rResp.blob();
          const dataUrl = await blobToDataUrl(blob);
          const thumbUrl = App.Receipts ? await App.Receipts.createThumbFromDataUrl(dataUrl) : dataUrl;
          await App.DB.putOne('receipts', {
            id,
            mimeType: blob.type || 'image/jpeg',
            dataUrl,
            thumbUrl,
            size: blob.size,
            createdAt: Date.now(),
            updatedAt: Date.now()
          });
          mergeResult.merged = true;
        }
      }
    } catch (err) {
      console.warn('Cloud receipt sync warning:', err);
    }

    return mergeResult;
  }

  // ---------- Unified Sync Trigger ----------
  async function syncNow({ silent = false } = {}) {
    if (state.isSyncing) return { merged: false, skipped: true };

    const tasks = [];
    if (state.localServerAvailable) tasks.push({ name: 'local-server', fn: syncLocalServer });
    if (state.fsaHandle && state.fsaPermission === 'granted') tasks.push({ name: 'fsa-folder', fn: syncFSAFolder });
    if (isGDriveSignedIn()) tasks.push({ name: 'gdrive-cloud', fn: syncGDriveCloud });

    if (tasks.length === 0) {
      if (!silent) {
        throw new Error('No Google Drive target is connected yet. Link a Google Drive folder or sign in with Google below.');
      }
      return { merged: false };
    }

    state.isSyncing = true;
    state.lastError = null;
    emitStatus();

    let anyMerged = false;
    try {
      for (const task of tasks) {
        const res = await task.fn();
        if (res && res.merged) anyMerged = true;
      }
      state.lastSyncAt = new Date().toISOString();
      state.pendingChanges = false;
      await App.DB.setMeta('lastSyncAt', state.lastSyncAt);
      return { merged: anyMerged };
    } catch (err) {
      state.lastError = err.message || 'Sync failed';
      if (!silent) throw err;
      return { merged: anyMerged, error: state.lastError };
    } finally {
      state.isSyncing = false;
      emitStatus();
    }
  }

  App.DriveSync = {
    init,
    getStatus,
    onStatusChange,
    scheduleAutoSync,
    syncNow,
    linkFSAFolder,
    reconnectFSAFolder,
    unlinkFSAFolder,
    signInGDrive,
    signOutGDrive,
    listGDriveFolders,
    createGDriveFolder,
    resolveGDriveFolderPath,
    resolveGDriveFolderByInput
  };
})();
