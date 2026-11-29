const DEVICE_ID_STORAGE_KEY = 'bus_device_id_v1';
const DEVICE_ID_COOKIE_KEY = 'bus_device_client_id';
const DEVICE_ID_DB_NAME = 'bus_device_identity_db';
const DEVICE_ID_STORE_NAME = 'identity';
const DEVICE_ID_RECORD_KEY = 'device_id';
const VALID_DEVICE_ID_REGEX = /^[a-zA-Z0-9_-]{16,128}$/;

let cachedDeviceId: string | null = null;
let idbSyncStarted = false;

function generateRandomDeviceId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(18);
    crypto.getRandomValues(bytes);
    return (
      'dev_' +
      Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
    );
  }
  return `dev_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 14)}${Math.random()
    .toString(36)
    .slice(2, 10)}`;
}

function readCookieDeviceId(): string | null {
  if (typeof document === 'undefined' || !document.cookie) return null;
  try {
    const parts = document.cookie.split(';');
    for (const part of parts) {
      const idx = part.indexOf('=');
      if (idx === -1) continue;
      const k = part.slice(0, idx).trim();
      if (k === DEVICE_ID_COOKIE_KEY) {
        const val = decodeURIComponent(part.slice(idx + 1).trim());
        if (VALID_DEVICE_ID_REGEX.test(val)) return val;
      }
    }
  } catch {
    // Ignore cookie read restriction
  }
  return null;
}

function persistClientDeviceIdEverywhere(id: string): void {
  if (typeof window === 'undefined' || !VALID_DEVICE_ID_REGEX.test(id)) return;
  try {
    window.localStorage.setItem(DEVICE_ID_STORAGE_KEY, id);
  } catch {
    // Ignore storage restriction
  }
  try {
    window.sessionStorage.setItem(DEVICE_ID_STORAGE_KEY, id);
  } catch {
    // Ignore storage restriction
  }
  try {
    const isHttps = window.location.protocol === 'https:';
    const parts = [
      `${DEVICE_ID_COOKIE_KEY}=${encodeURIComponent(id)}`,
      'Max-Age=31536000',
      'Path=/',
      isHttps ? 'SameSite=None; Secure' : 'SameSite=Lax',
    ];
    document.cookie = parts.join('; ');
  } catch {
    // Ignore cookie restriction
  }
}

function openDeviceDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DEVICE_ID_DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(DEVICE_ID_STORE_NAME)) {
          db.createObjectStore(DEVICE_ID_STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function readFromIndexedDb(): Promise<string | null> {
  const db = await openDeviceDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(DEVICE_ID_STORE_NAME, 'readonly');
      const store = tx.objectStore(DEVICE_ID_STORE_NAME);
      const getReq = store.get(DEVICE_ID_RECORD_KEY);
      getReq.onsuccess = () => {
        const val = typeof getReq.result === 'string' ? getReq.result.trim() : '';
        resolve(VALID_DEVICE_ID_REGEX.test(val) ? val : null);
      };
      getReq.onerror = () => resolve(null);
      tx.oncomplete = () => db.close();
      tx.onerror = () => db.close();
    } catch {
      db.close();
      resolve(null);
    }
  });
}

async function writeToIndexedDb(id: string): Promise<void> {
  const db = await openDeviceDb();
  if (!db) return;
  try {
    const tx = db.transaction(DEVICE_ID_STORE_NAME, 'readwrite');
    const store = tx.objectStore(DEVICE_ID_STORE_NAME);
    store.put(id, DEVICE_ID_RECORD_KEY);
    tx.oncomplete = () => db.close();
    tx.onerror = () => db.close();
  } catch {
    db.close();
  }
}

export function ensureDeviceIdSynced(): void {
  if (typeof window === 'undefined' || idbSyncStarted) return;
  idbSyncStarted = true;
  void (async () => {
    const fromIdb = await readFromIndexedDb();
    if (fromIdb) {
      cachedDeviceId = fromIdb;
      persistClientDeviceIdEverywhere(fromIdb);
      return;
    }
    const current = getOrCreateClientDeviceId();
    if (current) {
      await writeToIndexedDb(current);
    }
  })();
}

export function getOrCreateClientDeviceId(): string {
  if (typeof window === 'undefined') return '';
  if (cachedDeviceId && VALID_DEVICE_ID_REGEX.test(cachedDeviceId)) {
    return cachedDeviceId;
  }

  let found: string | null = null;
  try {
    const fromLocal = window.localStorage.getItem(DEVICE_ID_STORAGE_KEY)?.trim() || '';
    if (VALID_DEVICE_ID_REGEX.test(fromLocal)) found = fromLocal;
  } catch {
    // Ignore storage access error
  }

  if (!found) {
    try {
      const fromSession = window.sessionStorage.getItem(DEVICE_ID_STORAGE_KEY)?.trim() || '';
      if (VALID_DEVICE_ID_REGEX.test(fromSession)) found = fromSession;
    } catch {
      // Ignore storage access error
    }
  }

  if (!found) {
    found = readCookieDeviceId();
  }

  if (!found) {
    found = generateRandomDeviceId();
  }

  cachedDeviceId = found;
  persistClientDeviceIdEverywhere(found);
  ensureDeviceIdSynced();
  return found;
}
