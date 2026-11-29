export const LINH_THACH_ICON_URL =
  '/assets/aistudio/file_000000005ab482098f2b27ad1045d6a9_711b5229.png';

export const LINH_THACH_UNIT_TIERS = ['K', 'M', 'B', 'T', 'Qa', 'Qi', 'Sx', 'Sp'] as const;

// Up to < 1000Sp (999.99Sp max for finite / non-owner balances)
export const MAX_FINITE_LINH_THACH_BIGINT = 10n ** 27n - 1n;

export interface ParsedLinhThachValue {
  isInf: boolean;
  amount: bigint;
}

const SUFFIX_ZEROS: Record<string, number> = {
  k: 3,
  nghìn: 3,
  nghin: 3,
  ngàn: 3,
  ngan: 3,
  m: 6,
  tr: 6,
  triệu: 6,
  trieu: 6,
  b: 9,
  tỷ: 9,
  ty: 9,
  t: 12,
  qa: 15,
  qi: 18,
  sx: 21,
  sp: 24,
};

const DISPLAY_TIERS: ReadonlyArray<{ suffix: string; zeros: number; unit: bigint }> = [
  { suffix: 'Sp', zeros: 24, unit: 10n ** 24n },
  { suffix: 'Sx', zeros: 21, unit: 10n ** 21n },
  { suffix: 'Qi', zeros: 18, unit: 10n ** 18n },
  { suffix: 'Qa', zeros: 15, unit: 10n ** 15n },
  { suffix: 'T', zeros: 12, unit: 10n ** 12n },
  { suffix: 'B', zeros: 9, unit: 10n ** 9n },
  { suffix: 'M', zeros: 6, unit: 10n ** 6n },
  { suffix: 'K', zeros: 3, unit: 10n ** 3n },
];

export function parseLinhThachValue(raw: unknown): ParsedLinhThachValue | null {
  if (typeof raw === 'number') {
    if (raw === Infinity) {
      return { isInf: true, amount: 0n };
    }
    if (!Number.isFinite(raw) || raw < 0) return null;
    try {
      const amount = BigInt(Math.round(raw));
      if (amount < 0n || amount > MAX_FINITE_LINH_THACH_BIGINT) return null;
      return { isInf: false, amount };
    } catch {
      return null;
    }
  }

  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return null;

  const cleaned = trimmed.replace(/\s*(linh\s*thạch|linh\s*thach|lt)\s*$/i, '').trim();
  if (!cleaned) return null;

  if (
    cleaned === 'inf' ||
    cleaned === 'infinity' ||
    cleaned === '∞' ||
    cleaned === 'vô hạn' ||
    cleaned === 'vo han' ||
    cleaned === 'vô cực' ||
    cleaned === 'vo cuc'
  ) {
    return { isInf: true, amount: 0n };
  }

  const match = cleaned.match(
    /^([0-9][0-9.,\s]*)\s*(qa|qi|sx|sp|nghìn|nghin|ngàn|ngan|triệu|trieu|tr|tỷ|ty|k|m|b|t)?\s*(\d+)?$/i
  );
  if (!match) return null;

  let numStr = match[1].replace(/\s+/g, '');
  const suffix = (match[2] || '').toLowerCase();
  const trailingFraction = match[3] || '';

  if (trailingFraction && !suffix) {
    return null;
  }

  const zeros = suffix ? (SUFFIX_ZEROS[suffix] ?? -1) : 0;
  if (zeros < 0) return null;

  if (!suffix) {
    if (/^\d{1,3}(\.\d{3})+$/.test(numStr) || /^\d{1,3}(,\d{3})+$/.test(numStr)) {
      numStr = numStr.replace(/[.,]/g, '');
    } else if (!/^\d+$/.test(numStr)) {
      return null;
    }
  } else {
    if (trailingFraction) {
      if (!/^\d+$/.test(numStr)) return null;
      numStr = `${numStr}.${trailingFraction}`;
    } else if (/^\d{1,3}(\.\d{3})+$/.test(numStr) || /^\d{1,3}(,\d{3})+$/.test(numStr)) {
      numStr = numStr.replace(/[.,]/g, '');
    } else if (numStr.includes(',') && numStr.includes('.')) {
      numStr = numStr.replace(/,/g, '');
    } else {
      numStr = numStr.replace(',', '.');
    }
  }

  if (!/^\d+(\.\d+)?$/.test(numStr)) return null;

  const [intPartRaw, fracPartRaw = ''] = numStr.split('.');
  const intPart = intPartRaw.replace(/^0+(?=\d)/, '') || '0';
  const fracPart = fracPartRaw.replace(/0+$/, '');

  if (fracPart.length > zeros) {
    return null;
  }

  try {
    const scale = 10n ** BigInt(zeros);
    const wholeVal = BigInt(intPart) * scale;
    const fracVal = fracPart
      ? BigInt(fracPart.padEnd(zeros, '0'))
      : 0n;
    const total = wholeVal + fracVal;
    if (total < 0n || total > MAX_FINITE_LINH_THACH_BIGINT) {
      return null;
    }
    return { isInf: false, amount: total };
  } catch {
    return null;
  }
}

