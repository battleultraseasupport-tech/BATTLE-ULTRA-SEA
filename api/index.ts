import express from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import nodemailer from 'nodemailer';
import { GoogleGenAI, Type } from '@google/genai';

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
const FORTY_EIGHT_HOURS_MS = 48 * 60 * 60 * 1000;
const AI_FINAL_RESET_MESSAGE =
  'CHÚNG TÔI SẼ GỬI 1 ĐƯỜNG LINK VÀO GMAIL BẠN TRONG VÒNG 48H';
const AI_SECURITY_OTP_NOTICE =
  'CHÚNG TÔI SẼ GỬI 1 MÃ XÁC THỰC ĐỂ KHỚP VỚI GMAIL CỦA BẠN TRÁNH BỊ KẺ XẤU CHIẾM ĐOẠT';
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
  registeredIp?: string;
  registeredSubnet?: string;
  lastLoginIp?: string;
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

interface ScheduledResetRecord {
  id: string;
  targetIdentifier: string;
  targetAuthType: 'gmail' | 'roblox';
  verifiedGmail: string;
  issueType: 'Quên mật khẩu' | 'Tài khoản bị hack';
  baseUrl: string;
  requestedAt: string;
  sendAt: string;
  status: 'pending' | 'sent' | 'failed';
  sentAt: string | null;
  expiresAt?: string | null;
  attempts: number;
  nextRetryAt?: string | null;
  lastError?: string | null;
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
  'card-recharges.json': '[]',
  'reviews.json': '[]',
  'verifications.json': '{}',
  'notify-preferences.json': '{}',
  'reset-links.json': '{}',
  'scheduled-reset-links.json': '[]',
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
      qrMaintenance: {
        enabled: false,
        message: 'Hệ thống nạp Chuyển Khoản / Mã QR đang bảo trì tạm thời. Vui lòng dùng Nạp Thẻ Cào hoặc quay lại sau.',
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

function normalizeIp(rawIp: string): string {
  const trimmed = String(rawIp || '').trim();
  if (!trimmed) return '127.0.0.1';
  if (trimmed === '::1' || trimmed === '::ffff:127.0.0.1') return '127.0.0.1';
  if (trimmed.toLowerCase().startsWith('::ffff:')) {
    return trimmed.slice(7);
  }
  return trimmed;
}

function getClientIp(req: express.Request): string {
  const xForwarded = req.headers['x-forwarded-for'];
  if (typeof xForwarded === 'string') {
    const parts = xForwarded.split(',');
    return normalizeIp(parts[0] || '');
  }
  return normalizeIp(req.socket?.remoteAddress || '127.0.0.1');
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
  const rawSmtpPass = (process.env.SMTP_PASS || '').trim();
  if (!smtpUser || !rawSmtpPass) {
    return null;
  }
  const host = (process.env.SMTP_HOST || 'smtp.gmail.com').trim();
  const port = Number(process.env.SMTP_PORT) || 465;
  const secureEnv = (process.env.SMTP_SECURE || '').trim().toLowerCase();
  const secure =
    secureEnv === 'true' ? true : secureEnv === 'false' ? false : port === 465;
  const compactPass = rawSmtpPass.replace(/\s+/g, '');
  const smtpPass =
    host.toLowerCase().includes('gmail.com') && compactPass.length === 16
      ? compactPass
      : rawSmtpPass;
  const rawFrom = (process.env.SMTP_FROM || '').trim();
  const from = rawFrom || `BATTLE ULTRA SEA <${smtpUser}>`;

  return {
    smtpUser,
    host,
    port,
    from,
    transporter: nodemailer.createTransport({
      host,
      port,
      secure,
      requireTLS: !secure && port === 587,
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 15000,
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
): Promise<{ sent: boolean; configured: boolean; error?: string }> {
  const smtp = createSmtpTransporter();
  if (!smtp) {
    console.log(`[OTP EMAIL -> ${recipientEmail}] ${subject}: ${otp}`);
    return { sent: false, configured: false };
  }
  try {
    await smtp.transporter.sendMail({
      from: smtp.from,
      replyTo: smtp.smtpUser,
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
    return { sent: true, configured: true };
  } catch (err: any) {
    const code = String(err?.code || '');
    const msg = String(err?.message || '');
    const responseCode = Number(err?.responseCode || 0);
    console.error('Failed to send OTP email:', { code, responseCode, message: msg });
    let errorMsg =
      'Không thể gửi mã OTP qua SMTP. Vui lòng kiểm tra lại SMTP_USER và Mật khẩu ứng dụng (SMTP_PASS).';
    if (
      code === 'EAUTH' ||
      responseCode === 535 ||
      responseCode === 534 ||
      /Invalid login|Username and Password not accepted|Application-specific password required/i.test(
        msg
      )
    ) {
      errorMsg =
        'Gmail từ chối đăng nhập SMTP (EAUTH): hãy kiểm tra lại SMTP_USER và dùng Mật khẩu ứng dụng Gmail 16 ký tự (App Password) sau khi bật xác minh 2 bước.';
    } else if (
      code === 'ETIMEDOUT' ||
      code === 'ECONNECTION' ||
      code === 'ECONNREFUSED' ||
      code === 'ESOCKET' ||
      /ECONNREFUSED|ETIMEDOUT|ENOTFOUND/i.test(msg)
    ) {
      errorMsg = `Không thể kết nối máy chủ SMTP (${smtp.host}:${smtp.port}). Vui lòng kiểm tra lại SMTP_HOST và SMTP_PORT.`;
    }
    return {
      sent: false,
      configured: true,
      error: errorMsg,
    };
  }
}

let processingVerificationsPromise: Promise<void> | null = null;

async function processPendingVerifications(): Promise<void> {
  if (processingVerificationsPromise) {
    return processingVerificationsPromise;
  }

  const runPromise = (async () => {
    try {
      await Promise.resolve();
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
                linhThachUnlocked: isOwnerIdentifier(rec.identifier),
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

  processingVerificationsPromise = runPromise;
  return runPromise;
}

// Background scheduler checking 30-day verifications & 48-hour auto reset links every 60 seconds (skip on serverless)
function getGeminiClient(): GoogleGenAI | null {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

function isTransientGeminiError(err: any): boolean {
  const status = Number(err?.status || 0);
  const msg = String(err?.message || '');
  return (
    status === 503 ||
    status === 429 ||
    status === 500 ||
    /"code":\s*(503|429|500)/i.test(msg) ||
    /UNAVAILABLE|high demand|RESOURCE_EXHAUSTED|try again later/i.test(msg)
  );
}

function formatGeminiApiError(err: any): { status: number; message: string } {
  const rawMsg = String(err?.message || '');
  let parsedStatus = typeof err?.status === 'number' && err.status >= 400 ? err.status : 502;
  let innerMsg = rawMsg;
  if (rawMsg.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(rawMsg);
      if (typeof parsed?.error?.code === 'number') {
        parsedStatus = parsed.error.code;
      }
      if (typeof parsed?.error?.message === 'string') {
        innerMsg = parsed.error.message;
      }
    } catch {
      // Keep rawMsg
    }
  }
  if (parsedStatus === 503 || /UNAVAILABLE|high demand/i.test(innerMsg)) {
    return {
      status: 503,
      message: 'Trợ Lý AI đang quá tải tạm thời. Vui lòng bấm thử lại sau vài giây.',
    };
  }
  if (parsedStatus === 429 || /RESOURCE_EXHAUSTED|quota/i.test(innerMsg)) {
    return {
      status: 429,
      message: 'Trợ Lý AI đang đạt giới hạn lượt gọi tạm thời. Vui lòng thử lại sau ít phút.',
    };
  }
  return {
    status: parsedStatus,
    message: innerMsg || 'Không thể kết nối Trợ Lý AI Gemini. Vui lòng kiểm tra GEMINI_API_KEY.',
  };
}

async function generateGeminiContentWithRetry(
  ai: GoogleGenAI,
  params: { contents: any; config?: any }
) {
  const candidateModels = ['gemini-4-hydrogen', 'gemini-3.5-flash-lite'];
  let lastError: any = null;
  for (let i = 0; i < candidateModels.length; i++) {
    try {
      return await ai.models.generateContent({
        model: candidateModels[i],
        contents: params.contents,
        ...(params.config ? { config: params.config } : {}),
      });
    } catch (err: any) {
      lastError = err;
      if (!isTransientGeminiError(err) || i === candidateModels.length - 1) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, 650 * (i + 1)));
    }
  }
  throw lastError;
}

function computeCredentialSignature(user: StoredUser): string {
  return crypto
    .createHash('sha256')
    .update(`${user.salt}:${user.hash}`)
    .digest('hex')
    .slice(0, 16);
}

function hashResetToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function issueResetPasswordLink(user: StoredUser, baseUrl: string): {
  token: string;
  resetUrl: string;
  expiresAt: string;
} {
  const ttlMs = 15 * 60 * 1000;
  const expiresAt = new Date(Date.now() + ttlMs).toISOString();
  const credSig = computeCredentialSignature(user);
  const token = signStatelessToken(
    'reset-link',
    {
      identifier: user.identifier,
      authType: user.authType,
      credSig,
    },
    ttlMs
  );
  const storedLinks = readJson<
    Record<
      string,
      {
        identifier: string;
        authType: 'gmail' | 'roblox';
        credSig: string;
        expiresAt: string;
      }
    >
  >('reset-links.json', {});
  const nowMs = Date.now();
  for (const [k, v] of Object.entries(storedLinks)) {
    if (!v || !v.expiresAt || nowMs > Date.parse(v.expiresAt)) {
      delete storedLinks[k];
    }
  }
  storedLinks[hashResetToken(token)] = {
    identifier: user.identifier,
    authType: user.authType,
    credSig,
    expiresAt,
  };
  writeJson('reset-links.json', storedLinks);

  const cleanBase = baseUrl.replace(/\/+$/, '');
  const resetUrl = `${cleanBase}/#/reset-password?token=${encodeURIComponent(token)}`;
  return { token, resetUrl, expiresAt };
}

async function sendResetPasswordLinkEmail(
  recipientEmail: string,
  targetIdentifier: string,
  resetUrl: string,
  introText?: string
): Promise<{ sent: boolean; configured: boolean; error?: string }> {
  const cleanRecipient = recipientEmail.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanRecipient)) {
    return { sent: false, configured: false, error: 'Địa chỉ Gmail nhận liên kết không hợp lệ.' };
  }
  const smtp = createSmtpTransporter();
  if (!smtp) {
    return {
      sent: false,
      configured: false,
      error: 'Chưa cấu hình SMTP_USER / SMTP_PASS trên máy chủ.',
    };
  }
  const safeIntro =
    introText ||
    `Nhấn vào nút bên dưới để đặt lại mật khẩu mới cho tài khoản ${targetIdentifier}:`;
  try {
    await smtp.transporter.sendMail({
      from: smtp.from,
      replyTo: smtp.smtpUser,
      to: cleanRecipient,
      subject: 'Liên Kết Đặt Lại Mật Khẩu BATTLE ULTRA SEA',
      text: `Xin chào,\n${safeIntro}\nTài khoản: ${targetIdentifier}\nĐường dẫn đặt lại mật khẩu:\n${resetUrl}\nLiên kết có hiệu lực trong 15 phút.`,
      html: `
        <div style="font-family:Arial,sans-serif;background:#071222;color:#f1f5f9;padding:24px;border-radius:14px;max-width:500px;margin:0 auto;border:1px solid #f59e0b;">
          <h3 style="margin:0 0 12px 0;color:#fbbf24;">BATTLE ULTRA SEA · Khôi Phục &amp; Đặt Lại Mật Khẩu</h3>
          <p style="margin:0 0 12px 0;font-size:14px;color:#cbd5e1;line-height:1.5;">
            ${escapeHtml(safeIntro)}
          </p>
          <p style="margin:0 0 14px 0;font-size:13px;color:#94a3b8;">
            Tài khoản bị mất: <strong style="color:#ffffff;">${escapeHtml(targetIdentifier)}</strong>
          </p>
          <div style="text-align:center;margin:18px 0;">
            <a href="${escapeHtml(resetUrl)}" style="display:inline-block;background:#f59e0b;color:#071222;font-weight:bold;padding:12px 20px;border-radius:10px;text-decoration:none;">
              Đặt Lại Mật Khẩu Ngay
            </a>
          </div>
          <p style="margin:10px 0 0 0;font-size:12px;color:#94a3b8;word-break:break-all;">
            Hoặc mở đường dẫn: ${escapeHtml(resetUrl)}
          </p>
          <p style="margin:12px 0 0 0;font-size:12px;color:#94a3b8;">Liên kết có hiệu lực trong 15 phút.</p>
        </div>
      `,
    });
    return { sent: true, configured: true };
  } catch (err: any) {
    console.error('Failed to send reset link email:', err);
    return {
      sent: false,
      configured: true,
      error: err?.message || 'Không thể gửi email đặt lại mật khẩu qua SMTP.',
    };
  }
}

let processingScheduledResetsPromise: Promise<{
  checked: number;
  processed: number;
  pending: number;
  failed: number;
}> | null = null;

async function processScheduledResetLinks(): Promise<{
  checked: number;
  processed: number;
  pending: number;
  failed: number;
}> {
  if (processingScheduledResetsPromise) {
    return processingScheduledResetsPromise;
  }

  const runPromise = (async () => {
    let processed = 0;
    try {
      await Promise.resolve();
      const jobs = readJson<ScheduledResetRecord[]>('scheduled-reset-links.json', []);
      if (jobs.length === 0) {
        return { checked: 0, processed: 0, pending: 0, failed: 0 };
      }

      const users = readJson<StoredUser[]>('users.json', []);
      const nowMs = Date.now();
      let changed = false;

      for (const job of jobs) {
        if (!job) continue;
        const sendMs = Date.parse(job.sendAt);
        if (!Number.isFinite(sendMs) || nowMs < sendMs) continue;

        const shouldAttempt =
          job.status === 'pending' ||
          (job.status === 'failed' &&
            (job.attempts || 0) < 6 &&
            (!job.nextRetryAt || nowMs >= Date.parse(job.nextRetryAt)));
        if (!shouldAttempt) continue;

        try {
          const targetUser = users.find(
            (u) =>
              u.authType === job.targetAuthType &&
              u.identifier.toLowerCase() === job.targetIdentifier.toLowerCase()
          );
          if (!targetUser || targetUser.banned) {
            job.status = 'failed';
            job.attempts = (job.attempts || 0) + 1;
            job.nextRetryAt = null;
            job.lastError = !targetUser
              ? 'Tài khoản không còn tồn tại trên hệ thống.'
              : 'Tài khoản đang bị khóa nên không thể gửi liên kết khôi phục.';
            changed = true;
            continue;
          }

          const fallbackAppUrl = (process.env.APP_URL || 'http://localhost:3000').trim();
          const effectiveBaseUrl =
            job.baseUrl && /^https?:\/\//i.test(job.baseUrl) ? job.baseUrl : fallbackAppUrl;
          const { resetUrl, expiresAt } = issueResetPasswordLink(targetUser, effectiveBaseUrl);
          const mailRes = await sendResetPasswordLinkEmail(
            job.verifiedGmail,
            targetUser.identifier,
            resetUrl,
            'Đã đủ 48 giờ xác minh sau khi bạn xác thực mã OTP. Hệ thống tự động gửi liên kết khôi phục mật khẩu cho tài khoản bị mất của bạn:'
          );

          job.attempts = (job.attempts || 0) + 1;
          if (mailRes.sent) {
            job.status = 'sent';
            job.sentAt = new Date().toISOString();
            job.expiresAt = expiresAt;
            job.nextRetryAt = null;
            job.lastError = null;
            processed++;
          } else {
            job.status = 'failed';
            job.nextRetryAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
            job.lastError =
              mailRes.error || 'Không thể gửi email đặt lại mật khẩu tự động.';
          }
          changed = true;
        } catch (jobErr: any) {
          console.error('Error processing individual scheduled reset job:', job?.id, jobErr);
          job.status = 'failed';
          job.attempts = (job.attempts || 0) + 1;
          job.nextRetryAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
          job.lastError = jobErr?.message || 'Lỗi nội bộ khi xử lý liên kết khôi phục 48H.';
          changed = true;
        }
      }

      if (changed) {
        writeJson('scheduled-reset-links.json', jobs);
      }
      const remainingPending = jobs.filter((j) => j.status === 'pending').length;
      const failed = jobs.filter((j) => j.status === 'failed').length;
      return { checked: jobs.length, processed, pending: remainingPending, failed };
    } catch (err) {
      console.error('Error processing scheduled reset links:', err);
      return { checked: -1, processed, pending: 0, failed: 0 };
    } finally {
      processingScheduledResetsPromise = null;
    }
  })();

  processingScheduledResetsPromise = runPromise;
  return runPromise;
}

if (!process.env.VERCEL) {
  const verificationInterval = setInterval(() => {
    void processPendingVerifications();
    void processScheduledResetLinks();
  }, 60_000);
  if (typeof verificationInterval.unref === 'function') {
    verificationInterval.unref();
  }
}

// In-memory OTP, Captcha, Reset-link stores + stateless HMAC token helpers for serverless compatibility
const otpStore = new Map<string, { otp: string; expiresAt: number; data?: any }>();
const usedStatelessJtis = new Map<string, number>();
const resetLinkStore = new Map<
  string,
  { identifier: string; authType: 'gmail' | 'roblox'; expiresAt: string }
>();

function markJtiUsed(jti: string, exp: number) {
  const now = Date.now();
  if (usedStatelessJtis.size > 4000) {
    for (const [k, expiry] of usedStatelessJtis.entries()) {
      if (now > expiry) usedStatelessJtis.delete(k);
    }
  }
  usedStatelessJtis.set(jti, exp);
}

function signStatelessToken(kind: string, payload: Record<string, unknown>, ttlMs: number): string {
  const jti = crypto.randomBytes(12).toString('hex');
  const fullPayload = { kind, ...payload, jti, exp: Date.now() + ttlMs };
  const encoded = Buffer.from(JSON.stringify(fullPayload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', SIGNING_SECRET).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

function verifyStatelessToken<T extends { kind: string; jti: string; exp: number }>(
  expectedKind: string,
  token: string
): T | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [encoded, sig] = parts;
    const expectedSig = crypto
      .createHmac('sha256', SIGNING_SECRET)
      .update(encoded)
      .digest('base64url');
    const sigBuf = Buffer.from(sig);
    const expBuf = Buffer.from(expectedSig);
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return null;
    }
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (
      !parsed ||
      parsed.kind !== expectedKind ||
      typeof parsed.jti !== 'string' ||
      typeof parsed.exp !== 'number' ||
      Date.now() > parsed.exp ||
      usedStatelessJtis.has(parsed.jti)
    ) {
      return null;
    }
    return parsed as T;
  } catch {
    return null;
  }
}

function computeOtpDigest(otp: string, saltOrKey: string): string {
  return crypto
    .createHmac('sha256', SIGNING_SECRET)
    .update(`${saltOrKey}:${otp}`)
    .digest('hex');
}

function verifyOtpDigest(otp: string, saltOrKey: string, expectedDigest: string): boolean {
  try {
    const actual = Buffer.from(computeOtpDigest(otp, saltOrKey), 'hex');
    const expected = Buffer.from(expectedDigest, 'hex');
    if (actual.length !== expected.length) return false;
    return crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

function createCaptchaStep(step: 1 | 2, excludeShape?: string) {
  const pool = excludeShape
    ? CAPTCHA_SHAPES.filter((s) => s !== excludeShape)
    : [...CAPTCHA_SHAPES];
  const shapeId = pool[Math.floor(Math.random() * pool.length)];
  const targetAngle = CAPTCHA_ANGLES[Math.floor(Math.random() * CAPTCHA_ANGLES.length)];
  const startChoices = CAPTCHA_ANGLES.filter((a) => a !== targetAngle);
  const startAngle = startChoices[Math.floor(Math.random() * startChoices.length)];
  const challengeToken = signStatelessToken(
    'captcha',
    { step, shapeId, targetAngle, startAngle },
    5 * 60 * 1000
  );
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

  const allowedOrigins = new Set(
    (process.env.ALLOWED_ORIGINS || '')
      .split(',')
      .map((s) => s.trim().replace(/\/+$/, ''))
      .filter(Boolean)
  );
  if (allowedOrigins.size > 0) {
    app.use((req, res, next) => {
      const originHeader =
        typeof req.headers.origin === 'string'
          ? req.headers.origin.trim().replace(/\/+$/, '')
          : '';
      if (originHeader && allowedOrigins.has(originHeader)) {
        res.setHeader('Access-Control-Allow-Origin', originHeader);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Credentials', 'true');
        res.setHeader(
          'Access-Control-Allow-Headers',
          'Content-Type, Authorization, X-Requested-With, X-Device-Id, X-Device-Fingerprint'
        );
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
        if (req.method === 'OPTIONS') {
          return res.status(204).end();
        }
      }
      return next();
    });
  }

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

  function isHttpsRequest(req: express.Request): boolean {
    if (req.secure) return true;
    const rawProto = req.headers['x-forwarded-proto'];
    const firstProto = (Array.isArray(rawProto) ? rawProto[0] : rawProto || '')
      .split(',')[0]
      .trim()
      .toLowerCase();
    return firstProto === 'https';
  }

  function setSessionCookie(res: express.Response, req: express.Request, token: string) {
    const isHttps = isHttpsRequest(req);
    const attrs = isHttps
      ? `Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=${7 * 24 * 3600}`
      : `Path=/; HttpOnly; SameSite=Lax; Max-Age=${7 * 24 * 3600}`;
    res.setHeader('Set-Cookie', `sessionToken=${encodeURIComponent(token)}; ${attrs}`);
  }

  function clearSessionCookie(res: express.Response, req: express.Request) {
    const isHttps = isHttpsRequest(req);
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
      linhThachUnlocked: isOwnerIdentifier(user.identifier),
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

  function resolveLegacyLockProvider(
    identifier: string,
    users: StoredUser[]
  ): 'gmail' | 'roblox' {
    const lower = String(identifier || '').trim().toLowerCase();
    const matched = users.find((u) => u.identifier.toLowerCase() === lower);
    if (matched) return matched.authType;
    return lower.includes('@') ? 'gmail' : 'roblox';
  }

  function hasProviderLockMatch(
    mapObj: Record<string, string> | undefined,
    rawKey: string,
    provider: 'gmail' | 'roblox',
    users: StoredUser[]
  ): string | null {
    if (!mapObj || !rawKey) return null;
    const prefixed = mapObj[`${provider}:${rawKey}`];
    if (prefixed) return prefixed;
    const legacy = mapObj[rawKey];
    if (legacy && resolveLegacyLockProvider(legacy, users) === provider) {
      return legacy;
    }
    return null;
  }

  function checkDuplicateRegistrationLock(
    req: express.Request,
    provider: 'gmail' | 'roblox' = 'gmail'
  ): {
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
    const providerLabel = provider === 'roblox' ? 'Roblox' : 'Gmail';
    const hasNonOwnerProviderUser = users.some(
      (u) => u.authType === provider && !isOwnerIdentifier(u.identifier)
    );
    if (!hasNonOwnerProviderUser && users.length === 0) {
      return { blocked: false, reason: '', ip, subnet };
    }

    if (hasProviderLockMatch(locks.ipLocks, ip, provider, users)) {
      return {
        blocked: true,
        reason: `Địa chỉ IP này đã đăng ký 1 tài khoản ${providerLabel} trước đó. Mỗi IP mạng và thiết bị chỉ được tạo tối đa 1 tài khoản ${providerLabel}.`,
        ip,
        subnet,
      };
    }
    if (hasProviderLockMatch(locks.subnetLocks, subnet, provider, users)) {
      return {
        blocked: true,
        reason: `Dải mạng (subnet) này đã đăng ký 1 tài khoản ${providerLabel}. Không thể tạo tài khoản ${providerLabel} thứ 2 từ cùng mạng.`,
        ip,
        subnet,
      };
    }
    if (deviceId && hasProviderLockMatch(locks.deviceLocks, deviceId, provider, users)) {
      return {
        blocked: true,
        reason: `Thiết bị này đã được sử dụng để đăng ký 1 tài khoản ${providerLabel}. Mỗi thiết bị chỉ được tạo tối đa 1 ${providerLabel}.`,
        ip,
        subnet,
      };
    }
    if (fingerprint && hasProviderLockMatch(locks.fingerprintLocks, fingerprint, provider, users)) {
      return {
        blocked: true,
        reason: `Dấu vân tay thiết bị (Fingerprint) này đã đăng ký 1 tài khoản ${providerLabel} trên hệ thống.`,
        ip,
        subnet,
      };
    }
    return { blocked: false, reason: '', ip, subnet };
  }

  function recordRegistrationLock(
    req: express.Request,
    identifier: string,
    provider: 'gmail' | 'roblox'
  ) {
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
    locks.ipLocks[`${provider}:${ip}`] = identifier;
    locks.subnetLocks[`${provider}:${subnet}`] = identifier;
    if (deviceId) locks.deviceLocks[`${provider}:${deviceId}`] = identifier;
    if (fingerprint) locks.fingerprintLocks[`${provider}:${fingerprint}`] = identifier;
    writeJson('registration-locks.json', locks);
  }

  function findLockedIpForUser(user: StoredUser): string | null {
    const locks = readJson('registration-locks.json', {
      ipLocks: {} as Record<string, string>,
    });
    const lowerId = user.identifier.toLowerCase();
    const prefix = `${user.authType}:`;
    for (const [key, val] of Object.entries(locks.ipLocks || {})) {
      if (String(val || '').toLowerCase() !== lowerId) continue;
      if (key.startsWith(prefix)) {
        return normalizeIp(key.slice(prefix.length));
      }
      if (!key.startsWith('gmail:') && !key.startsWith('roblox:')) {
        return normalizeIp(key);
      }
    }
    return null;
  }

  function verifyChangePasswordIpMatch(
    req: express.Request,
    user: StoredUser,
    users: StoredUser[]
  ): { allowed: boolean; currentIp: string; expectedIp: string | null; reason?: string } {
    const currentIp = getClientIp(req);
    if (isOwnerIdentifier(user.identifier)) {
      const expectedOwnerIp = user.lastLoginIp || user.registeredIp || null;
      if (!expectedOwnerIp) {
        user.lastLoginIp = currentIp;
        writeJson('users.json', users);
        return { allowed: true, currentIp, expectedIp: currentIp };
      }
      if (normalizeIp(expectedOwnerIp) !== currentIp) {
        return {
          allowed: false,
          currentIp,
          expectedIp: normalizeIp(expectedOwnerIp),
          reason:
            'Chỉ thiết bị/IP trùng khớp với phiên đăng nhập của tài khoản mới được gửi OTP và đổi mật khẩu.',
        };
      }
      return { allowed: true, currentIp, expectedIp: normalizeIp(expectedOwnerIp) };
    }

    let expectedIp = user.registeredIp ? normalizeIp(user.registeredIp) : null;
    if (!expectedIp) {
      expectedIp = findLockedIpForUser(user);
      if (expectedIp) {
        user.registeredIp = expectedIp;
        user.registeredSubnet = getSubnet(expectedIp);
        writeJson('users.json', users);
      }
    }
    if (!expectedIp && user.lastLoginIp) {
      expectedIp = normalizeIp(user.lastLoginIp);
      user.registeredIp = expectedIp;
      user.registeredSubnet = getSubnet(expectedIp);
      writeJson('users.json', users);
    }
    if (!expectedIp) {
      user.registeredIp = currentIp;
      user.registeredSubnet = getSubnet(currentIp);
      user.lastLoginIp = currentIp;
      writeJson('users.json', users);
      return { allowed: true, currentIp, expectedIp: currentIp };
    }
    if (expectedIp !== currentIp) {
      return {
        allowed: false,
        currentIp,
        expectedIp,
        reason:
          'Chỉ IP mạng trùng với IP đã đăng ký tài khoản mới được phép gửi mã OTP và đổi mật khẩu.',
      };
    }
    return { allowed: true, currentIp, expectedIp };
  }

  function resolveBaseUrlFromRequest(req: express.Request): string {
    const rawOrigin = String(req.headers.origin || '').trim();
    if (rawOrigin) {
      try {
        const parsedOrigin = new URL(rawOrigin);
        if (parsedOrigin.protocol === 'http:' || parsedOrigin.protocol === 'https:') {
          return parsedOrigin.origin;
        }
      } catch {
        // Fallback to forwarded host
      }
    }
    const proto = isHttpsRequest(req) ? 'https' : req.protocol || 'http';
    const host = (req.get('x-forwarded-host') || req.get('host') || '').split(',')[0].trim();
    if (host) {
      return `${proto}://${host}`;
    }
    const envUrl = (process.env.APP_URL || '').trim();
    if (envUrl && /^https?:\/\//i.test(envUrl)) {
      return envUrl.replace(/\/+$/, '');
    }
    return 'http://localhost:3000';
  }

  // 1. Auth Status
  app.get('/api/auth/status', async (req, res) => {
    await Promise.all([processPendingVerifications(), processScheduledResetLinks()]);
    const users = readJson<StoredUser[]>('users.json', []);
    const gmailOwnerConfigured = users.some(
      (u) => u.authType === 'gmail' && isOwnerIdentifier(u.identifier)
    );
    const robloxOwnerConfigured = users.some(
      (u) => u.authType === 'roblox' && isOwnerIdentifier(u.identifier)
    );
    const gmailLock = checkDuplicateRegistrationLock(req, 'gmail');
    const robloxLock = checkDuplicateRegistrationLock(req, 'roblox');

    const auth = getAuthUser(req);
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    if (!auth) {
      return res.json({
        authenticated: false,
        user: null,
        token: null,
        gmailOwnerConfigured,
        robloxOwnerConfigured,
        registerBlocked: gmailLock.blocked,
        registerBlockedReason: gmailLock.reason || null,
        gmailRegisterBlocked: gmailLock.blocked,
        gmailRegisterBlockedReason: gmailLock.reason || null,
        robloxRegisterBlocked: robloxLock.blocked,
        robloxRegisterBlockedReason: robloxLock.reason || null,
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
      registerBlocked: gmailLock.blocked,
      registerBlockedReason: gmailLock.reason || null,
      gmailRegisterBlocked: gmailLock.blocked,
      gmailRegisterBlockedReason: gmailLock.reason || null,
      robloxRegisterBlocked: robloxLock.blocked,
      robloxRegisterBlockedReason: robloxLock.reason || null,
    });
  });

  // 2. Register Check
  app.get('/api/auth/register/check', (req, res) => {
    const provider: 'gmail' | 'roblox' =
      req.query.authType === 'roblox' ? 'roblox' : 'gmail';
    const gmailLock = checkDuplicateRegistrationLock(req, 'gmail');
    const robloxLock = checkDuplicateRegistrationLock(req, 'roblox');
    const activeLock = provider === 'roblox' ? robloxLock : gmailLock;
    return res.json({
      authType: provider,
      blocked: activeLock.blocked,
      reason: activeLock.reason || null,
      gmailBlocked: gmailLock.blocked,
      gmailBlockedReason: gmailLock.reason || null,
      robloxBlocked: robloxLock.blocked,
      robloxBlockedReason: robloxLock.reason || null,
      ip: activeLock.ip,
      subnet: activeLock.subnet,
    });
  });

  // 3. 2-step Rotation Captcha Challenge & Verify (matches HumanVerifyBox.tsx)
  app.get('/api/auth/captcha/challenge', (_req, res) => {
    const challenge = createCaptchaStep(1);
    return res.json(challenge);
  });

  app.post('/api/auth/captcha/verify', (req, res) => {
    const { challengeToken, angle } = req.body || {};
    const record =
      typeof challengeToken === 'string'
        ? verifyStatelessToken<{
            kind: string;
            jti: string;
            exp: number;
            step: 1 | 2;
            shapeId: string;
            targetAngle: number;
            startAngle: number;
          }>('captcha', challengeToken)
        : null;
    if (!record) {
      return res.status(400).json({ error: 'Thử thách xác minh đã hết hạn. Vui lòng thử lại.' });
    }
    markJtiUsed(record.jti, record.exp);
    const normalized = ((Number(angle) % 360) + 360) % 360;
    if (normalized !== record.targetAngle) {
      return res.status(400).json({ error: 'Hướng ảnh bên phải chưa giống bên trái. Vui lòng thử lại.' });
    }
    if (record.step === 1) {
      const nextChallenge = createCaptchaStep(2, record.shapeId);
      return res.json({ ok: true, stepComplete: 1, nextChallenge });
    }
    const humanToken = signStatelessToken('human', {}, 10 * 60 * 1000);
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
    if (users.some((u) => u.authType === 'gmail' && u.identifier.toLowerCase() === cleanEmail)) {
      return res.status(400).json({ error: 'Gmail này đã được đăng ký.' });
    }

    if (!isOwnerIdentifier(cleanEmail)) {
      const regLock = checkDuplicateRegistrationLock(req, 'gmail');
      if (regLock.blocked) {
        return res.status(403).json({ error: regLock.reason });
      }
    }

    const otp = Math.floor(100000 + Math.random() * 900000).toString();
    const salt = crypto.randomBytes(16).toString('hex');
    const passwordHash = hashPassword(String(password), salt);
    const otpDigest = computeOtpDigest(otp, salt);
    const otpToken = signStatelessToken(
      'register-otp',
      { email: cleanEmail, salt, passwordHash, otpDigest },
      5 * 60 * 1000
    );

    const mailRes = await sendOtpEmail(
      cleanEmail,
      'Mã OTP Xác Nhận Đăng Ký BATTLE ULTRA SEA',
      otp,
      'Bạn đang thực hiện đăng ký tài khoản Gmail tại BATTLE ULTRA SEA.'
    );
    if (mailRes.configured && !mailRes.sent) {
      return res.status(502).json({
        error:
          mailRes.error ||
          'Không thể gửi mã OTP tới Gmail. Vui lòng kiểm tra lại cấu hình SMTP.',
      });
    }

    return res.json({
      ok: true,
      success: true,
      otpToken,
      emailSent: mailRes.sent,
      smtpConfigured: mailRes.configured,
      ...(mailRes.sent ? {} : { mockOtp: otp }),
      message: mailRes.sent
        ? 'Đã gửi mã OTP xác thực đăng ký tới Gmail của bạn.'
        : 'Máy chủ chưa cấu hình SMTP gửi Gmail thực tế — sử dụng mã OTP xác nhận hiển thị bên dưới.',
    });
  });

  // 5. Register Verify OTP (Gmail)
  app.post('/api/auth/register/verify-otp', (req, res) => {
    const { email, otp, otpToken } = req.body || {};
    const cleanOtp = String(otp || '').trim();
    const record =
      typeof otpToken === 'string'
        ? verifyStatelessToken<{
            kind: string;
            jti: string;
            exp: number;
            email: string;
            salt: string;
            passwordHash: string;
            otpDigest: string;
          }>('register-otp', otpToken)
        : null;
    if (!record) {
      return res.status(400).json({ error: 'Mã OTP đã hết hạn hoặc không hợp lệ.' });
    }
    if (!verifyOtpDigest(cleanOtp, record.salt, record.otpDigest)) {
      return res.status(400).json({ error: 'Mã OTP không chính xác.' });
    }
    const cleanEmail = String(email || record.email || '').trim().toLowerCase();
    if (!cleanEmail || cleanEmail !== record.email) {
      return res.status(400).json({ error: 'Email xác nhận không khớp.' });
    }

    const users = readJson<StoredUser[]>('users.json', []);
    if (users.some((u) => u.authType === 'gmail' && u.identifier.toLowerCase() === cleanEmail)) {
      return res.status(400).json({ error: 'Tài khoản này đã tồn tại trên hệ thống.' });
    }

    if (!isOwnerIdentifier(cleanEmail)) {
      const regLock = checkDuplicateRegistrationLock(req, 'gmail');
      if (regLock.blocked) {
        return res.status(403).json({ error: regLock.reason });
      }
    }

    markJtiUsed(record.jti, record.exp);
    const role: StoredUser['role'] =
      users.length === 0 || isOwnerIdentifier(cleanEmail) ? 'admin' : 'user';
    const regIp = getClientIp(req);
    const regSubnet = getSubnet(regIp);

    const newUser: StoredUser = {
      identifier: cleanEmail,
      authType: 'gmail',
      salt: record.salt,
      hash: record.passwordHash,
      role,
      banned: false,
      registeredIp: regIp,
      registeredSubnet: regSubnet,
      lastLoginIp: regIp,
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
      linhThachUnlocked: isOwnerIdentifier(cleanEmail),
      giftBoxClaimed: false,
      verified: false,
      verifiedAt: null,
      updatedAt: new Date().toISOString(),
    };
    writeJson('user-profiles.json', profiles);
    recordRegistrationLock(req, cleanEmail, 'gmail');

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
      const regLock = checkDuplicateRegistrationLock(req, provider);
      if (regLock.blocked) {
        return res.status(403).json({ error: regLock.reason });
      }
    }

    const salt = crypto.randomBytes(16).toString('hex');
    const hash = hashPassword(String(password), salt);
    const role: StoredUser['role'] =
      users.length === 0 || isOwnerIdentifier(cleanId) ? 'admin' : 'user';
    const token = signSessionToken({ identifier: cleanId, authType: provider, iat: Date.now() });
    const regIp = getClientIp(req);
    const regSubnet = getSubnet(regIp);

    const newUser: StoredUser = {
      identifier: cleanId,
      authType: provider,
      salt,
      hash,
      role,
      banned: false,
      sessionToken: token,
      registeredIp: regIp,
      registeredSubnet: regSubnet,
      lastLoginIp: regIp,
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
      linhThachUnlocked: isOwnerIdentifier(cleanId),
      giftBoxClaimed: false,
      verified: false,
      verifiedAt: null,
      updatedAt: new Date().toISOString(),
    };
    writeJson('user-profiles.json', profiles);
    recordRegistrationLock(req, cleanId, provider);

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
    const regIp = getClientIp(req);
    const regSubnet = getSubnet(regIp);

    const ownerUser: StoredUser = {
      identifier: cleanId,
      authType: provider,
      salt,
      hash,
      role: 'admin',
      banned: false,
      sessionToken: token,
      registeredIp: regIp,
      registeredSubnet: regSubnet,
      lastLoginIp: regIp,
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
    const loginIp = getClientIp(req);
    user.sessionToken = token;
    user.lastLoginIp = loginIp;
    if (!user.registeredIp) {
      const lockIp = findLockedIpForUser(user);
      user.registeredIp = lockIp || loginIp;
      user.registeredSubnet = getSubnet(user.registeredIp);
    }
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
    const salt = crypto.randomBytes(16).toString('hex');
    const otpDigest = computeOtpDigest(otp, salt);
    const otpToken = signStatelessToken(
      'delete-otp',
      {
        authType: auth.user.authType,
        identifier: auth.user.identifier,
        salt,
        otpDigest,
      },
      5 * 60 * 1000
    );
    otpStore.set(`delete:${auth.user.authType}:${auth.user.identifier}`, {
      otp,
      expiresAt: Date.now() + 5 * 60 * 1000,
    });
    let emailSent = false;
    if (auth.user.authType === 'gmail') {
      const mailRes = await sendOtpEmail(
        auth.user.identifier,
        'Mã OTP Xóa Tài Khoản BATTLE ULTRA SEA',
        otp,
        'Bạn đang yêu cầu xóa vĩnh viễn tài khoản của mình.'
      );
      if (mailRes.configured && !mailRes.sent) {
        return res.status(502).json({
          error:
            mailRes.error ||
            'Không thể gửi mã OTP xóa tài khoản qua SMTP. Vui lòng kiểm tra lại cấu hình.',
        });
      }
      emailSent = mailRes.sent;
    }
    return res.json({
      ok: true,
      success: true,
      otpToken,
      emailSent,
      message: emailSent
        ? 'Đã gửi mã OTP xóa tài khoản tới Gmail.'
        : 'Máy chủ chưa cấu hình SMTP — sử dụng mã OTP thử nghiệm hiển thị bên dưới.',
      ...(emailSent ? {} : { mockOtp: otp }),
    });
  });

  app.post('/api/auth/delete-account/verify', (req, res) => {
    const auth = getAuthUser(req);
    if (!auth) {
      return res.status(401).json({ error: 'Chưa đăng nhập.' });
    }
    const { otp, otpToken } = req.body || {};
    const cleanOtp = String(otp || '').trim();
    const statelessRecord =
      typeof otpToken === 'string'
        ? verifyStatelessToken<{
            kind: string;
            jti: string;
            exp: number;
            authType: string;
            identifier: string;
            salt: string;
            otpDigest: string;
          }>('delete-otp', otpToken)
        : null;
    if (statelessRecord) {
      if (
        statelessRecord.authType !== auth.user.authType ||
        statelessRecord.identifier.toLowerCase() !== auth.user.identifier.toLowerCase() ||
        !verifyOtpDigest(cleanOtp, statelessRecord.salt, statelessRecord.otpDigest)
      ) {
        return res.status(400).json({ error: 'Mã OTP không chính xác hoặc đã hết hạn.' });
      }
      markJtiUsed(statelessRecord.jti, statelessRecord.exp);
    } else {
      const key = `delete:${auth.user.authType}:${auth.user.identifier}`;
      const record = otpStore.get(key);
      if (!record || Date.now() > record.expiresAt || record.otp !== cleanOtp) {
        return res.status(400).json({ error: 'Mã OTP không chính xác hoặc đã hết hạn.' });
      }
      otpStore.delete(key);
    }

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

  // 11. Change Password (requires matching IP; same IP allowed for OTP & password change)
  app.post('/api/auth/change-password/request-otp', async (req, res) => {
    const auth = getAuthUser(req);
    if (!auth) return res.status(401).json({ error: 'Unauthorized' });
    const users = readJson<StoredUser[]>('users.json', []);
    const targetUser = users.find(
      (u) =>
        u.authType === auth.user.authType &&
        u.identifier.toLowerCase() === auth.user.identifier.toLowerCase()
    );
    if (!targetUser) return res.status(404).json({ error: 'Không tìm thấy tài khoản.' });

    const ipCheck = verifyChangePasswordIpMatch(req, targetUser, users);
    if (!ipCheck.allowed) {
      return res.status(403).json({ error: ipCheck.reason });
    }

    const { currentPassword, newPassword, confirmNewPassword } = req.body || {};
    if (!verifyPasswordHash(String(currentPassword || ''), targetUser.salt, targetUser.hash)) {
      return res.status(400).json({ error: 'Mật khẩu hiện tại không đúng.' });
    }
    if (!newPassword || String(newPassword).length < 6) {
      return res.status(400).json({ error: 'Mật khẩu mới phải có ít nhất 6 ký tự.' });
    }
    if (newPassword !== confirmNewPassword) {
      return res.status(400).json({ error: 'Mật khẩu xác nhận không khớp.' });
    }

    const otp = Math.floor(100000 + Math.random() * 900000).toString();
    const salt = crypto.randomBytes(16).toString('hex');
    const newPasswordHash = hashPassword(String(newPassword), salt);
    const otpDigest = computeOtpDigest(otp, salt);
    const otpToken = signStatelessToken(
      'pw-otp',
      {
        identifier: targetUser.identifier,
        authType: targetUser.authType,
        salt,
        newPasswordHash,
        otpDigest,
      },
      5 * 60 * 1000
    );

    let emailSent = false;
    let smtpConfigured = false;
    if (targetUser.authType === 'gmail') {
      const mailRes = await sendOtpEmail(
        targetUser.identifier,
        'Mã OTP Đổi Mật Khẩu BATTLE ULTRA SEA',
        otp,
        'Bạn đang yêu cầu đổi mật khẩu tài khoản.'
      );
      smtpConfigured = mailRes.configured;
      if (mailRes.configured && !mailRes.sent) {
        return res.status(502).json({
          error:
            mailRes.error ||
            'Không thể gửi mã OTP đổi mật khẩu tới Gmail. Vui lòng kiểm tra lại cấu hình SMTP.',
        });
      }
      emailSent = mailRes.sent;
    }

    return res.json({
      ok: true,
      otpToken,
      emailSent,
      smtpConfigured,
      ...(emailSent ? {} : { mockOtp: otp }),
    });
  });

  app.post('/api/auth/change-password/verify-otp', (req, res) => {
    const auth = getAuthUser(req);
    if (!auth) return res.status(401).json({ error: 'Unauthorized' });
    const users = readJson<StoredUser[]>('users.json', []);
    const target = users.find(
      (u) =>
        u.authType === auth.user.authType &&
        u.identifier.toLowerCase() === auth.user.identifier.toLowerCase()
    );
    if (!target) return res.status(404).json({ error: 'Không tìm thấy tài khoản.' });

    const ipCheck = verifyChangePasswordIpMatch(req, target, users);
    if (!ipCheck.allowed) {
      return res.status(403).json({ error: ipCheck.reason });
    }

    const { otp, otpToken } = req.body || {};
    const cleanOtp = String(otp || '').trim();
    const record =
      typeof otpToken === 'string'
        ? verifyStatelessToken<{
            kind: string;
            jti: string;
            exp: number;
            identifier: string;
            authType: 'gmail' | 'roblox';
            salt: string;
            newPasswordHash: string;
            otpDigest: string;
          }>('pw-otp', otpToken)
        : null;
    if (!record) {
      return res.status(400).json({ error: 'Mã OTP không chính xác hoặc đã hết hạn.' });
    }
    if (
      record.identifier.toLowerCase() !== auth.user.identifier.toLowerCase() ||
      record.authType !== auth.user.authType
    ) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    if (!verifyOtpDigest(cleanOtp, record.salt, record.otpDigest)) {
      return res.status(400).json({ error: 'Mã OTP không chính xác hoặc đã hết hạn.' });
    }
    markJtiUsed(record.jti, record.exp);

    target.salt = record.salt;
    target.hash = record.newPasswordHash;
    writeJson('users.json', users);
    return res.json({ ok: true });
  });

  app.post('/api/auth/change-password', (req, res) => {
    const auth = getAuthUser(req);
    if (!auth) return res.status(401).json({ error: 'Unauthorized' });
    const users = readJson<StoredUser[]>('users.json', []);
    const target = users.find(
      (u) =>
        u.authType === auth.user.authType &&
        u.identifier.toLowerCase() === auth.user.identifier.toLowerCase()
    );
    if (!target) return res.status(404).json({ error: 'Không tìm thấy tài khoản.' });

    const ipCheck = verifyChangePasswordIpMatch(req, target, users);
    if (!ipCheck.allowed) {
      return res.status(403).json({ error: ipCheck.reason });
    }

    const { currentPassword, newPassword, confirmNewPassword } = req.body || {};
    if (!verifyPasswordHash(String(currentPassword || ''), target.salt, target.hash)) {
      return res.status(400).json({ error: 'Mật khẩu hiện tại không đúng.' });
    }
    if (!newPassword || String(newPassword).length < 6 || newPassword !== confirmNewPassword) {
      return res.status(400).json({ error: 'Mật khẩu mới không hợp lệ.' });
    }
    const salt = crypto.randomBytes(16).toString('hex');
    target.salt = salt;
    target.hash = hashPassword(String(newPassword), salt);
    writeJson('users.json', users);
    return res.json({ ok: true });
  });

  // 12. Reset Password via Link (stateless across serverless instances + single-use via credential signature)

  function resolveResetLinkRecord(token: string): {
    identifier: string;
    authType: 'gmail' | 'roblox';
    expiresAt: string;
    jti?: string;
    exp?: number;
    credSig?: string;
    tokenHash?: string;
    legacy?: boolean;
  } | null {
    if (!token) return null;
    const tokenHash = hashResetToken(token);
    const stateless = verifyStatelessToken<{
      kind: string;
      jti: string;
      exp: number;
      identifier: string;
      authType: 'gmail' | 'roblox';
      credSig: string;
    }>('reset-link', token);
    if (stateless && stateless.identifier && stateless.authType) {
      return {
        identifier: stateless.identifier,
        authType: stateless.authType,
        expiresAt: new Date(stateless.exp).toISOString(),
        jti: stateless.jti,
        exp: stateless.exp,
        credSig: stateless.credSig,
        tokenHash,
      };
    }

    const storedLinks = readJson<
      Record<
        string,
        {
          identifier: string;
          authType: 'gmail' | 'roblox';
          credSig?: string;
          expiresAt: string;
        }
      >
    >('reset-links.json', {});
    const kvRec = storedLinks[tokenHash];
    if (kvRec && kvRec.identifier && kvRec.authType && Date.now() <= Date.parse(kvRec.expiresAt)) {
      return {
        identifier: kvRec.identifier,
        authType: kvRec.authType,
        expiresAt: kvRec.expiresAt,
        credSig: kvRec.credSig,
        tokenHash,
      };
    }

    const legacyRecord = resetLinkStore.get(token);
    if (legacyRecord && Date.now() <= Date.parse(legacyRecord.expiresAt)) {
      return { ...legacyRecord, legacy: true };
    }
    return null;
  }

  app.get('/api/auth/reset-password/verify', async (req, res) => {
    const token = String(req.query.token || '').trim();
    let record = resolveResetLinkRecord(token);
    if (!record && token && getRemoteKvConfig()) {
      await ensureRemoteKvHydrated(true);
      record = resolveResetLinkRecord(token);
    }
    if (!record) {
      return res.status(400).json({ error: 'Đường dẫn đặt lại mật khẩu không hợp lệ hoặc đã hết hạn.' });
    }
    const users = readJson<StoredUser[]>('users.json', []);
    const target = users.find(
      (u) =>
        u.authType === record.authType &&
        u.identifier.toLowerCase() === record.identifier.toLowerCase()
    );
    if (!target) {
      return res.status(400).json({ error: 'Đường dẫn đặt lại mật khẩu không hợp lệ hoặc tài khoản không tồn tại.' });
    }
    if (record.credSig && computeCredentialSignature(target) !== record.credSig) {
      return res.status(400).json({ error: 'Đường dẫn đặt lại mật khẩu đã được sử dụng hoặc không còn hiệu lực.' });
    }
    return res.json({
      ok: true,
      identifier: target.identifier,
      authType: target.authType,
      expiresAt: record.expiresAt,
    });
  });

  app.post('/api/auth/reset-password/confirm', async (req, res) => {
    const { token, newPassword, confirmPassword } = req.body || {};
    const cleanToken = String(token || '').trim();
    let record = resolveResetLinkRecord(cleanToken);
    if (!record && cleanToken && getRemoteKvConfig()) {
      await ensureRemoteKvHydrated(true);
      record = resolveResetLinkRecord(cleanToken);
    }
    if (!record) {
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
    if (record.credSig && computeCredentialSignature(target) !== record.credSig) {
      return res.status(400).json({ error: 'Đường dẫn đặt lại mật khẩu đã được sử dụng hoặc không còn hiệu lực.' });
    }
    const salt = crypto.randomBytes(16).toString('hex');
    target.salt = salt;
    target.hash = hashPassword(String(newPassword), salt);
    delete target.sessionToken;
    writeJson('users.json', users);
    if (record.tokenHash) {
      const storedLinks = readJson<Record<string, unknown>>('reset-links.json', {});
      if (storedLinks[record.tokenHash]) {
        delete storedLinks[record.tokenHash];
        writeJson('reset-links.json', storedLinks);
      }
    }
    if (record.jti && record.exp) {
      markJtiUsed(record.jti, record.exp);
    }
    if (record.legacy) {
      resetLinkStore.delete(cleanToken);
    }
    return res.json({ ok: true });
  });

  // 13. Profile GET / PUT / Linh Thach / Gift Box
  app.get('/api/auth/profile', async (req, res) => {
    await Promise.all([processPendingVerifications(), processScheduledResetLinks()]);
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
  app.get('/api/state', async (_req, res) => {
    await Promise.all([processPendingVerifications(), processScheduledResetLinks()]);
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
    const salt = crypto.randomBytes(16).toString('hex');
    const otpDigest = computeOtpDigest(otp, salt);
    const otpToken = signStatelessToken(
      'support-otp',
      { email: cleanEmail, salt, otpDigest },
      5 * 60 * 1000
    );
    const mailRes = await sendOtpEmail(
      cleanEmail,
      'Mã OTP Phiếu Hỗ Trợ BATTLE ULTRA SEA',
      otp,
      'Bạn đang gửi yêu cầu hỗ trợ tại BATTLE ULTRA SEA.'
    );
    if (mailRes.configured && !mailRes.sent) {
      return res.status(502).json({
        error:
          mailRes.error ||
          'Không thể gửi mã OTP hỗ trợ tới Gmail. Vui lòng kiểm tra lại cấu hình SMTP.',
      });
    }
    return res.json({
      ok: true,
      otpToken,
      emailSent: mailRes.sent,
      smtpConfigured: mailRes.configured,
      ...(mailRes.sent ? {} : { mockOtp: otp }),
    });
  });

  app.post('/api/support/submit', (req, res) => {
    const { otp, otpToken, senderEmail } = req.body || {};
    if (otpToken) {
      const cleanOtp = String(otp || '').trim();
      const record =
        typeof otpToken === 'string'
          ? verifyStatelessToken<{
              kind: string;
              jti: string;
              exp: number;
              email: string;
              salt: string;
              otpDigest: string;
            }>('support-otp', otpToken)
          : null;
      if (!record || !verifyOtpDigest(cleanOtp, record.salt, record.otpDigest)) {
        return res.status(400).json({ error: 'Mã OTP không chính xác hoặc đã hết hạn.' });
      }
      if (senderEmail && String(senderEmail).trim().toLowerCase() !== record.email) {
        return res.status(400).json({ error: 'Gmail gửi phiếu không khớp với mã OTP.' });
      }
      markJtiUsed(record.jti, record.exp);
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

  // 17b. AI Support Recovery Chat + Gmail OTP Verification + 48h Automatic Reset Link
  app.post('/api/support/ai-chat', async (req, res) => {
    await processScheduledResetLinks();
    const {
      history,
      message,
      accountType,
      accountIdentifier,
      issueType,
      gmail,
      otpToken,
      autoDispatchOtp,
    } = req.body || {};

    const cleanMessage = String(message || '').trim().slice(0, 1200);
    if (!cleanMessage) {
      return res.status(400).json({ error: 'Vui lòng nhập nội dung trò chuyện hỗ trợ.' });
    }

    const cleanType: 'gmail' | 'roblox' | '' =
      accountType === 'gmail' || accountType === 'roblox' ? accountType : '';
    const cleanId = String(accountIdentifier || '').trim().slice(0, 120);
    const cleanIssue: 'Quên mật khẩu' | 'Tài khoản bị hack' | '' =
      issueType === 'Quên mật khẩu' || issueType === 'Tài khoản bị hack' ? issueType : '';
    const cleanTargetGmail = String(gmail || (cleanType === 'gmail' ? cleanId : '')).trim().toLowerCase();

    // 1. Kiểm tra nếu người chơi nhập trực tiếp mã OTP 6 chữ số vào khung chat
    const digitsOnly = cleanMessage.replace(/\D/g, '');
    const sixDigitMatch = digitsOnly.length === 6 ? digitsOnly : (cleanMessage.match(/\b\d{6}\b/)?.[0] || '');

    if (otpToken && sixDigitMatch && sixDigitMatch.length === 6) {
      const record = verifyStatelessToken<{
        kind: string;
        jti: string;
        exp: number;
        gmail: string;
        targetIdentifier: string;
        targetAuthType: 'gmail' | 'roblox';
        issueType: 'Quên mật khẩu' | 'Tài khoản bị hack';
        salt: string;
        otpDigest: string;
      }>('ai-support-otp', otpToken);

      if (!record || !verifyOtpDigest(sixDigitMatch, record.salt, record.otpDigest)) {
        return res.json({
          ok: true,
          verified: false,
          otpFailed: true,
          reply: `Mã xác thực "${sixDigitMatch}" bạn vừa nhập không chính xác hoặc đã hết hạn. Vui lòng kiểm tra lại Gmail (${record?.gmail || cleanTargetGmail || 'của bạn'}) và nhập đúng mã OTP 6 chữ số vào khung chat này để AI kiểm tra nhé!`,
        });
      }

      markJtiUsed(record.jti, record.exp);
      const nowMs = Date.now();
      const sendAtIso = new Date(nowMs + FORTY_EIGHT_HOURS_MS).toISOString();
      const baseUrl = resolveBaseUrlFromRequest(req);

      const jobs = readJson<ScheduledResetRecord[]>('scheduled-reset-links.json', []);
      const existingPendingIdx = jobs.findIndex(
        (j) =>
          j &&
          j.status === 'pending' &&
          j.targetAuthType === record.targetAuthType &&
          j.targetIdentifier.toLowerCase() === record.targetIdentifier.toLowerCase()
      );

      let savedJob: ScheduledResetRecord;
      if (existingPendingIdx >= 0) {
        savedJob = {
          ...jobs[existingPendingIdx],
          verifiedGmail: record.gmail,
          issueType: record.issueType,
          baseUrl,
          sendAt: sendAtIso,
          status: 'pending',
          sentAt: null,
          expiresAt: null,
        };
        jobs[existingPendingIdx] = savedJob;
      } else {
        savedJob = {
          id: `ai-sched-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`,
          targetIdentifier: record.targetIdentifier,
          targetAuthType: record.targetAuthType,
          verifiedGmail: record.gmail,
          issueType: record.issueType,
          baseUrl,
          requestedAt: new Date(nowMs).toISOString(),
          sendAt: sendAtIso,
          status: 'pending',
          sentAt: null,
          expiresAt: null,
          attempts: 0,
          nextRetryAt: null,
          lastError: null,
        };
        jobs.push(savedJob);
      }
      writeJson('scheduled-reset-links.json', jobs);

      const successReply = `MÃ CỦA BẠN ĐÃ KHỚP VỚI MÃ TÔI GỬI\n\n${AI_FINAL_RESET_MESSAGE}\n\n(Lưu ý: Sau khi nhận được qua Gmail, đường link đặt lại mật khẩu có hiệu lực trong vòng 15 phút.)`;

      return res.json({
        ok: true,
        verified: true,
        finalMessage: AI_FINAL_RESET_MESSAGE,
        reply: successReply,
        scheduledReset: {
          id: savedJob.id,
          targetIdentifier: savedJob.targetIdentifier,
          targetAuthType: savedJob.targetAuthType,
          verifiedGmail: savedJob.verifiedGmail,
          sendAt: savedJob.sendAt,
        },
      });
    }

    // 2. Tự động cấp mã OTP nếu autoDispatchOtp = true
    let autoOtpData: { otpToken: string; mockOtp?: string; emailSent: boolean } | null = null;
    if (autoDispatchOtp && cleanTargetGmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanTargetGmail)) {
      try {
        const otp = Math.floor(100000 + Math.random() * 900000).toString();
        const salt = crypto.randomBytes(16).toString('hex');
        const otpDigest = computeOtpDigest(otp, salt);
        const newOtpToken = signStatelessToken(
          'ai-support-otp',
          {
            gmail: cleanTargetGmail,
            targetIdentifier: cleanId || cleanTargetGmail,
            targetAuthType: cleanType || 'gmail',
            issueType: cleanIssue || 'Quên mật khẩu',
            salt,
            otpDigest,
          },
          15 * 60 * 1000
        );
        const mailRes = await sendOtpEmail(
          cleanTargetGmail,
          'Mã OTP Xác Thực Khôi Phục Tài Khoản BATTLE ULTRA SEA',
          otp,
          `Trợ Lý AI đang xác thực quyền sở hữu Gmail ${cleanTargetGmail} cho yêu cầu khôi phục tài khoản ${cleanId || cleanTargetGmail}.`
        );
        autoOtpData = {
          otpToken: newOtpToken,
          emailSent: Boolean(mailRes.sent),
          ...(mailRes.sent ? {} : { mockOtp: otp }),
        };
      } catch (e) {
        console.error('Auto OTP dispatch error:', e);
      }
    }

    const ai = getGeminiClient();
    if (!ai) {
      if (autoOtpData) {
        const fallbackReply = `Tôi đã tiếp nhận mô tả sự cố "${cleanIssue || 'khôi phục'}" của tài khoản ${cleanId || cleanTargetGmail}.\n\n${AI_SECURITY_OTP_NOTICE}\n\nMã OTP xác thực 6 chữ số đã được gửi tới Gmail ${cleanTargetGmail}.${autoOtpData.mockOtp ? ` (Do máy chủ chưa cấu hình SMTP ngoài: Mã OTP thử nghiệm là ${autoOtpData.mockOtp}).` : ''} Bạn hãy nhập trực tiếp mã OTP vào khung chat này để AI kiểm tra ngay nhé!`;
        return res.json({
          ok: true,
          reply: fallbackReply,
          readyForOtp: true,
          otpToken: autoOtpData.otpToken,
          mockOtp: autoOtpData.mockOtp,
          emailSent: autoOtpData.emailSent,
          extractedAccountType: cleanType,
          extractedAccountIdentifier: cleanId,
          extractedGmail: cleanTargetGmail,
          extractedIssueType: cleanIssue,
          accountFound: true,
        });
      }
      return res.status(503).json({
        error:
          'Trợ Lý AI chưa được cấu hình GEMINI_API_KEY trên máy chủ. Vui lòng thêm GEMINI_API_KEY trong Environment Variables.',
      });
    }

    const users = readJson<StoredUser[]>('users.json', []);
    let accountCheckStatus: 'not_checked' | 'found' | 'not_found' | 'banned' = 'not_checked';
    if (cleanId) {
      const matched = users.find((u) => {
        if (cleanType && u.authType !== cleanType) return false;
        return u.identifier.toLowerCase() === cleanId.toLowerCase();
      });
      if (!matched) {
        accountCheckStatus = 'not_found';
      } else if (matched.banned) {
        accountCheckStatus = 'banned';
      } else {
        accountCheckStatus = 'found';
      }
    }

    const safeHistory = Array.isArray(history)
      ? history
          .slice(-16)
          .filter(
            (item: any) =>
              item &&
              (item.role === 'user' || item.role === 'assistant') &&
              typeof item.text === 'string' &&
              item.text.trim().length > 0
          )
          .map((item: any) => ({
            role: item.role === 'assistant' ? ('model' as const) : ('user' as const),
            parts: [{ text: String(item.text).trim().slice(0, 1200) }],
          }))
      : [];

    const contextSummary = [
      `Thông tin form hiện tại:`,
      `- Loại tài khoản: ${cleanType || 'chưa chọn'}`,
      `- Tên đăng nhập / Gmail bị mất: ${cleanId || 'chưa nhập'}`,
      `- Lý do sự cố: ${cleanIssue || 'chưa chọn'}`,
      `- Trạng thái tra cứu nội bộ: ${accountCheckStatus}`,
      `- Gmail nhận OTP: ${cleanTargetGmail || 'chưa có'}`,
    ].join('\n');

    const systemInstruction = `Bạn là Trợ Lý AI Hỗ Trợ Khôi Phục Tài Khoản của cổng game BATTLE ULTRA SEA.
Nhiệm vụ của bạn là trò chuyện hỗ trợ người chơi gặp sự cố "Không thể đăng nhập", "Quên mật khẩu" hoặc "Tài khoản bị hack".

Quy trình bắt buộc:
1. Trả lời bằng tiếng Việt thân thiện, rõ ràng, ngắn gọn, đồng cảm và trấn an người chơi.
2. Xác nhận thông tin tài khoản (${cleanId || 'chưa nhập'} - ${cleanType || 'chưa rõ'}) và sự cố (${cleanIssue || 'chưa rõ'}).
3. Nhắc người chơi rằng hệ thống sẽ gửi mã OTP xác thực qua Gmail để bảo vệ tài khoản, và họ cần nhập mã OTP 6 chữ số vào ngay khung chat này để AI kiểm tra.
4. TUYỆT ĐỐI KHÔNG xuất câu "${AI_FINAL_RESET_MESSAGE}" trong bước trò chuyện này khi chưa xác thực OTP xong, vì câu cuối đó chỉ được gửi sau khi máy chủ xác thực thành công mã OTP 6 chữ số.

${contextSummary}`;

    try {
      const response = await generateGeminiContentWithRetry(ai, {
        contents: [
          ...safeHistory,
          { role: 'user', parts: [{ text: cleanMessage }] },
        ],
        config: {
          systemInstruction,
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              reply: {
                type: Type.STRING,
                description: 'Câu trả lời tiếng Việt cho người chơi.',
              },
              readyForOtp: {
                type: Type.BOOLEAN,
                description:
                  'true nếu người chơi đã cung cấp đủ thông tin sự cố và sẵn sàng xác thực OTP Gmail.',
              },
              extractedAccountType: {
                type: Type.STRING,
                description: 'gmail, roblox, hoặc chuỗi rỗng nếu chưa rõ.',
              },
              extractedAccountIdentifier: {
                type: Type.STRING,
                description: 'Tên đăng nhập Roblox hoặc Gmail bị mất nếu người chơi có nhắc tới.',
              },
              extractedGmail: {
                type: Type.STRING,
                description: 'Địa chỉ Gmail dùng để nhận OTP nếu người chơi có nhắc tới.',
              },
              extractedIssueType: {
                type: Type.STRING,
                description: 'Quên mật khẩu, Tài khoản bị hack, hoặc chuỗi rỗng.',
              },
            },
            required: ['reply', 'readyForOtp'],
          },
        },
      });

      const rawText = (response.text || '').trim();
      let parsed: any;
      try {
        parsed = JSON.parse(rawText || '{}');
      } catch {
        parsed = { reply: rawText, readyForOtp: false };
      }

      let replyText = String(parsed?.reply || '')
        .replace(AI_FINAL_RESET_MESSAGE, '')
        .trim();

      const nextAccountType =
        parsed?.extractedAccountType === 'gmail' || parsed?.extractedAccountType === 'roblox'
          ? parsed.extractedAccountType
          : cleanType;
      const nextIssueType =
        parsed?.extractedIssueType === 'Quên mật khẩu' ||
        parsed?.extractedIssueType === 'Tài khoản bị hack'
          ? parsed.extractedIssueType
          : cleanIssue;

      if (autoOtpData && cleanTargetGmail) {
        if (!replyText.includes(AI_SECURITY_OTP_NOTICE)) {
          replyText = `${replyText ? `${replyText}\n\n` : ''}${AI_SECURITY_OTP_NOTICE}`;
        }
        replyText = `${replyText}\n\nMã OTP xác thực 6 chữ số đã được gửi tới Gmail ${cleanTargetGmail}.${autoOtpData.mockOtp ? ` (Do máy chủ chưa cấu hình SMTP ngoài: Mã OTP thử nghiệm là ${autoOtpData.mockOtp}).` : ''} Bạn hãy nhập trực tiếp mã OTP vào khung chat này để AI kiểm tra ngay nhé!`;
      }

      return res.json({
        ok: true,
        reply:
          replyText ||
          (autoOtpData
            ? `${AI_SECURITY_OTP_NOTICE}\n\nMã OTP xác thực đã được gửi tới Gmail ${cleanTargetGmail}. Bạn hãy nhập trực tiếp mã OTP vào khung chat này để AI kiểm tra ngay nhé!`
            : 'Vui lòng nhập thông tin tài khoản bị mất và Gmail của bạn để gửi mã OTP xác thực.'),
        readyForOtp: Boolean(parsed?.readyForOtp || autoOtpData),
        ...(autoOtpData
          ? {
              otpToken: autoOtpData.otpToken,
              mockOtp: autoOtpData.mockOtp,
              emailSent: autoOtpData.emailSent,
            }
          : {}),
        extractedAccountType: nextAccountType,
        extractedAccountIdentifier: String(
          parsed?.extractedAccountIdentifier || cleanId || ''
        ).trim(),
        extractedGmail: cleanTargetGmail || String(parsed?.extractedGmail || '').trim().toLowerCase(),
        extractedIssueType: nextIssueType,
        accountFound: accountCheckStatus === 'found',
      });
    } catch (err: any) {
      console.error('Gemini AI support chat error:', err);
      if (isTransientGeminiError(err)) {
        const emailMatch = cleanMessage.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
        const inferredGmail = emailMatch ? emailMatch[0].toLowerCase() : cleanTargetGmail;
        const inferredIssue: 'Quên mật khẩu' | 'Tài khoản bị hack' | '' =
          cleanIssue ||
          (/hack|chiếm|mất\s*nick|đổi\s*mật\s*khẩu/i.test(cleanMessage)
            ? 'Tài khoản bị hack'
            : /quên|quen|không\s*nhớ|login|đăng\s*nhập/i.test(cleanMessage)
            ? 'Quên mật khẩu'
            : '');
        const inferredType: 'gmail' | 'roblox' | '' =
          cleanType ||
          (inferredGmail ? 'gmail' : /roblox/i.test(cleanMessage) ? 'roblox' : '');
        const inferredId = cleanId || inferredGmail;

        if (autoOtpData && cleanTargetGmail) {
          const fallbackReply = `Tôi đã tiếp nhận mô tả sự cố "${inferredIssue || 'khôi phục'}" của tài khoản ${inferredId || cleanId || ''}.\n\n${AI_SECURITY_OTP_NOTICE}\n\nMã OTP xác thực 6 chữ số đã được gửi tới Gmail ${cleanTargetGmail}.${autoOtpData.mockOtp ? ` (Mã OTP thử nghiệm: ${autoOtpData.mockOtp}).` : ''} Bạn hãy nhập trực tiếp mã OTP vào khung chat này để AI kiểm tra ngay nhé!`;
          return res.json({
            ok: true,
            reply: fallbackReply,
            readyForOtp: true,
            otpToken: autoOtpData.otpToken,
            mockOtp: autoOtpData.mockOtp,
            emailSent: autoOtpData.emailSent,
            extractedAccountType: inferredType,
            extractedAccountIdentifier: inferredId,
            extractedGmail: cleanTargetGmail,
            extractedIssueType: inferredIssue,
            accountFound: true,
          });
        }

        const fallbackReply =
          'Mình đã tiếp nhận yêu cầu hỗ trợ khôi phục tài khoản của bạn. Vui lòng kiểm tra lại thông tin và nhập mã OTP vào khung chat để mình kiểm tra nhé!';

        return res.json({
          ok: true,
          reply: fallbackReply,
          readyForOtp: Boolean(inferredIssue && inferredType),
          extractedAccountType: inferredType,
          extractedAccountIdentifier: inferredId,
          extractedGmail: inferredGmail,
          extractedIssueType: inferredIssue,
          accountFound: true,
        });
      }
      const formatted = formatGeminiApiError(err);
      return res.status(formatted.status).json({ error: formatted.message });
    }
  });

  app.post('/api/support/ai-request-otp', async (req, res) => {
    await processScheduledResetLinks();
    const { gmail, accountType, accountIdentifier, issueType } = req.body || {};
    const cleanGmail = String(gmail || '').trim().toLowerCase();
    const provider: 'gmail' | 'roblox' = accountType === 'roblox' ? 'roblox' : 'gmail';
    const cleanLostId = String(accountIdentifier || '').trim().toLowerCase();
    const cleanIssue: 'Quên mật khẩu' | 'Tài khoản bị hack' =
      issueType === 'Tài khoản bị hack' ? 'Tài khoản bị hack' : 'Quên mật khẩu';

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanGmail)) {
      return res.status(400).json({ error: 'Vui lòng nhập địa chỉ Gmail hợp lệ để nhận mã OTP.' });
    }
    if (!cleanLostId) {
      return res.status(400).json({ error: 'Vui lòng nhập tên đăng nhập hoặc Gmail của tài khoản bị mất.' });
    }

    const users = readJson<StoredUser[]>('users.json', []);
    const targetUser = users.find(
      (u) => u.authType === provider && u.identifier.toLowerCase() === cleanLostId
    );
    if (targetUser?.banned) {
      return res.status(403).json({
        error: 'Tài khoản này đang bị khóa trên hệ thống, không thể khôi phục tự động.',
      });
    }

    if (provider === 'gmail' && targetUser && cleanGmail !== targetUser.identifier.toLowerCase()) {
      return res.status(403).json({
        error:
          'Để xác thực đúng tài khoản Gmail bị mất, bạn phải gửi và nhập OTP bằng chính địa chỉ Gmail của tài khoản đó.',
      });
    }

    const resolvedTargetId = targetUser?.identifier || cleanLostId;
    const resolvedTargetAuth = targetUser?.authType || provider;

    const otp = Math.floor(100000 + Math.random() * 900000).toString();
    const salt = crypto.randomBytes(16).toString('hex');
    const otpDigest = computeOtpDigest(otp, salt);
    const otpToken = signStatelessToken(
      'ai-support-otp',
      {
        gmail: cleanGmail,
        targetIdentifier: resolvedTargetId,
        targetAuthType: resolvedTargetAuth,
        issueType: cleanIssue,
        salt,
        otpDigest,
      },
      10 * 60 * 1000
    );

    const mailRes = await sendOtpEmail(
      cleanGmail,
      'Mã OTP Xác Thực Khôi Phục Tài Khoản BATTLE ULTRA SEA',
      otp,
      `Trợ Lý AI đang xác thực quyền sở hữu Gmail ${cleanGmail} cho yêu cầu khôi phục (${cleanIssue}) tài khoản ${resolvedTargetId}.`
    );
    if (mailRes.configured && !mailRes.sent) {
      return res.status(502).json({
        error:
          mailRes.error ||
          'Không thể gửi mã OTP khôi phục tới Gmail. Vui lòng kiểm tra cấu hình SMTP.',
      });
    }

    return res.json({
      ok: true,
      otpToken,
      emailSent: mailRes.sent,
      smtpConfigured: mailRes.configured,
      ...(mailRes.sent ? {} : { mockOtp: otp }),
    });
  });

  app.post('/api/support/ai-verify-otp', async (req, res) => {
    await processScheduledResetLinks();
    const { otp, otpToken, history } = req.body || {};
    const cleanOtp = String(otp || '').replace(/\D/g, '').trim();
    if (cleanOtp.length !== 6) {
      return res.status(400).json({ error: 'Vui lòng nhập đủ 6 chữ số mã OTP.' });
    }

    const record =
      typeof otpToken === 'string'
        ? verifyStatelessToken<{
            kind: string;
            jti: string;
            exp: number;
            gmail: string;
            targetIdentifier: string;
            targetAuthType: 'gmail' | 'roblox';
            issueType: 'Quên mật khẩu' | 'Tài khoản bị hack';
            salt: string;
            otpDigest: string;
          }>('ai-support-otp', otpToken)
        : null;

    if (!record || !verifyOtpDigest(cleanOtp, record.salt, record.otpDigest)) {
      return res.status(400).json({ error: 'Mã OTP không chính xác hoặc đã hết hạn.' });
    }

    const users = readJson<StoredUser[]>('users.json', []);
    const targetUser = users.find(
      (u) =>
        u.authType === record.targetAuthType &&
        u.identifier.toLowerCase() === record.targetIdentifier.toLowerCase()
    );
    if (targetUser?.banned) {
      return res.status(403).json({
        error: 'Tài khoản này đang bị khóa trên hệ thống, không thể khôi phục tự động.',
      });
    }

    if (
      targetUser &&
      targetUser.authType === 'gmail' &&
      record.gmail.toLowerCase() !== targetUser.identifier.toLowerCase()
    ) {
      return res.status(403).json({ error: 'Gmail xác thực OTP không trùng khớp với tài khoản.' });
    }

    const ai = getGeminiClient();
    if (!ai) {
      return res.status(503).json({
        error:
          'Trợ Lý AI chưa được cấu hình GEMINI_API_KEY trên máy chủ để hoàn tất xác minh tự động.',
      });
    }

    const resolvedTargetId = targetUser?.identifier || record.targetIdentifier;
    const resolvedTargetAuth = targetUser?.authType || record.targetAuthType;

    const recentNotes = Array.isArray(history)
      ? history
          .slice(-6)
          .filter((h: any) => h && typeof h.text === 'string')
          .map((h: any) => `${h.role === 'assistant' ? 'AI' : 'User'}: ${String(h.text).slice(0, 300)}`)
          .join('\n')
      : '';

    let aiCheckMessage = '';
    try {
      const verifyPrompt = `Hệ thống máy chủ vừa kiểm tra thành công mã OTP 6 chữ số cho Gmail "${record.gmail}" tương ứng với tài khoản bị mất "${resolvedTargetId}" (${resolvedTargetAuth}, lý do: ${record.issueType}).
${recentNotes ? `Ngữ cảnh trò chuyện gần nhất:\n${recentNotes}\n` : ''}
Hãy viết 1 câu ngắn gọn (tiếng Việt, lịch sự) xác nhận đã kiểm tra đúng OTP và đúng tài khoản Gmail của người chơi, ngay trước tin nhắn kết thúc chính thức. KHÔNG viết câu "${AI_FINAL_RESET_MESSAGE}" trong câu này.`;

      const aiRes = await generateGeminiContentWithRetry(ai, {
        contents: verifyPrompt,
      });
      aiCheckMessage = (aiRes.text || '')
        .replace(AI_FINAL_RESET_MESSAGE, '')
        .trim();
    } catch (err: any) {
      console.error('Gemini AI verification confirmation error:', err);
      if (isTransientGeminiError(err)) {
        aiCheckMessage = `Hệ thống đã kiểm tra chính xác mã OTP và xác thực đúng tài khoản Gmail ${record.gmail} cho tài khoản ${resolvedTargetId}.`;
      } else {
        const formatted = formatGeminiApiError(err);
        return res.status(formatted.status).json({ error: formatted.message });
      }
    }

    markJtiUsed(record.jti, record.exp);

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const sendAtIso = new Date(nowMs + FORTY_EIGHT_HOURS_MS).toISOString();
    const baseUrl = resolveBaseUrlFromRequest(req);

    const jobs = readJson<ScheduledResetRecord[]>('scheduled-reset-links.json', []);
    const existingPendingIdx = jobs.findIndex(
      (j) =>
        j &&
        j.status === 'pending' &&
        j.targetAuthType === resolvedTargetAuth &&
        j.targetIdentifier.toLowerCase() === resolvedTargetId.toLowerCase()
    );

    let savedJob: ScheduledResetRecord;
    if (existingPendingIdx >= 0) {
      savedJob = {
        ...jobs[existingPendingIdx],
        verifiedGmail: record.gmail,
        issueType: record.issueType,
        baseUrl,
      };
      jobs[existingPendingIdx] = savedJob;
    } else {
      savedJob = {
        id: crypto.randomUUID(),
        targetIdentifier: resolvedTargetId,
        targetAuthType: resolvedTargetAuth,
        verifiedGmail: record.gmail,
        issueType: record.issueType,
        baseUrl,
        requestedAt: nowIso,
        sendAt: sendAtIso,
        status: 'pending',
        sentAt: null,
        expiresAt: null,
        attempts: 0,
        nextRetryAt: null,
        lastError: null,
      };
      jobs.unshift(savedJob);
    }
    writeJson('scheduled-reset-links.json', jobs);

    return res.json({
      ok: true,
      verified: true,
      aiCheckMessage:
        aiCheckMessage ||
        `AI đã kiểm tra chính xác mã OTP và xác thực quyền sở hữu Gmail ${record.gmail} cho tài khoản ${resolvedTargetId}.`,
      finalMessage: AI_FINAL_RESET_MESSAGE,
      scheduledReset: {
        id: savedJob.id,
        targetIdentifier: savedJob.targetIdentifier,
        targetAuthType: savedJob.targetAuthType,
        verifiedGmail: savedJob.verifiedGmail,
        requestedAt: savedJob.requestedAt,
        sendAt: savedJob.sendAt,
        status: savedJob.status,
      },
    });
  });

  const handleCronScheduledResets: express.RequestHandler = async (_req, res) => {
    await processPendingVerifications();
    const resetResult = await processScheduledResetLinks();
    await flushPendingRemoteWrites();
    return res.json({
      ok: true,
      checked: resetResult.checked,
      processed: resetResult.processed,
      remainingPending: resetResult.pending,
      failed: resetResult.failed,
    });
  };
  app.get('/api/cron/scheduled-resets', handleCronScheduledResets);
  app.post('/api/cron/scheduled-resets', handleCronScheduledResets);

  app.get('/api/owner/scheduled-resets', async (req, res) => {
    const auth = getAuthUser(req);
    if (!auth || !isOwnerIdentifier(auth.user.identifier)) {
      return res.status(403).json({ error: 'Chỉ Owner mới có quyền xem danh sách khôi phục 48H.' });
    }
    await processScheduledResetLinks();
    const jobs = readJson<ScheduledResetRecord[]>('scheduled-reset-links.json', []);
    return res.json({
      ok: true,
      records: jobs.slice(0, 100),
    });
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

  app.get('/api/donate/qr-maintenance', (_req, res) => {
    const state = readJson<any>('portal-state.json', {});
    const qrMaint = state.qrMaintenance || {};
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    return res.json({
      enabled: Boolean(qrMaint.enabled),
      message:
        String(qrMaint.message || '').trim() ||
        'Hệ thống nạp Chuyển Khoản / Mã QR đang bảo trì tạm thời. Vui lòng dùng Nạp Thẻ Cào hoặc quay lại sau.',
      updatedAt: qrMaint.updatedAt || state.updatedAt || null,
    });
  });

  app.put('/api/donate/qr-maintenance', (req, res) => {
    const auth = getAuthUser(req);
    if (!auth || !isAdminUser(auth.user)) {
      return res.status(403).json({ error: 'Chỉ Owner hoặc Admin mới có quyền bật/tắt bảo trì nạp mã QR.' });
    }
    const enabled = Boolean(req.body?.enabled);
    const customMsg = String(req.body?.message || '').trim();
    const state = readJson<any>('portal-state.json', {});
    const prevMsg = String(state.qrMaintenance?.message || '').trim();
    const nowIso = new Date().toISOString();
    state.qrMaintenance = {
      enabled,
      message:
        customMsg ||
        prevMsg ||
        'Hệ thống nạp Chuyển Khoản / Mã QR đang bảo trì tạm thời. Vui lòng dùng Nạp Thẻ Cào hoặc quay lại sau.',
      updatedAt: nowIso,
      updatedBy: auth.user.identifier,
    };
    state.updatedAt = nowIso;
    writeJson('portal-state.json', state);
    return res.json({
      ok: true,
      qrMaintenance: state.qrMaintenance,
    });
  });

  // VietQR Authentication & Token Endpoint (compatible with Vercel & server-side secrets)
  const handleVietQrAuth: express.RequestHandler = async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    const clientId = (process.env.VIETQR_CLIENT_ID || '').trim();
    const apiKey = (process.env.VIETQR_API_KEY || '').trim();
    const token = (process.env.VIETQR_TOKEN || '').trim();

    return res.json({
      ok: true,
      service: 'Battle Ultra Sea VietQR Gateway',
      version: 'v1.0',
      authenticated: Boolean(apiKey || token || clientId),
      clientIdConfigured: Boolean(clientId),
      apiKeyConfigured: Boolean(apiKey),
      tokenProvided: Boolean(token),
      token: token || (apiKey ? `ApiKey ${apiKey.slice(0, 6)}...` : null),
      timestamp: new Date().toISOString(),
    });
  };

  app.get('/vqr', handleVietQrAuth);
  app.post('/vqr', handleVietQrAuth);
  app.get('/api/vqr', handleVietQrAuth);
  app.post('/api/vqr', handleVietQrAuth);

  function evaluateCardUsability(
    cardType: string,
    serial: string,
    pin: string,
    existingCards: any[],
    excludeId?: string
  ) {
    const cleanType = cardType.toUpperCase();
    const cleanSerial = serial.trim();
    const cleanPin = pin.trim();

    const duplicateDetected = existingCards.some(
      (c) =>
        c.id !== excludeId &&
        c.status !== 'rejected' &&
        (String(c.pin || '').trim().toLowerCase() === cleanPin.toLowerCase() ||
          (String(c.serial || '').trim().toLowerCase() === cleanSerial.toLowerCase() &&
            String(c.cardType || '').toUpperCase() === cleanType))
    );

    const isFakePattern = (val: string) => {
      if (val.length < 6) return true;
      if (/^(.)\1+$/.test(val)) return true;
      const asc = '01234567890123456789';
      const desc = '98765432109876543210';
      if (asc.includes(val) || desc.includes(val)) return true;
      return false;
    };

    let formatValid = false;
    let formatDetail = '';

    if (isFakePattern(cleanSerial) || isFakePattern(cleanPin)) {
      formatValid = false;
      formatDetail = 'Cảnh báo: Số Seri hoặc Mã Thẻ có dấu hiệu dãy số lặp/liên tiếp bất thường.';
    } else if (cleanType === 'VIETTEL') {
      const okSerial = /^\d{11}$/.test(cleanSerial) || /^\d{14}$/.test(cleanSerial);
      const okPin = /^\d{13}$/.test(cleanPin) || /^\d{15}$/.test(cleanPin);
      formatValid = okSerial && okPin;
      formatDetail = formatValid
        ? 'Chuẩn thẻ Viettel (Seri 11/14 số, Mã thẻ 13/15 số) · Chưa trùng lặp.'
        : `Sai chuẩn Viettel (Seri cần 11 hoặc 14 số, hiện ${cleanSerial.length}; Mã thẻ cần 13 hoặc 15 số, hiện ${cleanPin.length}).`;
    } else if (cleanType === 'GARENA') {
      const okSerial = /^\d{9,12}$/.test(cleanSerial);
      const okPin = /^\d{16}$/.test(cleanPin);
      formatValid = okSerial && okPin;
      formatDetail = formatValid
        ? 'Chuẩn thẻ Garena (Seri 9-12 số, Mã thẻ 16 số) · Chưa trùng lặp.'
        : `Sai chuẩn Garena (Seri cần 9-12 số, hiện ${cleanSerial.length}; Mã thẻ cần 16 số, hiện ${cleanPin.length}).`;
    } else if (cleanType === 'ZING') {
      const okSerial = /^[A-Za-z0-9]{9,12}$/.test(cleanSerial);
      const okPin = /^[A-Za-z0-9]{9,12}$/.test(cleanPin);
      formatValid = okSerial && okPin;
      formatDetail = formatValid
        ? 'Chuẩn thẻ Zing (Seri & Mã thẻ 9-12 ký tự) · Chưa trùng lặp.'
        : `Sai chuẩn Zing (Seri & Mã thẻ cần 9-12 ký tự chữ/số).`;
    }

    if (duplicateDetected) {
      return {
        formatValid,
        duplicateDetected: true,
        usableAssessment: 'duplicate' as const,
        detail: 'Cảnh báo trùng lặp: Số Seri hoặc Mã Thẻ này đã tồn tại trên hệ thống.',
      };
    }

    if (isFakePattern(cleanSerial) || isFakePattern(cleanPin)) {
      return {
        formatValid: false,
        duplicateDetected: false,
        usableAssessment: 'invalid' as const,
        detail: formatDetail,
      };
    }

    return {
      formatValid,
      duplicateDetected: false,
      usableAssessment: formatValid ? ('valid_format' as const) : ('warning_format' as const),
      detail: formatDetail,
    };
  }

  function getCardGatewayConfig() {
    const url = (process.env.CARD_GATEWAY_URL || '').trim();
    const partnerId = (process.env.CARD_GATEWAY_PARTNER_ID || '').trim();
    const partnerKey = (process.env.CARD_GATEWAY_PARTNER_KEY || '').trim();
    if (!url || !partnerId || !partnerKey) return null;
    return { url, partnerId, partnerKey };
  }

  async function sendOwnerNewCardAlertEmail(card: any) {
    const smtp = createSmtpTransporter();
    if (!smtp) return;
    const targetEmail = (process.env.ADMIN_EMAIL || 'battleultraseasupport@gmail.com').trim();
    if (!targetEmail || !targetEmail.includes('@')) return;
    try {
      const safeUser = escapeHtml(String(card.userDisplayName || card.userIdentifier || ''));
      const safeType = escapeHtml(String(card.cardType || ''));
      const safeAmount = Number(card.declaredAmount || 0).toLocaleString('vi-VN');
      const safeSerial = escapeHtml(String(card.serial || ''));
      await smtp.transporter.sendMail({
        from: smtp.from,
        to: targetEmail,
        subject: `[BATTLE ULTRA SEA] Có thẻ ${card.cardType} ${safeAmount}đ mới chờ Owner xác thực`,
        text: `Thành viên ${card.userIdentifier} vừa gửi thẻ ${card.cardType} mệnh giá ${safeAmount} VNĐ (Seri: ${card.serial}). Vui lòng vào Hồ Sơ -> Quản Lý Thẻ để kiểm tra và duyệt cộng ${card.linhThachAmount} Linh Thạch.`,
        html: `
          <div style="font-family:Arial,sans-serif;background:#071222;color:#f1f5f9;padding:22px;border-radius:14px;max-width:520px;margin:0 auto;border:1px solid #ec4899;">
            <h3 style="margin:0 0 10px 0;color:#f472b6;">Thẻ Nạp Mới Chờ Xác Thực</h3>
            <p style="margin:0 0 8px 0;font-size:14px;">Người nạp: <strong>${safeUser}</strong></p>
            <p style="margin:0 0 8px 0;font-size:14px;">Loại thẻ: <strong>${safeType}</strong> · Mệnh giá: <strong>${safeAmount} VNĐ</strong> (+${card.linhThachAmount} Linh Thạch)</p>
            <p style="margin:0 0 12px 0;font-size:13px;color:#cbd5e1;">Số Seri: <code>${safeSerial}</code></p>
            <p style="margin:0;font-size:12px;color:#94a3b8;">Vui lòng mở Hồ Sơ → Quản Lý Thẻ để xác thực thẻ có dùng được không và cộng Linh Thạch.</p>
          </div>
        `,
      });
    } catch (err) {
      console.error('Failed to send Owner card alert email:', err);
    }
  }

  function approveAndCreditCardRecord(
    cardId: string,
    overrideAmount: number | undefined,
    processedBy: string
  ):
    | { ok: true; card: any; transaction: any; noteText: string }
    | { ok: false; status: number; error: string } {
    const cards = readJson<any[]>('card-recharges.json', []);
    const idx = cards.findIndex((c) => c.id === cardId);
    if (idx === -1) {
      return { ok: false, status: 404, error: 'Không tìm thấy thẻ.' };
    }
    const target = cards[idx];
    if (target.status === 'approved') {
      return { ok: false, status: 400, error: 'Thẻ này đã được duyệt và cộng Linh Thạch trước đó.' };
    }

    const finalAmount =
      typeof overrideAmount === 'number' && Number.isFinite(overrideAmount) && overrideAmount >= 10000
        ? Math.floor(overrideAmount)
        : Number(target.declaredAmount) || 0;

    if (finalAmount < 10000) {
      return {
        ok: false,
        status: 400,
        error: 'Mệnh giá thẻ hợp lệ tối thiểu là 10.000 VNĐ.',
      };
    }

    const linhThachAdded = Math.floor(finalAmount / 1000);
    const cardTypeName = String(target.cardType || '').toUpperCase();
    const formattedMoney = finalAmount.toLocaleString('vi-VN') + ' VNĐ';
    const noteText = `Đã Nạp ${cardTypeName} ${formattedMoney} Đã Cộng Vào Tài Khoản ${linhThachAdded} Linh Thạch`;

    const profiles = readJson<Record<string, any>>('user-profiles.json', {});
    const pKey = resolveRecordKey(profiles, `${target.userAuthType}:${target.userIdentifier}`);
    if (!profiles[pKey]) {
      profiles[pKey] = {
        authType: target.userAuthType,
        identifier: target.userIdentifier,
        linhThach: 0,
        linhThachExact: '0',
        linhThachInf: false,
        linhThachUnlocked: isOwnerIdentifier(target.userIdentifier),
      };
    }
    const targetProfile = profiles[pKey];
    if (!targetProfile.linhThachInf) {
      const curExact = safeBigInt(targetProfile.linhThachExact || targetProfile.linhThach || 0);
      const nextExact = curExact + BigInt(linhThachAdded);
      targetProfile.linhThachExact = nextExact.toString();
      targetProfile.linhThach = Number(nextExact);
      writeJson('user-profiles.json', profiles);
    }

    const txs = readJson<any[]>('linh-thach-transactions.json', []);
    const newTx = {
      id: crypto.randomUUID(),
      type: 'card_recharge',
      cardType: cardTypeName,
      cardAmount: finalAmount,
      amount: linhThachAdded,
      amountExact: linhThachAdded.toString(),
      senderIdentifier: 'Hệ Thống',
      senderAuthType: 'system',
      recipientIdentifier: target.userIdentifier,
      recipientAuthType: target.userAuthType,
      note: noteText,
      serial: String(target.serial || '').slice(0, 4) + '******',
      createdAt: new Date().toISOString(),
    };
    txs.unshift(newTx);
    writeJson('linh-thach-transactions.json', txs);

    const nowIso = new Date().toISOString();
    cards[idx] = {
      ...target,
      actualAmount: finalAmount,
      linhThachAmount: linhThachAdded,
      status: 'approved',
      verifiedNote: noteText,
      rejectReason: undefined,
      processedAt: nowIso,
      processedBy,
    };
    writeJson('card-recharges.json', cards);

    return { ok: true, card: cards[idx], transaction: newTx, noteText };
  }

  function processPendingCardsIfAutoEnabled() {
    if (getCardGatewayConfig()) return;
    const portalState = readJson<any>('portal-state.json', {});
    if (portalState.cardAutoApproveValid === false) return;

    const cards = readJson<any[]>('card-recharges.json', []);
    const pendingCards = cards.filter((c) => c.status === 'pending');
    if (pendingCards.length === 0) return;

    for (const card of pendingCards) {
      const currentCards = readJson<any[]>('card-recharges.json', []);
      const check = evaluateCardUsability(
        String(card.cardType || ''),
        String(card.serial || ''),
        String(card.pin || ''),
        currentCards,
        card.id
      );
      if (check.duplicateDetected || check.usableAssessment === 'invalid') {
        const idx = currentCards.findIndex((c) => c.id === card.id);
        if (idx !== -1 && currentCards[idx].status === 'pending') {
          currentCards[idx] = {
            ...currentCards[idx],
            status: 'rejected',
            validationCheck: check,
            rejectReason: check.detail || 'Thẻ không hợp lệ hoặc bị trùng lặp.',
            processedAt: new Date().toISOString(),
            processedBy: 'Hệ Thống Tự Động',
          };
          writeJson('card-recharges.json', currentCards);
        }
      } else {
        approveAndCreditCardRecord(card.id, undefined, 'Hệ Thống Tự Động');
      }
    }
  }

  processPendingCardsIfAutoEnabled();

  app.post('/api/donate/card', async (req, res) => {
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
      return res.status(400).json({
        error: 'Mệnh giá thẻ tối thiểu là 10.000 VNĐ.',
      });
    }
    if (!cleanSerial || !cleanPin || cleanSerial.length < 6 || cleanPin.length < 6) {
      return res.status(400).json({
        error: 'Vui lòng nhập đầy đủ Số seri và Mã thẻ hợp lệ (tối thiểu 6 ký tự).',
      });
    }

    const cards = readJson<any[]>('card-recharges.json', []);
    const cardTypeName = cleanType.toUpperCase() as 'VIETTEL' | 'ZING' | 'GARENA';
    const validationCheck = evaluateCardUsability(cardTypeName, cleanSerial, cleanPin, cards);

    if (validationCheck.duplicateDetected) {
      return res.status(400).json({
        error: 'Thẻ này (Số Seri hoặc Mã Thẻ) đã được gửi trước đó. Vui lòng kiểm tra lại.',
      });
    }
    if (validationCheck.usableAssessment === 'invalid') {
      return res.status(400).json({
        error: validationCheck.detail || 'Số Seri hoặc Mã Thẻ không hợp lệ.',
      });
    }

    const profiles = readJson<Record<string, any>>('user-profiles.json', {});
    const pKey = resolveRecordKey(profiles, `${auth.user.authType}:${auth.user.identifier}`);
    const userDisplayName = String(profiles[pKey]?.displayName || '').trim() || auth.user.identifier;

    const linhThachAmount = Math.floor(cleanAmount / 1000);
    const cardId = crypto.randomUUID();
    const newCard = {
      id: cardId,
      cardType: cardTypeName,
      declaredAmount: cleanAmount,
      linhThachAmount,
      serial: cleanSerial,
      pin: cleanPin,
      userIdentifier: auth.user.identifier,
      userAuthType: auth.user.authType,
      userDisplayName,
      status: 'pending',
      validationCheck,
      checkedAt: new Date().toISOString(),
      checkedBy: 'Hệ Thống Tự Động',
      createdAt: new Date().toISOString(),
      processedAt: null,
      processedBy: null,
    };

    cards.unshift(newCard);
    writeJson('card-recharges.json', cards);

    // If 24/7 Card Gateway is configured, auto-verify with carrier gateway immediately
    const gw = getCardGatewayConfig();
    if (gw) {
      try {
        const sign = crypto
          .createHash('md5')
          .update(`${gw.partnerKey}${cleanPin}${cleanSerial}`)
          .digest('hex');
        const gwRes = await fetch(gw.url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            telco: cardTypeName,
            code: cleanPin,
            serial: cleanSerial,
            amount: cleanAmount,
            request_id: cardId,
            partner_id: gw.partnerId,
            sign,
            command: 'charging',
          }),
        });
        const gwData: any = await gwRes.json().catch(() => ({}));
        const gwStatus = Number(gwData?.status);

        if (gwStatus === 1 || gwStatus === 2) {
          const actualVal = Number(gwData?.declared_value || gwData?.value || cleanAmount) || cleanAmount;
          const approved = approveAndCreditCardRecord(cardId, actualVal, 'Hệ Thống Gạch Thẻ 24/7');
          if (approved.ok) {
            return res.json({
              ok: true,
              pending: false,
              message: approved.noteText,
              profile: getOrBuildProfile(auth.user),
              card: {
                ...approved.card,
                pin: cleanPin.slice(0, 3) + '******' + cleanPin.slice(-2),
              },
            });
          }
        } else if (gwStatus && gwStatus !== 99) {
          const latestCards = readJson<any[]>('card-recharges.json', []);
          const idx = latestCards.findIndex((c) => c.id === cardId);
          const rejectMsg = String(gwData?.message || 'Thẻ không hợp lệ hoặc đã được sử dụng.');
          if (idx !== -1) {
            latestCards[idx] = {
              ...latestCards[idx],
              status: 'rejected',
              rejectReason: rejectMsg,
              processedAt: new Date().toISOString(),
              processedBy: 'Hệ Thống Gạch Thẻ 24/7',
            };
            writeJson('card-recharges.json', latestCards);
          }
          return res.status(400).json({ error: rejectMsg });
        }
      } catch (err) {
        console.error('Card gateway request failed, keeping card pending for Owner review:', err);
      }
    } else {
      const portalState = readJson<any>('portal-state.json', {});
      const autoApproveEnabled = portalState.cardAutoApproveValid !== false;
      if (autoApproveEnabled) {
        const approved = approveAndCreditCardRecord(cardId, cleanAmount, 'Hệ Thống Tự Động');
        if (approved.ok) {
          void sendOwnerNewCardAlertEmail({
            ...newCard,
            userDisplayName: `${userDisplayName} (Hệ thống đã tự kiểm tra & cộng ngay)`,
          });
          return res.json({
            ok: true,
            pending: false,
            autoApproved: true,
            message: approved.noteText,
            profile: getOrBuildProfile(auth.user),
            card: {
              ...approved.card,
              pin: cleanPin.slice(0, 3) + '******' + cleanPin.slice(-2),
            },
          });
        }
      }
      void sendOwnerNewCardAlertEmail(newCard);
    }

    return res.json({
      ok: true,
      pending: true,
      message: gw
        ? 'Thẻ đang được cổng gạch thẻ 24/7 kiểm tra tự động. Khi hợp lệ, Linh Thạch sẽ tự động cộng vào tài khoản của bạn.'
        : 'Thẻ cần kiểm tra thêm định dạng hoặc đang ở chế độ duyệt thủ công — đã lưu vào hàng chờ để Owner xác thực và cộng Linh Thạch.',
      card: {
        ...newCard,
        pin: cleanPin.slice(0, 3) + '******' + cleanPin.slice(-2),
      },
    });
  });

  // 24/7 Automatic Card Gateway Callback Webhook (works even when Owner is offline)
  const handleCardGatewayCallback = (req: express.Request, res: express.Response) => {
    const gw = getCardGatewayConfig();
    if (!gw) {
      return res.status(404).json({ error: 'Card gateway is not configured.' });
    }
    const payload = req.method === 'GET' ? req.query : req.body || {};
    const statusNum = Number(payload?.status);
    const requestId = String(payload?.request_id || '').trim();
    const code = String(payload?.code || '').trim();
    const serial = String(payload?.serial || '').trim();
    const callbackSign = String(payload?.callback_sign || '').trim().toLowerCase();

    const expectedSign = crypto
      .createHash('md5')
      .update(`${gw.partnerKey}${code}${serial}`)
      .digest('hex')
      .toLowerCase();

    if (!callbackSign || callbackSign !== expectedSign) {
      return res.status(403).json({ error: 'Invalid callback signature.' });
    }

    const cards = readJson<any[]>('card-recharges.json', []);
    const target = cards.find((c) => c.id === requestId);
    if (!target) {
      return res.status(404).json({ error: 'Card request not found.' });
    }
    if (target.status === 'approved') {
      return res.json({ ok: true, alreadyProcessed: true });
    }

    if (statusNum === 1 || statusNum === 2) {
      const actualVal = Number(payload?.value || payload?.declared_value || target.declaredAmount) || target.declaredAmount;
      const result = approveAndCreditCardRecord(target.id, actualVal, 'Hệ Thống Gạch Thẻ 24/7');
      return res.json({ ok: result.ok });
    }

    const idx = cards.findIndex((c) => c.id === target.id);
    if (idx !== -1) {
      cards[idx] = {
        ...cards[idx],
        status: 'rejected',
        rejectReason: String(payload?.message || 'Thẻ sai hoặc không dùng được (từ cổng 24/7).'),
        processedAt: new Date().toISOString(),
        processedBy: 'Hệ Thống Gạch Thẻ 24/7',
      };
      writeJson('card-recharges.json', cards);
    }
    return res.json({ ok: true, rejected: true });
  };
  app.post('/api/donate/card/callback', handleCardGatewayCallback);
  app.get('/api/donate/card/callback', handleCardGatewayCallback);

  app.get('/api/donate/cards/my', (req, res) => {
    const auth = getAuthUser(req);
    if (!auth) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    processPendingCardsIfAutoEnabled();
    const cards = readJson<any[]>('card-recharges.json', []);
    const myCards = cards
      .filter(
        (c) =>
          String(c.userIdentifier || '').trim().toLowerCase() ===
            auth.user.identifier.trim().toLowerCase() &&
          c.userAuthType === auth.user.authType
      )
      .map((c) => {
        const rawPin = String(c.pin || '');
        const maskedPin =
          rawPin.length > 5
            ? rawPin.slice(0, 3) + '******' + rawPin.slice(-2)
            : '******';
        return {
          ...c,
          pin: maskedPin,
        };
      });
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    return res.json({ ok: true, cards: myCards });
  });

  app.get('/api/owner/cards', (req, res) => {
    const auth = getAuthUser(req);
    if (!auth || !isOwnerIdentifier(auth.user.identifier)) {
      return res.status(403).json({ error: 'Chỉ Owner mới có quyền quản lý và xác thực thẻ.' });
    }
    processPendingCardsIfAutoEnabled();
    const cards = readJson<any[]>('card-recharges.json', []);
    const profiles = readJson<Record<string, any>>('user-profiles.json', {});
    const enriched = cards.map((c) => {
      const pKey = resolveRecordKey(profiles, `${c.userAuthType}:${c.userIdentifier}`);
      return {
        ...c,
        userDisplayName:
          String(profiles[pKey]?.displayName || c.userDisplayName || '').trim() ||
          c.userIdentifier,
      };
    });
    const portalState = readJson<any>('portal-state.json', {});
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    return res.json({
      ok: true,
      cards: enriched,
      gatewayConfigured: Boolean(getCardGatewayConfig()),
      smtpConfigured: Boolean(createSmtpTransporter()),
      autoApproveValid: portalState.cardAutoApproveValid !== false,
    });
  });

  app.put('/api/owner/cards/settings', (req, res) => {
    const auth = getAuthUser(req);
    if (!auth || !isOwnerIdentifier(auth.user.identifier)) {
      return res.status(403).json({ error: 'Chỉ Owner mới có quyền thay đổi chế độ duyệt thẻ.' });
    }
    const autoApproveValid = Boolean(req.body?.autoApproveValid);
    const portalState = readJson<any>('portal-state.json', {});
    portalState.cardAutoApproveValid = autoApproveValid;
    portalState.updatedAt = new Date().toISOString();
    writeJson('portal-state.json', portalState);
    if (autoApproveValid) {
      processPendingCardsIfAutoEnabled();
    }
    return res.json({ ok: true, autoApproveValid });
  });

  app.post('/api/owner/cards/:id/verify-check', (req, res) => {
    const auth = getAuthUser(req);
    if (!auth || !isOwnerIdentifier(auth.user.identifier)) {
      return res.status(403).json({ error: 'Chỉ Owner mới có quyền kiểm tra xác thực thẻ.' });
    }
    const cardId = String(req.params.id || '').trim();
    const cards = readJson<any[]>('card-recharges.json', []);
    const idx = cards.findIndex((c) => c.id === cardId);
    if (idx === -1) {
      return res.status(404).json({ error: 'Không tìm thấy thẻ cần kiểm tra.' });
    }
    const target = cards[idx];
    const validationCheck = evaluateCardUsability(
      String(target.cardType || ''),
      String(target.serial || ''),
      String(target.pin || ''),
      cards,
      target.id
    );
    cards[idx] = {
      ...target,
      validationCheck,
      checkedAt: new Date().toISOString(),
      checkedBy: auth.user.identifier,
    };
    writeJson('card-recharges.json', cards);
    return res.json({ ok: true, card: cards[idx] });
  });

  app.post('/api/owner/cards/:id/approve', (req, res) => {
    const auth = getAuthUser(req);
    if (!auth || !isOwnerIdentifier(auth.user.identifier)) {
      return res.status(403).json({ error: 'Chỉ Owner mới có quyền duyệt cộng Linh Thạch thẻ.' });
    }
    const cardId = String(req.params.id || '').trim();
    const overrideAmount = Number(req.body?.actualAmount);
    const result = approveAndCreditCardRecord(
      cardId,
      Number.isFinite(overrideAmount) && overrideAmount >= 10000 ? overrideAmount : undefined,
      auth.user.identifier
    );
    if (!result.ok) {
      return res.status(result.status).json({ error: result.error });
    }

    const isSelfApproved =
      String(result.card.userIdentifier || '').trim().toLowerCase() ===
        auth.user.identifier.trim().toLowerCase() &&
      result.card.userAuthType === auth.user.authType;

    return res.json({
      ok: true,
      message: result.noteText,
      card: result.card,
      transaction: result.transaction,
      selfProfile: isSelfApproved ? getOrBuildProfile(auth.user) : undefined,
    });
  });

  app.post('/api/owner/cards/:id/reject', (req, res) => {
    const auth = getAuthUser(req);
    if (!auth || !isOwnerIdentifier(auth.user.identifier)) {
      return res.status(403).json({ error: 'Chỉ Owner mới có quyền từ chối thẻ.' });
    }
    const cardId = String(req.params.id || '').trim();
    const cards = readJson<any[]>('card-recharges.json', []);
    const idx = cards.findIndex((c) => c.id === cardId);
    if (idx === -1) {
      return res.status(404).json({ error: 'Không tìm thấy thẻ.' });
    }
    const target = cards[idx];
    if (target.status === 'approved') {
      return res.status(400).json({ error: 'Thẻ này đã được duyệt cộng Linh Thạch rồi, không thể từ chối.' });
    }
    const reason =
      String(req.body?.reason || '').trim() ||
      'Thẻ không dùng được / sai mệnh giá / mã thẻ đã sử dụng.';
    cards[idx] = {
      ...target,
      status: 'rejected',
      rejectReason: reason,
      processedAt: new Date().toISOString(),
      processedBy: auth.user.identifier,
    };
    writeJson('card-recharges.json', cards);
    return res.json({
      ok: true,
      message: 'Đã đánh dấu thẻ không dùng được và không cộng Linh Thạch.',
      card: cards[idx],
    });
  });

  app.post('/api/owner/cards/:id/revoke', (req, res) => {
    const auth = getAuthUser(req);
    if (!auth || !isOwnerIdentifier(auth.user.identifier)) {
      return res.status(403).json({ error: 'Chỉ Owner mới có quyền thu hồi Linh Thạch thẻ lỗi.' });
    }
    const cardId = String(req.params.id || '').trim();
    const cards = readJson<any[]>('card-recharges.json', []);
    const idx = cards.findIndex((c) => c.id === cardId);
    if (idx === -1) {
      return res.status(404).json({ error: 'Không tìm thấy thẻ.' });
    }
    const target = cards[idx];
    if (target.status !== 'approved') {
      return res.status(400).json({ error: 'Chỉ có thể thu hồi thẻ đang ở trạng thái Đã Duyệt / Đã Cộng.' });
    }

    const reason =
      String(req.body?.reason || '').trim() ||
      'Thẻ giả / đã sử dụng / không hợp lệ sau khi Owner hậu kiểm.';
    const linhThachToDeduct = Math.max(0, Number(target.linhThachAmount) || 0);

    if (linhThachToDeduct > 0) {
      const profiles = readJson<Record<string, any>>('user-profiles.json', {});
      const pKey = resolveRecordKey(profiles, `${target.userAuthType}:${target.userIdentifier}`);
      if (profiles[pKey] && !profiles[pKey].linhThachInf) {
        const curExact = safeBigInt(profiles[pKey].linhThachExact || profiles[pKey].linhThach || 0);
        const deductBig = BigInt(linhThachToDeduct);
        const nextExact = curExact > deductBig ? curExact - deductBig : 0n;
        profiles[pKey].linhThachExact = nextExact.toString();
        profiles[pKey].linhThach = Number(nextExact);
        writeJson('user-profiles.json', profiles);
      }

      const txs = readJson<any[]>('linh-thach-transactions.json', []);
      txs.unshift({
        id: crypto.randomUUID(),
        type: 'card_revoke',
        cardType: String(target.cardType || '').toUpperCase(),
        amount: linhThachToDeduct,
        amountExact: linhThachToDeduct.toString(),
        senderIdentifier: target.userIdentifier,
        senderAuthType: target.userAuthType,
        recipientIdentifier: 'Hệ Thống',
        recipientAuthType: 'system',
        note: `Thu Hồi ${linhThachToDeduct} Linh Thạch Do Thẻ ${String(target.cardType || '').toUpperCase()} Không Dùng Được (${reason})`,
        serial: String(target.serial || '').slice(0, 4) + '******',
        createdAt: new Date().toISOString(),
      });
      writeJson('linh-thach-transactions.json', txs);
    }

    cards[idx] = {
      ...target,
      status: 'rejected',
      rejectReason: reason,
      revokedAt: new Date().toISOString(),
      processedBy: auth.user.identifier,
    };
    writeJson('card-recharges.json', cards);

    const isSelfRevoked =
      String(target.userIdentifier || '').trim().toLowerCase() ===
        auth.user.identifier.trim().toLowerCase() &&
      target.userAuthType === auth.user.authType;

    return res.json({
      ok: true,
      message: `Đã đánh dấu thẻ lỗi và thu hồi ${linhThachToDeduct} Linh Thạch từ tài khoản ${target.userIdentifier}.`,
      card: cards[idx],
      selfProfile: isSelfRevoked ? getOrBuildProfile(auth.user) : undefined,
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
        linhThachUnlocked: isOwnerIdentifier(u.identifier) || Boolean(p.linhThachUnlocked),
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

  app.post('/api/admin/users/create-reset-link', async (req, res) => {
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
    const baseUrl = resolveBaseUrlFromRequest(req);
    const { resetUrl, expiresAt } = issueResetPasswordLink(target, baseUrl);

    const targetEmail = String(recipientEmail || target.identifier || '').trim().toLowerCase();
    let emailDispatched = false;
    let emailNote = 'Chưa cấu hình SMTP nên chỉ tạo link thủ công để bạn sao chép gửi cho người chơi.';
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(targetEmail)) {
      const mailRes = await sendResetPasswordLinkEmail(
        targetEmail,
        target.identifier,
        resetUrl,
        `Nhấn vào nút bên dưới để đặt lại mật khẩu mới cho tài khoản ${target.identifier}:`
      );
      if (mailRes.sent) {
        emailDispatched = true;
        emailNote = `Đã gửi liên kết đặt lại mật khẩu tới ${targetEmail}.`;
      } else if (mailRes.configured) {
        emailNote = 'Không thể gửi email tự động qua SMTP — bạn vẫn có thể sao chép liên kết bên dưới gửi trực tiếp.';
      }
    }

    if (process.env.VERCEL && !process.env.SESSION_SECRET?.trim() && !getRemoteKvConfig()) {
      emailNote +=
        ' Lưu ý: Máy chủ Vercel chưa cấu hình SESSION_SECRET (hoặc KV) trong Environment Variables nên link có thể hết hiệu lực khi đổi serverless container — hãy thêm SESSION_SECRET và Redeploy.';
    }

    return res.json({
      ok: true,
      resetUrl,
      recipientEmail: targetEmail,
      expiresAt,
      emailDispatched,
      emailNote,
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

  app.post('/api/owner/recover-account', (req, res) => {
    const auth = getAuthUser(req);
    if (!auth || !isOwnerIdentifier(auth.user.identifier)) {
      return res.status(403).json({ error: 'Chỉ Owner mới có quyền khôi phục tài khoản.' });
    }

    const { email, password } = req.body || {};
    const cleanEmail = String(email || '').trim().toLowerCase();
    const rawPassword = String(password ?? '');

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return res.status(400).json({ error: 'Vui lòng nhập địa chỉ Gmail hợp lệ.' });
    }
    if (rawPassword.length < 6) {
      return res.status(400).json({ error: 'Mật khẩu phải có ít nhất 6 ký tự.' });
    }

    const users = readJson<StoredUser[]>('users.json', []);
    const existing = users.find(
      (u) => u.authType === 'gmail' && u.identifier.toLowerCase() === cleanEmail
    );

    if (existing?.banned) {
      return res.status(400).json({
        error: 'Tài khoản này đang bị Ban. Vui lòng Unban trong danh sách thành viên trước.',
      });
    }

    const salt = crypto.randomBytes(16).toString('hex');
    const hash = hashPassword(rawPassword, salt);
    const nowIso = new Date().toISOString();
    let created = false;

    if (existing) {
      existing.salt = salt;
      existing.hash = hash;
      delete existing.sessionToken;
      delete existing.registeredIp;
      delete existing.registeredSubnet;
      delete existing.lastLoginIp;
    } else {
      created = true;
      users.push({
        identifier: cleanEmail,
        authType: 'gmail',
        salt,
        hash,
        role: isOwnerIdentifier(cleanEmail) ? 'admin' : 'user',
        banned: false,
        createdAt: nowIso,
      });
    }
    writeJson('users.json', users);

    const profiles = readJson<Record<string, any>>('user-profiles.json', {});
    const targetIdentifier = existing ? existing.identifier : cleanEmail;
    const pKey = resolveRecordKey(profiles, `gmail:${targetIdentifier}`);
    if (!profiles[pKey]) {
      profiles[pKey] = {
        key: `gmail:${targetIdentifier}`,
        displayName: '',
        avatarUrl: '',
        linhThach: 100,
        linhThachExact: '100',
        linhThachInf: false,
        linhThachUnlocked: isOwnerIdentifier(targetIdentifier),
        giftBoxClaimed: false,
        verified: false,
        verifiedAt: null,
        updatedAt: nowIso,
      };
      writeJson('user-profiles.json', profiles);
    }

    return res.json({
      ok: true,
      created,
      identifier: targetIdentifier,
    });
  });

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

  // 19b. Owner-only SMTP status & test delivery for Gmail OTP
  app.get('/api/owner/smtp-status', (req, res) => {
    const auth = getAuthUser(req);
    if (!auth || !isOwnerIdentifier(auth.user.identifier)) {
      return res.status(403).json({ error: 'Chỉ Owner mới có quyền xem trạng thái SMTP.' });
    }
    const smtp = createSmtpTransporter();
    if (!smtp) {
      return res.json({
        configured: false,
        host: (process.env.SMTP_HOST || 'smtp.gmail.com').trim(),
        port: Number(process.env.SMTP_PORT) || 465,
        smtpUserMasked: null,
      });
    }
    const atIdx = smtp.smtpUser.indexOf('@');
    const masked =
      atIdx > 2
        ? `${smtp.smtpUser.slice(0, 2)}***${smtp.smtpUser.slice(atIdx)}`
        : smtp.smtpUser;
    return res.json({
      configured: true,
      host: smtp.host,
      port: smtp.port,
      smtpUserMasked: masked,
    });
  });

  app.post('/api/owner/smtp-test', async (req, res) => {
    const auth = getAuthUser(req);
    if (!auth || !isOwnerIdentifier(auth.user.identifier)) {
      return res.status(403).json({ error: 'Chỉ Owner mới có quyền kiểm tra gửi Gmail OTP.' });
    }
    const rawTarget = String(req.body?.recipientEmail || '').trim().toLowerCase();
    const fallbackOwnerEmail =
      auth.user.authType === 'gmail'
        ? auth.user.identifier
        : (process.env.ADMIN_EMAIL || 'battleultraseasupport@gmail.com').trim().toLowerCase();
    const targetEmail = rawTarget || fallbackOwnerEmail;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(targetEmail)) {
      return res.status(400).json({ error: 'Địa chỉ Gmail nhận thử nghiệm không hợp lệ.' });
    }

    const testOtp = Math.floor(100000 + Math.random() * 900000).toString();
    const mailRes = await sendOtpEmail(
      targetEmail,
      'Kiểm Tra Gửi Gmail OTP BATTLE ULTRA SEA',
      testOtp,
      'Đây là email kiểm tra cấu hình gửi mã OTP từ hệ thống BATTLE ULTRA SEA.'
    );
    if (!mailRes.configured) {
      return res.status(400).json({
        ok: false,
        configured: false,
        error:
          'Máy chủ chưa có biến môi trường SMTP_USER và SMTP_PASS (Mật khẩu ứng dụng Gmail 16 ký tự). Vui lòng thêm trong Secrets / Vercel Environment Variables rồi deploy lại.',
      });
    }
    if (!mailRes.sent) {
      return res.status(502).json({
        ok: false,
        configured: true,
        error: mailRes.error || 'Gửi email thử nghiệm thất bại.',
      });
    }
    return res.json({
      ok: true,
      configured: true,
      message: `Đã gửi email OTP thử nghiệm tới ${targetEmail}. Hãy kiểm tra Hộp thư đến (hoặc Spam).`,
    });
  });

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
