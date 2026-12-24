export const CARD_TEMPLATE_URL = '/assets/aistudio/download_13ac9405.png';
export const CARD_TEMPLATE_WIDTH = 1670;
export const CARD_TEMPLATE_HEIGHT = 942;

/**
 * Pixel-measured coordinates on public/assets/aistudio/download_13ac9405.png (1670x942)
 * so both the browser card preview/PNG export and the server email image match identically.
 */
export const CARD_LAYOUT = {
  // Black bar right of "SERI" (actual interior x=576..1272, y=565..648, right tip tapers after ~1235)
  serial: {
    x: 590,
    y: 565,
    w: 644,
    h: 84,
    midY: 607,
  },
  // Black bar right of "MÃ THẺ" (actual interior x=614..1272, y=726..809, right tip tapers after ~1235)
  code: {
    x: 626,
    y: 726,
    w: 608,
    h: 84,
    midY: 768,
  },
  // Bottom-right octagonal viewfinder frame (outer white border x=1386..1620, y=670..904)
  qr: {
    x: 1409,
    y: 694,
    size: 186,
  },
} as const;

export function buildCardQrPayload(serial: string, code: string): string {
  const s = String(serial || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  const c = String(code || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  return `BUSCARD:${s}:${c}`;
}

export function parseCardQrPayload(rawText: string): { serial: string; code: string } | null {
  const raw = String(rawText || '').trim();
  if (!raw) return null;

  const sanitize = (v: string, maxLen: number) =>
    v.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, maxLen);

  // 1) Compact BUSCARD:<SERIAL>:<CODE> or BUS:<SERIAL>:<CODE>
  const compactMatch = raw.match(/^BUS(?:CARD)?[:|/]([A-Z0-9]{14})[:|/]([A-Z0-9]{12})$/i);
  if (compactMatch) {
    return {
      serial: compactMatch[1].toUpperCase(),
      code: compactMatch[2].toUpperCase(),
    };
  }

  // 2) URL with query or hash query params (?s=...&c=... or ?serial=...&code=...)
  if (raw.includes('http://') || raw.includes('https://') || raw.includes('?') || raw.includes('#')) {
    const queryParts = raw.split('?').slice(1);
    for (const part of queryParts) {
      const cleaned = part.split('#')[0];
      const params = new URLSearchParams(cleaned);
      const s = sanitize(params.get('s') || params.get('serial') || '', 14);
      const c = sanitize(params.get('c') || params.get('code') || params.get('pin') || '', 12);
      if (s.length === 14 && c.length === 12) {
        return { serial: s, code: c };
      }
    }
  }

  // 3) JSON payload
  if (raw.startsWith('{') && raw.endsWith('}')) {
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const s = sanitize(String(parsed.serial || parsed.s || ''), 14);
      const c = sanitize(String(parsed.code || parsed.pin || parsed.c || ''), 12);
      if (s.length === 14 && c.length === 12) {
        return { serial: s, code: c };
      }
    } catch {
      // Fall through to regex extraction
    }
  }

  // 4) Fallback labeled extraction
  const serialMatch = raw.match(/(?:SERI|SERIAL|S)\s*[:=\-]\s*([A-Z0-9]{14})/i);
  const codeMatch = raw.match(/(?:MA|MÃ|CODE|PIN|C)\s*[:=\-]\s*([A-Z0-9]{12})/i);
  if (serialMatch && codeMatch) {
    return {
      serial: serialMatch[1].toUpperCase(),
      code: codeMatch[1].toUpperCase(),
    };
  }

  return null;
}

export function formatCardDisplaySpacing(text: string): string {
  return String(text || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}