export function parseLinhThachInput(raw: unknown): number | null {
  const parsed = parseLinhThachValue(raw);
  if (!parsed || parsed.isInf) return null;
  return Number(parsed.amount);
}

export function getProfileLinhThachBigInt(profile: {
  linhThach?: number;
  linhThachExact?: string;
  linhThachInf?: boolean;
}): ParsedLinhThachValue {
  if (profile.linhThachInf) {
    return { isInf: true, amount: 0n };
  }
  if (typeof profile.linhThachExact === 'string' && /^\d+$/.test(profile.linhThachExact)) {
    return { isInf: false, amount: BigInt(profile.linhThachExact) };
  }
  const safeNum =
    typeof profile.linhThach === 'number' && Number.isFinite(profile.linhThach) && profile.linhThach >= 0
      ? Math.floor(profile.linhThach)
      : 0;
  return { isInf: false, amount: BigInt(safeNum) };
}

export function formatLinhThachFull(amount: bigint): string {
  const safe = amount < 0n ? 0n : amount;
  return safe.toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

export function formatLinhThachCompact(
  rawAmount: number | bigint | null | undefined,
  exactStr?: string,
  isInf?: boolean
): string {
  if (isInf) {
    return 'INF';
  }

  let safe = 0n;
  if (typeof exactStr === 'string' && /^\d+$/.test(exactStr)) {
    safe = BigInt(exactStr);
  } else if (typeof rawAmount === 'bigint') {
    safe = rawAmount >= 0n ? rawAmount : 0n;
  } else if (typeof rawAmount === 'number' && Number.isFinite(rawAmount) && rawAmount >= 0) {
    safe = BigInt(Math.floor(rawAmount));
  }

  if (safe < 1000n) {
    return safe.toString();
  }

  for (const tier of DISPLAY_TIERS) {
    if (safe >= tier.unit) {
      const whole = safe / tier.unit;
      const rem = safe % tier.unit;
      const hundredths = (rem * 100n) / tier.unit;
      if (hundredths === 0n) {
        return `${whole.toString()}${tier.suffix}`;
      }
      const dec = hundredths.toString().padStart(2, '0').replace(/0+$/, '');
      return `${whole.toString()}.${dec}${tier.suffix}`;
    }
  }

  return safe.toString();
}

export function formatEditableLinhThach(
  rawAmount: number | null | undefined,
  exactStr?: string,
  isInf?: boolean
): string {
  if (isInf) return 'INF';
  const current = getProfileLinhThachBigInt({
    linhThach: rawAmount ?? 0,
    linhThachExact: exactStr,
    linhThachInf: isInf,
  });
  const compact = formatLinhThachCompact(current.amount, current.amount.toString(), false);
  const reparsed = parseLinhThachValue(compact);
  if (reparsed && !reparsed.isInf && reparsed.amount === current.amount) {
    return compact;
  }
  return current.amount.toString();
}
