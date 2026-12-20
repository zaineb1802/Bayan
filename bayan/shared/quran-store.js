// Bayan — Quran text cache in IndexedDB (database "bayan", store "chapters").
// Bundled chapters (Al-Fatihah + Juz' Amma) are seeded from bayan/data/quran-bundled.json;
// any other chapter is fetched once from alquran.cloud and cached.
(function (root) {
  'use strict';

  const Bayan = (root.Bayan = root.Bayan || {});
  const DB_NAME = 'bayan';
  const DB_VERSION = 1;
  const STORE = 'chapters';

  let dbPromise = null;

  function openDb() {
    if (!dbPromise) {
      dbPromise = new Promise((resolve, reject) => {
        const request = indexedDB.open(DB_NAME, DB_VERSION);
        request.onupgradeneeded = () => {
          if (!request.result.objectStoreNames.contains(STORE)) {
            request.result.createObjectStore(STORE, { keyPath: 'number' });
          }
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      dbPromise.catch(() => {
        dbPromise = null;
      });
    }
    return dbPromise;
  }

  async function tx(mode, run) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE, mode);
      const result = run(transaction.objectStore(STORE));
      transaction.oncomplete = () => resolve(result && 'result' in result ? result.result : undefined);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  }

  const get = (number) => tx('readonly', (store) => store.get(number));
  const putAll = (chapters) =>
    tx('readwrite', (store) => {
      for (const chapter of chapters) store.put(chapter);
    });
  const cachedNumbers = () => tx('readonly', (store) => store.getAllKeys());

  let bundledPromise = null;
  function loadBundled() {
    if (!bundledPromise) {
      bundledPromise = fetch(chrome.runtime.getURL('bayan/data/quran-bundled.json'))
        .then((r) => r.json())
        .then((data) => data.chapters);
      bundledPromise.catch(() => {
        bundledPromise = null;
      });
    }
    return bundledPromise;
  }

  /** Copies the bundled chapters into IndexedDB (idempotent). */
  async function seed() {
    const chapters = await loadBundled();
    await putAll(Object.values(chapters));
    return Object.keys(chapters).map(Number);
  }

  async function getChapter(number) {
    const n = Number(number);
    const cached = await get(n);
    if (cached) return cached;
    const bundled = await loadBundled();
    if (bundled[n]) {
      await seed();
      return bundled[n];
    }
    const chapter = await Bayan.QuranText.fetchChapter(n);
    await putAll([chapter]);
    return chapter;
  }

  /** Makes sure every listed chapter is available offline. Calls onProgress(done, total, number). */
  async function ensureChapters(numbers, onProgress = () => {}) {
    const have = new Set(await cachedNumbers());
    const missing = numbers.filter((n) => !have.has(n));
    const failed = [];
    for (const [i, n] of missing.entries()) {
      try {
        await getChapter(n);
      } catch (error) {
        failed.push({ number: n, error: error.message });
      }
      onProgress(i + 1, missing.length, n);
    }
    return { fetched: missing.length - failed.length, failed };
  }

  Bayan.QuranStore = { seed, getChapter, ensureChapters, cachedNumbers };
})(typeof globalThis !== 'undefined' ? globalThis : self);
