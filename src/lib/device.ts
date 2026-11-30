const DEVICE_ID_STORAGE_KEY = 'bus_device_id_v1';
const DEVICE_ID_COOKIE_KEY = 'bus_device_client_id';
const DEVICE_ID_DB_NAME = 'bus_device_identity_db';
const DEVICE_ID_STORE_NAME = 'identity';
const DEVICE_ID_RECORD_KEY = 'device_id';
const WINDOW_NAME_PREFIX = 'bus_dev=';
const VALID_DEVICE_ID_REGEX = /^[a-zA-Z0-9_-]{16,128}$/;
const VALID_FINGERPRINT_REGEX = /^fp_[a-zA-Z0-9_-]{16,128}$/;

let cachedDeviceId: string | null = null;
let cachedDeviceFingerprint: string | null = null;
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

function readWindowNameDeviceId(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.name || '';
    if (!raw.includes(WINDOW_NAME_PREFIX)) return null;
    const match = raw.match(/bus_dev=([a-zA-Z0-9_-]{16,128})/);
    if (match && VALID_DEVICE_ID_REGEX.test(match[1])) {
      return match[1];
    }
  } catch {
    // Ignore window.name access error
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
    if (!window.name || !window.name.includes(WINDOW_NAME_PREFIX)) {
      window.name = `${WINDOW_NAME_PREFIX}${id}`;
    }
  } catch {
    // Ignore window.name restriction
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
    found = readWindowNameDeviceId();
  }

  if (!found) {
    found = generateRandomDeviceId();
  }

  cachedDeviceId = found;
  persistClientDeviceIdEverywhere(found);
  ensureDeviceIdSynced();
  return found;
}

function hashFnv1a32(input: string, seed: number): string {
  let hash = seed >>> 0;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

function getCanvasSignature(): string {
  if (typeof document === 'undefined') return 'no-doc';
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 240;
    canvas.height = 60;
    const ctx = canvas.getContext('2d');
    if (!ctx) return 'no-2d';
    ctx.textBaseline = 'top';
    ctx.font = '14px "Arial", sans-serif';
    ctx.fillStyle = '#f60';
    ctx.fillRect(100, 4, 62, 20);
    ctx.fillStyle = '#069';
    ctx.fillText('BATTLE_ULTRA_SEA_2026', 4, 8);
    ctx.fillStyle = 'rgba(102, 204, 0, 0.7)';
    ctx.fillText('LinhThach_#99', 10, 26);
    ctx.beginPath();
    ctx.arc(200, 30, 14, 0, Math.PI * 2, true);
    ctx.strokeStyle = '#38bdf8';
    ctx.stroke();
    return canvas.toDataURL();
  } catch {
    return 'canvas-err';
  }
}

function getWebGlSignature(): string {
  if (typeof document === 'undefined') return 'no-doc';
  try {
    const canvas = document.createElement('canvas');
    const gl =
      (canvas.getContext('webgl') as WebGLRenderingContext | null) ||
      (canvas.getContext('experimental-webgl') as WebGLRenderingContext | null);
    if (!gl) return 'no-gl';
    const vendor = String(gl.getParameter(gl.VENDOR) || '');
    const renderer = String(gl.getParameter(gl.RENDERER) || '');
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    const unmaskedVendor = dbg ? String(gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) || '') : '';
    const unmaskedRenderer = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || '') : '';
    return `${vendor}|${renderer}|${unmaskedVendor}|${unmaskedRenderer}`;
  } catch {
    return 'gl-err';
  }
}

export function getClientDeviceFingerprint(): string {
  if (typeof window === 'undefined') return '';
  if (cachedDeviceFingerprint && VALID_FINGERPRINT_REGEX.test(cachedDeviceFingerprint)) {
    return cachedDeviceFingerprint;
  }

  try {
    const nav = window.navigator as Navigator & { deviceMemory?: number };
    const scr = window.screen;
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    const locale = Intl.DateTimeFormat().resolvedOptions().locale || '';
    const rawTraits = [
      `plat:${nav.platform || ''}`,
      `cores:${nav.hardwareConcurrency ?? ''}`,
      `mem:${nav.deviceMemory ?? ''}`,
      `touch:${nav.maxTouchPoints ?? ''}`,
      `lang:${nav.language || ''}`,
      `langs:${Array.isArray(nav.languages) ? nav.languages.join(',') : ''}`,
      `tz:${tz}`,
      `loc:${locale}`,
      `scr:${scr?.width || 0}x${scr?.height || 0}x${scr?.colorDepth || 0}x${window.devicePixelRatio || 1}`,
      `gl:${getWebGlSignature()}`,
      `cvs:${getCanvasSignature()}`,
    ].join('||');

    const h1 = hashFnv1a32(rawTraits, 0x811c9dc5);
    const h2 = hashFnv1a32(rawTraits.split('').reverse().join(''), 0x9e3779b1);
    const h3 = hashFnv1a32(`${h1}:${rawTraits.length}:${tz}`, 0x85ebca6b);
    const fp = `fp_${h1}${h2}${h3}`;
    cachedDeviceFingerprint = fp;
    return fp;
  } catch {
    return '';
  }
}
