import express from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import nodemailer from 'nodemailer';

const SEED_DATA_DIR = path.resolve(process.cwd(), 'data');
const TMP_DATA_DIR = path.resolve(os.tmpdir(), 'battle-ultra-sea-data');
const PUBLIC_ASSETS_DIR = path.resolve(process.cwd(), 'public', 'assets', 'aistudio');
const TICH_XANH_FILENAME = 't_ch_xanh_97c044b7.png';
const OWNER_IDENTIFIERS = new Set([
  'battleultraseasupport@gmail.com',
  'battleultraseasupport',
  'hieuchoyyyyy',
]);

const KV_KEY_PREFIX = 'bus_db_v1:';
const SESSION_SECRET_FILENAME = '.session-secret';

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
const CAPTCHA_SHAPES = ['ship', 'anchor', 'sword', 'key'] as const;
const CAPTCHA_ANGLES = [0, 45, 90, 135, 180, 225, 270, 315] as const;

const memoryDataStore = new Map<string, string>();
const pendingRemoteWrites = new Set<Promise<void>>();
let lastKvHydrationMs = 0;
let hydrationInFlight: Promise<void> | null = null;

function isDirWritable(dirPath: string): boolean {
  try {
    if (!fs.existsSync(dirPath)) {
      fs.mkdirSync(dirPath, { recursive: true });
    }
    const probe = path.resolve(dirPath, `.write-probe-${process.pid}`);
    fs.writeFileSync(probe, 'ok', 'utf8');
    fs.unlinkSync(probe);
    return true;
  } catch {
    return false;
  }
}

function resolveWritableDataDir(): string | null {
  if (!process.env.VERCEL && isDirWritable(SEED_DATA_DIR)) {
    return SEED_DATA_DIR;
  }
  if (isDirWritable(TMP_DATA_DIR)) {
    try {
      if (fs.existsSync(SEED_DATA_DIR)) {
        for (const entry of fs.readdirSync(SEED_DATA_DIR)) {
          if (!entry.endsWith('.json')) continue;
          const src = path.resolve(SEED_DATA_DIR, entry);
          const dst = path.resolve(TMP_DATA_DIR, entry);
          if (
            src.startsWith(SEED_DATA_DIR + path.sep) &&
            dst.startsWith(TMP_DATA_DIR + path.sep) &&
            !fs.existsSync(dst)
          ) {
            fs.copyFileSync(src, dst);
          }
        }
      }
    } catch (err) {
      console.error('Warning syncing seed data to tmp:', err);
    }
    return TMP_DATA_DIR;
  }
  return null;
}

const DATA_DIR = resolveWritableDataDir();

function getRemoteKvConfig(): { url: string; token: string } | null {
  const rawUrl = (
    process.env.KV_REST_API_URL ||
    process.env.UPSTASH_REDIS_REST_URL ||
    ''
  ).trim();
  const rawToken = (
    process.env.KV_REST_API_TOKEN ||
    process.env.UPSTASH_REDIS_REST_TOKEN ||
    ''
  ).trim();
  if (!rawUrl || !rawToken) return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    return { url: rawUrl.replace(/\/+$/, ''), token: rawToken };
  } catch {
    return null;
  }
}

function writeAtomicFile(dirPath: string, filename: string, content: string, mode?: number) {
  const fpath = path.resolve(dirPath, filename);
  if (!fpath.startsWith(dirPath + path.sep)) return;
  const tmpPath = path.resolve(
    dirPath,
    `.${filename}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`
  );
  if (!tmpPath.startsWith(dirPath + path.sep)) return;
  try {
    fs.writeFileSync(tmpPath, content, mode ? { encoding: 'utf8', mode } : 'utf8');
    fs.renameSync(tmpPath, fpath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup failure
    }
    throw err;
  }
}

function resolveInitialSigningSecret(): string {
  const fromEnv = process.env.SESSION_SECRET?.trim();
  if (fromEnv && fromEnv.length >= 16) {
    return fromEnv;
  }
  for (const dir of [DATA_DIR, SEED_DATA_DIR]) {
    if (!dir) continue;
    try {
      const secretPath = path.resolve(dir, SESSION_SECRET_FILENAME);
      if (secretPath.startsWith(dir + path.sep) && fs.existsSync(secretPath)) {
        const stored = fs.readFileSync(secretPath, 'utf8').trim();
        if (stored.length >= 32) {
          if (DATA_DIR && dir !== DATA_DIR) {
            try {
              writeAtomicFile(DATA_DIR, SESSION_SECRET_FILENAME, stored, 0o600);
            } catch {
              // Ignore sync warning
            }
          }
          return stored;
        }
      }
    } catch {
      // Continue to next source
    }
  }
  const generated = crypto.randomBytes(32).toString('hex');
  if (DATA_DIR) {
    try {
      writeAtomicFile(DATA_DIR, SESSION_SECRET_FILENAME, generated, 0o600);
    } catch (err) {
      console.error('Warning saving session secret:', err);
    }
  }
  return generated;
}

let SIGNING_SECRET = resolveInitialSigningSecret();

interface StoredUser {
  identifier: string;
  authType: 'gmail' | 'roblox';
  salt: string;
  hash: string;
  role: 'admin' | 'manager' | 'tester' | 'user';
  banned?: boolean;
  bannedAt?: string | null;
  bannedBy?: string | null;
  sessionToken?: string;
  createdAt: string;
}

interface VerificationRecord {
  key: string;
  identifier: string;
  authType: 'gmail' | 'roblox';
  status: 'verified' | 'pending';
  mode: 'instant' | '30_days';
  requestedAt: string;
  grantAt: string;
  verifiedAt: string | null;
  emailSent: boolean;
  emailSentAt: string | null;
  grantedBy: string;
}

function isOwnerIdentifier(identifier?: string | null): boolean {
  if (!identifier) return false;
  return OWNER_IDENTIFIERS.has(identifier.trim().toLowerCase());
}

function isAdminUser(user: StoredUser | null): boolean {
  if (!user) return false;
  return isOwnerIdentifier(user.identifier) || user.role === 'admin';
}

function isContentManager(user: StoredUser | null): boolean {
  if (!user) return false;
  return isAdminUser(user) || user.role === 'manager';
}

const DEFAULT_DATA_FILES: Record<string, string> = {
  'users.json': '[]',
  'user-profiles.json': '{}',
  'registration-locks.json':
    '{"ipLocks":{},"subnetLocks":{},"deviceLocks":{},"fingerprintLocks":{}}',
  'gift-box-claims.json': '{}',
  'linh-thach-transactions.json': '[]',
  'reviews.json': '[]',
  'verifications.json': '{}',
  'notify-preferences.json': '{}',
  'portal-state.json': JSON.stringify(
    {
      announcement: {
        title: 'Bản Cập Nhật Hệ Thống Linh Thạch',
        version: 'v3.5.0',
        releaseDate: '2026-11-29',
        summary:
          'Nâng cấp hệ thống bảo mật IP, xác thực thiết bị và quản lý Linh Thạch tuyệt đối.',
        highlights: [
          'Chặn hoàn toàn tài khoản trùng IP / thiết bị (nick 2).',
          'Hệ thống thành viên hiển thị công khai chỉ hiện tên hiển thị & huy hiệu Tích Xanh.',
          'Tính năng xóa tài khoản và khôi phục dữ liệu linh hoạt.',
        ],
        interestCount: 1280,
      },
      maintenance: {
        enabled: false,
        title: 'Bảo Trì Định Kỳ Hệ Thống',
        message: 'Hệ thống đang được nâng cấp để tối ưu tốc độ giao dịch Linh Thạch.',
        startTime: '2026-11-29T02:00:00Z',
        endTime: '2026-11-29T04:00:00Z',
      },
      support: {
        recipientEmail: 'battleultraseasupport@gmail.com',
        additionalRecipientEmails: ['hieuchoyyyyy@gmail.com'],
        categories: [
          'Tố cáo tài khoản hack',
          'Báo lỗi trong game',
          'Khiếu nại',
          'Mất đồ',
          'Không thể đăng nhập',
          'Khác',
        ],
        nextTicketNumber: 1,
      },
      codes: [
        { code: 'LINHTHACH2026', reward: '500 Linh Thạch', duration: 'Vĩnh viễn' },
        { code: 'VIPOWNER999', reward: '1000 Linh Thạch', duration: 'Vĩnh viễn' },
      ],
      discordUrl: 'https://discord.gg/linhthach',
    },
    null,
    2
  ),
};

function ensureDataFiles() {
  for (const [fname, defaultVal] of Object.entries(DEFAULT_DATA_FILES)) {
    try {
      if (DATA_DIR) {
        const fpath = path.resolve(DATA_DIR, fname);
        if (!fpath.startsWith(DATA_DIR + path.sep)) continue;
        if (!fs.existsSync(fpath)) {
          fs.writeFileSync(fpath, defaultVal, 'utf8');
        }
      } else if (!memoryDataStore.has(fname)) {
        const seedPath = path.resolve(SEED_DATA_DIR, fname);
        if (seedPath.startsWith(SEED_DATA_DIR + path.sep) && fs.existsSync(seedPath)) {
          memoryDataStore.set(fname, fs.readFileSync(seedPath, 'utf8'));
        } else {
          memoryDataStore.set(fname, defaultVal);
        }
      }
    } catch (err) {
      console.error(`Warning initializing ${fname}:`, err);
    }
  }
}

ensureDataFiles();

function isCompatibleShape<T>(parsed: unknown, fallback: T): parsed is T {
  if (Array.isArray(fallback)) {
    return Array.isArray(parsed);
  }
  if (fallback !== null && typeof fallback === 'object') {
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed);
  }
  return parsed !== undefined && parsed !== null;
}

