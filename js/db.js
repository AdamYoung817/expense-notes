(function () {
  const App = (window.ExpenseApp = window.ExpenseApp || {});

  const DB_NAME = 'ExpenseNotesDB';
  const DB_VERSION = 1;
  const STORES = ['expenses', 'budgets', 'recurring', 'categories', 'receipts', 'meta'];

  let dbInstance = null;
  let memoryFallback = null;

  function openDB() {
    if (dbInstance) return Promise.resolve(dbInstance);
    if (!window.indexedDB) {
      memoryFallback = memoryFallback || createMemoryFallback();
      return Promise.resolve(null);
    }

    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        STORES.forEach((name) => {
          if (!db.objectStoreNames.contains(name)) {
            const keyPath = name === 'meta' ? 'key' : 'id';
            db.createObjectStore(name, { keyPath });
          }
        });
      };
      req.onsuccess = () => {
        dbInstance = req.result;
        resolve(dbInstance);
      };
      req.onerror = () => {
        console.warn('IndexedDB unavailable, falling back to memory/localStorage', req.error);
        memoryFallback = memoryFallback || createMemoryFallback();
        resolve(null);
      };
    });
  }

  function createMemoryFallback() {
    const stores = {};
    STORES.forEach((s) => (stores[s] = new Map()));
    try {
      const saved = JSON.parse(localStorage.getItem('expense_notes_fallback') || 'null');
      if (saved) {
        STORES.forEach((s) => {
          if (Array.isArray(saved[s])) {
            saved[s].forEach((item) => stores[s].set(item.key || item.id, item));
          }
        });
      }
    } catch (_) {}
    return stores;
  }

  function persistMemoryFallback() {
    if (!memoryFallback) return;
    try {
      const obj = {};
      STORES.forEach((s) => {
        if (s !== 'receipts') {
          obj[s] = Array.from(memoryFallback[s].values());
        }
      });
      localStorage.setItem('expense_notes_fallback', JSON.stringify(obj));
    } catch (_) {}
  }

  async function getAll(storeName) {
    const db = await openDB();
    if (!db) return Array.from(memoryFallback[storeName].values());
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readonly');
      const req = tx.objectStore(storeName).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  }

  async function getOne(storeName, key) {
    const db = await openDB();
    if (!db) return memoryFallback[storeName].get(key) || null;
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readonly');
      const req = tx.objectStore(storeName).get(key);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  }

  async function putOne(storeName, item) {
    const db = await openDB();
    if (!db) {
      memoryFallback[storeName].set(item.key || item.id, item);
      persistMemoryFallback();
      return item;
    }
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).put(item);
      tx.oncomplete = () => resolve(item);
      tx.onerror = () => reject(tx.error);
    });
  }

  async function putMany(storeName, items) {
    if (!items || !items.length) return;
    const db = await openDB();
    if (!db) {
      items.forEach((item) => memoryFallback[storeName].set(item.key || item.id, item));
      persistMemoryFallback();
      return;
    }
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readwrite');
      const store = tx.objectStore(storeName);
      items.forEach((item) => store.put(item));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async function deleteOne(storeName, key) {
    const db = await openDB();
    if (!db) {
      memoryFallback[storeName].delete(key);
      persistMemoryFallback();
      return;
    }
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async function clearStore(storeName) {
    const db = await openDB();
    if (!db) {
      memoryFallback[storeName].clear();
      persistMemoryFallback();
      return;
    }
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  // ---------- Meta & Settings Helpers ----------
  async function getMeta(key, defaultVal = null) {
    const rec = await getOne('meta', key);
    return rec ? rec.value : defaultVal;
  }

  async function setMeta(key, value) {
    await putOne('meta', { key, value, updatedAt: Date.now() });
  }

  async function getSettings() {
    const stored = await getMeta('settings', {});
    const merged = Object.assign({}, App.DEFAULT_SETTINGS, stored);
    merged.ratesUSD = Object.assign({}, App.DEFAULT_RATES_USD, (stored && stored.ratesUSD) || {});
    return merged;
  }

  async function saveSettings(partial) {
    const current = await getSettings();
    const next = Object.assign({}, current, partial, { updatedAt: Date.now() });
    await setMeta('settings', next);
    return next;
  }

  // Ensure default categories exist on first launch
  async function ensureSeedCategories() {
    const existing = await getAll('categories');
    if (existing.length === 0) {
      const now = 1; // low timestamp so user edits/remote edits always win
      const seeded = App.DEFAULT_CATEGORIES.map((c) => Object.assign({}, c, { isDefault: true, updatedAt: now }));
      await putMany('categories', seeded);
      return seeded;
    }
    return existing;
  }

  // ---------- Full Dataset Export & Conflict-Free Two-Way Merge ----------
  async function exportDataset({ includeReceipts = false } = {}) {
    const [expenses, budgets, recurring, categories, settings] = await Promise.all([
      getAll('expenses'),
      getAll('budgets'),
      getAll('recurring'),
      getAll('categories'),
      getSettings()
    ]);

    const payload = {
      schemaVersion: 1,
      app: 'ExpenseNotesPWA',
      exportedAt: new Date().toISOString(),
      settings: {
        baseCurrency: settings.baseCurrency,
        ratesUSD: settings.ratesUSD,
        ratesUpdatedAt: settings.ratesUpdatedAt,
        updatedAt: settings.updatedAt || 0
      },
      categories,
      expenses,
      budgets,
      recurring
    };

    if (includeReceipts) {
      const receipts = await getAll('receipts');
      payload.receipts = receipts.filter((r) => !r.deletedAt);
    }

    return payload;
  }

  // Last-write-wins merge by id + updatedAt (preserving deletedAt tombstones)
  function mergeCollection(localItems, remoteItems) {
    const map = new Map();
    let changed = false;

    for (const item of localItems || []) {
      if (item && item.id) map.set(item.id, item);
    }

    for (const rItem of remoteItems || []) {
      if (!rItem || !rItem.id) continue;
      const lItem = map.get(rItem.id);
      if (!lItem) {
        map.set(rItem.id, rItem);
        changed = true;
      } else {
        const lTime = Number(lItem.updatedAt || 0);
        const rTime = Number(rItem.updatedAt || 0);
        if (rTime > lTime) {
          map.set(rItem.id, rItem);
          changed = true;
        }
      }
    }

    return { items: Array.from(map.values()), changed };
  }

  async function mergeDataset(remoteData) {
    if (!remoteData || typeof remoteData !== 'object') {
      return { merged: false, addedExpenses: 0 };
    }

    const [localExpenses, localBudgets, localRecurring, localCategories, localReceipts, localSettings] =
      await Promise.all([
        getAll('expenses'),
        getAll('budgets'),
        getAll('recurring'),
        getAll('categories'),
        getAll('receipts'),
        getSettings()
      ]);

    const beforeActiveCount = localExpenses.filter((e) => !e.deletedAt).length;

    const mExp = mergeCollection(localExpenses, remoteData.expenses);
    const mBud = mergeCollection(localBudgets, remoteData.budgets);
    const mRec = mergeCollection(localRecurring, remoteData.recurring);
    const mCat = mergeCollection(localCategories, remoteData.categories);

    await Promise.all([
      putMany('expenses', mExp.items),
      putMany('budgets', mBud.items),
      putMany('recurring', mRec.items),
      putMany('categories', mCat.items)
    ]);

    if (Array.isArray(remoteData.receipts) && remoteData.receipts.length) {
      const mReceipts = mergeCollection(localReceipts, remoteData.receipts);
      await putMany('receipts', mReceipts.items);
    }

    if (remoteData.settings && Number(remoteData.settings.updatedAt || 0) > Number(localSettings.updatedAt || 0)) {
      await saveSettings({
        baseCurrency: remoteData.settings.baseCurrency || localSettings.baseCurrency,
        ratesUSD: Object.assign({}, localSettings.ratesUSD, remoteData.settings.ratesUSD || {}),
        ratesUpdatedAt: remoteData.settings.ratesUpdatedAt || localSettings.ratesUpdatedAt
      });
    }

    const afterActiveCount = mExp.items.filter((e) => !e.deletedAt).length;
    return {
      merged: mExp.changed || mBud.changed || mRec.changed || mCat.changed,
      addedExpenses: Math.max(0, afterActiveCount - beforeActiveCount)
    };
  }

  async function clearUserData() {
    await Promise.all([
      clearStore('expenses'),
      clearStore('budgets'),
      clearStore('recurring'),
      clearStore('receipts'),
      clearStore('categories')
    ]);
    await ensureSeedCategories();
  }

  App.DB = {
    openDB,
    getAll,
    getOne,
    putOne,
    putMany,
    deleteOne,
    clearStore,
    getMeta,
    setMeta,
    getSettings,
    saveSettings,
    ensureSeedCategories,
    exportDataset,
    mergeDataset,
    clearUserData
  };
})();
