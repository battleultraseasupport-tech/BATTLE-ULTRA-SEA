import { getClientDeviceFingerprint, getOrCreateClientDeviceId } from './device.ts';

export function getApiBase(): string {
  const envBase =
    (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env
      ?.VITE_API_BASE || '';
  const windowBase =
    typeof window !== 'undefined'
      ? (window as Window & { __API_BASE__?: string }).__API_BASE__ || ''
      : '';
  const metaBase =
    typeof document !== 'undefined'
      ? document
          .querySelector('meta[name="api-base"]')
          ?.getAttribute('content') || ''
      : '';
  const raw = envBase || windowBase || metaBase;
  return raw.trim().replace(/\/+$/, '');
}

export function apiUrl(path: string): string {
  const normalized = path.startsWith('/') ? path : `/${path}`;
  return `${getApiBase()}${normalized}`;
}

export function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (!headers.has('X-Requested-With')) {
    headers.set('X-Requested-With', 'XMLHttpRequest');
  }
  if (!headers.has('X-Device-Id')) {
    const deviceId = getOrCreateClientDeviceId();
    if (deviceId) {
      headers.set('X-Device-Id', deviceId);
    }
  }
  if (!headers.has('X-Device-Fingerprint')) {
    const fingerprint = getClientDeviceFingerprint();
    if (fingerprint) {
      headers.set('X-Device-Fingerprint', fingerprint);
    }
  }
  return fetch(apiUrl(path), {
    ...init,
    headers,
    credentials: init.credentials ?? 'include',
    cache: init.cache ?? 'no-store',
  });
}

export async function readJsonSafe<T = Record<string, unknown>>(res: Response): Promise<T> {
  const raw = await res.text();
  if (!raw) {
    if (!res.ok) {
      if (res.status === 404 || res.status === 405) {
        throw new Error(
          `Web này chưa chạy máy chủ Node.js (/api) (HTTP ${res.status}). Hãy chạy bằng npm start hoặc cấu hình VITE_API_BASE.`
        );
      }
      throw new Error(`Máy chủ /api trả về lỗi HTTP ${res.status}.`);
    }
    return {} as T;
  }
  const trimmed = raw.trim();
  if (trimmed.startsWith('<')) {
    if (res.status >= 500) {
      throw new Error(
        `Máy chủ /api gặp lỗi nội bộ (HTTP ${res.status}). Vui lòng thử lại hoặc kiểm tra log máy chủ.`
      );
    }
    throw new Error(
      'Web này chưa chạy máy chủ Node.js (/api). Tính năng OTP và đăng nhập Gmail cần chạy kèm backend (npm start) hoặc cấu hình VITE_API_BASE.'
    );
  }
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    if (res.status === 404 || res.status === 405 || /\bnot[\s_-]?found\b/i.test(trimmed)) {
      throw new Error(
        `Web này chưa chạy máy chủ Node.js (/api) (HTTP ${res.status}). Hãy chạy bằng npm start hoặc cấu hình VITE_API_BASE.`
      );
    }
    if (res.status === 504) {
      throw new Error(
        'Máy chủ /api xử lý quá thời gian chờ (HTTP 504). Vui lòng thử lại sau vài giây.'
      );
    }
    if (res.status === 502 || res.status === 503) {
      throw new Error(
        `Máy chủ /api đang bận hoặc khởi động lại (HTTP ${res.status}). Vui lòng thử lại sau vài giây.`
      );
    }
    throw new Error(
      `Máy chủ /api phản hồi không hợp lệ (HTTP ${res.status}). Kiểm tra lại máy chủ Node.js hoặc biến VITE_API_BASE.`
    );
  }
}