function readJson<T = any>(filename: string, fallback: T): T {
  try {
    let raw: string | undefined;
    if (DATA_DIR) {
      const fpath = path.resolve(DATA_DIR, filename);
      if (fpath.startsWith(DATA_DIR + path.sep) && fs.existsSync(fpath)) {
        raw = fs.readFileSync(fpath, 'utf8');
      }
    }
    if (raw === undefined && memoryDataStore.has(filename)) {
      raw = memoryDataStore.get(filename);
    }
    if (raw === undefined) {
      const seedPath = path.resolve(SEED_DATA_DIR, filename);
      if (seedPath.startsWith(SEED_DATA_DIR + path.sep) && fs.existsSync(seedPath)) {
        raw = fs.readFileSync(seedPath, 'utf8');
      }
    }
    if (raw === undefined) return fallback;
    const parsed = JSON.parse(raw);
    return isCompatibleShape(parsed, fallback) ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(filename: string, data: unknown) {
  const serialized = JSON.stringify(data, null, 2);
  memoryDataStore.set(filename, serialized);
  if (DATA_DIR) {
    try {
      writeAtomicFile(DATA_DIR, filename, serialized);
    } catch (err) {
      console.error(`Error writing ${filename}:`, err);
    }
  }
  const kv = getRemoteKvConfig();
  if (kv) {
    const task = (async () => {
      try {
        await fetch(`${kv.url}`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${kv.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(['SET', `${KV_KEY_PREFIX}${filename}`, serialized]),
        });
      } catch (err) {
        console.error(`Error syncing ${filename} to remote KV:`, err);
      }
    })();
    pendingRemoteWrites.add(task);
    void task.finally(() => {
      pendingRemoteWrites.delete(task);
    });
  }
}

async function flushPendingRemoteWrites(): Promise<void> {
  if (pendingRemoteWrites.size === 0) return;
  await Promise.allSettled(Array.from(pendingRemoteWrites));
}

async function ensureRemoteKvHydrated(force = false): Promise<void> {
  const kv = getRemoteKvConfig();
  if (!kv) return;
  const now = Date.now();
  if (!force && lastKvHydrationMs > 0 && now - lastKvHydrationMs < 15_000) {
    return;
  }
  if (hydrationInFlight) {
    return hydrationInFlight;
  }
  hydrationInFlight = (async () => {
    try {
      const filenames = Object.keys(DEFAULT_DATA_FILES);
      const commands: string[][] = [
        ...filenames.map((f) => ['GET', `${KV_KEY_PREFIX}${f}`]),
        ['GET', `${KV_KEY_PREFIX}session-secret`],
      ];
      const res = await fetch(`${kv.url}/pipeline`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${kv.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(commands),
      });
      if (!res.ok) return;
      const results = (await res.json()) as Array<{ result?: string | null }>;
      if (!Array.isArray(results)) return;

      const seedCommands: string[][] = [];
      for (let i = 0; i < filenames.length; i++) {
        const fname = filenames[i];
        const remoteVal = results[i]?.result;
        const fallbackParsed = JSON.parse(DEFAULT_DATA_FILES[fname]);
        if (typeof remoteVal === 'string' && remoteVal.trim()) {
          try {
            const parsed = JSON.parse(remoteVal);
            if (isCompatibleShape(parsed, fallbackParsed)) {
              memoryDataStore.set(fname, remoteVal);
              if (DATA_DIR) {
                try {
                  writeAtomicFile(DATA_DIR, fname, remoteVal);
                } catch {
                  // Ignore local cache sync failure
                }
              }
              continue;
            }
          } catch {
            // Invalid remote JSON -> re-seed from local
          }
        }
        const localData = readJson(fname, fallbackParsed);
        const serialized = JSON.stringify(localData, null, 2);
        memoryDataStore.set(fname, serialized);
        seedCommands.push(['SET', `${KV_KEY_PREFIX}${fname}`, serialized]);
      }

      const secretResult = results[filenames.length]?.result;
      const envSecret = process.env.SESSION_SECRET?.trim();
      if (!envSecret || envSecret.length < 16) {
        if (typeof secretResult === 'string' && secretResult.trim().length >= 32) {
          SIGNING_SECRET = secretResult.trim();
          if (DATA_DIR) {
            try {
              writeAtomicFile(DATA_DIR, SESSION_SECRET_FILENAME, SIGNING_SECRET, 0o600);
            } catch {
              // Ignore local secret cache failure
            }
          }
        } else {
          seedCommands.push(['SET', `${KV_KEY_PREFIX}session-secret`, SIGNING_SECRET]);
        }
      }

      if (seedCommands.length > 0) {
        await fetch(`${kv.url}/pipeline`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${kv.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(seedCommands),
        });
      }
      lastKvHydrationMs = Date.now();
    } catch (err) {
      console.error('Warning hydrating from remote KV:', err);
    } finally {
      hydrationInFlight = null;
    }
  })();
  return hydrationInFlight;
}

function safeBigInt(val: unknown): bigint {
  try {
    const s = String(val ?? '0').trim();
    if (/^\d+$/.test(s)) return BigInt(s);
    const n = Number(val);
    if (Number.isFinite(n) && n >= 0) return BigInt(Math.floor(n));
  } catch {
    // ignore malformed values
  }
  return 0n;
}

function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function hashPassword(password: string, salt: string): string {
  return crypto.pbkdf2Sync(password, salt, 10000, 64, 'sha512').toString('hex');
}

function verifyPasswordHash(password: string, salt: string, storedHash: string): boolean {
  try {
    const computed = Buffer.from(hashPassword(password, salt), 'hex');
    const target = Buffer.from(storedHash, 'hex');
    if (computed.length !== target.length) return false;
    return crypto.timingSafeEqual(computed, target);
  } catch {
    return false;
  }
}

function signSessionToken(payload: { identifier: string; authType: 'gmail' | 'roblox'; iat: number }): string {
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', SIGNING_SECRET).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

function verifySignedToken(
  token: string
): { identifier: string; authType: 'gmail' | 'roblox'; iat: number } | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [encoded, sig] = parts;
    const expectedSig = crypto.createHmac('sha256', SIGNING_SECRET).update(encoded).digest('base64url');
    const sigBuf = Buffer.from(sig);
    const expBuf = Buffer.from(expectedSig);
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return null;
    }
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (
      parsed &&
      typeof parsed.identifier === 'string' &&
      (parsed.authType === 'gmail' || parsed.authType === 'roblox')
    ) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

function getClientIp(req: express.Request): string {
  const xForwarded = req.headers['x-forwarded-for'];
  if (typeof xForwarded === 'string') {
    const parts = xForwarded.split(',');
    return parts[0].trim();
  }
  return req.socket?.remoteAddress || '127.0.0.1';
}

function getSubnet(ip: string): string {
  if (!ip) return '127.0.0';
  if (ip.includes(':')) {
    const segments = ip.split(':');
    return segments.slice(0, 4).join(':');
  }
  const parts = ip.split('.');
  if (parts.length >= 3) {
    return `${parts[0]}.${parts[1]}.${parts[2]}`;
  }
  return ip;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildSafePublicDisplayName(
  rawDisplayName: string | undefined,
  _identifier: string,
  _authType: 'gmail' | 'roblox'
): string {
  const trimmed = (rawDisplayName || '').trim();
  if (!trimmed || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
    return 'Chưa đặt tên hiển thị';
  }
  return trimmed;
}

function createSmtpTransporter() {
  const smtpUser = (process.env.SMTP_USER || '').trim();
  const smtpPass = (process.env.SMTP_PASS || '').trim();
  if (!smtpUser || !smtpPass) {
    return null;
  }
  const host = (process.env.SMTP_HOST || 'smtp.gmail.com').trim();
  const port = Number(process.env.SMTP_PORT) || 465;
  return {
    from: (process.env.SMTP_FROM || smtpUser).trim(),
    transporter: nodemailer.createTransport({
      host,
      port,
      secure: port === 465,
      auth: {
        user: smtpUser,
        pass: smtpPass,
      },
    }),
  };
}

async function sendVerifiedBadgeEmail(
  recipientEmail: string,
  safeDisplayName: string
): Promise<{ sent: boolean; note: string }> {
  const cleanRecipient = recipientEmail.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanRecipient)) {
    return {
      sent: false,
      note: 'Tài khoản không sử dụng địa chỉ Gmail nên không thể gửi email.',
    };
  }

  const smtp = createSmtpTransporter();
  if (!smtp) {
    console.log(
      `[TICH XANH EMAIL SIMULATION -> ${cleanRecipient}] Subject: Bạn Đã Được Cấp Huy Hiệu Tích Xanh Battle Ultra Sea`
    );
    return {
      sent: false,
      note: 'Chưa cấu hình SMTP_USER / SMTP_PASS trong biến môi trường nên email được ghi nhận ở chế độ demo.',
    };
  }

  const badgePath = path.resolve(PUBLIC_ASSETS_DIR, TICH_XANH_FILENAME);
  const hasBadgeFile =
    badgePath.startsWith(PUBLIC_ASSETS_DIR + path.sep) && fs.existsSync(badgePath);

  const safeNameHtml = escapeHtml(safeDisplayName || 'Thành viên BATTLE ULTRA SEA');
  const htmlBody = `
    <div style="font-family:Arial,sans-serif;background:#071222;color:#f1f5f9;padding:28px;border-radius:16px;max-width:540px;margin:0 auto;border:1px solid #38bdf8;">
      <h2 style="margin:0 0 12px 0;color:#38bdf8;font-size:20px;text-align:center;">
        Bạn Đã Được Cấp Huy Hiệu Tích Xanh Battle Ultra Sea
      </h2>
      <p style="margin:0 0 16px 0;color:#cbd5e1;font-size:14px;line-height:1.6;text-align:center;">
        Xin chúc mừng <strong>${safeNameHtml}</strong>! Tài khoản của bạn đã chính thức được cấp
        <strong>Huy Hiệu Tích Xanh Battle Ultra Sea</strong> và hiển thị công khai cho tất cả mọi người trên hệ thống.
      </p>
      ${
        hasBadgeFile
          ? `<div style="text-align:center;margin:20px 0;">
               <img src="cid:tich_xanh_battle_ultra_sea" alt="Huy Hiệu Tích Xanh Battle Ultra Sea" width="150" height="150" style="display:inline-block;object-fit:contain;" />
             </div>`
          : ''
      }
      <p style="margin:16px 0 0 0;color:#94a3b8;font-size:12px;text-align:center;">
        BATTLE ULTRA SEA · Hệ Thống Xác Minh Chính Thức
      </p>
    </div>
  `;

  try {
    await smtp.transporter.sendMail({
      from: smtp.from,
      to: cleanRecipient,
      subject: 'Bạn Đã Được Cấp Huy Hiệu Tích Xanh Battle Ultra Sea',
      text: `Xin chúc mừng ${safeDisplayName}! Bạn Đã Được Cấp Huy Hiệu Tích Xanh Battle Ultra Sea.`,
      html: htmlBody,
      attachments: hasBadgeFile
        ? [
            {
              filename: 'tich-xanh-battle-ultra-sea.png',
              path: badgePath,
              cid: 'tich_xanh_battle_ultra_sea',
            },
          ]
        : undefined,
    });
    return {
      sent: true,
      note: `Đã gửi Gmail thông báo kèm ảnh Huy Hiệu Tích Xanh tới ${cleanRecipient}.`,
    };
  } catch (err) {
    console.error('Failed to send Tích Xanh email:', err);
    return {
      sent: false,
      note: 'Lỗi gửi Gmail (kiểm tra lại cấu hình SMTP_USER / SMTP_PASS).',
    };
  }
}

async function sendOtpEmail(
  recipientEmail: string,
  subject: string,
  otp: string,
  purposeText: string
): Promise<boolean> {
  const smtp = createSmtpTransporter();
  if (!smtp) {
    console.log(`[OTP EMAIL -> ${recipientEmail}] ${subject}: ${otp}`);
    return false;
  }
  try {
    await smtp.transporter.sendMail({
      from: smtp.from,
      to: recipientEmail,
      subject,
      text: `${purposeText}\nMã OTP của bạn là: ${otp}\nMã có hiệu lực trong 5 phút.`,
      html: `
        <div style="font-family:Arial,sans-serif;background:#071222;color:#f1f5f9;padding:24px;border-radius:14px;max-width:460px;margin:0 auto;border:1px solid #f59e0b;">
          <h3 style="margin:0 0 10px 0;color:#fbbf24;">BATTLE ULTRA SEA</h3>
          <p style="margin:0 0 14px 0;font-size:14px;color:#cbd5e1;">${escapeHtml(purposeText)}</p>
          <div style="font-size:28px;font-weight:bold;letter-spacing:6px;text-align:center;background:#0d1e36;padding:14px;border-radius:10px;color:#38bdf8;">
            ${escapeHtml(otp)}
          </div>
          <p style="margin:14px 0 0 0;font-size:12px;color:#94a3b8;">Mã OTP có hiệu lực trong 5 phút.</p>
        </div>
      `,
    });
    return true;
  } catch (err) {
    console.error('Failed to send OTP email:', err);
    return false;
  }
}

let processingVerificationsPromise: Promise<void> | null = null;

async function processPendingVerifications(): Promise<void> {
  if (processingVerificationsPromise) {
    return processingVerificationsPromise;
  }

  processingVerificationsPromise = (async () => {
    try {
      const verifications = readJson<Record<string, VerificationRecord>>('verifications.json', {});
      const profiles = readJson<Record<string, any>>('user-profiles.json', {});
      const nowMs = Date.now();
      let changed = false;
      const toEmail: Array<{ key: string; rec: VerificationRecord; displayName: string }> = [];

      for (const [key, rec] of Object.entries(verifications)) {
        if (!rec) continue;
        if (rec.status === 'pending') {
          const grantMs = Date.parse(rec.grantAt);
          if (Number.isFinite(grantMs) && nowMs >= grantMs) {
            const nowIso = new Date().toISOString();
            rec.status = 'verified';
            rec.verifiedAt = nowIso;
            if (!profiles[key]) {
              profiles[key] = {
                key,
                displayName: '',
                avatarUrl: '',
                linhThach: 100,
                linhThachExact: '100',
                linhThachInf: false,
                linhThachUnlocked: true,
                giftBoxClaimed: false,
              };
            }
            profiles[key].verified = true;
            profiles[key].verifiedAt = nowIso;
            profiles[key].updatedAt = nowIso;
            changed = true;

            if (!rec.emailSent && rec.authType === 'gmail') {
              const safeName = buildSafePublicDisplayName(
                profiles[key]?.displayName,
                rec.identifier,
                rec.authType
              );
              toEmail.push({ key, rec, displayName: safeName });
            }
          }
        }
      }

      if (changed) {
        writeJson('user-profiles.json', profiles);
        writeJson('verifications.json', verifications);
      }

      for (const item of toEmail) {
        const result = await sendVerifiedBadgeEmail(item.rec.identifier, item.displayName);
        if (result.sent) {
          const latestVerifications = readJson<Record<string, VerificationRecord>>(
            'verifications.json',
            {}
          );
          if (latestVerifications[item.key]) {
            latestVerifications[item.key].emailSent = true;
            latestVerifications[item.key].emailSentAt = new Date().toISOString();
            writeJson('verifications.json', latestVerifications);
          }
        }
      }
    } catch (err) {
      console.error('Error processing pending verifications:', err);
    } finally {
      processingVerificationsPromise = null;
    }
  })();

  return processingVerificationsPromise;
}

// Background scheduler checking 30-day verifications every 60 seconds (skip on serverless)
if (!process.env.VERCEL) {
  const verificationInterval = setInterval(() => {
    void processPendingVerifications();
  }, 60_000);
  if (typeof verificationInterval.unref === 'function') {
    verificationInterval.unref();
  }
}

// In-memory OTP, Captcha, Reset-link stores
const otpStore = new Map<string, { otp: string; expiresAt: number; data?: any }>();
const captchaStore = new Map<
  string,
  { step: 1 | 2; shapeId: string; targetAngle: number; startAngle: number; expiresAt: number }
>();
const humanTokenStore = new Map<string, number>();
const resetLinkStore = new Map<
  string,
  { identifier: string; authType: 'gmail' | 'roblox'; expiresAt: string }
>();

function createCaptchaStep(step: 1 | 2, excludeShape?: string) {
  const pool = excludeShape
    ? CAPTCHA_SHAPES.filter((s) => s !== excludeShape)
    : [...CAPTCHA_SHAPES];
  const shapeId = pool[Math.floor(Math.random() * pool.length)];
  const targetAngle = CAPTCHA_ANGLES[Math.floor(Math.random() * CAPTCHA_ANGLES.length)];
  const startChoices = CAPTCHA_ANGLES.filter((a) => a !== targetAngle);
  const startAngle = startChoices[Math.floor(Math.random() * startChoices.length)];
  const challengeToken = crypto.randomBytes(16).toString('hex');
  captchaStore.set(challengeToken, {
    step,
    shapeId,
    targetAngle,
    startAngle,
    expiresAt: Date.now() + 5 * 60 * 1000,
  });
  return {
    step,
    totalSteps: 2,
    shapeId,
    targetAngle,
    startAngle,
    challengeToken,
  };
}

export function createApiApp(): express.Express {
  const app = express();
  app.set('trust proxy', 1);

  // Wrap async route handlers so rejected Promises are forwarded to Express error middleware
  for (const method of ['get', 'post', 'put', 'patch', 'delete'] as const) {
    const orig = (app as any)[method].bind(app);
    (app as any)[method] = (routePath: any, ...handlers: any[]) => {
      const wrapped = handlers.map((h) => {
        if (typeof h !== 'function' || h.length === 4) return h;
        return (req: express.Request, res: express.Response, next: express.NextFunction) => {
          try {
            const ret = h(req, res, next);
            if (ret && typeof ret.then === 'function') {
              ret.catch(next);
            }
            return ret;
          } catch (err) {
            return next(err);
          }
        };
      });
      return orig(routePath, ...wrapped);
    };
  }

  app.use(express.json({ limit: '2mb' }));

  app.use(async (req, res, next) => {
    try {
      await ensureRemoteKvHydrated();
      if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method.toUpperCase())) {
        const origJson = res.json.bind(res);
        (res as any).json = (body: any) => {
          if (pendingRemoteWrites.size === 0) {
            return origJson(body);
          }
          void flushPendingRemoteWrites()
            .catch((err) => console.error('Remote KV flush error:', err))
            .finally(() => {
              if (!res.headersSent) {
                origJson(body);
              }
            });
          return res;
        };
      }
      next();
    } catch (err) {
      next(err);
    }
  });

  // Cookie parser middleware (safe against malformed percent encoding)
  app.use((req, _res, next) => {
    const cookieHeader = req.headers.cookie;
    const cookies: Record<string, string> = {};
    if (cookieHeader) {
      cookieHeader.split(';').forEach((cookie) => {
        const idx = cookie.indexOf('=');
        if (idx > -1) {
          const k = cookie.slice(0, idx).trim();
          const v = cookie.slice(idx + 1).trim();
          if (k) {
            cookies[k] = safeDecodeURIComponent(v);
          }
        }
      });
    }
    (req as any).cookies = cookies;
    next();
  });

  function setSessionCookie(res: express.Response, req: express.Request, token: string) {
    const isHttps =
      req.secure ||
      req.headers['x-forwarded-proto'] === 'https' ||
      process.env.NODE_ENV === 'production';
    const attrs = isHttps
      ? `Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=${7 * 24 * 3600}`
      : `Path=/; HttpOnly; SameSite=Lax; Max-Age=${7 * 24 * 3600}`;
    res.setHeader('Set-Cookie', `sessionToken=${encodeURIComponent(token)}; ${attrs}`);
  }

  function clearSessionCookie(res: express.Response, req: express.Request) {
    const isHttps =
      req.secure ||
      req.headers['x-forwarded-proto'] === 'https' ||
      process.env.NODE_ENV === 'production';
    const attrs = isHttps
      ? 'Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=0'
      : 'Path=/; HttpOnly; SameSite=Lax; Max-Age=0';
    res.setHeader('Set-Cookie', `sessionToken=; ${attrs}`);
  }

  function extractTokenFromRequest(req: express.Request): string | null {
    const authHeader = req.headers.authorization;
    if (typeof authHeader === 'string' && authHeader.toLowerCase().startsWith('bearer ')) {
      const bearer = authHeader.slice(7).trim();
      if (bearer) return bearer;
    }
    const cookieToken = (req as any).cookies?.sessionToken;
    if (typeof cookieToken === 'string' && cookieToken.trim()) {
      return cookieToken.trim();
    }
    return null;
  }

  function getAuthUser(req: express.Request): { user: StoredUser; token: string } | null {
    const token = extractTokenFromRequest(req);
    if (!token) return null;
    const users = readJson<StoredUser[]>('users.json', []);
    const signed = verifySignedToken(token);
    if (signed) {
      const matched = users.find(
        (u) =>
          u.authType === signed.authType &&
          u.identifier.toLowerCase() === signed.identifier.toLowerCase()
      );
      if (matched) return { user: matched, token };
    }
    const matchedBySession = users.find((u) => u.sessionToken && u.sessionToken === token);
    if (matchedBySession) return { user: matchedBySession, token };
    return null;
  }

  function resolveRecordKey(map: Record<string, any>, rawKey: string): string {
    if (map[rawKey]) return rawKey;
    const lower = rawKey.toLowerCase();
    const matched = Object.keys(map).find((k) => k.toLowerCase() === lower);
    return matched || rawKey;
  }

  function getOrBuildProfile(user: StoredUser) {
    const profiles = readJson<Record<string, any>>('user-profiles.json', {});
    const verifications = readJson<Record<string, VerificationRecord>>('verifications.json', {});
    const rawKey = `${user.authType}:${user.identifier}`;
    const pKey = resolveRecordKey(profiles, rawKey);
    const vKey = resolveRecordKey(verifications, rawKey);
    const existing = profiles[pKey] || {
      key: rawKey,
      displayName: '',
      avatarUrl: '',
      linhThach: 100,
      linhThachExact: '100',
      linhThachInf: false,
      linhThachUnlocked: true,
      giftBoxClaimed: false,
    };
    const verRec = verifications[vKey];
    const verified = Boolean(existing.verified || verRec?.status === 'verified');
    const verifiedAt = existing.verifiedAt || verRec?.verifiedAt || null;
    return {
      ...existing,
      displayName: typeof existing.displayName === 'string' ? existing.displayName : '',
      avatarUrl: typeof existing.avatarUrl === 'string' ? existing.avatarUrl : '',
      verified,
      verifiedAt,
    };
  }

  function checkDuplicateRegistrationLock(req: express.Request): {
    blocked: boolean;
    reason: string;
    ip: string;
    subnet: string;
  } {
    const ip = getClientIp(req);
    const subnet = getSubnet(ip);
    const deviceId = ((req.headers['x-device-id'] as string) || '').trim();
    const fingerprint = ((req.headers['x-device-fingerprint'] as string) || '').trim();
    const locks = readJson('registration-locks.json', {
      ipLocks: {} as Record<string, string>,
      subnetLocks: {} as Record<string, string>,
      deviceLocks: {} as Record<string, string>,
      fingerprintLocks: {} as Record<string, string>,
    });

    const users = readJson<StoredUser[]>('users.json', []);
    const hasNonOwnerUser = users.some((u) => !isOwnerIdentifier(u.identifier));
    if (!hasNonOwnerUser && users.length === 0) {
      return { blocked: false, reason: '', ip, subnet };
    }

    if (locks.ipLocks?.[ip]) {
      return {
        blocked: true,
        reason:
          'Địa chỉ IP này đã đăng ký một tài khoản trước đó. Hệ thống chặn tạo tài khoản thứ 2 (nick 2).',
        ip,
        subnet,
      };
    }
    if (locks.subnetLocks?.[subnet]) {
      return {
        blocked: true,
        reason:
          'Dải mạng (subnet) này đã đăng ký tài khoản. Không thể tạo thêm tài khoản từ cùng mạng.',
        ip,
        subnet,
      };
    }
    if (deviceId && locks.deviceLocks?.[deviceId]) {
      return {
        blocked: true,
        reason: 'Thiết bị này đã được sử dụng để đăng ký tài khoản.',
        ip,
        subnet,
      };
    }
    if (fingerprint && locks.fingerprintLocks?.[fingerprint]) {
      return {
        blocked: true,
        reason: 'Dấu vân tay thiết bị (Fingerprint) này đã có tài khoản trên hệ thống.',
        ip,
        subnet,
      };
    }
    return { blocked: false, reason: '', ip, subnet };
  }

  function recordRegistrationLock(req: express.Request, identifier: string) {
    if (isOwnerIdentifier(identifier)) return;
    const ip = getClientIp(req);
    const subnet = getSubnet(ip);
    const deviceId = ((req.headers['x-device-id'] as string) || '').trim();
    const fingerprint = ((req.headers['x-device-fingerprint'] as string) || '').trim();
    const locks = readJson('registration-locks.json', {
      ipLocks: {} as Record<string, string>,
      subnetLocks: {} as Record<string, string>,
      deviceLocks: {} as Record<string, string>,
      fingerprintLocks: {} as Record<string, string>,
    });
    locks.ipLocks[ip] = identifier;
    locks.subnetLocks[subnet] = identifier;
    if (deviceId) locks.deviceLocks[deviceId] = identifier;
    if (fingerprint) locks.fingerprintLocks[fingerprint] = identifier;
    writeJson('registration-locks.json', locks);
  }

  // 1. Auth Status
  app.get('/api/auth/status', async (req, res) => {
    await processPendingVerifications();
    const users = readJson<StoredUser[]>('users.json', []);
    const gmailOwnerConfigured = users.some(
      (u) => u.authType === 'gmail' && isOwnerIdentifier(u.identifier)
    );
    const robloxOwnerConfigured = users.some(
      (u) => u.authType === 'roblox' && isOwnerIdentifier(u.identifier)
    );
    const regLock = checkDuplicateRegistrationLock(req);

    const auth = getAuthUser(req);
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    if (!auth) {
      return res.json({
        authenticated: false,
        user: null,
        token: null,
        gmailOwnerConfigured,
        robloxOwnerConfigured,
        registerBlocked: regLock.blocked,
        registerBlockedReason: regLock.reason || null,
      });
    }

    const { user, token } = auth;
    if (user.banned) {
      clearSessionCookie(res, req);
      return res.json({
        authenticated: false,
        banned: true,
        user: null,
        token: null,
        gmailOwnerConfigured,
        robloxOwnerConfigured,
      });
    }

    const profile = getOrBuildProfile(user);
    return res.json({
      authenticated: true,
      user: {
        identifier: user.identifier,
        authType: user.authType,
        role: user.role,
      },
      token,
      identifier: user.identifier,
      authType: user.authType,
      role: user.role,
      banned: false,
      profile,
      gmailOwnerConfigured,
      robloxOwnerConfigured,
      registerBlocked: regLock.blocked,
      registerBlockedReason: regLock.reason || null,
    });
  });

  // 2. Register Check
  app.get('/api/auth/register/check', (req, res) => {
    const regLock = checkDuplicateRegistrationLock(req);
    return res.json({
      blocked: regLock.blocked,
      reason: regLock.reason || null,
      ip: regLock.ip,
      subnet: regLock.subnet,
    });
  });

  // 3. 2-step Rotation Captcha Challenge & Verify (matches HumanVerifyBox.tsx)
  app.get('/api/auth/captcha/challenge', (_req, res) => {
    const challenge = createCaptchaStep(1);
    return res.json(challenge);
  });

  app.post('/api/auth/captcha/verify', (req, res) => {
    const { challengeToken, angle } = req.body || {};
    const record = typeof challengeToken === 'string' ? captchaStore.get(challengeToken) : null;
    if (!record || Date.now() > record.expiresAt) {
      return res.status(400).json({ error: 'Thử thách xác minh đã hết hạn. Vui lòng thử lại.' });
    }
    const normalized = ((Number(angle) % 360) + 360) % 360;
    if (normalized !== record.targetAngle) {
      captchaStore.delete(challengeToken);
      return res.status(400).json({ error: 'Hướng ảnh bên phải chưa giống bên trái. Vui lòng thử lại.' });
    }
    captchaStore.delete(challengeToken);
    if (record.step === 1) {
      const nextChallenge = createCaptchaStep(2, record.shapeId);
      return res.json({ ok: true, stepComplete: 1, nextChallenge });
    }
    const humanToken = crypto.randomBytes(20).toString('hex');
    humanTokenStore.set(humanToken, Date.now() + 10 * 60 * 1000);
    return res.json({ ok: true, humanToken });
  });

  // 4. Register Request OTP (Gmail)
  app.post('/api/auth/register/request-otp', async (req, res) => {
    const { email, identifier, password, confirmPassword } = req.body || {};
    const cleanEmail = String(email || identifier || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return res.status(400).json({ error: 'Vui lòng nhập địa chỉ Gmail hợp lệ.' });
    }
    if (!password || String(password).length < 6) {
      return res.status(400).json({ error: 'Mật khẩu phải có ít nhất 6 ký tự.' });
    }
    if (confirmPassword !== undefined && password !== confirmPassword) {
      return res.status(400).json({ error: 'Mật khẩu xác nhận không khớp.' });
    }

    const users = readJson<StoredUser[]>('users.json', []);
    if (users.some((u) => u.identifier.toLowerCase() === cleanEmail)) {
      return res.status(400).json({ error: 'Gmail này đã được đăng ký.' });
    }

    if (!isOwnerIdentifier(cleanEmail)) {
      const regLock = checkDuplicateRegistrationLock(req);
      if (regLock.blocked) {
        return res.status(403).json({ error: regLock.reason });
      }
    }

    const otp = Math.floor(100000 + Math.random() * 900000).toString();
    const otpToken = crypto.randomBytes(16).toString('hex');
    otpStore.set(`register:${otpToken}`, {
      otp,
      expiresAt: Date.now() + 5 * 60 * 1000,
      data: { email: cleanEmail, password: String(password) },
    });

    await sendOtpEmail(
      cleanEmail,
      'Mã OTP Xác Nhận Đăng Ký BATTLE ULTRA SEA',
      otp,
      'Bạn đang thực hiện đăng ký tài khoản Gmail tại BATTLE ULTRA SEA.'
    );
    return res.json({
      ok: true,
      success: true,
      otpToken,
      message: 'Đã gửi mã OTP xác thực đăng ký.',
    });
  });

  // 5. Register Verify OTP (Gmail)
  app.post('/api/auth/register/verify-otp', (req, res) => {
    const { email, otp, otpToken } = req.body || {};
    const record = otpToken ? otpStore.get(`register:${otpToken}`) : null;
    if (!record || Date.now() > record.expiresAt) {
      return res.status(400).json({ error: 'Mã OTP đã hết hạn hoặc không hợp lệ.' });
    }
    if (record.otp !== String(otp || '').trim()) {
      return res.status(400).json({ error: 'Mã OTP không chính xác.' });
    }
    const cleanEmail = String(email || record.data?.email || '').trim().toLowerCase();
    if (!cleanEmail || cleanEmail !== record.data?.email) {
      return res.status(400).json({ error: 'Email xác nhận không khớp.' });
    }

    const users = readJson<StoredUser[]>('users.json', []);
    if (users.some((u) => u.identifier.toLowerCase() === cleanEmail)) {
      return res.status(400).json({ error: 'Tài khoản này đã tồn tại trên hệ thống.' });
    }

    if (!isOwnerIdentifier(cleanEmail)) {
      const regLock = checkDuplicateRegistrationLock(req);
      if (regLock.blocked) {
        return res.status(403).json({ error: regLock.reason });
      }
    }

    otpStore.delete(`register:${otpToken}`);
    const salt = crypto.randomBytes(16).toString('hex');
    const hash = hashPassword(record.data.password, salt);
    const role: StoredUser['role'] =
      users.length === 0 || isOwnerIdentifier(cleanEmail) ? 'admin' : 'user';

    const newUser: StoredUser = {
      identifier: cleanEmail,
      authType: 'gmail',
      salt,
      hash,
      role,
      banned: false,
      createdAt: new Date().toISOString(),
    };
    users.push(newUser);
    writeJson('users.json', users);

    const profiles = readJson<Record<string, any>>('user-profiles.json', {});
    const key = `gmail:${cleanEmail}`;
    profiles[key] = {
      key,
      displayName: '',
      avatarUrl: '',
      linhThach: 100,
      linhThachExact: '100',
      linhThachInf: false,
      linhThachUnlocked: true,
      giftBoxClaimed: false,
      verified: false,
      verifiedAt: null,
      updatedAt: new Date().toISOString(),
    };
    writeJson('user-profiles.json', profiles);
    recordRegistrationLock(req, cleanEmail);

    const accountProof = crypto.randomBytes(16).toString('hex');
    return res.json({ ok: true, success: true, accountProof });
  });

  // 6. Direct Register (Roblox or fallback)
  app.post('/api/auth/register', (req, res) => {
    const { identifier, authType, password, confirmPassword } = req.body || {};
    const cleanId = String(identifier || '').trim().toLowerCase();
    const provider: 'gmail' | 'roblox' = authType === 'roblox' ? 'roblox' : 'gmail';

    if (!cleanId || !password || String(password).length < 6) {
      return res.status(400).json({ error: 'Thông tin đăng ký không hợp lệ (mật khẩu >= 6 ký tự).' });
    }
    if (confirmPassword !== undefined && password !== confirmPassword) {
      return res.status(400).json({ error: 'Mật khẩu xác nhận không khớp.' });
    }

    const users = readJson<StoredUser[]>('users.json', []);
    if (users.some((u) => u.identifier.toLowerCase() === cleanId && u.authType === provider)) {
      return res.status(400).json({ error: 'Tài khoản này đã tồn tại trên hệ thống.' });
    }

    if (!isOwnerIdentifier(cleanId)) {
      const regLock = checkDuplicateRegistrationLock(req);
      if (regLock.blocked) {
        return res.status(403).json({ error: regLock.reason });
      }
    }

    const salt = crypto.randomBytes(16).toString('hex');
    const hash = hashPassword(String(password), salt);
    const role: StoredUser['role'] =
      users.length === 0 || isOwnerIdentifier(cleanId) ? 'admin' : 'user';
    const token = signSessionToken({ identifier: cleanId, authType: provider, iat: Date.now() });

    const newUser: StoredUser = {
      identifier: cleanId,
      authType: provider,
      salt,
      hash,
      role,
      banned: false,
      sessionToken: token,
      createdAt: new Date().toISOString(),
    };
    users.push(newUser);
    writeJson('users.json', users);

    const profiles = readJson<Record<string, any>>('user-profiles.json', {});
    const key = `${provider}:${cleanId}`;
    profiles[key] = {
      key,
      displayName: '',
      avatarUrl: '',
      linhThach: 100,
      linhThachExact: '100',
      linhThachInf: false,
      linhThachUnlocked: true,
      giftBoxClaimed: false,
      verified: false,
      verifiedAt: null,
      updatedAt: new Date().toISOString(),
    };
    writeJson('user-profiles.json', profiles);
    recordRegistrationLock(req, cleanId);

    setSessionCookie(res, req, token);
    return res.json({
      ok: true,
      success: true,
      token,
      user: { identifier: cleanId, authType: provider, role },
    });
  });

  // 7. Claim Owner Account
  app.post('/api/auth/claim-owner', (req, res) => {
    const { authType, identifier, password } = req.body || {};
    const cleanId = String(identifier || '').trim().toLowerCase();
    const provider: 'gmail' | 'roblox' = authType === 'roblox' ? 'roblox' : 'gmail';

    if (!isOwnerIdentifier(cleanId)) {
      return res.status(403).json({ error: 'Chỉ tài khoản chủ sở hữu mới có quyền kích hoạt tại đây.' });
    }
    if (!password || String(password).length < 6) {
      return res.status(400).json({ error: 'Mật khẩu phải có ít nhất 6 ký tự.' });
    }

    const users = readJson<StoredUser[]>('users.json', []);
    const existing = users.find(
      (u) => u.identifier.toLowerCase() === cleanId && u.authType === provider
    );
    if (existing) {
      return res.status(400).json({ error: 'Tài khoản chủ sở hữu này đã được kích hoạt trước đó.' });
    }

    const salt = crypto.randomBytes(16).toString('hex');
    const hash = hashPassword(String(password), salt);
    const token = signSessionToken({ identifier: cleanId, authType: provider, iat: Date.now() });

    const ownerUser: StoredUser = {
      identifier: cleanId,
      authType: provider,
      salt,
      hash,
      role: 'admin',
      banned: false,
      sessionToken: token,
      createdAt: new Date().toISOString(),
    };
    users.push(ownerUser);
    writeJson('users.json', users);

    const profiles = readJson<Record<string, any>>('user-profiles.json', {});
    const key = `${provider}:${cleanId}`;
    if (!profiles[key]) {
      profiles[key] = {
        key,
        displayName: '',
        avatarUrl: '',
        linhThach: 100,
        linhThachExact: '100',
        linhThachInf: false,
        linhThachUnlocked: true,
        giftBoxClaimed: false,
        verified: false,
        verifiedAt: null,
        updatedAt: new Date().toISOString(),
      };
      writeJson('user-profiles.json', profiles);
    }

    setSessionCookie(res, req, token);
    return res.json({
      ok: true,
      token,
      user: { identifier: cleanId, authType: provider, role: 'admin' },
    });
  });

  // 8. Login
  app.post('/api/auth/login', (req, res) => {
    const { identifier, authType, password } = req.body || {};
    const cleanId = String(identifier || '').trim().toLowerCase();
    if (!cleanId || !password) {
      return res.status(400).json({ error: 'Vui lòng nhập đầy đủ thông tin đăng nhập.' });
    }
    const users = readJson<StoredUser[]>('users.json', []);
    const user = users.find((u) => {
      if (authType && u.authType !== authType) return false;
      return u.identifier.toLowerCase() === cleanId;
    });

    if (!user) {
      if (isOwnerIdentifier(cleanId)) {
        return res.status(404).json({
          needsOwnerClaim: true,
          error: 'Tài khoản chủ sở hữu chưa được kích hoạt trên máy chủ này. Hãy thiết lập mật khẩu.',
        });
      }
      return res.status(400).json({ error: 'Tài khoản không tồn tại hoặc sai mật khẩu.' });
    }
    if (user.banned) {
      return res.status(403).json({ error: 'Tài khoản của bạn đã bị khóa.' });
    }
    if (!verifyPasswordHash(String(password), user.salt, user.hash)) {
      return res.status(400).json({ error: 'Mật khẩu không chính xác.' });
    }

    const token = signSessionToken({
      identifier: user.identifier,
      authType: user.authType,
      iat: Date.now(),
    });
    user.sessionToken = token;
    writeJson('users.json', users);

    setSessionCookie(res, req, token);
    return res.json({
      ok: true,
      success: true,
      token,
      user: { identifier: user.identifier, authType: user.authType, role: user.role },
    });
  });

  // 9. Switch Session & Logout
  app.post('/api/auth/switch-session', (req, res) => {
    const auth = getAuthUser(req);
    if (!auth) {
      return res.status(401).json({ error: 'Phiên đăng nhập không hợp lệ.' });
    }
    if (auth.user.banned) {
      return res.status(403).json({ error: 'Tài khoản đã bị khóa.' });
    }
    const refreshedToken = signSessionToken({
      identifier: auth.user.identifier,
      authType: auth.user.authType,
      iat: Date.now(),
    });
    const users = readJson<StoredUser[]>('users.json', []);
    const target = users.find(
      (u) =>
        u.authType === auth.user.authType &&
        u.identifier.toLowerCase() === auth.user.identifier.toLowerCase()
    );
    if (target) {
      target.sessionToken = refreshedToken;
      writeJson('users.json', users);
    }
    setSessionCookie(res, req, refreshedToken);
    return res.json({
      token: refreshedToken,
      user: {
        identifier: auth.user.identifier,
        authType: auth.user.authType,
        role: auth.user.role,
      },
    });
  });

  app.post('/api/auth/logout', (req, res) => {
    const auth = getAuthUser(req);
    if (auth) {
      const users = readJson<StoredUser[]>('users.json', []);
      const found = users.find(
        (u) =>
          u.authType === auth.user.authType &&
          u.identifier.toLowerCase() === auth.user.identifier.toLowerCase()
      );
      if (found) {
        delete found.sessionToken;
        writeJson('users.json', users);
      }
    }
    clearSessionCookie(res, req);
    return res.json({ ok: true, success: true });
  });

  // 10. Delete Account - Request OTP & Verify
  app.post('/api/auth/delete-account/request-otp', async (req, res) => {
    const auth = getAuthUser(req);
    if (!auth) {
      return res.status(401).json({ error: 'Chưa đăng nhập.' });
    }
    const otp = Math.floor(100000 + Math.random() * 900000).toString();
    otpStore.set(`delete:${auth.user.authType}:${auth.user.identifier}`, {
      otp,
      expiresAt: Date.now() + 5 * 60 * 1000,
    });
    let emailSent = false;
    if (auth.user.authType === 'gmail') {
      emailSent = await sendOtpEmail(
        auth.user.identifier,
        'Mã OTP Xóa Tài Khoản BATTLE ULTRA SEA',
        otp,
        'Bạn đang yêu cầu xóa vĩnh viễn tài khoản của mình.'
      );
    }
    return res.json({
      ok: true,
      success: true,
      message: 'Đã gửi mã OTP xóa tài khoản.',
      ...(emailSent ? {} : { mockOtp: otp }),
    });
  });

  app.post('/api/auth/delete-account/verify', (req, res) => {
    const auth = getAuthUser(req);
    if (!auth) {
      return res.status(401).json({ error: 'Chưa đăng nhập.' });
    }
    const { otp } = req.body || {};
    const key = `delete:${auth.user.authType}:${auth.user.identifier}`;
    const record = otpStore.get(key);
    if (!record || Date.now() > record.expiresAt || record.otp !== String(otp || '').trim()) {
      return res.status(400).json({ error: 'Mã OTP không chính xác hoặc đã hết hạn.' });
    }
    otpStore.delete(key);

    let users = readJson<StoredUser[]>('users.json', []);
    users = users.filter(
      (u) =>
        !(
          u.authType === auth.user.authType &&
          u.identifier.toLowerCase() === auth.user.identifier.toLowerCase()
        )
    );
    writeJson('users.json', users);

    const rawPKey = `${auth.user.authType}:${auth.user.identifier}`;
    const profiles = readJson<Record<string, any>>('user-profiles.json', {});
    const pKey = resolveRecordKey(profiles, rawPKey);
    delete profiles[pKey];
    writeJson('user-profiles.json', profiles);

    const verifications = readJson<Record<string, VerificationRecord>>('verifications.json', {});
    const vKey = resolveRecordKey(verifications, rawPKey);
    delete verifications[vKey];
    writeJson('verifications.json', verifications);

    const locks = readJson('registration-locks.json', {
      ipLocks: {} as Record<string, string>,
      subnetLocks: {} as Record<string, string>,
      deviceLocks: {} as Record<string, string>,
      fingerprintLocks: {} as Record<string, string>,
    });
    for (const mapObj of [
      locks.ipLocks,
      locks.subnetLocks,
      locks.deviceLocks,
      locks.fingerprintLocks,
    ]) {
      for (const k of Object.keys(mapObj || {})) {
        if (mapObj[k]?.toLowerCase() === auth.user.identifier.toLowerCase()) {
          delete mapObj[k];
        }
      }
    }
    writeJson('registration-locks.json', locks);

    const giftClaims = readJson<Record<string, any>>('gift-box-claims.json', {});
    delete giftClaims[auth.user.identifier];
    delete giftClaims[pKey];
    writeJson('gift-box-claims.json', giftClaims);

    clearSessionCookie(res, req);
    return res.json({
      ok: true,
      success: true,
      message: 'Đã xóa tài khoản vĩnh viễn. Bạn có thể đăng ký lại từ đầu.',
    });
  });

  // 11. Change Password (with optional OTP)
  app.post('/api/auth/change-password/request-otp', async (req, res) => {
    const auth = getAuthUser(req);
    if (!auth) return res.status(401).json({ error: 'Unauthorized' });
    const { currentPassword, newPassword, confirmNewPassword } = req.body || {};
    if (!verifyPasswordHash(String(currentPassword || ''), auth.user.salt, auth.user.hash)) {
      return res.status(400).json({ error: 'Mật khẩu hiện tại không đúng.' });
    }
    if (!newPassword || String(newPassword).length < 6) {
      return res.status(400).json({ error: 'Mật khẩu mới phải có ít nhất 6 ký tự.' });
    }
    if (newPassword !== confirmNewPassword) {
      return res.status(400).json({ error: 'Mật khẩu xác nhận không khớp.' });
    }

    const otp = Math.floor(100000 + Math.random() * 900000).toString();
    const otpToken = crypto.randomBytes(16).toString('hex');
    otpStore.set(`pw:${otpToken}`, {
      otp,
      expiresAt: Date.now() + 5 * 60 * 1000,
      data: {
        identifier: auth.user.identifier,
        authType: auth.user.authType,
        newPassword: String(newPassword),
      },
    });
    if (auth.user.authType === 'gmail') {
      await sendOtpEmail(
        auth.user.identifier,
        'Mã OTP Đổi Mật Khẩu BATTLE ULTRA SEA',
        otp,
        'Bạn đang yêu cầu đổi mật khẩu tài khoản.'
      );
    }
    return res.json({ ok: true, otpToken });
  });

  app.post('/api/auth/change-password/verify-otp', (req, res) => {
    const auth = getAuthUser(req);
    if (!auth) return res.status(401).json({ error: 'Unauthorized' });
    const { otp, otpToken } = req.body || {};
    const record = otpToken ? otpStore.get(`pw:${otpToken}`) : null;
    if (!record || Date.now() > record.expiresAt || record.otp !== String(otp || '').trim()) {
      return res.status(400).json({ error: 'Mã OTP không chính xác hoặc đã hết hạn.' });
    }
    if (record.data?.identifier.toLowerCase() !== auth.user.identifier.toLowerCase()) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    otpStore.delete(`pw:${otpToken}`);
    const users = readJson<StoredUser[]>('users.json', []);
    const target = users.find(
      (u) =>
        u.authType === auth.user.authType &&
        u.identifier.toLowerCase() === auth.user.identifier.toLowerCase()
    );
    if (!target) return res.status(404).json({ error: 'Không tìm thấy tài khoản.' });
    const salt = crypto.randomBytes(16).toString('hex');
    target.salt = salt;
    target.hash = hashPassword(record.data.newPassword, salt);
    writeJson('users.json', users);
    return res.json({ ok: true });
  });

  app.post('/api/auth/change-password', (req, res) => {
    const auth = getAuthUser(req);
    if (!auth) return res.status(401).json({ error: 'Unauthorized' });
    const { currentPassword, newPassword, confirmNewPassword } = req.body || {};
    if (!verifyPasswordHash(String(currentPassword || ''), auth.user.salt, auth.user.hash)) {
      return res.status(400).json({ error: 'Mật khẩu hiện tại không đúng.' });
    }
    if (!newPassword || String(newPassword).length < 6 || newPassword !== confirmNewPassword) {
      return res.status(400).json({ error: 'Mật khẩu mới không hợp lệ.' });
    }
    const users = readJson<StoredUser[]>('users.json', []);
    const target = users.find(
      (u) =>
        u.authType === auth.user.authType &&
        u.identifier.toLowerCase() === auth.user.identifier.toLowerCase()
    );
    if (!target) return res.status(404).json({ error: 'Không tìm thấy tài khoản.' });
    const salt = crypto.randomBytes(16).toString('hex');
    target.salt = salt;
    target.hash = hashPassword(String(newPassword), salt);
    writeJson('users.json', users);
    return res.json({ ok: true });
  });

  // 12. Reset Password via Link
  app.get('/api/auth/reset-password/verify', (req, res) => {
    const token = String(req.query.token || '').trim();
    const record = resetLinkStore.get(token);
    if (!record || Date.now() > Date.parse(record.expiresAt)) {
      return res.status(400).json({ error: 'Đường dẫn đặt lại mật khẩu không hợp lệ hoặc đã hết hạn.' });
    }
    return res.json({
      ok: true,
      identifier: record.identifier,
      authType: record.authType,
      expiresAt: record.expiresAt,
    });
  });

  app.post('/api/auth/reset-password/confirm', (req, res) => {
    const { token, newPassword, confirmPassword } = req.body || {};
    const record = token ? resetLinkStore.get(String(token)) : null;
    if (!record || Date.now() > Date.parse(record.expiresAt)) {
      return res.status(400).json({ error: 'Đường dẫn đã hết hạn hoặc không hợp lệ.' });
    }
    if (!newPassword || String(newPassword).length < 6 || newPassword !== confirmPassword) {
      return res.status(400).json({ error: 'Mật khẩu mới không hợp lệ.' });
    }
    const users = readJson<StoredUser[]>('users.json', []);
    const target = users.find(
      (u) =>
        u.authType === record.authType &&
        u.identifier.toLowerCase() === record.identifier.toLowerCase()
    );
    if (!target) return res.status(404).json({ error: 'Không tìm thấy tài khoản.' });
    const salt = crypto.randomBytes(16).toString('hex');
    target.salt = salt;
    target.hash = hashPassword(String(newPassword), salt);
    writeJson('users.json', users);
    resetLinkStore.delete(String(token));
    return res.json({ ok: true });
  });

  // 13. Profile GET / PUT / Linh Thach / Gift Box
  app.get('/api/auth/profile', async (req, res) => {
    await processPendingVerifications();
    const auth = getAuthUser(req);
    if (!auth) return res.status(401).json({ error: 'Unauthorized' });
    const profile = getOrBuildProfile(auth.user);
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    return res.json({ ok: true, profile });
  });

  app.put('/api/auth/profile', async (req, res) => {
    await processPendingVerifications();
    const auth = getAuthUser(req);
    if (!auth) return res.status(401).json({ error: 'Unauthorized' });
    const { displayName, avatarUrl } = req.body || {};
    const profiles = readJson<Record<string, any>>('user-profiles.json', {});
    const rawKey = `${auth.user.authType}:${auth.user.identifier}`;
    const key = resolveRecordKey(profiles, rawKey);
    if (!profiles[key]) {
      profiles[key] = getOrBuildProfile(auth.user);
    }
    if (displayName !== undefined) {
      const nextName = String(displayName).trim().slice(0, 40);
      if (nextName) {
        profiles[key].displayName = nextName;
      }
    }
    if (avatarUrl !== undefined) {
      const av = String(avatarUrl);
      if (av === '' || av.startsWith('data:image/') || av.startsWith('/assets/')) {
        profiles[key].avatarUrl = av;
      }
    }
    profiles[key].updatedAt = new Date().toISOString();
    writeJson('user-profiles.json', profiles);
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    return res.json({ ok: true, profile: getOrBuildProfile(auth.user) });
  });

  const handleUpdateOwnerLinhThach: express.RequestHandler = (req, res) => {
    const auth = getAuthUser(req);
    if (!auth || !isOwnerIdentifier(auth.user.identifier)) {
      return res.status(403).json({ error: 'Chỉ Owner mới được chỉnh sửa số dư trực tiếp.' });
    }
    const { linhThach, linhThachExact, linhThachInf } = req.body || {};
    const profiles = readJson<Record<string, any>>('user-profiles.json', {});
    const rawKey = `${auth.user.authType}:${auth.user.identifier}`;
    const key = resolveRecordKey(profiles, rawKey);
    if (!profiles[key]) {
      profiles[key] = getOrBuildProfile(auth.user);
    }
    const isInfRequest =
      Boolean(linhThachInf) ||
      (typeof linhThach === 'string' && linhThach.trim().toLowerCase() === 'inf');

    if (isInfRequest) {
      profiles[key].linhThachInf = true;
      profiles[key].linhThachExact = '0';
      profiles[key].linhThach = 0;
    } else {
      const candidate =
        typeof linhThachExact === 'string' && /^\d+$/.test(linhThachExact.trim())
          ? linhThachExact.trim()
          : typeof linhThach === 'string' && /^\d+$/.test(linhThach.trim())
          ? linhThach.trim()
          : String(Math.max(0, Math.floor(Number(linhThach) || 0)));
      const safeAmount = safeBigInt(candidate);
      profiles[key].linhThachInf = false;
      profiles[key].linhThachExact = safeAmount.toString();
      profiles[key].linhThach = Number(safeAmount);
    }
    profiles[key].updatedAt = new Date().toISOString();
    writeJson('user-profiles.json', profiles);
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    return res.json({ ok: true, profile: getOrBuildProfile(auth.user) });
  };
  app.put('/api/auth/profile/linh-thach', handleUpdateOwnerLinhThach);
  app.post('/api/auth/profile/linh-thach', handleUpdateOwnerLinhThach);

  app.post('/api/auth/profile/claim-gift-box', (req, res) => {
    const auth = getAuthUser(req);
    if (!auth) return res.status(401).json({ error: 'Unauthorized' });
    const rawKey = `${auth.user.authType}:${auth.user.identifier}`;
    const profiles = readJson<Record<string, any>>('user-profiles.json', {});
    const key = resolveRecordKey(profiles, rawKey);
    const giftClaims = readJson<Record<string, any>>('gift-box-claims.json', {});
    const giftKey = resolveRecordKey(giftClaims, rawKey);
    if (profiles[key]?.giftBoxClaimed || giftClaims[giftKey]) {
      return res.status(400).json({ error: 'Bạn đã mở Hộp Quà nhận Linh Thạch trước đó rồi.' });
    }
    if (!profiles[key]) {
      profiles[key] = getOrBuildProfile(auth.user);
    }
    if (!profiles[key].linhThachInf) {
      const curExact = safeBigInt(profiles[key].linhThachExact || profiles[key].linhThach);
      const nextExact = curExact + 5n;
      profiles[key].linhThachExact = nextExact.toString();
      profiles[key].linhThach = Number(nextExact);
    }
    profiles[key].giftBoxClaimed = true;
    profiles[key].updatedAt = new Date().toISOString();
    writeJson('user-profiles.json', profiles);

    giftClaims[key] = { claimedAt: new Date().toISOString() };
    writeJson('gift-box-claims.json', giftClaims);

    const txs = readJson<any[]>('linh-thach-transactions.json', []);
    txs.unshift({
      id: crypto.randomUUID(),
      senderIdentifier: 'he-thong',
      senderAuthType: 'gmail',
      recipientIdentifier: auth.user.identifier,
      recipientAuthType: auth.user.authType,
      amount: 5,
      amountExact: '5',
      createdAt: new Date().toISOString(),
    });
    writeJson('linh-thach-transactions.json', txs);

    return res.json({
      ok: true,
      rewardedAmount: 5,
      profile: getOrBuildProfile(auth.user),
    });
  });

  // Transfer Linh Thach
  app.post('/api/auth/profile/gift', (req, res) => {
    const auth = getAuthUser(req);
    if (!auth) return res.status(401).json({ error: 'Unauthorized' });
    const { recipientIdentifier, amount, amountExact } = req.body || {};
    const cleanRecipient = String(recipientIdentifier || '').trim().toLowerCase();
    const rawAmountStr = typeof amount === 'string' ? amount.trim() : '';
    const numAmount = Number(amount);
    const rawExact =
      typeof amountExact === 'string' && /^\d+$/.test(amountExact.trim())
        ? amountExact.trim()
        : /^\d+$/.test(rawAmountStr)
        ? rawAmountStr
        : Number.isFinite(numAmount) && numAmount > 0
        ? String(Math.floor(numAmount))
        : '0';
    const transferBigInt = safeBigInt(rawExact);

    if (!cleanRecipient || transferBigInt <= 0n) {
      return res.status(400).json({ error: 'Thông tin chuyển Linh Thạch không hợp lệ.' });
    }
    if (cleanRecipient === auth.user.identifier.toLowerCase()) {
      return res.status(400).json({ error: 'Không thể tự chuyển Linh Thạch cho chính mình.' });
    }

    const profiles = readJson<Record<string, any>>('user-profiles.json', {});
    const rawSenderKey = `${auth.user.authType}:${auth.user.identifier}`;
    const senderKey = resolveRecordKey(profiles, rawSenderKey);
    const senderProfile = profiles[senderKey] || getOrBuildProfile(auth.user);
    if (!senderProfile.linhThachUnlocked) {
      return res.status(403).json({
        error:
          'Tài khoản của bạn đã bị khóa số dư Linh Thạch. Mở khóa xin vui lòng liên hệ support owner, admin trong discord.',
      });
    }

    const users = readJson<StoredUser[]>('users.json', []);
    const recipientUser = users.find((u) => u.identifier.toLowerCase() === cleanRecipient);
    if (!recipientUser) {
      return res.status(404).json({ error: 'Không tìm thấy người nhận Linh Thạch.' });
    }

    const senderCur = safeBigInt(senderProfile.linhThachExact || senderProfile.linhThach);
    if (!senderProfile.linhThachInf && senderCur < transferBigInt) {
      return res.status(400).json({ error: 'Số dư Linh Thạch không đủ để chuyển.' });
    }

    if (!senderProfile.linhThachInf) {
      const nextSender = senderCur - transferBigInt;
      senderProfile.linhThachExact = nextSender.toString();
      senderProfile.linhThach = Number(nextSender);
    }
    profiles[senderKey] = senderProfile;

    const rawRecipientKey = `${recipientUser.authType}:${recipientUser.identifier}`;
    const recipientKey = resolveRecordKey(profiles, rawRecipientKey);
    const recipientProfile = profiles[recipientKey] || getOrBuildProfile(recipientUser);
    if (!recipientProfile.linhThachInf) {
      const recCur = safeBigInt(recipientProfile.linhThachExact || recipientProfile.linhThach);
      const nextRec = recCur + transferBigInt;
      recipientProfile.linhThachExact = nextRec.toString();
      recipientProfile.linhThach = Number(nextRec);
    }
    profiles[recipientKey] = recipientProfile;
    writeJson('user-profiles.json', profiles);

    const txs = readJson<any[]>('linh-thach-transactions.json', []);
    const tx = {
      id: crypto.randomUUID(),
      senderIdentifier: auth.user.identifier,
      senderAuthType: auth.user.authType,
      recipientIdentifier: recipientUser.identifier,
      recipientAuthType: recipientUser.authType,
      amount: Number(transferBigInt),
      amountExact: transferBigInt.toString(),
      createdAt: new Date().toISOString(),
    };
    txs.unshift(tx);
    writeJson('linh-thach-transactions.json', txs);

    return res.json({
      ok: true,
      success: true,
      profile: getOrBuildProfile(auth.user),
      transaction: tx,
    });
  });

  // 14. PUBLIC MEMBERS DIRECTORY (cho tất cả mọi người, chỉ hiện tên hiển thị, KHÔNG lộ tên đăng nhập)
  app.get('/api/members/public', async (_req, res) => {
    await processPendingVerifications();
    const users = readJson<StoredUser[]>('users.json', []);
    const profiles = readJson<Record<string, any>>('user-profiles.json', {});
    const verifications = readJson<Record<string, VerificationRecord>>('verifications.json', {});

    const findRecordByKey = <T,>(map: Record<string, T>, rawKey: string): T | undefined => {
      if (map[rawKey]) return map[rawKey];
      const lower = rawKey.toLowerCase();
      const matchedKey = Object.keys(map).find((k) => k.toLowerCase() === lower);
      return matchedKey ? map[matchedKey] : undefined;
    };

    const publicMembers = users
      .filter((u) => !u.banned)
      .map((u) => {
        const key = `${u.authType}:${u.identifier}`;
        const profile = findRecordByKey(profiles, key) || {};
        const verRec = findRecordByKey(verifications, key);
        const verified = Boolean(profile.verified || verRec?.status === 'verified');
        const verifiedAt = profile.verifiedAt || verRec?.verifiedAt || null;
        const publicId = crypto
          .createHash('sha256')
          .update(`pub:${key.toLowerCase()}`)
          .digest('hex')
          .slice(0, 16);

        return {
          publicId,
          displayName: buildSafePublicDisplayName(profile.displayName, u.identifier, u.authType),
          avatarUrl: typeof profile.avatarUrl === 'string' ? profile.avatarUrl : '',
          role: u.role,
          isOwner: isOwnerIdentifier(u.identifier),
          verified,
          verifiedAt,
          createdAt: u.createdAt,
        };
      })
      .sort((a, b) => {
        if (a.verified !== b.verified) return a.verified ? -1 : 1;
        if (Boolean(a.isOwner) !== Boolean(b.isOwner)) return a.isOwner ? -1 : 1;
        return Date.parse(b.createdAt || '') - Date.parse(a.createdAt || '');
      });

    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    return res.json({ ok: true, members: publicMembers });
  });

  // 15. OWNER-ONLY VERIFICATION (Nút Xác Minh ở Profile chỉ dành cho Owner)
  app.get('/api/owner/verifications', async (req, res) => {
    const auth = getAuthUser(req);
    if (!auth || !isOwnerIdentifier(auth.user.identifier)) {
      return res.status(403).json({ error: 'Chỉ Owner mới có quyền xem quản lý xác minh.' });
    }
    await processPendingVerifications();
    const verifications = readJson<Record<string, VerificationRecord>>('verifications.json', {});
    const records = Object.values(verifications).sort(
      (a, b) => Date.parse(b.requestedAt) - Date.parse(a.requestedAt)
    );
    return res.json({ ok: true, records });
  });

  app.post('/api/owner/verifications', async (req, res) => {
    const auth = getAuthUser(req);
    if (!auth || !isOwnerIdentifier(auth.user.identifier)) {
      return res.status(403).json({ error: 'Chỉ Owner mới có quyền cấp Huy Hiệu Tích Xanh.' });
    }
    const { identifier, mode } = req.body || {};
    const cleanTarget = String(identifier || '').trim().toLowerCase();
    if (!cleanTarget) {
      return res.status(400).json({ error: 'Vui lòng nhập tên đăng nhập cần xác minh.' });
    }
    if (mode !== 'instant' && mode !== '30_days') {
      return res.status(400).json({ error: 'Chế độ xác minh không hợp lệ.' });
    }

    const users = readJson<StoredUser[]>('users.json', []);
    const targetUser = users.find((u) => u.identifier.toLowerCase() === cleanTarget);
    if (!targetUser) {
      return res.status(404).json({
        error: `Không tìm thấy tài khoản nào có tên đăng nhập "${cleanTarget}".`,
      });
    }

    const rawKey = `${targetUser.authType}:${targetUser.identifier}`;
    const verifications = readJson<Record<string, VerificationRecord>>('verifications.json', {});
    const profiles = readJson<Record<string, any>>('user-profiles.json', {});
    const vKey = resolveRecordKey(verifications, rawKey);
    const pKey = resolveRecordKey(profiles, rawKey);
    if (!profiles[pKey]) {
      profiles[pKey] = getOrBuildProfile(targetUser);
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    if (mode === 'instant') {
      const safeName = buildSafePublicDisplayName(
        profiles[pKey]?.displayName,
        targetUser.identifier,
        targetUser.authType
      );
      let emailDispatched = false;
      let emailNote = '';

      if (targetUser.authType === 'gmail') {
        const mailRes = await sendVerifiedBadgeEmail(targetUser.identifier, safeName);
        emailDispatched = mailRes.sent;
        emailNote = mailRes.note;
      }

      const record: VerificationRecord = {
        key: vKey,
        identifier: targetUser.identifier,
        authType: targetUser.authType,
        status: 'verified',
        mode: 'instant',
        requestedAt: nowIso,
        grantAt: nowIso,
        verifiedAt: nowIso,
        emailSent: emailDispatched,
        emailSentAt: emailDispatched ? nowIso : null,
        grantedBy: auth.user.identifier,
      };
      verifications[vKey] = record;
      writeJson('verifications.json', verifications);

      profiles[pKey].verified = true;
      profiles[pKey].verifiedAt = nowIso;
      profiles[pKey].updatedAt = nowIso;
      writeJson('user-profiles.json', profiles);

      return res.json({
        ok: true,
        record,
        emailDispatched,
        emailNote,
        message:
          targetUser.authType === 'gmail'
            ? `Đã xác minh liền Tích Xanh cho ${targetUser.identifier}! ${emailNote}`
            : `Đã xác minh liền Tích Xanh cho tài khoản Roblox ${targetUser.identifier} (hiển thị công khai cho tất cả mọi người).`,
      });
    }

    // 30_days mode: set pending timer for 30 days from now
    const grantAtIso = new Date(nowMs + THIRTY_DAYS_MS).toISOString();
    const record: VerificationRecord = {
      key: vKey,
      identifier: targetUser.identifier,
      authType: targetUser.authType,
      status: 'pending',
      mode: '30_days',
      requestedAt: nowIso,
      grantAt: grantAtIso,
      verifiedAt: null,
      emailSent: false,
      emailSentAt: null,
      grantedBy: auth.user.identifier,
    };
    verifications[vKey] = record;
    writeJson('verifications.json', verifications);

    // Ensure not verified yet until 30 days finish
    profiles[pKey].verified = false;
    profiles[pKey].verifiedAt = null;
    profiles[pKey].updatedAt = nowIso;
    writeJson('user-profiles.json', profiles);

    return res.json({
      ok: true,
      record,
      message: `Đã bật đếm ngược 30 Ngày xác minh cho ${targetUser.identifier}. Khi hết 30 ngày hệ thống sẽ tự động cấp Tích Xanh và gửi Gmail "Bạn Đã Được Cấp Huy Hiệu Tích Xanh Battle Ultra Sea" kèm ảnh!`,
    });
  });

  app.delete('/api/owner/verifications/:recordKey', (req, res) => {
    const auth = getAuthUser(req);
    if (!auth || !isOwnerIdentifier(auth.user.identifier)) {
      return res.status(403).json({ error: 'Chỉ Owner mới có quyền gỡ xác minh.' });
    }
    const rawRecordKey = safeDecodeURIComponent(String(req.params.recordKey || ''));
    const verifications = readJson<Record<string, VerificationRecord>>('verifications.json', {});
    const profiles = readJson<Record<string, any>>('user-profiles.json', {});
    const vKey = resolveRecordKey(verifications, rawRecordKey);
    const pKey = resolveRecordKey(profiles, rawRecordKey);
    delete verifications[vKey];
    if (profiles[pKey]) {
      profiles[pKey].verified = false;
      profiles[pKey].verifiedAt = null;
      profiles[pKey].updatedAt = new Date().toISOString();
      writeJson('user-profiles.json', profiles);
    }
    writeJson('verifications.json', verifications);
    return res.json({ ok: true });
  });

  // 16. Transactions
  app.get('/api/transactions/my', (req, res) => {
    const auth = getAuthUser(req);
    if (!auth) return res.status(401).json({ error: 'Unauthorized' });
    const txs = readJson<any[]>('linh-thach-transactions.json', []);
    const myTxs = txs.filter(
      (t) =>
        (String(t?.senderIdentifier || '').toLowerCase() === auth.user.identifier.toLowerCase() &&
          t?.senderAuthType === auth.user.authType) ||
        (String(t?.recipientIdentifier || '').toLowerCase() === auth.user.identifier.toLowerCase() &&
          t?.recipientAuthType === auth.user.authType)
    );
    return res.json({ ok: true, transactions: myTxs });
  });

  app.get('/api/transactions/all', (req, res) => {
    const auth = getAuthUser(req);
    if (!auth || !isAdminUser(auth.user)) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    const txs = readJson<any[]>('linh-thach-transactions.json', []);
    return res.json({ ok: true, transactions: txs });
  });

  // 17. Portal State / Announcements / Maintenance / Support / Codes / Discord
  app.get('/api/state', (_req, res) => {
    const state = readJson('portal-state.json', {});
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    return res.json(state);
  });

  app.put('/api/announcement', (req, res) => {
    const auth = getAuthUser(req);
    if (!auth || !isContentManager(auth.user)) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    const state = readJson<any>('portal-state.json', {});
    state.announcement = { ...state.announcement, ...req.body };
    state.updatedAt = new Date().toISOString();
    writeJson('portal-state.json', state);
    return res.json(state.announcement);
  });

  app.post('/api/announcement/interest', (req, res) => {
    const delta = req.body?.delta === -1 ? -1 : 1;
    const state = readJson<any>('portal-state.json', {});
    if (!state.announcement) state.announcement = { interestCount: 0 };
    state.announcement.interestCount = Math.max(0, (state.announcement.interestCount || 0) + delta);
    state.updatedAt = new Date().toISOString();
    writeJson('portal-state.json', state);
    return res.json({ interestCount: state.announcement.interestCount });
  });

  app.get('/api/announcement/notify-preference', (req, res) => {
    const auth = getAuthUser(req);
    if (!auth) return res.status(401).json({ error: 'Unauthorized' });
    const prefs = readJson<Record<string, boolean>>('notify-preferences.json', {});
    const key = resolveRecordKey(prefs, `${auth.user.authType}:${auth.user.identifier}`);
    return res.json({ enabled: Boolean(prefs[key]) });
  });

  app.post('/api/announcement/notify-preference', (req, res) => {
    const auth = getAuthUser(req);
    if (!auth) return res.status(401).json({ error: 'Unauthorized' });
    const prefs = readJson<Record<string, boolean>>('notify-preferences.json', {});
    const key = resolveRecordKey(prefs, `${auth.user.authType}:${auth.user.identifier}`);
    prefs[key] = Boolean(req.body?.enabled);
    writeJson('notify-preferences.json', prefs);
    return res.json({ enabled: prefs[key] });
  });

  app.put('/api/maintenance', (req, res) => {
    const auth = getAuthUser(req);
    if (!auth || !isContentManager(auth.user)) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    const state = readJson<any>('portal-state.json', {});
    state.maintenance = { ...state.maintenance, ...req.body };
    state.updatedAt = new Date().toISOString();
    writeJson('portal-state.json', state);
    return res.json(state.maintenance);
  });

  app.put('/api/support/config', (req, res) => {
    const auth = getAuthUser(req);
    if (!auth || !isAdminUser(auth.user)) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    const state = readJson<any>('portal-state.json', {});
    state.support = { ...state.support, ...req.body };
    state.updatedAt = new Date().toISOString();
    writeJson('portal-state.json', state);
    return res.json(state.support);
  });

  app.post('/api/support/request-otp', async (req, res) => {
    const { senderEmail, confirmSenderEmail } = req.body || {};
    const cleanEmail = String(senderEmail || '').trim().toLowerCase();
    if (!cleanEmail || cleanEmail !== String(confirmSenderEmail || '').trim().toLowerCase()) {
      return res.status(400).json({ error: 'Gmail xác nhận không khớp.' });
    }
    const otp = Math.floor(100000 + Math.random() * 900000).toString();
    const otpToken = crypto.randomBytes(16).toString('hex');
    otpStore.set(`support:${otpToken}`, {
      otp,
      expiresAt: Date.now() + 5 * 60 * 1000,
      data: { email: cleanEmail },
    });
    await sendOtpEmail(
      cleanEmail,
      'Mã OTP Phiếu Hỗ Trợ BATTLE ULTRA SEA',
      otp,
      'Bạn đang gửi yêu cầu hỗ trợ tại BATTLE ULTRA SEA.'
    );
    return res.json({ ok: true, otpToken });
  });

  app.post('/api/support/submit', (req, res) => {
    const { otp, otpToken } = req.body || {};
    if (otpToken) {
      const record = otpStore.get(`support:${otpToken}`);
      if (!record || Date.now() > record.expiresAt || record.otp !== String(otp || '').trim()) {
        return res.status(400).json({ error: 'Mã OTP không chính xác hoặc đã hết hạn.' });
      }
      otpStore.delete(`support:${otpToken}`);
    }
    const state = readJson<any>('portal-state.json', {});
    const ticketNum = (state.support?.nextTicketNumber || 0) + 1;
    if (!state.support) state.support = { nextTicketNumber: ticketNum, categories: [] };
    state.support.nextTicketNumber = ticketNum;
    state.updatedAt = new Date().toISOString();
    writeJson('portal-state.json', state);
    const ticketCode = `TICKET-${String(ticketNum).padStart(7, '0')}`;
    return res.json({ ok: true, ticketCode, emailDispatched: false });
  });

  app.put('/api/codes', (req, res) => {
    const auth = getAuthUser(req);
    if (!auth || !isContentManager(auth.user)) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    const state = readJson<any>('portal-state.json', {});
    state.codes = Array.isArray(req.body?.codes) ? req.body.codes : [];
    state.updatedAt = new Date().toISOString();
    writeJson('portal-state.json', state);
    return res.json({ ok: true, codes: state.codes });
  });

  app.put('/api/discord-link', (req, res) => {
    const auth = getAuthUser(req);
    if (!auth || !isContentManager(auth.user)) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    const state = readJson<any>('portal-state.json', {});
    state.discordUrl = String(req.body?.discordUrl || '').trim();
    state.updatedAt = new Date().toISOString();
    writeJson('portal-state.json', state);
    return res.json({ ok: true, discordUrl: state.discordUrl });
  });

  // 18. Donate / Nạp Linh Thạch & Card Recharge
  app.get('/api/donate/leaderboard', (_req, res) => {
    return res.json([]);
  });

  app.post('/api/donate/card', (req, res) => {
    const auth = getAuthUser(req);
    if (!auth) {
      return res.status(401).json({ error: 'Bạn cần đăng nhập để nạp thẻ và cộng Linh Thạch vào tài khoản.' });
    }
    const { cardType, amount, serial, pin } = req.body || {};
    const cleanType = String(cardType || '').trim();
    const cleanAmount = Number(amount) || 0;
    const cleanSerial = String(serial || '').trim();
    const cleanPin = String(pin || '').trim();

    if (!['zing', 'garena', 'viettel'].includes(cleanType.toLowerCase())) {
      return res.status(400).json({ error: 'Loại thẻ không hợp lệ. Vui lòng chọn Zing, Garena hoặc Viettel.' });
    }
    if (cleanAmount < 10000) {
      return res.status(400).json({ error: 'Mệnh giá thẻ tối thiểu là 10.000 VNĐ.' });
    }
    if (!cleanSerial || !cleanPin) {
      return res.status(400).json({ error: 'Vui lòng nhập đầy đủ Số seri và Mã thẻ.' });
    }

    const linhThachAdded = Math.floor(cleanAmount / 1000);
    const cardTypeName = cleanType.toUpperCase();
    const formattedMoney = cleanAmount.toLocaleString('vi-VN') + ' VNĐ';
    const noteText = `Đã Nạp ${cardTypeName} ${formattedMoney} Đã Cộng Vào Tài Khoản ${linhThachAdded} Linh Thạch`;

    // 1. Update user profile balance
    const profiles = readJson<Record<string, any>>('user-profiles.json', {});
    const pKey = resolveRecordKey(profiles, `${auth.user.authType}:${auth.user.identifier}`);
    if (!profiles[pKey]) {
      profiles[pKey] = {
        authType: auth.user.authType,
        identifier: auth.user.identifier,
        linhThach: 0,
        linhThachExact: '0',
        linhThachInf: false,
        linhThachUnlocked: true,
      };
    }
    const profile = profiles[pKey];
    if (!profile.linhThachInf) {
      const curExact = safeBigInt(profile.linhThachExact || profile.linhThach || 0);
      const nextExact = curExact + BigInt(linhThachAdded);
      profile.linhThachExact = nextExact.toString();
      profile.linhThach = Number(nextExact);
      writeJson('user-profiles.json', profiles);
    }

    // 2. Record transaction
    const txs = readJson<any[]>('linh-thach-transactions.json', []);
    const newTx = {
      id: crypto.randomUUID(),
      type: 'card_recharge',
      cardType: cardTypeName,
      cardAmount: cleanAmount,
      amount: linhThachAdded,
      amountExact: linhThachAdded.toString(),
      senderIdentifier: 'Hệ Thống',
      senderAuthType: 'system',
      recipientIdentifier: auth.user.identifier,
      recipientAuthType: auth.user.authType,
      note: noteText,
      serial: cleanSerial.slice(0, 4) + '******',
      createdAt: new Date().toISOString(),
    };
    txs.unshift(newTx);
    writeJson('linh-thach-transactions.json', txs);

    return res.json({
      ok: true,
      message: noteText,
      transaction: newTx,
      profile: getOrBuildProfile(auth.user),
    });
  });

  app.get('/api/reviews', async (_req, res) => {
    await processPendingVerifications();
    const reviews = readJson<any[]>('reviews.json', []);
    const verifications = readJson<Record<string, VerificationRecord>>('verifications.json', {});
    const profiles = readJson<Record<string, any>>('user-profiles.json', {});
    const enriched = reviews.map((r) => {
      const rawK = `${r.authorAuthType}:${r.authorIdentifier}`;
      const pKey = resolveRecordKey(profiles, rawK);
      const vKey = resolveRecordKey(verifications, rawK);
      const isVerified = Boolean(profiles[pKey]?.verified || verifications[vKey]?.status === 'verified');
      return {
        ...r,
        authorVerified: isVerified,
      };
    });
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    return res.json({ ok: true, reviews: enriched });
  });

  app.post('/api/reviews', (req, res) => {
    const auth = getAuthUser(req);
    if (!auth) return res.status(401).json({ error: 'Bạn cần đăng nhập để đánh giá.' });
    const { rating, comment } = req.body || {};
    const numRating = Number(rating);
    const cleanComment = String(comment || '').trim().slice(0, 1000);
    if (!Number.isFinite(numRating) || numRating < 0.5 || numRating > 5 || !cleanComment) {
      return res.status(400).json({ error: 'Nội dung đánh giá hoặc số sao không hợp lệ.' });
    }
    const profile = getOrBuildProfile(auth.user);
    const review = {
      id: crypto.randomUUID(),
      rating: numRating,
      comment: cleanComment,
      authorIdentifier: auth.user.identifier,
      authorAuthType: auth.user.authType,
      authorRole: auth.user.role,
      isOwner: isOwnerIdentifier(auth.user.identifier),
      authorVerified: Boolean(profile.verified),
      createdAt: new Date().toISOString(),
    };
    const reviews = readJson<any[]>('reviews.json', []);
    reviews.unshift(review);
    writeJson('reviews.json', reviews);
    return res.json({ ok: true, review });
  });

  app.delete('/api/reviews/:id', (req, res) => {
    const auth = getAuthUser(req);
    if (!auth) return res.status(401).json({ error: 'Unauthorized' });
    const id = String(req.params.id || '');
    const reviews = readJson<any[]>('reviews.json', []);
    const target = reviews.find((r) => r.id === id);
    if (!target) return res.status(404).json({ error: 'Không tìm thấy đánh giá.' });
    const isAuthor =
      target.authorAuthType === auth.user.authType &&
      String(target.authorIdentifier || '').toLowerCase() === auth.user.identifier.toLowerCase();
    if (!isAuthor && !isAdminUser(auth.user)) {
      return res.status(403).json({ error: 'Bạn không có quyền xóa đánh giá này.' });
    }
    writeJson(
      'reviews.json',
      reviews.filter((r) => r.id !== id)
    );
    return res.json({ ok: true });
  });

  // 19. Admin Users Management (Owner & Admin only)
  app.get('/api/admin/users', async (req, res) => {
    const auth = getAuthUser(req);
    if (!auth || !isAdminUser(auth.user)) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    await processPendingVerifications();
    const users = readJson<StoredUser[]>('users.json', []);
    const result = users.map((u) => {
      const p = getOrBuildProfile(u);
      return {
        identifier: u.identifier,
        authType: u.authType,
        role: u.role,
        isOwner: isOwnerIdentifier(u.identifier),
        banned: Boolean(u.banned),
        bannedAt: u.bannedAt || null,
        bannedBy: u.bannedBy || null,
        linhThachUnlocked: p.linhThachUnlocked !== false,
        linhThach: p.linhThach ?? 0,
        linhThachExact: p.linhThachExact ?? '0',
        linhThachInf: Boolean(p.linhThachInf),
        verified: Boolean(p.verified),
        createdAt: u.createdAt,
      };
    });
    return res.json(result);
  });

  app.post('/api/admin/users/lookup', (req, res) => {
    const auth = getAuthUser(req);
    if (!auth || !isAdminUser(auth.user)) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    const { identifier, authType } = req.body || {};
    const cleanId = String(identifier || '').trim().toLowerCase();
    const users = readJson<StoredUser[]>('users.json', []);
    const target = users.find((u) => {
      if (authType && authType !== 'auto' && u.authType !== authType) return false;
      return u.identifier.toLowerCase() === cleanId;
    });
    if (!target) {
      return res.status(404).json({ error: 'Không tìm thấy tài khoản trên hệ thống.' });
    }
    return res.json({
      ok: true,
      user: {
        identifier: target.identifier,
        authType: target.authType,
        role: target.role,
        isOwner: isOwnerIdentifier(target.identifier),
        banned: Boolean(target.banned),
        bannedAt: target.bannedAt || null,
        createdAt: target.createdAt,
        passwordHash: target.hash,
      },
    });
  });

  app.post('/api/admin/users/verify-password', (req, res) => {
    const auth = getAuthUser(req);
    if (!auth || !isAdminUser(auth.user)) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    const { identifier, authType, candidatePassword } = req.body || {};
    const cleanId = String(identifier || '').trim().toLowerCase();
    const users = readJson<StoredUser[]>('users.json', []);
    const target = users.find(
      (u) => (!authType || u.authType === authType) && u.identifier.toLowerCase() === cleanId
    );
    if (!target) return res.status(404).json({ error: 'Không tìm thấy tài khoản.' });
    const candidateHash = hashPassword(String(candidatePassword || ''), target.salt);
    const matched = verifyPasswordHash(String(candidatePassword || ''), target.salt, target.hash);
    return res.json({ ok: true, matched, candidateHash });
  });

  app.post('/api/admin/users/create-reset-link', (req, res) => {
    const auth = getAuthUser(req);
    if (!auth || !isAdminUser(auth.user)) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    const { identifier, authType, recipientEmail } = req.body || {};
    const cleanId = String(identifier || '').trim().toLowerCase();
    const users = readJson<StoredUser[]>('users.json', []);
    const target = users.find(
      (u) => (!authType || u.authType === authType) && u.identifier.toLowerCase() === cleanId
    );
    if (!target) return res.status(404).json({ error: 'Không tìm thấy tài khoản.' });
    const token = crypto.randomBytes(24).toString('hex');
    const expiresAt = new Date(Date.now() + 30 * 60 * 1000).toISOString();
    resetLinkStore.set(token, {
      identifier: target.identifier,
      authType: target.authType,
      expiresAt,
    });
    const baseUrl = `${req.protocol}://${req.get('host')}`;
    const resetUrl = `${baseUrl}/#/reset-password?token=${encodeURIComponent(token)}`;
    return res.json({
      ok: true,
      resetUrl,
      recipientEmail: recipientEmail || target.identifier,
      expiresAt,
      emailDispatched: false,
    });
  });

  const handleAdminResetPassword: express.RequestHandler = (req, res) => {
    const auth = getAuthUser(req);
    if (!auth || !isAdminUser(auth.user)) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    const { identifier, authType, newPassword } = req.body || {};
    const cleanId = String(identifier || '').trim().toLowerCase();
    if (!newPassword || String(newPassword).length < 6) {
      return res.status(400).json({ error: 'Mật khẩu mới phải có ít nhất 6 ký tự.' });
    }
    const users = readJson<StoredUser[]>('users.json', []);
    const target = users.find(
      (u) => (!authType || u.authType === authType) && u.identifier.toLowerCase() === cleanId
    );
    if (!target) return res.status(404).json({ error: 'Không tìm thấy tài khoản.' });
    const salt = crypto.randomBytes(16).toString('hex');
    target.salt = salt;
    target.hash = hashPassword(String(newPassword), salt);
    writeJson('users.json', users);
    return res.json({ ok: true });
  };
  app.put('/api/admin/users/reset-password', handleAdminResetPassword);
  app.post('/api/admin/users/reset-password', handleAdminResetPassword);

  const handleUpdateRole: express.RequestHandler = (req, res) => {
    const auth = getAuthUser(req);
    if (!auth || !isOwnerIdentifier(auth.user.identifier)) {
      return res.status(403).json({ error: 'Chỉ Owner mới có quyền thay đổi vai trò.' });
    }
    const { identifier, authType, role } = req.body || {};
    const cleanId = String(identifier || '').trim().toLowerCase();
    const users = readJson<StoredUser[]>('users.json', []);
    const target = users.find(
      (u) => (!authType || u.authType === authType) && u.identifier.toLowerCase() === cleanId
    );
    if (!target) return res.status(404).json({ error: 'Không tìm thấy thành viên.' });
    if (role !== 'admin' && role !== 'manager' && role !== 'tester' && role !== 'user') {
      return res.status(400).json({ error: 'Vai trò không hợp lệ.' });
    }
    target.role = role;
    writeJson('users.json', users);
    return res.json({
      ok: true,
      user: {
        identifier: target.identifier,
        authType: target.authType,
        role: target.role,
        isOwner: isOwnerIdentifier(target.identifier),
      },
    });
  };
  app.put('/api/admin/users/role', handleUpdateRole);
  app.post('/api/admin/users/role', handleUpdateRole);

  const handleBanUser: express.RequestHandler = (req, res) => {
    const auth = getAuthUser(req);
    if (!auth || (!isAdminUser(auth.user) && auth.user.role !== 'manager')) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    const { identifier, authType, banned } = req.body || {};
    const cleanId = String(identifier || '').trim().toLowerCase();
    if (isOwnerIdentifier(cleanId)) {
      return res.status(403).json({ error: 'Không thể cấm tài khoản Owner.' });
    }
    const users = readJson<StoredUser[]>('users.json', []);
    const target = users.find(
      (u) => (!authType || u.authType === authType) && u.identifier.toLowerCase() === cleanId
    );
    if (!target) return res.status(404).json({ error: 'Không tìm thấy thành viên.' });
    target.banned = Boolean(banned);
    target.bannedAt = target.banned ? new Date().toISOString() : null;
    target.bannedBy = target.banned ? auth.user.identifier : null;
    writeJson('users.json', users);
    return res.json({ ok: true });
  };
  app.put('/api/admin/users/ban', handleBanUser);
  app.post('/api/admin/users/ban', handleBanUser);

  const handleLinhThachLock: express.RequestHandler = (req, res) => {
    const auth = getAuthUser(req);
    if (!auth || !isAdminUser(auth.user)) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    const { identifier, authType, unlocked } = req.body || {};
    const cleanId = String(identifier || '').trim().toLowerCase();
    const users = readJson<StoredUser[]>('users.json', []);
    const target = users.find(
      (u) => (!authType || u.authType === authType) && u.identifier.toLowerCase() === cleanId
    );
    if (!target) return res.status(404).json({ error: 'Không tìm thấy thành viên.' });
    const profiles = readJson<Record<string, any>>('user-profiles.json', {});
    const key = resolveRecordKey(profiles, `${target.authType}:${target.identifier}`);
    if (!profiles[key]) {
      profiles[key] = getOrBuildProfile(target);
    }
    profiles[key].linhThachUnlocked = Boolean(unlocked);
    profiles[key].updatedAt = new Date().toISOString();
    writeJson('user-profiles.json', profiles);
    return res.json({
      ok: true,
      user: {
        identifier: target.identifier,
        authType: target.authType,
        linhThachUnlocked: profiles[key].linhThachUnlocked,
        linhThach: profiles[key].linhThach,
        linhThachExact: profiles[key].linhThachExact,
        linhThachInf: profiles[key].linhThachInf,
      },
    });
  };
  app.put('/api/admin/users/linh-thach-lock', handleLinhThachLock);
  app.post('/api/admin/users/linh-thach-lock', handleLinhThachLock);

  // 20. Owner Full Website Data Backup & Restore
  app.get('/api/owner/backup', (req, res) => {
    const auth = getAuthUser(req);
    if (!auth || !isOwnerIdentifier(auth.user.identifier)) {
      return res.status(403).json({ error: 'Chỉ Owner mới có quyền tải bản sao lưu dữ liệu.' });
    }
    const files: Record<string, unknown> = {};
    for (const [fname, defaultRaw] of Object.entries(DEFAULT_DATA_FILES)) {
      const fallback = JSON.parse(defaultRaw);
      files[fname] = readJson(fname, fallback);
    }
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    return res.json({
      ok: true,
      version: 1,
      exportedAt: new Date().toISOString(),
      files,
    });
  });

  app.post('/api/owner/restore', (req, res) => {
    const auth = getAuthUser(req);
    if (!auth || !isOwnerIdentifier(auth.user.identifier)) {
      return res.status(403).json({ error: 'Chỉ Owner mới có quyền khôi phục dữ liệu web.' });
    }
    const payloadFiles = req.body?.files;
    if (!payloadFiles || typeof payloadFiles !== 'object' || Array.isArray(payloadFiles)) {
      return res.status(400).json({ error: 'Tệp sao lưu không hợp lệ (thiếu mục files).' });
    }
    const restoredKeys: string[] = [];
    for (const [fname, defaultRaw] of Object.entries(DEFAULT_DATA_FILES)) {
      if (!(fname in payloadFiles)) continue;
      const candidate = payloadFiles[fname];
      const fallback = JSON.parse(defaultRaw);
      if (!isCompatibleShape(candidate, fallback)) {
        return res.status(400).json({ error: `Cấu trúc dữ liệu "${fname}" trong tệp sao lưu không hợp lệ.` });
      }
      if (fname === 'users.json' && Array.isArray(candidate)) {
        const hasCurrentOwner = candidate.some(
          (u: any) =>
            u &&
            u.authType === auth.user.authType &&
            String(u.identifier || '').toLowerCase() === auth.user.identifier.toLowerCase()
        );
        if (!hasCurrentOwner) {
          candidate.unshift(auth.user);
        }
      }
      writeJson(fname, candidate);
      restoredKeys.push(fname);
    }
    if (restoredKeys.length === 0) {
      return res.status(400).json({ error: 'Không tìm thấy dữ liệu hợp lệ nào trong tệp sao lưu.' });
    }
    return res.json({ ok: true, restoredKeys });
  });

  // Unknown /api/* routes always return JSON 404 instead of falling through to SPA HTML
  app.use('/api', (_req, res) => {
    return res.status(404).json({ error: 'API endpoint không tồn tại.' });
  });

  // Express JSON error handler (catches body-parser 400 and unexpected 500 errors cleanly)
  app.use(
    (err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
      if (res.headersSent) {
        return next(err);
      }
      if (req.path.startsWith('/api') || err?.type === 'entity.parse.failed') {
        console.error('API Error:', err);
        const status =
          typeof err?.status === 'number' && err.status >= 400 && err.status < 600
            ? err.status
            : 500;
        return res.status(status).json({
          error:
            status === 400
              ? 'Dữ liệu gửi lên không đúng định dạng JSON.'
              : status >= 500
              ? 'Lỗi máy chủ /api nội bộ. Vui lòng thử lại.'
              : err?.message || 'Yêu cầu không hợp lệ.',
        });
      }
      return next(err);
    }
  );

  return app;
}

export default createApiApp();
