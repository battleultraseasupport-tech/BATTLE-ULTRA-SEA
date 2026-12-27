import express from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import nodemailer from 'nodemailer';
import QRCode from 'qrcode';
import sharp from 'sharp';
import opentype from 'opentype.js';
import { GoogleGenAI, Type } from '@google/genai';
import {
  buildCardQrPayload,
  CARD_LAYOUT,
  CARD_TEMPLATE_HEIGHT,
  CARD_TEMPLATE_WIDTH,
} from '../src/lib/battleCardArtwork.ts';

const SEED_DATA_DIR = path.resolve(process.cwd(), 'data');
const TMP_DATA_DIR = path.resolve(os.tmpdir(), 'battle-ultra-sea-data');
const PUBLIC_ASSETS_DIR = path.resolve(process.cwd(), 'public', 'assets', 'aistudio');
const PUBLIC_FONTS_DIR = path.resolve(process.cwd(), 'public', 'assets', 'fonts');
const TICH_XANH_FILENAME = 't_ch_xanh_97c044b7.png';
const BATTLE_CARD_TEMPLATE_FILENAME = 'download_13ac9405.png';
const BATTLE_CARD_FONT_FILENAME = 'JetBrainsMono-ExtraBold.ttf';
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
  return (
    isOwnerIdentifier(user.identifier) ||
    String(user.role || '').trim().toLowerCase() === 'admin'
  );
}

function isContentManager(user: StoredUser | null): boolean {
  if (!user) return false;
  return isAdminUser(user) || String(user.role || '').trim().toLowerCase() === 'manager';
}

const DEFAULT_DATA_FILES: Record<string, string> = {
  'users.json': '[]',
  'user-profiles.json': '{}',
  'registration-locks.json':
    '{"ipLocks":{},"subnetLocks":{},"deviceLocks":{},"fingerprintLocks":{}}',
  'gift-box-claims.json': '{}',
  'linh-thach-transactions.json': '[]',
  'card-recharges.json': '[]',
  'battle-cards.json': '[]',
  'donate-orders.json': '[]',
  'roblox-withdrawals.json': '[]',
  'roblox-xutien-config.json': '{}',
  'bank-transactions.json': '[]',
  'card-support-tickets.json': '[]',
  'support-tickets.json': '[]',
  'ai-support-ratings.json': '[]',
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
          'Lỗi nạp thẻ',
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

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      const err: any = new Error(`${label} timed out after ${timeoutMs}ms`);
      err.status = 504;
      err.code = 'ETIMEDOUT';
      reject(err);
    }, timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}

function isTransientGeminiError(err: any): boolean {
  const status = Number(err?.status || 0);
  const code = String(err?.code || '');
  const msg = String(err?.message || '');
  return (
    status === 503 ||
    status === 504 ||
    status === 429 ||
    status === 500 ||
    code === 'ETIMEDOUT' ||
    /"code":\s*(503|504|429|500)/i.test(msg) ||
    /UNAVAILABLE|high demand|RESOURCE_EXHAUSTED|try again later|timed out|TIMEOUT|DEADLINE_EXCEEDED/i.test(
      msg
    )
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
  if (parsedStatus === 504 || /timed out|TIMEOUT|DEADLINE_EXCEEDED/i.test(innerMsg)) {
    return {
      status: 504,
      message: 'Trợ Lý AI phản hồi quá lâu (HTTP 504). Vui lòng thử lại sau vài giây.',
    };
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

function normalizeJsonSchemaForInteractions(schema: any): any {
  if (!schema || typeof schema !== 'object') return schema;
  const out: any = { ...schema };
  if (typeof out.type === 'string') {
    out.type = out.type.toLowerCase();
  }
  if (out.properties && typeof out.properties === 'object') {
    const props: Record<string, any> = {};
    for (const [key, val] of Object.entries(out.properties)) {
      props[key] = normalizeJsonSchemaForInteractions(val);
    }
    out.properties = props;
  }
  if (out.items) {
    out.items = normalizeJsonSchemaForInteractions(out.items);
  }
  return out;
}

async function generateGeminiContentWithRetry(
  ai: GoogleGenAI,
  params: { contents: any; config?: any }
): Promise<{ text: string }> {
  const timeoutMs = 12000;
  let input: any = params.contents;
  if (Array.isArray(params.contents)) {
    input = params.contents
      .map((item: any) => {
        const roleLabel = item?.role === 'model' ? 'Trợ Lý AI' : 'Người chơi';
        const txt = Array.isArray(item?.parts)
          ? item.parts.map((p: any) => String(p?.text || '')).join(' ')
          : String(item?.text || '');
        return `${roleLabel}: ${txt}`;
      })
      .join('\n\n');
  }
  const systemInstruction = params.config?.systemInstruction
    ? String(params.config.systemInstruction)
    : undefined;
  const wantsJson = params.config?.responseMimeType === 'application/json';
  const normalizedSchema = params.config?.responseSchema
    ? normalizeJsonSchemaForInteractions(params.config.responseSchema)
    : undefined;

  const interaction = await withTimeout(
    ai.interactions.create({
      model: 'gemini-3.5-flash-lite',
      input,
      ...(systemInstruction ? { system_instruction: systemInstruction } : {}),
      generation_config: { thinking_level: 'minimal' },
      ...(wantsJson && normalizedSchema
        ? {
            response_format: {
              type: 'text',
              mime_type: 'application/json',
              schema: normalizedSchema,
            } as any,
          }
        : {}),
      store: false,
    }),
    timeoutMs,
    'Gemini AI support'
  );
  return { text: (interaction.output_text || '').trim() };
}

async function createGeminiInteractionWithRetry(
  ai: GoogleGenAI,
  params: {
    input: any;
    systemInstruction?: string;
    thinkingLevel?: 'minimal' | 'low' | 'medium' | 'high';
  }
): Promise<string> {
  const timeoutMs = 12000;
  const interaction = await withTimeout(
    ai.interactions.create({
      model: 'gemini-3.5-flash-lite',
      input: params.input,
      ...(params.systemInstruction ? { system_instruction: params.systemInstruction } : {}),
      generation_config: {
        thinking_level: params.thinkingLevel === 'low' ? 'minimal' : (params.thinkingLevel ?? 'minimal'),
      },
      store: false,
    }),
    timeoutMs,
    'Gemini AI card support'
  );
  const text = (interaction.output_text || '').trim();
  if (!text) {
    throw new Error('Trợ Lý AI không trả về nội dung.');
  }
  return text;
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

  const allowedOrigins = new Set<string>([
    'https://battle-ultra-sea.vercel.app',
    'https://battleultrasea.vn',
    'https://www.battleultrasea.vn',
    'http://localhost:3000',
    'http://127.0.0.1:3000',
  ]);
  const envAppOrigin = (process.env.APP_URL || '').trim().replace(/\/+$/, '');
  if (envAppOrigin && /^https?:\/\//i.test(envAppOrigin)) {
    try {
      allowedOrigins.add(new URL(envAppOrigin).origin);
    } catch {
      // Ignore invalid APP_URL
    }
  }
  for (const rawOrigin of (process.env.ALLOWED_ORIGINS || '').split(',')) {
    const cleaned = rawOrigin.trim().replace(/\/+$/, '');
    if (cleaned) {
      allowedOrigins.add(cleaned);
    }
  }
  const isAllowedOrigin = (origin: string): boolean => {
    if (!origin) return false;
    if (allowedOrigins.has(origin)) return true;
    return /^https:\/\/battle-ultra-sea(?:-[a-z0-9-]+)?\.vercel\.app$/i.test(origin);
  };

  app.use((req, res, next) => {
    const originHeader =
      typeof req.headers.origin === 'string'
        ? req.headers.origin.trim().replace(/\/+$/, '')
        : '';
    if (originHeader && isAllowedOrigin(originHeader)) {
      res.setHeader('Access-Control-Allow-Origin', originHeader);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type, Authorization, X-API-Key, X-Requested-With, X-Device-Id, X-Device-Fingerprint'
      );
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      if (req.method === 'OPTIONS') {
        return res.status(204).end();
      }
    }
    return next();
  });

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

  app.use(
    express.json({
      limit: '2mb',
      verify: (req: any, _res, buf) => {
        if (buf && buf.length > 0) {
          req.rawBody = buf;
        }
      },
    })
  );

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

  function resolveUserForToken(token: string | null, users: StoredUser[]): { user: StoredUser; token: string } | null {
    if (!token) return null;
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

  function getAuthUser(req: express.Request): { user: StoredUser; token: string } | null {
    const authHeader = req.headers.authorization;
    const bearerToken =
      typeof authHeader === 'string' && authHeader.toLowerCase().startsWith('bearer ')
        ? authHeader.slice(7).trim()
        : '';
    const cookieToken =
      typeof (req as any).cookies?.sessionToken === 'string'
        ? (req as any).cookies.sessionToken.trim()
        : '';
    if (!bearerToken && !cookieToken) return null;
    const users = readJson<StoredUser[]>('users.json', []);
    if (bearerToken) {
      const fromBearer = resolveUserForToken(bearerToken, users);
      if (fromBearer) return fromBearer;
    }
    if (cookieToken && cookieToken !== bearerToken) {
      const fromCookie = resolveUserForToken(cookieToken, users);
      if (fromCookie) return fromCookie;
    }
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
      linhThachUnlocked:
        isOwnerIdentifier(user.identifier) ||
        (typeof existing.linhThachUnlocked === 'boolean' ? existing.linhThachUnlocked : true),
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

  // 0. Public API Index, Health & REST v1 Endpoints (https://battle-ultra-sea.vercel.app/#/)
  const handleApiHealth = (req: express.Request, res: express.Response) => {
    const baseUrl = resolveBaseUrlFromRequest(req);
    const kv = getRemoteKvConfig();
    const storageMode = kv ? 'remote_kv' : DATA_DIR ? 'local_file' : 'memory';
    const smtpConfigured = Boolean(createSmtpTransporter());
    const aiConfigured = Boolean(getGeminiClient());
    const xuTienKeyCfg = readJson<{ keyHash?: string }>('roblox-xutien-config.json', {});
    const generatedRobloxKeyActive = Boolean(
      xuTienKeyCfg &&
        typeof xuTienKeyCfg.keyHash === 'string' &&
        /^[a-f0-9]{64}$/i.test(xuTienKeyCfg.keyHash)
    );
    const robloxApiKeyConfigured = Boolean(
      (process.env.ROBLOX_API_KEY || '').trim() ||
        (process.env.XU_TIEN_API_KEY || '').trim() ||
        generatedRobloxKeyActive
    );
    const bankWebhookConfigured = Boolean(
      (
        process.env.APIPAY_WEBHOOK_SECRET ||
        process.env.BANK_WEBHOOK_SECRET ||
        process.env.VIETQR_SECRET ||
        process.env.VIETQR_API_KEY ||
        process.env.BANK_HISTORY_API_URL ||
        ''
      ).trim()
    );
    const bankHistoryApiConfigured = Boolean((process.env.BANK_HISTORY_API_URL || '').trim());
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    return res.json({
      ok: true,
      service: 'BATTLE ULTRA SEA API',
      version: '1.0.0',
      website: 'https://battle-ultra-sea.vercel.app/#/',
      apiBase: `${baseUrl}/api`,
      storageMode,
      smtpConfigured,
      aiConfigured,
      robloxApiKeyConfigured,
      bankWebhookConfigured,
      bankHistoryApiConfigured,
      timestamp: new Date().toISOString(),
      endpoints: {
        health: 'GET /api/health',
        portal: 'GET /api/v1/portal',
        playerCheck: 'GET /api/v1/players/check?identifier=<gmail_or_roblox>&authType=gmail|roblox',
        cardVerify: 'POST /api/v1/cards/verify',
        robloxPlayer: 'GET /api/v1/roblox/player/:username',
        robloxRedeemCard: 'POST /api/v1/roblox/redeem-card (requires X-API-Key)',
        robloxSyncLinhThach: 'POST /api/v1/roblox/sync-linh-thach (requires X-API-Key)',
        robloxWithdrawalsPending: 'GET /api/v1/roblox/withdrawals/pending (requires X-API-Key)',
        robloxWithdrawalsConfirm: 'POST /api/v1/roblox/withdrawals/confirm (requires X-API-Key)',
        robloxWithdrawalsRefund: 'POST /api/v1/roblox/withdrawals/refund (requires X-API-Key)',
        bankWebhook: 'POST /api/bank/webhook (supports ApiPay-Signature / X-Webhook-Secret / Authorization / X-API-Key / secure-token)',
        bankSync: 'POST /api/v1/bank/sync (polls BANK_HISTORY_API_URL)',
        state: 'GET /api/state',
        publicMembers: 'GET /api/members/public',
        authStatus: 'GET /api/auth/status',
        supportAi: 'POST /api/support/ai-chat',
        cardSupportAi: 'POST /api/card-support/ai-chat',
      },
    });
  };

  app.get(['/api', '/api/', '/api/health', '/api/v1', '/api/v1/health'], handleApiHealth);

  app.get('/api/v1/portal', async (_req, res) => {
    await processPendingVerifications();
    const state = readJson<any>('portal-state.json', {});
    const users = readJson<StoredUser[]>('users.json', []);
    const profiles = readJson<Record<string, any>>('user-profiles.json', {});
    const verifications = readJson<Record<string, VerificationRecord>>('verifications.json', {});

    const activeUsers = users.filter((u) => !u.banned);
    let verifiedCount = 0;
    const leaderboardTop = activeUsers
      .map((u) => {
        const rawKey = `${u.authType}:${u.identifier}`;
        const pKey = resolveRecordKey(profiles, rawKey);
        const vKey = resolveRecordKey(verifications, rawKey);
        const profile = profiles[pKey] || {};
        const verRec = verifications[vKey];
        const verified = Boolean(profile.verified || verRec?.status === 'verified');
        if (verified) verifiedCount += 1;
        const publicId = crypto
          .createHash('sha256')
          .update(`pub:${rawKey.toLowerCase()}`)
          .digest('hex')
          .slice(0, 16);
        const linhThachNum = Number(profile.linhThach ?? 100);
        return {
          publicId,
          displayName: buildSafePublicDisplayName(profile.displayName, u.identifier, u.authType),
          avatarUrl: typeof profile.avatarUrl === 'string' ? profile.avatarUrl : '',
          role: u.role,
          isOwner: isOwnerIdentifier(u.identifier),
          verified,
          linhThachInf: Boolean(profile.linhThachInf),
          linhThach: Number.isFinite(linhThachNum) ? linhThachNum : 100,
        };
      })
      .sort((a, b) => {
        if (a.linhThachInf !== b.linhThachInf) return a.linhThachInf ? -1 : 1;
        if (b.linhThach !== a.linhThach) return b.linhThach - a.linhThach;
        return a.verified === b.verified ? 0 : a.verified ? -1 : 1;
      })
      .slice(0, 10);

    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    return res.json({
      ok: true,
      website: 'https://battle-ultra-sea.vercel.app/#/',
      announcement: state.announcement || null,
      maintenance: state.maintenance || null,
      discordUrl: typeof state.discordUrl === 'string' ? state.discordUrl : '',
      codes: Array.isArray(state.codes) ? state.codes : [],
      stats: {
        activePlayers: activeUsers.length,
        verifiedMembers: verifiedCount,
      },
      leaderboardTop,
    });
  });

  app.get('/api/v1/players/check', async (req, res) => {
    await processPendingVerifications();
    const rawIdentifier = typeof req.query.identifier === 'string' ? req.query.identifier.trim() : '';
    const cleanIdentifier = rawIdentifier.slice(0, 120);
    const rawAuthType = typeof req.query.authType === 'string' ? req.query.authType.trim().toLowerCase() : '';
    const cleanAuthType: 'gmail' | 'roblox' | '' =
      rawAuthType === 'gmail' || rawAuthType === 'roblox' ? rawAuthType : '';

    if (!cleanIdentifier) {
      return res.status(400).json({
        ok: false,
        error: 'Thiếu tham số identifier (Gmail hoặc tên tài khoản Roblox).',
      });
    }

    const users = readJson<StoredUser[]>('users.json', []);
    const matched = users.find((u) => {
      if (cleanAuthType && u.authType !== cleanAuthType) return false;
      return u.identifier.trim().toLowerCase() === cleanIdentifier.toLowerCase();
    });

    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    if (!matched) {
      return res.json({
        ok: true,
        found: false,
        authType: cleanAuthType || null,
      });
    }

    const profile = getOrBuildProfile(matched);
    const identifierMasked =
      matched.authType === 'gmail'
        ? (() => {
            const [local, domain] = matched.identifier.split('@');
            if (!domain) return '***';
            return `${local.slice(0, 2)}***@${domain}`;
          })()
        : matched.identifier;

    return res.json({
      ok: true,
      found: true,
      authType: matched.authType,
      identifierMasked,
      displayName: buildSafePublicDisplayName(profile.displayName, matched.identifier, matched.authType),
      avatarUrl: typeof profile.avatarUrl === 'string' ? profile.avatarUrl : '',
      role: matched.role,
      isOwner: isOwnerIdentifier(matched.identifier),
      verified: Boolean(profile.verified),
      verifiedAt: profile.verifiedAt || null,
      banned: Boolean(matched.banned),
      createdAt: matched.createdAt,
    });
  });

  app.post('/api/v1/cards/verify', async (req, res) => {
    await ensureRemoteKvHydrated(true);
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const serial = typeof body.serial === 'string' ? body.serial.slice(0, 64) : '';
    const code = typeof body.code === 'string' ? body.code.slice(0, 64) : '';
    const orderCode = typeof body.orderCode === 'string' ? body.orderCode.slice(0, 64) : '';
    const declaredAmount =
      body.declaredAmount !== undefined && body.declaredAmount !== null
        ? body.declaredAmount
        : undefined;

    const inspection = inspectBattleCardForSupport(
      { serial, code, orderCode, declaredAmount },
      getAuthUser(req)
    );

    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    return res.json({
      ok: true,
      valid: inspection.statusCode === 'valid_unused',
      statusCode: inspection.statusCode,
      statusLabel: inspection.statusLabel,
      cardType: inspection.cardType,
      matchedBy: inspection.matchedBy,
      orderCode: inspection.orderCode,
      amount: inspection.actualAmount,
      linhThachValue: inspection.linhThachValue,
      cardStatus: inspection.cardStatus,
      serialFormatValid: inspection.serialFormatValid,
      codeFormatValid: inspection.codeFormatValid,
      summary: inspection.summary,
      recommendedAction: inspection.recommendedAction,
    });
  });

  // 0b. Roblox Studio HttpService Integration Endpoints
  interface XuTienApiKeyConfig {
    keyHash?: string;
    maskedKey?: string;
    createdAt?: string;
    createdBy?: string;
  }

  function readXuTienApiKeyConfig(): XuTienApiKeyConfig {
    const raw = readJson<XuTienApiKeyConfig>('roblox-xutien-config.json', {});
    return raw && typeof raw === 'object' ? raw : {};
  }

  function requireRobloxServerApiKey(req: express.Request, res: express.Response): boolean {
    const validDigests: Buffer[] = [];
    const envRobloxKey = (process.env.ROBLOX_API_KEY || '').trim();
    const envXuTienKey = (process.env.XU_TIEN_API_KEY || '').trim();
    const generatedCfg = readXuTienApiKeyConfig();

    if (envRobloxKey) {
      validDigests.push(crypto.createHash('sha256').update(envRobloxKey, 'utf8').digest());
    }
    if (envXuTienKey) {
      validDigests.push(crypto.createHash('sha256').update(envXuTienKey, 'utf8').digest());
    }
    if (typeof generatedCfg.keyHash === 'string' && /^[a-f0-9]{64}$/i.test(generatedCfg.keyHash)) {
      validDigests.push(Buffer.from(generatedCfg.keyHash.toLowerCase(), 'hex'));
    }

    if (validDigests.length === 0) {
      res.status(503).json({
        ok: false,
        error: 'Chưa tạo mã API Tiên Xu trong Profile hoặc chưa cấu hình ROBLOX_API_KEY / XU_TIEN_API_KEY trên máy chủ.',
      });
      return false;
    }
    const headerKey =
      typeof req.headers['x-api-key'] === 'string' ? req.headers['x-api-key'].trim() : '';
    const authHeader =
      typeof req.headers.authorization === 'string' ? req.headers.authorization.trim() : '';
    const bearerKey = authHeader.toLowerCase().startsWith('bearer ')
      ? authHeader.slice(7).trim()
      : '';
    const providedKey = headerKey || bearerKey;
    if (!providedKey) {
      res.status(401).json({
        ok: false,
        error: 'Thiếu header X-API-Key để xác thực máy chủ Roblox.',
      });
      return false;
    }
    const providedDigest = crypto.createHash('sha256').update(providedKey, 'utf8').digest();
    const matched = validDigests.some((digest) => {
      if (digest.length !== providedDigest.length) return false;
      return crypto.timingSafeEqual(providedDigest, digest);
    });
    if (!matched) {
      res.status(401).json({
        ok: false,
        error: 'X-API-Key không chính xác.',
      });
      return false;
    }
    return true;
  }

  function findRobloxTargetUser(rawUsername: unknown): StoredUser | null {
    const clean = String(rawUsername || '').trim().slice(0, 120);
    if (!clean) return null;
    const users = readJson<StoredUser[]>('users.json', []);
    const lower = clean.toLowerCase();
    const exactRoblox = users.find(
      (u) => u.authType === 'roblox' && u.identifier.trim().toLowerCase() === lower
    );
    if (exactRoblox) return exactRoblox;
    if (clean.includes('@')) {
      return (
        users.find((u) => u.authType === 'gmail' && u.identifier.trim().toLowerCase() === lower) ||
        null
      );
    }
    return null;
  }

  app.get('/api/v1/roblox/player/:username', async (req, res) => {
    await processPendingVerifications();
    const cleanUsername = String(req.params.username || '').trim().slice(0, 80);
    if (!cleanUsername) {
      return res.status(400).json({ ok: false, error: 'Thiếu username Roblox.' });
    }
    const matched = findRobloxTargetUser(cleanUsername);
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    if (!matched) {
      return res.json({
        ok: true,
        found: false,
        username: cleanUsername,
      });
    }
    const profile = getOrBuildProfile(matched);
    const linhThachNum = Number(profile.linhThach ?? 100);
    return res.json({
      ok: true,
      found: true,
      username: matched.identifier,
      displayName: buildSafePublicDisplayName(profile.displayName, matched.identifier, matched.authType),
      avatarUrl: typeof profile.avatarUrl === 'string' ? profile.avatarUrl : '',
      role: matched.role,
      isOwner: isOwnerIdentifier(matched.identifier),
      verified: Boolean(profile.verified),
      verifiedAt: profile.verifiedAt || null,
      banned: Boolean(matched.banned),
      linhThach: Number.isFinite(linhThachNum) ? linhThachNum : 100,
      linhThachExact: String(profile.linhThachExact || (Number.isFinite(linhThachNum) ? linhThachNum : 100)),
      linhThachInf: Boolean(profile.linhThachInf),
    });
  });

  app.post('/api/v1/roblox/redeem-card', async (req, res) => {
    if (!requireRobloxServerApiKey(req, res)) return;
    await ensureRemoteKvHydrated(true);

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const username = String(body.username || body.identifier || '').trim().slice(0, 120);
    const serialClean = String(body.serial || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 32);
    const codeClean = String(body.code || body.pin || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 32);
    const declaredRaw = body.declaredAmount !== undefined && body.declaredAmount !== null ? Number(body.declaredAmount) : NaN;

    if (!username || !serialClean || !codeClean) {
      return res.status(400).json({
        ok: false,
        error: 'Thiếu username, serial hoặc code thẻ.',
      });
    }

    const targetUser = findRobloxTargetUser(username);
    if (!targetUser) {
      return res.status(404).json({
        ok: false,
        error: 'Tài khoản Roblox này chưa đăng ký trên cổng web BATTLE ULTRA SEA.',
      });
    }
    if (targetUser.banned) {
      return res.status(403).json({
        ok: false,
        error: 'Tài khoản người chơi này đang bị khóa trên hệ thống.',
      });
    }

    const battleCards = readJson<BattleUltraSeaCardRecord[]>('battle-cards.json', []);
    const matchedCard = battleCards.find(
      (c) =>
        String(c.serial || '').trim().toUpperCase() === serialClean &&
        String(c.code || '').trim().toUpperCase() === codeClean
    );
    if (!matchedCard) {
      return res.status(404).json({
        ok: false,
        error: 'Số Seri hoặc Mã Thẻ Battle Ultra Sea không tồn tại.',
      });
    }
    if (matchedCard.status === 'redeemed') {
      return res.status(409).json({
        ok: false,
        error: 'Thẻ Battle Ultra Sea này đã được nạp trước đó.',
      });
    }
    if (matchedCard.status !== 'issued') {
      return res.status(400).json({
        ok: false,
        error: 'Thẻ Battle Ultra Sea này chưa thanh toán hoặc đã bị thu hồi.',
      });
    }
    if (Number.isFinite(declaredRaw) && declaredRaw > 0 && Math.floor(declaredRaw) !== matchedCard.amount) {
      return res.status(400).json({
        ok: false,
        error: 'Mệnh giá thẻ khai báo không khớp với mệnh giá thực tế của thẻ.',
      });
    }

    const rechargeId = crypto.randomUUID();
    const nowIso = new Date().toISOString();
    const recharges = readJson<any[]>('card-recharges.json', []);
    recharges.unshift({
      id: rechargeId,
      userIdentifier: targetUser.identifier,
      userAuthType: targetUser.authType,
      cardType: BATTLE_CARD_TYPE_LABEL,
      declaredAmount: matchedCard.amount,
      actualAmount: matchedCard.amount,
      linhThachAmount: matchedCard.linhThachValue,
      serial: serialClean,
      pin: codeClean,
      status: 'pending',
      createdAt: nowIso,
      source: 'roblox_game_server',
    });
    writeJson('card-recharges.json', recharges);

    const creditRes = approveAndCreditCardRecord(
      rechargeId,
      matchedCard.amount,
      'Roblox Game Server'
    );
    if (!creditRes.ok) {
      return res.status(creditRes.status).json({
        ok: false,
        error: creditRes.error,
      });
    }

    const updatedProfile = getOrBuildProfile(targetUser);
    return res.json({
      ok: true,
      orderCode: matchedCard.orderCode,
      amount: matchedCard.amount,
      linhThachAdded: matchedCard.linhThachValue,
      message: creditRes.noteText,
      profile: {
        username: targetUser.identifier,
        linhThach: Number(updatedProfile.linhThach ?? 0),
        linhThachExact: String(updatedProfile.linhThachExact || updatedProfile.linhThach || 0),
        linhThachInf: Boolean(updatedProfile.linhThachInf),
      },
    });
  });

  app.post('/api/v1/roblox/sync-linh-thach', (req, res) => {
    if (!requireRobloxServerApiKey(req, res)) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const username = String(body.username || body.identifier || '').trim().slice(0, 120);
    const mode = String(body.mode || 'get').trim().toLowerCase();
    const reason = String(body.reason || '').trim().slice(0, 160);

    if (!username) {
      return res.status(400).json({ ok: false, error: 'Thiếu username Roblox.' });
    }
    if (!['get', 'add', 'deduct', 'set'].includes(mode)) {
      return res.status(400).json({
        ok: false,
        error: 'Tham số mode phải là một trong: get, add, deduct, set.',
      });
    }

    const targetUser = findRobloxTargetUser(username);
    if (!targetUser) {
      return res.status(404).json({
        ok: false,
        error: 'Không tìm thấy tài khoản trên cổng web BATTLE ULTRA SEA.',
      });
    }
    if (targetUser.banned) {
      return res.status(403).json({
        ok: false,
        error: 'Tài khoản người chơi này đang bị khóa.',
      });
    }

    const profiles = readJson<Record<string, any>>('user-profiles.json', {});
    const rawKey = `${targetUser.authType}:${targetUser.identifier}`;
    const pKey = resolveRecordKey(profiles, rawKey);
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

    if (mode === 'get') {
      const built = getOrBuildProfile(targetUser);
      return res.json({
        ok: true,
        mode: 'get',
        username: targetUser.identifier,
        linhThach: Number(built.linhThach ?? 100),
        linhThachExact: String(built.linhThachExact || built.linhThach || 100),
        linhThachInf: Boolean(built.linhThachInf),
        verified: Boolean(built.verified),
      });
    }

    const parsedAmount = Number(body.amount);
    if (!Number.isFinite(parsedAmount) || !Number.isInteger(parsedAmount) || parsedAmount < 0 || parsedAmount > 1_000_000_000) {
      return res.status(400).json({
        ok: false,
        error: 'Số lượng Linh Thạch không hợp lệ (phải là số nguyên từ 0 đến 1.000.000.000).',
      });
    }

    const curExact = safeBigInt(existing.linhThachExact || existing.linhThach || 0);
    const delta = BigInt(parsedAmount);
    let nextExact = curExact;

    if (!existing.linhThachInf) {
      if (mode === 'add') {
        nextExact = curExact + delta;
      } else if (mode === 'deduct') {
        if (curExact < delta) {
          return res.status(400).json({
            ok: false,
            error: 'Số dư Linh Thạch trên web không đủ để trừ.',
          });
        }
        nextExact = curExact - delta;
      } else if (mode === 'set') {
        nextExact = delta;
      }

      existing.linhThachExact = nextExact.toString();
      existing.linhThach = Number(nextExact);
      existing.updatedAt = new Date().toISOString();
      profiles[pKey] = existing;
      writeJson('user-profiles.json', profiles);

      const txs = readJson<any[]>('linh-thach-transactions.json', []);
      txs.unshift({
        id: crypto.randomUUID(),
        type: 'roblox_sync',
        mode,
        amount: parsedAmount,
        amountExact: delta.toString(),
        senderIdentifier: 'Roblox Game Server',
        senderAuthType: 'system',
        recipientIdentifier: targetUser.identifier,
        recipientAuthType: targetUser.authType,
        note: reason || `Đồng bộ Linh Thạch từ Roblox (${mode}: ${parsedAmount})`,
        createdAt: existing.updatedAt,
      });
      writeJson('linh-thach-transactions.json', txs);
    }

    const built = getOrBuildProfile(targetUser);
    return res.json({
      ok: true,
      mode,
      username: targetUser.identifier,
      linhThach: Number(built.linhThach ?? 0),
      linhThachExact: String(built.linhThachExact || built.linhThach || 0),
      linhThachInf: Boolean(built.linhThachInf),
      verified: Boolean(built.verified),
    });
  });

  // 0c. Direct Linh Thạch -> Roblox In-Game Xu Tiên Withdrawal Flow
  interface RobloxWithdrawalRecord {
    id: string;
    withdrawalCode: string;
    userIdentifier: string;
    userAuthType: 'gmail' | 'roblox';
    robloxUserId: string;
    robloxUsername: string;
    robloxDisplayName: string;
    robloxVerified: boolean;
    linhThachAmount: number;
    xuTienAmount: number;
    rate: number;
    deductedFromBalance: boolean;
    status: 'pending' | 'delivered' | 'refunded';
    openCloudPushed?: boolean;
    createdAt: string;
    deliveredAt: string | null;
    refundedAt: string | null;
    note?: string;
  }

  function getXuTienRate(): number {
    const raw = Number(process.env.XU_TIEN_PER_LINH_THACH || 1);
    if (!Number.isFinite(raw) || raw < 1 || raw > 1_000_000) return 1;
    return Math.floor(raw);
  }

  async function verifyRobloxUserIdOnline(rawInput: unknown): Promise<{
    valid: boolean;
    robloxUserId?: string;
    username?: string;
    displayName?: string;
    hasVerifiedBadge?: boolean;
    error?: string;
  }> {
    const trimmed = String(rawInput ?? '').trim();
    if (!trimmed) {
      return {
        valid: false,
        error: 'Vui lòng nhập Username Roblox (hoặc ID Roblox dạng số).',
      };
    }

    const stripped = trimmed.replace(/^@+/, '').trim();
    const isNumericId = /^\d{1,20}$/.test(stripped);
    const isUsername = /^[A-Za-z0-9_]{3,20}$/.test(stripped) && !isNumericId;

    if (!isNumericId && !isUsername) {
      return {
        valid: false,
        error: 'Username Roblox không hợp lệ (3–20 ký tự gồm chữ, số, dấu gạch dưới).',
      };
    }
    if (isNumericId && stripped === '0') {
      return {
        valid: false,
        error: 'ID Roblox không hợp lệ.',
      };
    }

    try {
      let targetUserId = isNumericId ? stripped : '';

      if (isUsername) {
        const lookupRes = await fetch('https://users.roblox.com/v1/usernames/users', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify({
            usernames: [stripped],
            excludeBannedUsers: false,
          }),
          signal: AbortSignal.timeout(6500),
        });
        if (!lookupRes.ok) {
          return {
            valid: false,
            error: `Không thể tìm Username Roblox lúc này (HTTP ${lookupRes.status}). Vui lòng thử lại.`,
          };
        }
        const lookupData: any = await lookupRes.json().catch(() => null);
        const match = Array.isArray(lookupData?.data) ? lookupData.data[0] : null;
        if (!match || !match.id || !match.name) {
          return {
            valid: false,
            error: `Không tìm thấy tài khoản Roblox có username "@${stripped}".`,
          };
        }
        targetUserId = String(match.id);
      }

      const response = await fetch(
        `https://users.roblox.com/v1/users/${encodeURIComponent(targetUserId)}`,
        {
          method: 'GET',
          headers: { Accept: 'application/json' },
          signal: AbortSignal.timeout(6500),
        }
      );
      if (response.status === 404) {
        return {
          valid: false,
          error: isUsername
            ? `Không tìm thấy tài khoản Roblox "@${stripped}".`
            : `ID Roblox ${stripped} không tồn tại trên hệ thống Roblox.`,
        };
      }
      if (!response.ok) {
        return {
          valid: false,
          error: `Không thể xác minh tài khoản Roblox lúc này (HTTP ${response.status}). Vui lòng thử lại.`,
        };
      }
      const data: any = await response.json().catch(() => null);
      if (!data || !data.id || !data.name) {
        return {
          valid: false,
          error: isUsername
            ? `Username Roblox "@${stripped}" không hợp lệ hoặc không tồn tại.`
            : `ID Roblox ${stripped} không hợp lệ hoặc không tìm thấy tài khoản.`,
        };
      }
      if (data.isBanned) {
        return {
          valid: false,
          error: `Tài khoản Roblox @${String(data.name)} đang bị khóa nên không thể nhận Xu Tiên.`,
        };
      }
      return {
        valid: true,
        robloxUserId: String(data.id),
        username: String(data.name),
        displayName: String(data.displayName || data.name),
        hasVerifiedBadge: Boolean(data.hasVerifiedBadge),
      };
    } catch {
      return {
        valid: false,
        error: 'Không kết nối được tới máy chủ Roblox để kiểm tra tài khoản. Vui lòng thử lại sau.',
      };
    }
  }

  async function tryPushRobloxOpenCloudXuTien(record: RobloxWithdrawalRecord): Promise<boolean> {
    const apiKey = (process.env.ROBLOX_OPEN_CLOUD_API_KEY || '').trim();
    const universeId = (process.env.ROBLOX_UNIVERSE_ID || '').trim();
    if (!apiKey || !/^\d{1,20}$/.test(universeId)) {
      return false;
    }
    try {
      const payload = {
        message: JSON.stringify({
          id: record.id,
          withdrawalCode: record.withdrawalCode,
          robloxUserId: Number(record.robloxUserId),
          robloxUsername: record.robloxUsername,
          linhThachAmount: record.linhThachAmount,
          xuTienAmount: record.xuTienAmount,
          createdAt: record.createdAt,
        }),
      };
      const res = await fetch(
        `https://apis.roblox.com/messaging-service/v1/universes/${encodeURIComponent(
          universeId
        )}/topics/battle_ultra_sea_xu_tien`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-api-key': apiKey,
          },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(5000),
        }
      );
      return res.ok;
    } catch {
      return false;
    }
  }

  function refundPendingWithdrawal(
    index: number,
    reason: string,
    actor: string
  ): { ok: true; withdrawal: RobloxWithdrawalRecord } | { ok: false; status: number; error: string } {
    const withdrawals = readJson<RobloxWithdrawalRecord[]>('roblox-withdrawals.json', []);
    const target = withdrawals[index];
    if (!target) {
      return { ok: false, status: 404, error: 'Không tìm thấy lệnh rút Xu Tiên.' };
    }
    if (target.status !== 'pending') {
      return {
        ok: false,
        status: 400,
        error:
          target.status === 'delivered'
            ? 'Lệnh rút này đã được chuyển vào game Roblox, không thể hủy.'
            : 'Lệnh rút này đã được hoàn trả trước đó.',
      };
    }

    const nowIso = new Date().toISOString();
    if (target.deductedFromBalance && target.linhThachAmount > 0) {
      const profiles = readJson<Record<string, any>>('user-profiles.json', {});
      const rawKey = `${target.userAuthType}:${target.userIdentifier}`;
      const pKey = resolveRecordKey(profiles, rawKey);
      if (profiles[pKey] && !profiles[pKey].linhThachInf) {
        const curExact = safeBigInt(profiles[pKey].linhThachExact || profiles[pKey].linhThach || 0);
        const nextExact = curExact + BigInt(target.linhThachAmount);
        profiles[pKey].linhThachExact = nextExact.toString();
        profiles[pKey].linhThach = Number(nextExact);
        profiles[pKey].updatedAt = nowIso;
        writeJson('user-profiles.json', profiles);
      }

      const txs = readJson<any[]>('linh-thach-transactions.json', []);
      txs.unshift({
        id: crypto.randomUUID(),
        type: 'roblox_withdraw_refund',
        amount: target.linhThachAmount,
        amountExact: target.linhThachAmount.toString(),
        withdrawalCode: target.withdrawalCode,
        senderIdentifier: actor,
        senderAuthType: 'system',
        recipientIdentifier: target.userIdentifier,
        recipientAuthType: target.userAuthType,
        note: reason || `Hoàn Linh Thạch từ lệnh rút ${target.withdrawalCode}`,
        createdAt: nowIso,
      });
      writeJson('linh-thach-transactions.json', txs);
    }

    const updated: RobloxWithdrawalRecord = {
      ...target,
      status: 'refunded',
      refundedAt: nowIso,
      note: reason ? String(reason).slice(0, 200) : target.note,
    };
    withdrawals[index] = updated;
    writeJson('roblox-withdrawals.json', withdrawals);
    return { ok: true, withdrawal: updated };
  }

  app.get('/api/roblox/verify-user/:id', async (req, res) => {
    const check = await verifyRobloxUserIdOnline(req.params.id);
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    if (!check.valid) {
      return res.status(400).json({ ok: false, exists: false, error: check.error });
    }
    return res.json({
      ok: true,
      exists: true,
      robloxUserId: check.robloxUserId,
      username: check.username,
      displayName: check.displayName,
      hasVerifiedBadge: Boolean(check.hasVerifiedBadge),
    });
  });

  const MIN_WITHDRAW_CARD_VND = 20000;

  function getRobloxWithdrawEligibility(user: StoredUser): {
    unlocked: boolean;
    bypassedAsAdmin: boolean;
    hasCard20k: boolean;
    hasBankTransfer: boolean;
    totalPaidCardAmount: number;
    totalQrTransferAmount: number;
    minCardRequired: number;
    missingText: string | null;
  } {
    if (isAdminUser(user)) {
      return {
        unlocked: true,
        bypassedAsAdmin: true,
        hasCard20k: true,
        hasBankTransfer: true,
        totalPaidCardAmount: 0,
        totalQrTransferAmount: 0,
        minCardRequired: MIN_WITHDRAW_CARD_VND,
        missingText: null,
      };
    }

    const myIdent = user.identifier.trim().toLowerCase();
    const myAuthType = user.authType;

    const battleCards = readJson<BattleUltraSeaCardRecord[]>('battle-cards.json', []);
    let totalPaidCardAmount = 0;
    let hasQrCard20k = false;
    for (const c of battleCards) {
      if (!c) continue;
      const isMine =
        String(c.buyerIdentifier || '').trim().toLowerCase() === myIdent &&
        c.buyerAuthType === myAuthType;
      if (!isMine) continue;
      if (c.isTestCard || c.paymentMethod === 'owner_test') continue;
      if (c.status !== 'issued' && c.status !== 'redeemed') continue;
      const amt = Number(c.amount || 0);
      if (Number.isFinite(amt) && amt > 0) {
        totalPaidCardAmount += Math.floor(amt);
        if (c.paymentMethod === 'qr' && amt >= MIN_WITHDRAW_CARD_VND) {
          hasQrCard20k = true;
        }
      }
    }

    const donateOrders = readJson<DonateQrOrderRecord[]>('donate-orders.json', []);
    let totalQrTransferAmount = 0;
    for (const o of donateOrders) {
      if (!o) continue;
      const isMine =
        String(o.userIdentifier || '').trim().toLowerCase() === myIdent &&
        o.userAuthType === myAuthType;
      if (!isMine) continue;
      if (o.status !== 'credited') continue;
      const amt = Number(o.amount || 0);
      if (Number.isFinite(amt) && amt > 0) {
        totalQrTransferAmount += Math.floor(amt);
      }
    }

    const hasCard20k = totalPaidCardAmount >= MIN_WITHDRAW_CARD_VND;
    const hasBankTransfer = totalQrTransferAmount > 0 || hasQrCard20k;
    const unlocked = hasCard20k && hasBankTransfer;

    let missingText: string | null = null;
    if (!unlocked) {
      const missing: string[] = [];
      if (!hasCard20k) {
        missing.push(
          `mua thẻ Battle Ultra Sea tối thiểu ${MIN_WITHDRAW_CARD_VND.toLocaleString('vi-VN')} VNĐ (hiện có ${totalPaidCardAmount.toLocaleString('vi-VN')} VNĐ)`
        );
      }
      if (!hasBankTransfer) {
        missing.push('hoàn tất ít nhất 1 giao dịch chuyển khoản VietQR / ngân hàng');
      }
      missingText = `Nút rút Xu Tiên đang tạm khóa. Bạn cần ${missing.join(' và ')} để mở khóa.`;
    }

    return {
      unlocked,
      bypassedAsAdmin: false,
      hasCard20k,
      hasBankTransfer,
      totalPaidCardAmount,
      totalQrTransferAmount,
      minCardRequired: MIN_WITHDRAW_CARD_VND,
      missingText,
    };
  }

  app.get('/api/roblox/withdrawals/my', async (req, res) => {
    const auth = getAuthUser(req);
    if (!auth) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    await ensureRemoteKvHydrated(true);
    const withdrawals = readJson<RobloxWithdrawalRecord[]>('roblox-withdrawals.json', []);
    const mine = withdrawals
      .filter(
        (w) =>
          String(w.userIdentifier || '').trim().toLowerCase() ===
            auth.user.identifier.trim().toLowerCase() &&
          w.userAuthType === auth.user.authType
      )
      .slice(0, 30);
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    return res.json({
      ok: true,
      rate: getXuTienRate(),
      withdrawals: mine,
      eligibility: getRobloxWithdrawEligibility(auth.user),
      profile: getOrBuildProfile(auth.user),
    });
  });

  app.post('/api/roblox/withdraw', async (req, res) => {
    const auth = getAuthUser(req);
    if (!auth) {
      return res.status(401).json({ error: 'Vui lòng đăng nhập tài khoản để rút Xu Tiên về Roblox.' });
    }
    await ensureRemoteKvHydrated(true);

    const eligibility = getRobloxWithdrawEligibility(auth.user);
    if (!eligibility.unlocked) {
      return res.status(403).json({
        error:
          eligibility.missingText ||
          'Nút rút Xu Tiên đang khóa. Vui lòng mua thẻ Battle Ultra Sea 20.000 VNĐ và hoàn tất chuyển khoản để mở khóa.',
        eligibility,
      });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const parsedAmount = Number(body.linhThachAmount ?? body.amount);
    if (
      !Number.isFinite(parsedAmount) ||
      !Number.isInteger(parsedAmount) ||
      parsedAmount < 1 ||
      parsedAmount > 100_000_000
    ) {
      return res.status(400).json({
        error: 'Số Linh Thạch rút không hợp lệ (số nguyên từ 1 đến 100.000.000).',
      });
    }

    const targetIdentifier = body.robloxUsername ?? body.robloxIdentifier ?? body.robloxUserId;
    const verifyRes = await verifyRobloxUserIdOnline(targetIdentifier);
    if (!verifyRes.valid || !verifyRes.robloxUserId || !verifyRes.username) {
      return res.status(400).json({
        error: verifyRes.error || 'Username hoặc ID Roblox không hợp lệ hoặc không tồn tại.',
      });
    }

    const profiles = readJson<Record<string, any>>('user-profiles.json', {});
    const rawKey = `${auth.user.authType}:${auth.user.identifier}`;
    const pKey = resolveRecordKey(profiles, rawKey);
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

    const isInf = Boolean(existing.linhThachInf);
    const deductBig = BigInt(parsedAmount);
    const nowIso = new Date().toISOString();

    if (!isInf) {
      const curExact = safeBigInt(existing.linhThachExact || existing.linhThach || 0);
      if (curExact < deductBig) {
        return res.status(400).json({
          error: `Số dư Linh Thạch không đủ (hiện có ${curExact.toString()} Linh Thạch).`,
        });
      }
      const nextExact = curExact - deductBig;
      existing.linhThachExact = nextExact.toString();
      existing.linhThach = Number(nextExact);
      existing.updatedAt = nowIso;
      profiles[pKey] = existing;
      writeJson('user-profiles.json', profiles);
    }

    const rate = getXuTienRate();
    const xuTienAmount = parsedAmount * rate;
    const withdrawalCode = `XT-${crypto.randomInt(100000, 999999)}`;
    const record: RobloxWithdrawalRecord = {
      id: crypto.randomUUID(),
      withdrawalCode,
      userIdentifier: auth.user.identifier,
      userAuthType: auth.user.authType,
      robloxUserId: verifyRes.robloxUserId,
      robloxUsername: verifyRes.username,
      robloxDisplayName: verifyRes.displayName || verifyRes.username,
      robloxVerified: Boolean(verifyRes.hasVerifiedBadge),
      linhThachAmount: parsedAmount,
      xuTienAmount,
      rate,
      deductedFromBalance: !isInf,
      status: 'pending',
      openCloudPushed: false,
      createdAt: nowIso,
      deliveredAt: null,
      refundedAt: null,
    };

    const openCloudPushed = await tryPushRobloxOpenCloudXuTien(record);
    record.openCloudPushed = openCloudPushed;

    const withdrawals = readJson<RobloxWithdrawalRecord[]>('roblox-withdrawals.json', []);
    withdrawals.unshift(record);
    if (withdrawals.length > 500) {
      withdrawals.length = 500;
    }
    writeJson('roblox-withdrawals.json', withdrawals);

    if (!isInf) {
      const txs = readJson<any[]>('linh-thach-transactions.json', []);
      txs.unshift({
        id: crypto.randomUUID(),
        type: 'roblox_withdraw_xu_tien',
        amount: parsedAmount,
        amountExact: deductBig.toString(),
        xuTienAmount,
        withdrawalCode,
        robloxUserId: record.robloxUserId,
        robloxUsername: record.robloxUsername,
        senderIdentifier: auth.user.identifier,
        senderAuthType: auth.user.authType,
        recipientIdentifier: `roblox_id:${record.robloxUserId}`,
        recipientAuthType: 'roblox',
        note: `Rút ${parsedAmount} Linh Thạch -> +${xuTienAmount} Xu Tiên cho @${record.robloxUsername} (ID ${record.robloxUserId})`,
        createdAt: nowIso,
      });
      writeJson('linh-thach-transactions.json', txs);
    }

    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    return res.json({
      ok: true,
      withdrawal: record,
      rate,
      profile: getOrBuildProfile(auth.user),
      message: openCloudPushed
        ? `Đã gửi lệnh rút +${xuTienAmount.toLocaleString('vi-VN')} Xu Tiên thẳng vào máy chủ Roblox cho @${record.robloxUsername} (ID ${record.robloxUserId})!`
        : `Đã tạo lệnh rút ${withdrawalCode}: +${xuTienAmount.toLocaleString('vi-VN')} Xu Tiên cho @${record.robloxUsername} (ID ${record.robloxUserId}). Vào game Roblox để nhận trực tiếp!`,
    });
  });

  app.post('/api/roblox/withdrawals/:id/cancel', async (req, res) => {
    const auth = getAuthUser(req);
    if (!auth) {
      return res.status(401).json({ error: 'Vui lòng đăng nhập.' });
    }
    await ensureRemoteKvHydrated(true);
    const id = String(req.params.id || '').trim();
    const withdrawals = readJson<RobloxWithdrawalRecord[]>('roblox-withdrawals.json', []);
    const idx = withdrawals.findIndex((w) => w.id === id);
    if (idx === -1) {
      return res.status(404).json({ error: 'Không tìm thấy lệnh rút Xu Tiên.' });
    }
    const target = withdrawals[idx];
    const isSameOwner =
      String(target.userIdentifier || '').trim().toLowerCase() ===
        auth.user.identifier.trim().toLowerCase() &&
      target.userAuthType === auth.user.authType;
    if (!isSameOwner) {
      return res.status(403).json({ error: 'Bạn chỉ có thể hủy lệnh rút của chính mình.' });
    }
    const result = refundPendingWithdrawal(
      idx,
      `Người chơi hủy lệnh rút ${target.withdrawalCode}`,
      auth.user.identifier
    );
    if (!result.ok) {
      return res.status(result.status).json({ error: result.error });
    }
    return res.json({
      ok: true,
      withdrawal: result.withdrawal,
      profile: getOrBuildProfile(auth.user),
      message: `Đã hủy lệnh ${target.withdrawalCode} và hoàn lại +${target.linhThachAmount} Linh Thạch.`,
    });
  });

  const handleDeleteSingleRobloxWithdrawal = (req: express.Request, res: express.Response) => {
    const auth = getAuthUser(req);
    if (!auth) {
      return res.status(401).json({ error: 'Vui lòng đăng nhập.' });
    }
    const id = String(req.params.id || '').trim();
    const withdrawals = readJson<RobloxWithdrawalRecord[]>('roblox-withdrawals.json', []);
    const idx = withdrawals.findIndex((w) => w.id === id);
    if (idx === -1) {
      return res.status(404).json({ error: 'Không tìm thấy lịch sử rút Xu Tiên này.' });
    }
    const target = withdrawals[idx];
    const isSameOwner =
      String(target.userIdentifier || '').trim().toLowerCase() ===
        auth.user.identifier.trim().toLowerCase() &&
      target.userAuthType === auth.user.authType;
    if (!isSameOwner) {
      return res.status(403).json({ error: 'Bạn chỉ có thể xóa lịch sử rút của chính mình.' });
    }
    if (target.status === 'pending') {
      return res.status(400).json({
        error: 'Lệnh đang chờ game nhận không thể xóa trực tiếp. Hãy bấm "Hủy & hoàn Linh Thạch" trước.',
      });
    }
    withdrawals.splice(idx, 1);
    writeJson('roblox-withdrawals.json', withdrawals);
    return res.json({
      ok: true,
      deletedId: id,
      message: `Đã xóa lịch sử lệnh rút ${target.withdrawalCode}.`,
    });
  };

  app.delete('/api/roblox/withdrawals/:id', handleDeleteSingleRobloxWithdrawal);
  app.post('/api/roblox/withdrawals/:id/delete', handleDeleteSingleRobloxWithdrawal);

  app.post('/api/roblox/withdrawals/clear-history', (req, res) => {
    const auth = getAuthUser(req);
    if (!auth) {
      return res.status(401).json({ error: 'Vui lòng đăng nhập.' });
    }
    const withdrawals = readJson<RobloxWithdrawalRecord[]>('roblox-withdrawals.json', []);
    const myIdent = auth.user.identifier.trim().toLowerCase();
    let deletedCount = 0;
    const kept = withdrawals.filter((w) => {
      const isMine =
        String(w.userIdentifier || '').trim().toLowerCase() === myIdent &&
        w.userAuthType === auth.user.authType;
      if (isMine && w.status !== 'pending') {
        deletedCount += 1;
        return false;
      }
      return true;
    });
    if (deletedCount > 0) {
      writeJson('roblox-withdrawals.json', kept);
    }
    const remainingMine = kept.filter(
      (w) =>
        String(w.userIdentifier || '').trim().toLowerCase() === myIdent &&
        w.userAuthType === auth.user.authType
    );
    return res.json({
      ok: true,
      deletedCount,
      remainingPendingCount: remainingMine.filter((w) => w.status === 'pending').length,
      withdrawals: remainingMine.slice(0, 30),
      message:
        deletedCount > 0
          ? `Đã xóa ${deletedCount} mục lịch sử rút Xu Tiên đã hoàn tất.`
          : 'Không có lịch sử đã hoàn tất nào để xóa.',
    });
  });

  app.get('/api/owner/roblox-xutien-api-key', (req, res) => {
    const auth = getAuthUser(req);
    if (!auth) {
      return res.status(401).json({ error: 'Vui lòng đăng nhập.' });
    }
    if (!isAdminUser(auth.user)) {
      return res.status(403).json({ error: 'Chỉ Chủ sở hữu / Admin mới được quản lý mã API Tiên Xu.' });
    }
    const cfg = readXuTienApiKeyConfig();
    const hasGeneratedKey = Boolean(
      typeof cfg.keyHash === 'string' && /^[a-f0-9]{64}$/i.test(cfg.keyHash)
    );
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    return res.json({
      ok: true,
      hasGeneratedKey,
      maskedKey: hasGeneratedKey ? cfg.maskedKey || 'xt_live_••••••••' : null,
      createdAt: hasGeneratedKey ? cfg.createdAt || null : null,
      createdBy: hasGeneratedKey ? cfg.createdBy || null : null,
      envRobloxKeyConfigured: Boolean((process.env.ROBLOX_API_KEY || '').trim()),
      envXuTienKeyConfigured: Boolean((process.env.XU_TIEN_API_KEY || '').trim()),
      rate: getXuTienRate(),
    });
  });

  app.post('/api/owner/roblox-xutien-api-key/generate', (req, res) => {
    const auth = getAuthUser(req);
    if (!auth) {
      return res.status(401).json({ error: 'Vui lòng đăng nhập.' });
    }
    if (!isAdminUser(auth.user)) {
      return res.status(403).json({ error: 'Chỉ Chủ sở hữu / Admin mới được tạo mã API Tiên Xu.' });
    }
    const rawSecret = `xt_live_${crypto.randomBytes(24).toString('base64url')}`;
    const keyHash = crypto.createHash('sha256').update(rawSecret, 'utf8').digest('hex');
    const maskedKey = `${rawSecret.slice(0, 12)}••••••••${rawSecret.slice(-4)}`;
    const nowIso = new Date().toISOString();
    const nextCfg: XuTienApiKeyConfig = {
      keyHash,
      maskedKey,
      createdAt: nowIso,
      createdBy: auth.user.identifier,
    };
    writeJson('roblox-xutien-config.json', nextCfg);
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    return res.json({
      ok: true,
      apiKey: rawSecret,
      hasGeneratedKey: true,
      maskedKey,
      createdAt: nowIso,
      createdBy: auth.user.identifier,
      message: 'Đã tạo mã API Tiên Xu mới cho Roblox. Hãy sao chép và lưu lại ngay — mã đầy đủ chỉ hiển thị một lần!',
    });
  });

  const handleRevokeXuTienApiKey = (req: express.Request, res: express.Response) => {
    const auth = getAuthUser(req);
    if (!auth) {
      return res.status(401).json({ error: 'Vui lòng đăng nhập.' });
    }
    if (!isAdminUser(auth.user)) {
      return res.status(403).json({ error: 'Chỉ Chủ sở hữu / Admin mới được thu hồi mã API Tiên Xu.' });
    }
    writeJson('roblox-xutien-config.json', {});
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    return res.json({
      ok: true,
      hasGeneratedKey: false,
      maskedKey: null,
      createdAt: null,
      createdBy: null,
      message: 'Đã thu hồi mã API Tiên Xu đã tạo. Mã cũ sẽ ngừng hoạt động ngay.',
    });
  };

  app.delete('/api/owner/roblox-xutien-api-key', handleRevokeXuTienApiKey);
  app.post('/api/owner/roblox-xutien-api-key/revoke', handleRevokeXuTienApiKey);

  app.post('/api/owner/roblox-withdrawals/:id/requeue', async (req, res) => {
    const auth = getAuthUser(req);
    if (!auth) {
      return res.status(401).json({ error: 'Vui lòng đăng nhập.' });
    }
    if (!isAdminUser(auth.user)) {
      return res.status(403).json({ error: 'Chỉ Chủ sở hữu / Admin mới được đưa lệnh về hàng chờ.' });
    }
    await ensureRemoteKvHydrated(true);
    const id = String(req.params.id || '').trim();
    const withdrawals = readJson<RobloxWithdrawalRecord[]>('roblox-withdrawals.json', []);
    const idx = withdrawals.findIndex((w) => w.id === id);
    if (idx === -1) {
      return res.status(404).json({ error: 'Không tìm thấy lệnh rút Xu Tiên.' });
    }
    const target = withdrawals[idx];
    if (target.status === 'refunded') {
      return res.status(400).json({
        error: 'Lệnh đã hoàn Linh Thạch không thể đưa về hàng chờ. Hãy tạo lệnh rút mới.',
      });
    }
    if (target.status === 'pending') {
      return res.json({
        ok: true,
        withdrawal: target,
        message: `Lệnh ${target.withdrawalCode} đang ở trạng thái chờ game nhận rồi.`,
      });
    }
    const updated: RobloxWithdrawalRecord = {
      ...target,
      status: 'pending',
      deliveredAt: null,
      note: `Đưa lại vào hàng chờ bởi ${auth.user.identifier} lúc ${new Date().toISOString()}`,
    };
    withdrawals[idx] = updated;
    writeJson('roblox-withdrawals.json', withdrawals);
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    return res.json({
      ok: true,
      withdrawal: updated,
      message: `Đã đưa lệnh ${updated.withdrawalCode} (+${updated.xuTienAmount.toLocaleString('vi-VN')} Xu Tiên) về lại trạng thái chờ game nhận.`,
    });
  });

  app.get('/api/v1/roblox/withdrawals/pending', async (req, res) => {
    await ensureRemoteKvHydrated(true);
    if (!requireRobloxServerApiKey(req, res)) return;
    const rawUserId = String(req.query.robloxUserId || req.query.userId || '').trim();
    const rawUsername = String(req.query.robloxUsername || req.query.username || '')
      .trim()
      .replace(/^@+/, '')
      .toLowerCase();
    if (rawUserId && !/^\d{1,20}$/.test(rawUserId)) {
      return res.status(400).json({ ok: false, error: 'robloxUserId không hợp lệ.' });
    }
    const withdrawals = readJson<RobloxWithdrawalRecord[]>('roblox-withdrawals.json', []);
    const pending = withdrawals.filter((w) => {
      if (w.status !== 'pending') return false;
      if (rawUserId && String(w.robloxUserId || '') !== rawUserId) return false;
      if (rawUsername && String(w.robloxUsername || '').trim().toLowerCase() !== rawUsername) {
        return false;
      }
      return true;
    });
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    return res.json({
      ok: true,
      count: pending.length,
      rate: getXuTienRate(),
      withdrawals: pending,
    });
  });

  app.post('/api/v1/roblox/withdrawals/confirm', async (req, res) => {
    await ensureRemoteKvHydrated(true);
    if (!requireRobloxServerApiKey(req, res)) return;
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const id = String(body.withdrawalId || body.id || body.orderId || '').trim();
    const code = String(body.withdrawalCode || body.orderCode || '').trim().toUpperCase();
    if (!id && !code) {
      return res.status(400).json({ ok: false, error: 'Thiếu withdrawalId hoặc withdrawalCode.' });
    }
    const withdrawals = readJson<RobloxWithdrawalRecord[]>('roblox-withdrawals.json', []);
    const idx = withdrawals.findIndex(
      (w) => (id && w.id === id) || (code && w.withdrawalCode.toUpperCase() === code)
    );
    if (idx === -1) {
      return res.status(404).json({ ok: false, error: 'Không tìm thấy lệnh rút Xu Tiên.' });
    }
    const target = withdrawals[idx];
    if (target.status === 'delivered') {
      return res.json({ ok: true, alreadyDelivered: true, withdrawal: target });
    }
    if (target.status === 'refunded') {
      return res.status(409).json({
        ok: false,
        error: 'Lệnh rút này đã bị hủy và hoàn tiền trước đó, không cộng Xu Tiên nữa.',
      });
    }
    const nowIso = new Date().toISOString();
    const updated: RobloxWithdrawalRecord = {
      ...target,
      status: 'delivered',
      deliveredAt: nowIso,
    };
    withdrawals[idx] = updated;
    writeJson('roblox-withdrawals.json', withdrawals);
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    return res.json({
      ok: true,
      alreadyDelivered: false,
      withdrawal: updated,
      message: `Đã xác nhận cộng +${updated.xuTienAmount} Xu Tiên cho @${updated.robloxUsername} (ID ${updated.robloxUserId}).`,
    });
  });

  app.post('/api/v1/roblox/withdrawals/refund', async (req, res) => {
    await ensureRemoteKvHydrated(true);
    if (!requireRobloxServerApiKey(req, res)) return;
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const id = String(body.withdrawalId || body.id || body.orderId || '').trim();
    const code = String(body.withdrawalCode || body.orderCode || '').trim().toUpperCase();
    const reason = String(body.reason || 'Máy chủ Roblox từ chối/hoàn trả lệnh rút').trim().slice(0, 180);
    if (!id && !code) {
      return res.status(400).json({ ok: false, error: 'Thiếu withdrawalId hoặc withdrawalCode.' });
    }
    const withdrawals = readJson<RobloxWithdrawalRecord[]>('roblox-withdrawals.json', []);
    const idx = withdrawals.findIndex(
      (w) => (id && w.id === id) || (code && w.withdrawalCode.toUpperCase() === code)
    );
    if (idx === -1) {
      return res.status(404).json({ ok: false, error: 'Không tìm thấy lệnh rút Xu Tiên.' });
    }
    const result = refundPendingWithdrawal(idx, reason, 'Roblox Game Server');
    if (!result.ok) {
      return res.status(result.status).json({ ok: false, error: result.error });
    }
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    return res.json({
      ok: true,
      withdrawal: result.withdrawal,
      message: `Đã hoàn lại +${result.withdrawal.linhThachAmount} Linh Thạch cho ${result.withdrawal.userIdentifier}.`,
    });
  });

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
        isOwner: isOwnerIdentifier(user.identifier),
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
      linhThachUnlocked: true,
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
      linhThachUnlocked: true,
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
      user: {
        identifier: cleanId,
        authType: provider,
        role,
        isOwner: isOwnerIdentifier(cleanId),
      },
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
      user: {
        identifier: cleanId,
        authType: provider,
        role: 'admin',
        isOwner: true,
      },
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
      user: {
        identifier: user.identifier,
        authType: user.authType,
        role: user.role,
        isOwner: isOwnerIdentifier(user.identifier),
      },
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
        isOwner: isOwnerIdentifier(auth.user.identifier),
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

  app.post('/api/auth/profile/claim-gift-box', (_req, res) => {
    return res.status(410).json({ error: 'Hộp quà miễn phí 5 Linh Thạch đã ngừng hoạt động.' });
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

  interface SupportTicketRecord {
    id: string;
    ticketCode: string;
    source: 'form' | 'ai_account' | 'ai_card';
    displayName: string;
    robloxId: string;
    senderEmail: string;
    supportType: string;
    accountType?: 'gmail' | 'roblox' | '';
    accountIdentifier?: string;
    issueType?: string;
    description: string;
    summary?: string;
    adminEmailSent: boolean;
    playerEmailSent: boolean;
    emailDispatched: boolean;
    rating?: number | null;
    ratingComment?: string | null;
    ratedAt?: string | null;
    createdAt: string;
  }

  interface AiSupportRatingRecord {
    id: string;
    ticketCode: string;
    source: 'ai_account' | 'ai_card';
    senderEmail: string;
    rating: number;
    comment: string;
    createdAt: string;
  }

  function signAiRatingToken(params: {
    ticketCode: string;
    source: 'ai_account' | 'ai_card';
    senderEmail: string;
  }): string {
    return signStatelessToken(
      'ai-support-rating',
      {
        ticketCode: params.ticketCode,
        source: params.source,
        senderEmail: params.senderEmail,
      },
      24 * 60 * 60 * 1000
    );
  }

  async function dispatchSupportTicketEmails(params: {
    source: 'form' | 'ai_account' | 'ai_card';
    displayName: string;
    robloxId?: string;
    playerEmail: string;
    supportType: string;
    accountType?: 'gmail' | 'roblox' | '';
    accountIdentifier?: string;
    issueType?: string;
    description: string;
    transcriptSummary?: string;
    extraHtmlBlock?: string;
    extraTextBlock?: string;
    scheduledResetNotice?: string;
    existingTicketCode?: string;
  }): Promise<{
    ticketCode: string;
    smtpConfigured: boolean;
    adminEmailSent: boolean;
    playerEmailSent: boolean;
    emailDispatched: boolean;
  }> {
    const state = readJson<any>('portal-state.json', {});
    let ticketCode = params.existingTicketCode || '';
    if (!ticketCode) {
      const ticketNum = (state.support?.nextTicketNumber || 0) + 1;
      if (!state.support) state.support = { nextTicketNumber: ticketNum, categories: [] };
      state.support.nextTicketNumber = ticketNum;
      state.updatedAt = new Date().toISOString();
      writeJson('portal-state.json', state);
      ticketCode = `TICKET-${String(ticketNum).padStart(7, '0')}`;
    }

    const cleanPlayerEmail = String(params.playerEmail || '').trim().toLowerCase();
    const safeName = String(params.displayName || '').trim().slice(0, 80) || 'Người chơi';
    const safeRobloxId = String(params.robloxId || '').trim().slice(0, 80) || '—';
    const safeType = String(params.supportType || 'Hỗ trợ').trim().slice(0, 120);
    const safeDesc = String(params.description || '').trim().slice(0, 2000);
    const safeSummary = String(params.transcriptSummary || '').trim().slice(0, 2500);

    let adminEmailSent = false;
    let playerEmailSent = false;
    const smtp = createSmtpTransporter();
    if (smtp) {
      const recipients = [
        String(state.support?.recipientEmail || 'battleultraseasupport@gmail.com').trim(),
        ...(Array.isArray(state.support?.additionalRecipientEmails)
          ? state.support.additionalRecipientEmails.map((x: any) => String(x || '').trim())
          : []),
      ].filter((e, idx, arr) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) && arr.indexOf(e) === idx);

      if (recipients.length > 0) {
        try {
          await smtp.transporter.sendMail({
            from: `"BATTLE ULTRA SEA Support" <${smtp.from}>`,
            to: recipients.join(', '),
            replyTo: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanPlayerEmail)
              ? cleanPlayerEmail
              : smtp.smtpUser,
            subject: `[${ticketCode}] Phiếu hỗ trợ: ${safeType}${params.accountIdentifier ? ` (${params.accountIdentifier})` : ''}`,
            text: [
              `Phiếu hỗ trợ mới: ${ticketCode}`,
              `Loại hỗ trợ: ${safeType}`,
              `Người gửi: ${safeName} (ID: ${safeRobloxId})`,
              `Gmail xác thực: ${cleanPlayerEmail}`,
              params.accountIdentifier
                ? `Tài khoản cần hỗ trợ: ${params.accountIdentifier} (${params.accountType || '—'})`
                : '',
              params.issueType ? `Lý do: ${params.issueType}` : '',
              params.extraTextBlock || '',
              `Mô tả: ${safeDesc}`,
              safeSummary ? `Tóm tắt trao đổi AI:\n${safeSummary}` : '',
              params.scheduledResetNotice || '',
            ]
              .filter(Boolean)
              .join('\n'),
            html: `
              <div style="font-family:Arial,sans-serif;background:#071222;color:#f1f5f9;padding:24px;border-radius:14px;max-width:620px;margin:0 auto;border:1px solid #38bdf8;">
                <h2 style="margin:0 0 12px 0;color:#fbbf24;">Phiếu Hỗ Trợ: ${escapeHtml(ticketCode)}</h2>
                <p style="font-size:13px;color:#cbd5e1;margin:5px 0;"><strong>Loại hỗ trợ:</strong> ${escapeHtml(safeType)}</p>
                <p style="font-size:13px;color:#cbd5e1;margin:5px 0;"><strong>Người gửi:</strong> ${escapeHtml(safeName)} (ID: ${escapeHtml(safeRobloxId)})</p>
                <p style="font-size:13px;color:#cbd5e1;margin:5px 0;"><strong>Gmail đã xác thực OTP:</strong> ${escapeHtml(cleanPlayerEmail)}</p>
                ${
                  params.accountIdentifier
                    ? `<p style="font-size:13px;color:#cbd5e1;margin:5px 0;"><strong>Tài khoản cần hỗ trợ:</strong> ${escapeHtml(params.accountIdentifier)} (${escapeHtml(params.accountType || '—')})</p>`
                    : ''
                }
                ${
                  params.issueType
                    ? `<p style="font-size:13px;color:#cbd5e1;margin:5px 0;"><strong>Lý do sự cố:</strong> ${escapeHtml(params.issueType)}</p>`
                    : ''
                }
                ${params.extraHtmlBlock || ''}
                <div style="background:#0d1e36;border:1px solid #334155;border-radius:10px;padding:12px;margin:12px 0;font-size:13px;color:#f8fafc;white-space:pre-line;"><strong>Nội dung yêu cầu:</strong><br/>${escapeHtml(safeDesc || '—')}</div>
                ${
                  safeSummary
                    ? `<div style="background:#0b192d;border:1px solid #1e3a5f;border-radius:10px;padding:12px;margin:12px 0;font-size:12px;color:#cbd5e1;white-space:pre-line;"><strong style="color:#38bdf8;">Tóm tắt hội thoại Trợ Lý AI:</strong><br/>${escapeHtml(safeSummary)}</div>`
                    : ''
                }
                ${
                  params.scheduledResetNotice
                    ? `<div style="margin-top:12px;padding:10px;background:#064e3b;border:1px solid #10b981;border-radius:8px;font-size:12px;color:#d1fae5;">${escapeHtml(params.scheduledResetNotice)}</div>`
                    : ''
                }
              </div>
            `,
          });
          adminEmailSent = true;
        } catch (mailErr) {
          console.error('Failed to email admin support ticket:', mailErr);
        }
      }

      if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanPlayerEmail)) {
        try {
          await smtp.transporter.sendMail({
            from: `"BATTLE ULTRA SEA Support" <${smtp.from}>`,
            replyTo: recipients[0] || smtp.smtpUser,
            to: cleanPlayerEmail,
            subject: `[${ticketCode}] Đã tiếp nhận phiếu hỗ trợ BATTLE ULTRA SEA`,
            text: [
              `Xin chào ${safeName},`,
              `Hệ thống Hỗ Trợ BATTLE ULTRA SEA đã tiếp nhận phiếu hỗ trợ ${ticketCode} của bạn.`,
              `Loại hỗ trợ: ${safeType}`,
              params.accountIdentifier ? `Tài khoản: ${params.accountIdentifier}` : '',
              params.issueType ? `Vấn đề: ${params.issueType}` : '',
              params.scheduledResetNotice || '',
              `Chúng tôi sẽ phản hồi tiếp qua Gmail này sớm nhất có thể.`,
            ]
              .filter(Boolean)
              .join('\n\n'),
            html: `
              <div style="font-family:Arial,sans-serif;background:#071222;color:#f1f5f9;padding:24px;border-radius:14px;max-width:560px;margin:0 auto;border:1px solid #22d3ee;">
                <h2 style="margin:0 0 10px 0;color:#fbbf24;">BATTLE ULTRA SEA Support</h2>
                <p style="font-size:14px;color:#e2e8f0;margin:0 0 12px 0;">Xin chào <strong>${escapeHtml(safeName)}</strong>, chúng tôi đã xác thực OTP thành công và gửi phiếu hỗ trợ của bạn tới đội ngũ hỗ trợ.</p>
                <div style="background:#0d1e36;border:1px solid #334155;border-radius:10px;padding:14px;margin:14px 0;font-size:13px;">
                  <div style="color:#34d399;font-weight:bold;font-size:15px;margin-bottom:6px;">Mã phiếu: ${escapeHtml(ticketCode)}</div>
                  <div><strong>Chuyên mục:</strong> ${escapeHtml(safeType)}</div>
                  ${params.accountIdentifier ? `<div><strong>Tài khoản:</strong> ${escapeHtml(params.accountIdentifier)}</div>` : ''}
                  ${params.issueType ? `<div><strong>Lý do:</strong> ${escapeHtml(params.issueType)}</div>` : ''}
                </div>
                ${
                  params.scheduledResetNotice
                    ? `<p style="font-size:12px;color:#a7f3d0;background:#064e3b;border:1px solid #10b981;padding:10px;border-radius:8px;">${escapeHtml(params.scheduledResetNotice)}</p>`
                    : ''
                }
                <p style="font-size:12px;color:#94a3b8;margin:12px 0 0 0;">Vui lòng giữ lại mã phiếu này để tiện theo dõi. Mọi cập nhật sẽ được gửi trực tiếp về Gmail ${escapeHtml(cleanPlayerEmail)}.</p>
              </div>
            `,
          });
          playerEmailSent = true;
        } catch (mailErr) {
          console.error('Failed to email player support receipt:', mailErr);
        }
      }
    }

    const emailDispatched = adminEmailSent || playerEmailSent;
    if (params.source !== 'ai_card') {
      const tickets = readJson<SupportTicketRecord[]>('support-tickets.json', []);
      tickets.unshift({
        id: crypto.randomUUID(),
        ticketCode,
        source: params.source,
        displayName: safeName,
        robloxId: safeRobloxId,
        senderEmail: cleanPlayerEmail,
        supportType: safeType,
        accountType: params.accountType,
        accountIdentifier: params.accountIdentifier,
        issueType: params.issueType,
        description: safeDesc,
        summary: safeSummary || undefined,
        adminEmailSent,
        playerEmailSent,
        emailDispatched,
        rating: null,
        ratingComment: null,
        ratedAt: null,
        createdAt: new Date().toISOString(),
      });
      writeJson('support-tickets.json', tickets);
    }

    return {
      ticketCode,
      smtpConfigured: Boolean(smtp),
      adminEmailSent,
      playerEmailSent,
      emailDispatched,
    };
  }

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

  app.post('/api/support/submit', async (req, res) => {
    const {
      otp,
      otpToken,
      senderEmail,
      displayName,
      robloxId,
      supportType,
      loginAccountType,
      loginAccountIdentifier,
      loginIssueType,
      description,
    } = req.body || {};
    let verifiedEmail = String(senderEmail || '').trim().toLowerCase();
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
      if (verifiedEmail && verifiedEmail !== record.email) {
        return res.status(400).json({ error: 'Gmail gửi phiếu không khớp với mã OTP.' });
      }
      verifiedEmail = record.email;
      markJtiUsed(record.jti, record.exp);
    }
    const dispatched = await dispatchSupportTicketEmails({
      source: 'form',
      displayName: String(displayName || '').trim(),
      robloxId: String(robloxId || '').trim(),
      playerEmail: verifiedEmail,
      supportType: String(supportType || 'Hỗ trợ chung').trim(),
      accountType:
        loginAccountType === 'gmail' || loginAccountType === 'roblox' ? loginAccountType : '',
      accountIdentifier: String(loginAccountIdentifier || '').trim(),
      issueType: String(loginIssueType || '').trim(),
      description: String(description || '').trim(),
    });
    return res.json({
      ok: true,
      ticketCode: dispatched.ticketCode,
      emailDispatched: dispatched.emailDispatched,
      adminEmailSent: dispatched.adminEmailSent,
      playerEmailSent: dispatched.playerEmailSent,
    });
  });

  // 17b. AI Support Recovery Chat + Gmail OTP Verification + Ticket Dispatch + Rating Lock
  app.post('/api/support/ai-chat', async (req, res) => {
    await processScheduledResetLinks();
    const {
      history,
      message,
      accountType,
      accountIdentifier,
      issueType,
      gmail,
      displayName,
      robloxId,
      otpToken,
      autoDispatchOtp,
      ticketLocked,
    } = req.body || {};

    if (ticketLocked) {
      return res.status(409).json({
        error: 'Phiên hỗ trợ đã kết thúc và phiếu đã gửi đến Gmail. Vui lòng đánh giá hoặc mở cuộc trò chuyện mới.',
      });
    }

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
    const cleanDisplayName = String(displayName || '').trim().slice(0, 80);
    const cleanRobloxId = String(robloxId || '').trim().slice(0, 80);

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
          reply: `Mã xác thực "${sixDigitMatch}" bạn vừa nhập không chính xác hoặc đã hết hạn. Vui lòng kiểm tra lại Gmail (${record?.gmail || cleanTargetGmail || 'của bạn'}) và nhập đúng mã OTP 6 chữ số vào khung chat này để mình xác thực và gửi phiếu hỗ trợ nhé!`,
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

      const transcriptSummary = Array.isArray(history)
        ? history
            .slice(-14)
            .filter((item: any) => item && typeof item.text === 'string')
            .map((item: any) => `${item.role === 'assistant' ? 'AI' : 'Người chơi'}: ${String(item.text).trim().slice(0, 400)}`)
            .join('\n')
        : '';

      const ticketRes = await dispatchSupportTicketEmails({
        source: 'ai_account',
        displayName: cleanDisplayName || record.targetIdentifier,
        robloxId: cleanRobloxId,
        playerEmail: record.gmail,
        supportType: `Không thể đăng nhập · ${record.issueType}`,
        accountType: record.targetAuthType,
        accountIdentifier: record.targetIdentifier,
        issueType: record.issueType,
        description: `Yêu cầu hỗ trợ khôi phục tài khoản ${record.targetIdentifier} (${record.targetAuthType}) đã được Trợ Lý AI thu thập thông tin và xác thực OTP Gmail thành công.`,
        transcriptSummary,
        scheduledResetNotice: `${AI_FINAL_RESET_MESSAGE} (Đường link đặt lại mật khẩu có hiệu lực trong vòng 15 phút kể từ khi gửi.)`,
      });

      const ratingToken = signAiRatingToken({
        ticketCode: ticketRes.ticketCode,
        source: 'ai_account',
        senderEmail: record.gmail,
      });

      const emailStatusLine = ticketRes.emailDispatched
        ? `Chúng tôi đã gửi phiếu hỗ trợ ${ticketRes.ticketCode} đến Gmail ${record.gmail} và bộ phận hỗ trợ.`
        : ticketRes.smtpConfigured
        ? `Đã tạo phiếu hỗ trợ ${ticketRes.ticketCode} và lưu trên hệ thống (gửi Gmail tạm gián đoạn, Admin sẽ kiểm tra trực tiếp).`
        : `Đã tạo phiếu hỗ trợ ${ticketRes.ticketCode} cho Gmail ${record.gmail} (máy chủ chưa bật SMTP gửi thư ngoài).`;

      const successReply = `Xác thực OTP thành công! Mã của bạn đã khớp.\n\n${emailStatusLine}\n${AI_FINAL_RESET_MESSAGE} (Đường link đặt lại mật khẩu có hiệu lực 15 phút khi gửi.)\n\nPhiên trò chuyện này đã được khóa lại. Bạn vui lòng đánh giá trải nghiệm hỗ trợ AI ngay ở khung bên dưới giúp mình nhé!`;

      return res.json({
        ok: true,
        verified: true,
        chatLocked: true,
        ticketCode: ticketRes.ticketCode,
        emailDispatched: ticketRes.emailDispatched,
        adminEmailSent: ticketRes.adminEmailSent,
        playerEmailSent: ticketRes.playerEmailSent,
        smtpConfigured: ticketRes.smtpConfigured,
        ratingToken,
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

    const users = readJson<StoredUser[]>('users.json', []);
    const resolveAccountCheck = (
      idToCheck: string,
      typeToCheck: 'gmail' | 'roblox' | ''
    ): { status: 'not_checked' | 'found' | 'not_found' | 'banned'; matchedUser: StoredUser | null } => {
      if (!idToCheck) return { status: 'not_checked', matchedUser: null };
      const matched = users.find((u) => {
        if (typeToCheck && u.authType !== typeToCheck) return false;
        return u.identifier.toLowerCase() === idToCheck.toLowerCase();
      });
      if (!matched) return { status: 'not_found', matchedUser: null };
      if (matched.banned) return { status: 'banned', matchedUser: matched };
      return { status: 'found', matchedUser: matched };
    };

    const extractAccountSupportFromMessages = (
      latestMessage: string,
      hist: Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }>,
      seed: {
        accountType: 'gmail' | 'roblox' | '';
        accountIdentifier: string;
        issueType: 'Quên mật khẩu' | 'Tài khoản bị hack' | '';
        targetGmail: string;
      }
    ): {
      accountType: 'gmail' | 'roblox' | '';
      accountIdentifier: string;
      issueType: 'Quên mật khẩu' | 'Tài khoản bị hack' | '';
      targetGmail: string;
    } => {
      const userTexts = [
        ...hist.filter((h) => h.role === 'user').map((h) => h.parts.map((p) => p.text).join(' ')),
        latestMessage,
      ]
        .map((t) => String(t || '').trim())
        .filter(Boolean);

      let accountType: 'gmail' | 'roblox' | '' = seed.accountType;
      let accountIdentifier = seed.accountIdentifier;
      let issueType: 'Quên mật khẩu' | 'Tài khoản bị hack' | '' = seed.issueType;
      let targetGmail = seed.targetGmail;

      const stopwords = new Set([
        'roblox',
        'gmail',
        'email',
        'mail',
        'toi',
        'tôi',
        'minh',
        'mình',
        'ban',
        'bạn',
        'la',
        'là',
        'cua',
        'của',
        'bi',
        'bị',
        'quen',
        'quên',
        'hack',
        'mat',
        'mất',
        'khau',
        'khẩu',
        'otp',
        'code',
        'nick',
        'tai',
        'tài',
        'khoan',
        'khoản',
        'khong',
        'không',
        'the',
        'thể',
        'dang',
        'đăng',
        'nhap',
        'nhập',
        'nhan',
        'nhận',
        'gui',
        'gửi',
        've',
        'về',
        'giup',
        'giúp',
        'cho',
      ]);

      for (const txt of userTexts) {
        const lower = txt.toLowerCase();
        const emails = txt.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) || [];
        if (emails.length > 0) {
          targetGmail = emails[emails.length - 1].toLowerCase();
        }

        if (/hack|chiếm|mất\s*nick|đổi\s*mật\s*khẩu|bị\s*lấy|xâm\s*nhập/i.test(txt)) {
          issueType = 'Tài khoản bị hack';
        } else if (
          /quên|quen|không\s*nhớ|mất\s*mật\s*khẩu|sai\s*mật\s*khẩu|không\s*vào\s*được|không\s*đăng\s*nhập/i.test(
            txt
          ) &&
          !issueType
        ) {
          issueType = 'Quên mật khẩu';
        }

        const robloxExplicitMatch = txt.match(
          /(?:tài\s*khoản|tai\s*khoan|nick|username|user|tên\s*đăng\s*nhập|ten\s*dang\s*nhap|roblox|id)\s*(?:roblox)?\s*(?:là|la|:|=)?\s*([a-zA-Z0-9_.-]{3,32})/i
        );
        if (robloxExplicitMatch) {
          const candidate = robloxExplicitMatch[1];
          const candLower = candidate.toLowerCase();
          if (!candLower.includes('@') && !stopwords.has(candLower) && !/^\d{6}$/.test(candLower)) {
            accountType = 'roblox';
            accountIdentifier = candidate;
          }
        } else if (/\broblox\b/i.test(lower)) {
          accountType = 'roblox';
        } else if (/\bgmail\b|\bemail\b/i.test(lower) && !accountType) {
          accountType = 'gmail';
        }

        // Check known usernames in users.json if user mentioned an exact identifier token
        const tokens = txt.match(/\b[a-zA-Z0-9_.-]{3,40}\b/g) || [];
        for (const token of tokens) {
          const tokLower = token.toLowerCase();
          if (stopwords.has(tokLower) || /^\d{6}$/.test(tokLower)) continue;
          const matchedUser = users.find((u) => u.identifier.toLowerCase() === tokLower);
          if (matchedUser) {
            accountType = matchedUser.authType;
            accountIdentifier = matchedUser.identifier;
            if (matchedUser.authType === 'gmail' && !targetGmail) {
              targetGmail = matchedUser.identifier.toLowerCase();
            }
          }
        }
      }

      if (!accountIdentifier && targetGmail && accountType !== 'roblox') {
        accountType = accountType || 'gmail';
        accountIdentifier = targetGmail;
      }

      return {
        accountType,
        accountIdentifier: accountIdentifier.trim(),
        issueType,
        targetGmail: targetGmail.trim().toLowerCase(),
      };
    };

    const preExtracted = extractAccountSupportFromMessages(cleanMessage, safeHistory, {
      accountType: cleanType,
      accountIdentifier: cleanId,
      issueType: cleanIssue,
      targetGmail: cleanTargetGmail,
    });

    const resolvedType = preExtracted.accountType;
    const resolvedId = preExtracted.accountIdentifier;
    const resolvedIssue = preExtracted.issueType;
    const resolvedTargetGmail = preExtracted.targetGmail;

    const initialCheck = resolveAccountCheck(resolvedId, resolvedType);
    const accountCheckStatus = initialCheck.status;
    const otpPending = Boolean(otpToken);
    const explicitOtpIntent =
      /\b(gửi|xin|nhận|cấp|xác\s*(thực|minh)|send)\b.*\b(mã|otp|code|xác\s*(thực|minh))\b|\b(gửi\s*đi|gửi\s*luôn|xác\s*(thực|minh)\s*luôn|gửi\s*mã\s*ngay|tôi\s*sẵn\s*sàng|ok\s*gửi|gửi\s*lại\s*mã)\b/i.test(
        cleanMessage
      );
    const hasCompletedInitialTriage = safeHistory.length >= 3;

    const buildRobloxStyleAccountFallback = (params: {
      message: string;
      accountType: 'gmail' | 'roblox' | '';
      accountId: string;
      issueType: 'Quên mật khẩu' | 'Tài khoản bị hack' | '';
      targetGmail: string;
      checkStatus: 'not_checked' | 'found' | 'not_found' | 'banned';
      otpPending: boolean;
      historyCount: number;
    }): { reply: string; readyToSendOtp: boolean; wantsResendOtp: boolean } => {
      const msgLower = params.message.toLowerCase();
      const wantsResend =
        params.otpPending &&
        /(gửi\s*lại|chưa\s*nhận|không\s*thấy\s*(mã|thư|mail)|hết\s*hạn)/i.test(params.message);

      if (params.checkStatus === 'banned') {
        return {
          reply: `Mình đã kiểm tra tài khoản ${params.accountId} trên hệ thống BATTLE ULTRA SEA nhưng hiện tài khoản này đang ở trạng thái tạm khóa nên chưa thể mở khôi phục mật khẩu tự động.\n\nBạn có thể cho mình biết rõ thời điểm tài khoản bị khóa hoặc sự cố trước đó để mình hướng dẫn kiểm tra thêm không?`,
          readyToSendOtp: false,
          wantsResendOtp: false,
        };
      }

      if (/(48\s*h|48\s*giờ|bao\s*lâu|mất\s*mấy\s*ngày|tại\s*sao.*đợi|lâu\s*vậy)/i.test(msgLower)) {
        return {
          reply: `Cơ chế chờ 48 giờ sau khi xác minh là lớp bảo vệ an toàn giống Roblox Support để ngăn kẻ xấu lợi dụng đặt lại mật khẩu trái phép nếu tài khoản đang có tranh chấp.\n\n- Sau khi bạn hoàn tất xác minh Gmail chính chủ, hệ thống sẽ tự động hẹn gửi đường link đặt lại mật khẩu (hiệu lực 15 phút) vào đúng Gmail của bạn.\n- Hiện bạn còn giữ quyền truy cập hộp thư ${params.targetGmail || 'Gmail liên kết'} bình thường không?`,
          readyToSendOtp: false,
          wantsResendOtp: false,
        };
      }

      if (params.otpPending) {
        if (wantsResend) {
          return {
            reply: `Mình hiểu rồi, đôi khi thư xác thực có thể vào mục Thư rác (Spam) hoặc Quảng cáo trên Gmail ${params.targetGmail}.\n\nMình vừa gửi lại một mã xác thực 6 chữ số mới tới ${params.targetGmail} rồi nhé. Bạn kiểm tra cả hộp thư đến lẫn Spam và nhắn lại 6 số đó vào đây giúp mình.`,
            readyToSendOtp: true,
            wantsResendOtp: true,
          };
        }
        return {
          reply: `Mình vẫn đang giữ phiên hỗ trợ cho tài khoản ${params.accountId || 'của bạn'}. Nếu bạn đang gặp khó khăn ở bước kiểm tra Gmail ${params.targetGmail} (ví dụ chưa thấy thư hoặc đổi ý muốn hỏi thêm về bảo mật), cứ nhắn cụ thể cho mình biết để mình hỗ trợ nhé. Còn nếu đã nhận được mã 6 chữ số, bạn chỉ cần nhập trực tiếp 6 số vào khung chat này là được.`,
          readyToSendOtp: false,
          wantsResendOtp: false,
        };
      }

      const validEmail = Boolean(params.targetGmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(params.targetGmail));
      if (!params.accountId || !validEmail) {
        const missingItems: string[] = [];
        if (!params.accountId) {
          missingItems.push('- Loại tài khoản bạn đăng nhập (Gmail hay Roblox) và tên đăng nhập / Gmail của tài khoản bị mất.');
        }
        if (!params.issueType) {
          missingItems.push('- Tình trạng sự cố hiện tại (Quên mật khẩu, sai mật khẩu hay nghi bị hack).');
        }
        if (!validEmail) {
          missingItems.push('- Địa chỉ Gmail bạn đang truy cập được để mình gửi mã OTP xác minh và phiếu hỗ trợ.');
        }
        return {
          reply: `Mình sẵn sàng hỗ trợ bạn khôi phục quyền đăng nhập ngay mà không cần điền biểu mẫu trước.\n\nĐể mình kiểm tra đúng tài khoản theo quy trình Roblox Support, bạn nhắn giúp mình các thông tin sau nhé:\n${missingItems.join('\n')}`,
          readyToSendOtp: false,
          wantsResendOtp: false,
        };
      }

      const looksLikeClarifyingQuestion =
        /\?|tại\s*sao|vì\s*sao|bao\s*lâu|mấy\s*ngày|làm\s*sao|cách\s*nào|không\s*nhớ\s*gmail|mất\s*gmail/i.test(
          params.message
        );
      if (
        (explicitOtpIntent ||
          (params.historyCount >= 3 && !looksLikeClarifyingQuestion)) &&
        validEmail &&
        params.accountId
      ) {
        return {
          reply: `Cảm ơn bạn đã cung cấp đầy đủ thông tin cho tài khoản ${params.accountId}. Mình sẽ tiến hành gửi ngay mã OTP 6 chữ số tới Gmail ${params.targetGmail} để xác thực chính chủ trước khi gửi phiếu hỗ trợ đến Gmail nhé.`,
          readyToSendOtp: true,
          wantsResendOtp: false,
        };
      }

      if (params.checkStatus === 'not_found' && params.accountId) {
        return {
          reply: `Mình đã kiểm tra nhanh trên hệ thống BATTLE ULTRA SEA nhưng chưa thấy tài khoản khớp với tên "${params.accountId}" ở mục ${params.accountType === 'roblox' ? 'Roblox' : 'Gmail'}.\n\nĐể mình hỗ trợ đúng tài khoản hơn giống quy trình Roblox Support, bạn kiểm tra giúp mình:\n- Bạn từng đăng ký tài khoản bằng mục Gmail hay mục Roblox?\n- Tên đăng nhập / Gmail chính xác (không thừa dấu cách hoặc sai chữ hoa/thường) của bạn là gì?`,
          readyToSendOtp: false,
          wantsResendOtp: false,
        };
      }

      if (params.issueType === 'Tài khoản bị hack') {
        return {
          reply: `Rất tiếc khi nghe tài khoản ${params.accountId || 'của bạn'} gặp dấu hiệu bị xâm nhập — mình sẽ đồng hành hỗ trợ bạn từng bước.\n\nTrước khi tiến hành bước xác minh khôi phục, bạn kiểm tra và trả lời giúp mình 2 thông tin này nhé:\n- Lần cuối bạn còn đăng nhập được là khi nào và có dấu hiệu bị đổi mật khẩu hoặc thiết bị lạ đăng nhập không?\n- Bạn có chắc chắn Gmail gốc (${params.targetGmail || 'Gmail liên kết'}) hiện vẫn an toàn, chưa bị lộ mật khẩu và vẫn nhận được thư bình thường không?`,
          readyToSendOtp: false,
          wantsResendOtp: false,
        };
      }

      return {
        reply: `Mình đã tiếp nhận thông tin sự cố đăng nhập (${params.issueType || 'Quên mật khẩu'}) của tài khoản ${params.accountId || 'bạn vừa gửi'}${params.checkStatus === 'found' ? ' và đã tìm thấy hồ sơ tài khoản trên hệ thống' : ''}.\n\nĐể tránh lỗi chọn nhầm mục đăng nhập và hỗ trợ đúng cách, bạn cho mình hỏi nhanh:\n- Khi đăng nhập lại, bạn đã thử chọn đúng tab ${params.accountType === 'roblox' ? 'Roblox' : 'Gmail'} và tắt CapsLock / kiểm tra bàn phím tiếng Việt chưa?\n- Bạn hiện vẫn đang giữ quyền truy cập hộp thư ${params.targetGmail || 'Gmail liên kết'} để nếu cần thì mình gửi mã xác minh chính chủ chứ?`,
        readyToSendOtp: false,
        wantsResendOtp: false,
      };
    };

    const dispatchSupportOtp = async (params: {
      gmail: string;
      id: string;
      authType: 'gmail' | 'roblox';
      issue: 'Quên mật khẩu' | 'Tài khoản bị hack';
    }): Promise<{
      blockedReason?: string;
      otpData?: { otpToken: string; mockOtp?: string; emailSent: boolean };
    }> => {
      const check = resolveAccountCheck(params.id, params.authType);
      if (check.matchedUser?.banned) {
        return {
          blockedReason: 'Tài khoản này đang bị khóa trên hệ thống nên không thể cấp mã khôi phục tự động.',
        };
      }
      if (
        params.authType === 'gmail' &&
        check.matchedUser &&
        params.gmail !== check.matchedUser.identifier.toLowerCase()
      ) {
        return {
          blockedReason:
            'Để bảo mật giống quy trình Roblox Support, với tài khoản đăng nhập bằng Gmail bạn cần dùng đúng địa chỉ Gmail gốc đã đăng ký tài khoản đó để nhận mã xác minh.',
        };
      }
      const otp = Math.floor(100000 + Math.random() * 900000).toString();
      const salt = crypto.randomBytes(16).toString('hex');
      const otpDigest = computeOtpDigest(otp, salt);
      const newOtpToken = signStatelessToken(
        'ai-support-otp',
        {
          gmail: params.gmail,
          targetIdentifier: check.matchedUser?.identifier || params.id,
          targetAuthType: check.matchedUser?.authType || params.authType,
          issueType: params.issue,
          salt,
          otpDigest,
        },
        15 * 60 * 1000
      );
      const mailRes = await sendOtpEmail(
        params.gmail,
        'Mã OTP Xác Thực Khôi Phục Tài Khoản BATTLE ULTRA SEA',
        otp,
        `Chuyên viên Hỗ Trợ BATTLE ULTRA SEA đang xác thực quyền sở hữu Gmail ${params.gmail} cho yêu cầu khôi phục (${params.issue}) tài khoản ${check.matchedUser?.identifier || params.id}.`
      );
      if (mailRes.configured && !mailRes.sent) {
        return {
          blockedReason:
            mailRes.error ||
            `Không thể gửi mã OTP tới Gmail ${params.gmail} lúc này. Vui lòng kiểm tra lại địa chỉ Gmail hoặc cấu hình SMTP rồi thử lại.`,
        };
      }
      return {
        otpData: {
          otpToken: newOtpToken,
          emailSent: Boolean(mailRes.sent),
          ...(!mailRes.configured ? { mockOtp: otp } : {}),
        },
      };
    };

    const ai = getGeminiClient();
    if (!ai) {
      const fb = buildRobloxStyleAccountFallback({
        message: cleanMessage,
        accountType: resolvedType,
        accountId: resolvedId,
        issueType: resolvedIssue,
        targetGmail: resolvedTargetGmail,
        checkStatus: accountCheckStatus,
        otpPending,
        historyCount: safeHistory.length,
      });
      const wantsDispatch =
        Boolean(resolvedTargetGmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(resolvedTargetGmail)) &&
        Boolean(resolvedId) &&
        (autoDispatchOtp === true ||
          (fb.wantsResendOtp && otpPending) ||
          (!otpPending && fb.readyToSendOtp && (hasCompletedInitialTriage || explicitOtpIntent)));

      let replyText = fb.reply;
      let dispatchedOtp: { otpToken: string; mockOtp?: string; emailSent: boolean } | undefined;
      if (wantsDispatch) {
        const resOtp = await dispatchSupportOtp({
          gmail: resolvedTargetGmail,
          id: resolvedId || resolvedTargetGmail,
          authType: resolvedType || 'gmail',
          issue: resolvedIssue || 'Quên mật khẩu',
        });
        if (resOtp.blockedReason) {
          replyText = resOtp.blockedReason;
        } else if (resOtp.otpData) {
          dispatchedOtp = resOtp.otpData;
          replyText = `${replyText}\n\n${AI_SECURITY_OTP_NOTICE}\n\nMã xác minh 6 chữ số đã được gửi tới Gmail ${resolvedTargetGmail}.${dispatchedOtp.mockOtp ? ` (Do máy chủ chưa cấu hình SMTP ngoài: Mã OTP thử nghiệm là ${dispatchedOtp.mockOtp}).` : ''} Khi nhận được mã, bạn hãy nhập 6 chữ số trực tiếp vào khung chat này nhé.`;
        }
      }

      return res.json({
        ok: true,
        reply: replyText,
        readyForOtp: Boolean(dispatchedOtp || otpPending),
        ...(dispatchedOtp
          ? {
              otpToken: dispatchedOtp.otpToken,
              mockOtp: dispatchedOtp.mockOtp,
              emailSent: dispatchedOtp.emailSent,
            }
          : {}),
        extractedAccountType: resolvedType,
        extractedAccountIdentifier: resolvedId,
        extractedGmail: resolvedTargetGmail,
        extractedIssueType: resolvedIssue,
        accountFound: accountCheckStatus === 'found',
      });
    }

    const contextSummary = [
      `Thông tin hồ sơ hỗ trợ hiện tại:`,
      `- Loại tài khoản: ${resolvedType || 'chưa rõ'}`,
      `- Tên đăng nhập / Gmail cần khôi phục: ${resolvedId || 'chưa nhập'}`,
      `- Lý do sự cố: ${resolvedIssue || 'chưa rõ'}`,
      `- Kết quả tra cứu nội bộ trên máy chủ: ${accountCheckStatus}`,
      `- Gmail liên hệ dự kiến nhận mã xác thực: ${resolvedTargetGmail || 'chưa có'}`,
      `- Trạng thái OTP hiện tại: ${otpPending ? 'ĐÃ GỬI OTP và đang chờ người chơi nhập hoặc hỏi thêm' : 'CHƯA GỬI OTP (đang trong giai đoạn tư vấn & hỏi đáp)'}`,
      `- Số lượt trao đổi trước đó trong hội thoại: ${safeHistory.length}`,
    ].join('\n');

    const systemInstruction = `Bạn là Chuyên viên Hỗ Trợ Tài Khoản của cổng game BATTLE ULTRA SEA, hoạt động và giao tiếp tự nhiên, chuyên nghiệp, đồng cảm theo đúng phong cách Roblox Support.
Nhiệm vụ của bạn là hỗ trợ người chơi gặp sự cố "Không thể đăng nhập", "Quên mật khẩu" hoặc "Tài khoản bị hack" — KỂ CẢ KHI HỌ CHƯA ĐĂNG NHẬP VÀ CHƯA ĐIỀN BIỂU MẪU TRƯỚC.

QUY TẮC GIAO TIẾP BẮT BUỘC:
1. LUÔN trả lời đúng vào câu hỏi, thắc mắc hoặc tình huống mà người chơi vừa nhắn — tuyệt đối KHÔNG trả lời máy móc hay tự động đòi mã OTP ngay ở tin nhắn đầu tiên khi chưa hỏi rõ tình hình.
2. Nếu hồ sơ chưa đủ thông tin (chưa rõ Loại tài khoản Gmail/Roblox, Tên tài khoản/Gmail bị mất, Lý do Quên mật khẩu/Bị hack, hoặc Gmail nhận OTP): hãy hỏi nhẹ nhàng, từng bước rõ ràng để tự thu thập ngay trong khung chat mà KHÔNG bắt người chơi quay ra điền lại form.
3. Ở lượt mở đầu (hoặc khi chưa rõ chi tiết), hãy:
   - Chào hỏi lịch sự, đồng cảm và trấn an người chơi.
   - Báo rõ kết quả kiểm tra sơ bộ tài khoản (${accountCheckStatus === 'found' ? 'đã tìm thấy tài khoản trên hệ thống' : accountCheckStatus === 'not_found' ? 'chưa tìm thấy tài khoản khớp tên này — hãy hỏi lại tên đăng nhập/Gmail chính xác và hỏi xem họ đăng ký ở mục Gmail hay Roblox' : accountCheckStatus === 'banned' ? 'tài khoản đang bị khóa — giải thích nhẹ nhàng và hỏi rõ sự cố' : 'chưa đủ thông tin tài khoản — hãy hỏi tên đăng nhập/Gmail và Gmail liên hệ'}).
   - Hỏi 1-2 câu hỏi chẩn đoán ngắn gọn giống Roblox Support:
     * Với "Quên mật khẩu": hỏi đã thử đăng nhập đúng mục Gmail hay Roblox chưa, kiểm tra CapsLock/bộ gõ chưa, lần cuối vào được là khi nào, và Gmail liên kết hiện còn nhận thư bình thường không.
     * Với "Tài khoản bị hack": nhắc bảo mật ngay (đổi mật khẩu Gmail gốc, quét thiết bị/không bấm link lạ), hỏi thời điểm mất quyền truy cập, dấu hiệu lạ đã thấy (bị đổi mật khẩu hay mất đồ), và xác nhận Gmail gốc có còn an toàn để nhận mã xác minh không.
4. Nếu người chơi hỏi đáp bình thường (ví dụ hỏi tại sao phải chờ 48h, cách phòng tránh hack, không nhớ Gmail, tại sao hệ thống báo chưa thấy nick...): giải thích tận tình, rõ ràng trước, KHÔNG ép nhập OTP trong lúc họ đang hỏi.
5. Về việc tự động thu thập và gửi mã OTP (trường readyToSendOtp):
   - Đặt readyToSendOtp = false nếu còn thiếu tên tài khoản/Gmail, người chơi đang hỏi câu hỏi cần giải thích, hoặc đây là lượt đầu tiên chưa xác nhận tình huống.
   - Đặt readyToSendOtp = true ngay khi đã thu thập đủ: (a) tên tài khoản và Gmail hợp lệ, (b) người chơi đã trả lời câu hỏi chẩn đoán và không bị khóa tài khoản (hoặc chủ động đồng ý xác minh ngay). Hệ thống sẽ TỰ ĐỘNG gửi OTP 6 số vào Gmail và sau khi người chơi nhập đúng OTP vào khung chat, hệ thống sẽ gửi phiếu hỗ trợ về Gmail và khóa khung chat để người chơi đánh giá.
6. Nếu otpPending = true (đã gửi OTP rồi) mà người chơi chưa nhập 6 số: trả lời câu hỏi của họ trước; nếu họ nói chưa thấy thư hoặc mã hết hạn thì đặt wantsResendOtp = true để máy chủ gửi lại mã mới.
7. TUYỆT ĐỐI KHÔNG tự viết câu "${AI_FINAL_RESET_MESSAGE}", KHÔNG tự bịa ra mã OTP, và KHÔNG nói "đã gửi phiếu hỗ trợ" hay "đã gửi mã OTP" khi máy chủ chưa thực hiện.
8. KHÔNG dùng ký tự Markdown như **, __, \`, #; chỉ viết tiếng Việt tự nhiên, rõ ràng và dùng dấu "-" nếu cần liệt kê ý.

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
                description: 'Câu trả lời tiếng Việt tự nhiên kiểu Roblox Support (không dùng Markdown).',
              },
              readyToSendOtp: {
                type: Type.BOOLEAN,
                description:
                  'Chỉ true khi người chơi đã trao đổi xác nhận thông tin/Gmail và sẵn sàng (hoặc chủ động yêu cầu) nhận mã OTP xác minh.',
              },
              wantsResendOtp: {
                type: Type.BOOLEAN,
                description: 'true nếu đã gửi OTP trước đó nhưng người chơi báo chưa nhận được / xin gửi lại mã mới.',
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
            required: ['reply', 'readyToSendOtp'],
          },
        },
      });

      const rawText = (response.text || '').trim();
      let parsed: any;
      try {
        parsed = JSON.parse(rawText || '{}');
      } catch {
        parsed = { reply: rawText, readyToSendOtp: false };
      }

      let replyText = stripMarkdownSymbols(
        String(parsed?.reply || '').replace(AI_FINAL_RESET_MESSAGE, '')
      );

      const nextAccountType: 'gmail' | 'roblox' | '' =
        parsed?.extractedAccountType === 'gmail' || parsed?.extractedAccountType === 'roblox'
          ? parsed.extractedAccountType
          : resolvedType;
      const nextIssueType: 'Quên mật khẩu' | 'Tài khoản bị hack' | '' =
        parsed?.extractedIssueType === 'Quên mật khẩu' ||
        parsed?.extractedIssueType === 'Tài khoản bị hack'
          ? parsed.extractedIssueType
          : resolvedIssue;
      const nextAccountId = String(parsed?.extractedAccountIdentifier || resolvedId || '').trim();
      const nextGmail =
        resolvedTargetGmail || String(parsed?.extractedGmail || '').trim().toLowerCase();

      const updatedCheck = resolveAccountCheck(nextAccountId, nextAccountType);
      const validGmail = Boolean(nextGmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(nextGmail));
      const wantsResendOtp = Boolean(parsed?.wantsResendOtp) && otpPending;
      const shouldDispatchOtpNow =
        validGmail &&
        Boolean(nextAccountId) &&
        updatedCheck.status !== 'banned' &&
        (autoDispatchOtp === true ||
          wantsResendOtp ||
          (!otpPending &&
            Boolean(parsed?.readyToSendOtp) &&
            (hasCompletedInitialTriage || explicitOtpIntent)));

      let dispatchedOtp: { otpToken: string; mockOtp?: string; emailSent: boolean } | undefined;
      if (shouldDispatchOtpNow) {
        const resOtp = await dispatchSupportOtp({
          gmail: nextGmail,
          id: nextAccountId,
          authType: nextAccountType || 'gmail',
          issue: nextIssueType || 'Quên mật khẩu',
        });
        if (resOtp.blockedReason) {
          replyText = `${replyText ? `${replyText}\n\n` : ''}${resOtp.blockedReason}`;
        } else if (resOtp.otpData) {
          dispatchedOtp = resOtp.otpData;
          if (!replyText.includes(AI_SECURITY_OTP_NOTICE)) {
            replyText = `${replyText ? `${replyText}\n\n` : ''}${AI_SECURITY_OTP_NOTICE}`;
          }
          replyText = `${replyText}\n\nMã OTP xác thực 6 chữ số đã được gửi tới Gmail ${nextGmail}.${dispatchedOtp.mockOtp ? ` (Do máy chủ chưa cấu hình SMTP ngoài: Mã OTP thử nghiệm là ${dispatchedOtp.mockOtp}).` : ''} Bạn hãy nhập trực tiếp 6 chữ số đó vào khung chat này để mình kiểm tra ngay nhé.`;
        }
      }

      return res.json({
        ok: true,
        reply:
          replyText ||
          'Mình đã tiếp nhận thông tin của bạn. Bạn có thể chia sẻ thêm chi tiết về lần đăng nhập gần nhất hoặc xác nhận Gmail đang dùng để mình hỗ trợ tiếp nhé.',
        readyForOtp: Boolean(dispatchedOtp || otpPending),
        ...(dispatchedOtp
          ? {
              otpToken: dispatchedOtp.otpToken,
              mockOtp: dispatchedOtp.mockOtp,
              emailSent: dispatchedOtp.emailSent,
            }
          : {}),
        extractedAccountType: nextAccountType,
        extractedAccountIdentifier: nextAccountId,
        extractedGmail: nextGmail,
        extractedIssueType: nextIssueType,
        accountFound: updatedCheck.status === 'found',
      });
    } catch (err: any) {
      console.error('Gemini AI support chat error:', err);
      if (isTransientGeminiError(err)) {
        const fbCheck = resolveAccountCheck(resolvedId, resolvedType);
        const fb = buildRobloxStyleAccountFallback({
          message: cleanMessage,
          accountType: resolvedType,
          accountId: resolvedId,
          issueType: resolvedIssue,
          targetGmail: resolvedTargetGmail,
          checkStatus: fbCheck.status,
          otpPending,
          historyCount: safeHistory.length,
        });

        let replyText = fb.reply;
        let dispatchedOtp: { otpToken: string; mockOtp?: string; emailSent: boolean } | undefined;
        const shouldSendFallbackOtp =
          Boolean(resolvedTargetGmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(resolvedTargetGmail)) &&
          Boolean(resolvedId) &&
          (autoDispatchOtp === true ||
            (fb.wantsResendOtp && otpPending) ||
            (!otpPending && fb.readyToSendOtp && (hasCompletedInitialTriage || explicitOtpIntent)));

        if (shouldSendFallbackOtp) {
          const resOtp = await dispatchSupportOtp({
            gmail: resolvedTargetGmail,
            id: resolvedId,
            authType: resolvedType || 'gmail',
            issue: resolvedIssue || 'Quên mật khẩu',
          });
          if (resOtp.blockedReason) {
            replyText = resOtp.blockedReason;
          } else if (resOtp.otpData) {
            dispatchedOtp = resOtp.otpData;
            replyText = `${replyText}\n\n${AI_SECURITY_OTP_NOTICE}\n\nMã OTP xác thực 6 chữ số đã được gửi tới Gmail ${resolvedTargetGmail}.${dispatchedOtp.mockOtp ? ` (Mã OTP thử nghiệm: ${dispatchedOtp.mockOtp}).` : ''} Bạn hãy nhập 6 số đó vào khung chat này để mình kiểm tra nhé.`;
          }
        }

        return res.json({
          ok: true,
          reply: replyText,
          readyForOtp: Boolean(dispatchedOtp || otpPending),
          ...(dispatchedOtp
            ? {
                otpToken: dispatchedOtp.otpToken,
                mockOtp: dispatchedOtp.mockOtp,
                emailSent: dispatchedOtp.emailSent,
              }
            : {}),
          extractedAccountType: resolvedType,
          extractedAccountIdentifier: resolvedId,
          extractedGmail: resolvedTargetGmail,
          extractedIssueType: resolvedIssue,
          accountFound: fbCheck.status === 'found',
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

    const transcriptSummary = Array.isArray(history)
      ? history
          .slice(-14)
          .filter((item: any) => item && typeof item.text === 'string')
          .map((item: any) => `${item.role === 'assistant' ? 'AI' : 'Người chơi'}: ${String(item.text).trim().slice(0, 400)}`)
          .join('\n')
      : '';

    const ticketRes = await dispatchSupportTicketEmails({
      source: 'ai_account',
      displayName: resolvedTargetId,
      playerEmail: record.gmail,
      supportType: `Không thể đăng nhập · ${record.issueType}`,
      accountType: resolvedTargetAuth,
      accountIdentifier: resolvedTargetId,
      issueType: record.issueType,
      description: `Yêu cầu hỗ trợ khôi phục tài khoản ${resolvedTargetId} (${resolvedTargetAuth}) đã được xác thực OTP Gmail thành công.`,
      transcriptSummary,
      scheduledResetNotice: `${AI_FINAL_RESET_MESSAGE} (Đường link đặt lại mật khẩu có hiệu lực trong vòng 15 phút kể từ khi gửi.)`,
    });

    const ratingToken = signAiRatingToken({
      ticketCode: ticketRes.ticketCode,
      source: 'ai_account',
      senderEmail: record.gmail,
    });

    const emailStatusLine = ticketRes.emailDispatched
      ? `Chúng tôi đã gửi phiếu hỗ trợ ${ticketRes.ticketCode} đến Gmail ${record.gmail} và bộ phận hỗ trợ.`
      : ticketRes.smtpConfigured
      ? `Đã tạo phiếu hỗ trợ ${ticketRes.ticketCode} và lưu trên hệ thống (gửi Gmail tạm gián đoạn).`
      : `Đã tạo phiếu hỗ trợ ${ticketRes.ticketCode} cho Gmail ${record.gmail} (máy chủ chưa bật SMTP).`;

    return res.json({
      ok: true,
      verified: true,
      chatLocked: true,
      ticketCode: ticketRes.ticketCode,
      emailDispatched: ticketRes.emailDispatched,
      adminEmailSent: ticketRes.adminEmailSent,
      playerEmailSent: ticketRes.playerEmailSent,
      smtpConfigured: ticketRes.smtpConfigured,
      ratingToken,
      aiCheckMessage:
        aiCheckMessage ||
        `Đã xác thực OTP thành công cho Gmail ${record.gmail} (${resolvedTargetId}).`,
      finalMessage: `${emailStatusLine}\n${AI_FINAL_RESET_MESSAGE}\n\nPhiên hỗ trợ đã khóa lại. Bạn vui lòng đánh giá trải nghiệm AI ở khung bên dưới giúp mình nhé!`,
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

  // 17c. AI Support Rating Submission (locks post-ticket chat review)
  app.post('/api/support/ai-rate', (req, res) => {
    const { ratingToken, rating, comment } = req.body || {};
    const numRating = Number(rating);
    if (!Number.isInteger(numRating) || numRating < 1 || numRating > 5) {
      return res.status(400).json({ error: 'Vui lòng chọn mức đánh giá từ 1 đến 5 sao.' });
    }
    const cleanComment = String(comment || '').trim().slice(0, 500);
    const record =
      typeof ratingToken === 'string'
        ? verifyStatelessToken<{
            kind: string;
            jti: string;
            exp: number;
            ticketCode: string;
            source: 'ai_account' | 'ai_card';
            senderEmail: string;
          }>('ai-support-rating', ratingToken)
        : null;
    if (!record) {
      return res.status(400).json({ error: 'Phiên đánh giá không hợp lệ hoặc đã được gửi rồi.' });
    }
    markJtiUsed(record.jti, record.exp);

    const nowIso = new Date().toISOString();
    const ratings = readJson<AiSupportRatingRecord[]>('ai-support-ratings.json', []);
    ratings.unshift({
      id: crypto.randomUUID(),
      ticketCode: record.ticketCode,
      source: record.source,
      senderEmail: record.senderEmail,
      rating: numRating,
      comment: cleanComment,
      createdAt: nowIso,
    });
    writeJson('ai-support-ratings.json', ratings);

    if (record.source === 'ai_account') {
      const tickets = readJson<SupportTicketRecord[]>('support-tickets.json', []);
      const idx = tickets.findIndex((t) => t.ticketCode === record.ticketCode);
      if (idx >= 0) {
        tickets[idx] = {
          ...tickets[idx],
          rating: numRating,
          ratingComment: cleanComment || null,
          ratedAt: nowIso,
        };
        writeJson('support-tickets.json', tickets);
      }
    }

    return res.json({
      ok: true,
      ticketCode: record.ticketCode,
      rating: numRating,
      comment: cleanComment,
    });
  });

  app.get('/api/admin/ai-support-ratings', (req, res) => {
    const auth = getAuthUser(req);
    if (!auth || !isAdminUser(auth.user)) {
      return res.status(403).json({ error: 'Chỉ Owner và Admin mới có quyền xem đánh giá hỗ trợ AI.' });
    }
    const ratings = readJson<AiSupportRatingRecord[]>('ai-support-ratings.json', []);
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    return res.json({ ok: true, ratings });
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
    if (!auth || !isAdminUser(auth.user)) {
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
    const webhookSecret = (process.env.BANK_WEBHOOK_SECRET || process.env.VIETQR_SECRET || '').trim();

    return res.json({
      ok: true,
      service: 'Battle Ultra Sea VietQR & Bank Gateway',
      version: 'v1.1',
      authenticated: Boolean(apiKey || token || clientId || webhookSecret),
      clientIdConfigured: Boolean(clientId),
      apiKeyConfigured: Boolean(apiKey),
      tokenConfigured: Boolean(token),
      webhookSecretConfigured: Boolean(webhookSecret),
      timestamp: new Date().toISOString(),
    });
  };

  app.get('/vqr', handleVietQrAuth);
  app.post('/vqr', handleVietQrAuth);
  app.get('/api/vqr', handleVietQrAuth);
  app.post('/api/vqr', handleVietQrAuth);

  interface DonateQrOrderRecord {
    id: string;
    orderCode: string;
    digits: string;
    userIdentifier: string;
    userAuthType: 'gmail' | 'roblox';
    amount: number;
    linhThachAmount: number;
    status: 'pending_payment' | 'credited' | 'cancelled';
    qrUrl: string;
    bankTransactionId?: string;
    createdAt: string;
    creditedAt: string | null;
  }

  const VIETNAM_BANK_BIN_MAP: Record<string, { bin: string; label: string }> = {
    '970422': { bin: '970422', label: 'MBBank' },
    mb: { bin: '970422', label: 'MBBank' },
    mbbank: { bin: '970422', label: 'MBBank' },
    '970436': { bin: '970436', label: 'Vietcombank' },
    vcb: { bin: '970436', label: 'Vietcombank' },
    vietcombank: { bin: '970436', label: 'Vietcombank' },
    '970407': { bin: '970407', label: 'Techcombank' },
    tcb: { bin: '970407', label: 'Techcombank' },
    techcombank: { bin: '970407', label: 'Techcombank' },
    '970416': { bin: '970416', label: 'ACB' },
    acb: { bin: '970416', label: 'ACB' },
    '970418': { bin: '970418', label: 'BIDV' },
    bidv: { bin: '970418', label: 'BIDV' },
    '970415': { bin: '970415', label: 'VietinBank' },
    icb: { bin: '970415', label: 'VietinBank' },
    ctg: { bin: '970415', label: 'VietinBank' },
    vietinbank: { bin: '970415', label: 'VietinBank' },
    '970423': { bin: '970423', label: 'TPBank' },
    tpb: { bin: '970423', label: 'TPBank' },
    tpbank: { bin: '970423', label: 'TPBank' },
    '970432': { bin: '970432', label: 'VPBank' },
    vpb: { bin: '970432', label: 'VPBank' },
    vpbank: { bin: '970432', label: 'VPBank' },
    '970405': { bin: '970405', label: 'Agribank' },
    vba: { bin: '970405', label: 'Agribank' },
    agribank: { bin: '970405', label: 'Agribank' },
    '970403': { bin: '970403', label: 'Sacombank' },
    stb: { bin: '970403', label: 'Sacombank' },
    sacombank: { bin: '970403', label: 'Sacombank' },
    '970454': { bin: '970454', label: 'BVBank (Bản Việt)' },
    vccb: { bin: '970454', label: 'BVBank (Bản Việt)' },
    bvbank: { bin: '970454', label: 'BVBank (Bản Việt)' },
    vietcapitalbank: { bin: '970454', label: 'BVBank (Bản Việt)' },
    '971101': { bin: '971101', label: 'ZaloPay' },
    zalopay: { bin: '971101', label: 'ZaloPay' },
    zalo: { bin: '971101', label: 'ZaloPay' },
    '971025': { bin: '971025', label: 'MoMo' },
    momo: { bin: '971025', label: 'MoMo' },
    '546034': { bin: '546034', label: 'CAKE by VPBank' },
    cake: { bin: '546034', label: 'CAKE by VPBank' },
    '963388': { bin: '963388', label: 'Timo' },
    timo: { bin: '963388', label: 'Timo' },
    '970448': { bin: '970448', label: 'OCB' },
    ocb: { bin: '970448', label: 'OCB' },
    '970441': { bin: '970441', label: 'VIB' },
    vib: { bin: '970441', label: 'VIB' },
    '970426': { bin: '970426', label: 'MSB' },
    msb: { bin: '970426', label: 'MSB' },
    '970443': { bin: '970443', label: 'SHB' },
    shb: { bin: '970443', label: 'SHB' },
    '970437': { bin: '970437', label: 'HDBank' },
    hdb: { bin: '970437', label: 'HDBank' },
    hdbank: { bin: '970437', label: 'HDBank' },
    '970440': { bin: '970440', label: 'SeABank' },
    seab: { bin: '970440', label: 'SeABank' },
    seabank: { bin: '970440', label: 'SeABank' },
    '970449': { bin: '970449', label: 'LPBank' },
    lpb: { bin: '970449', label: 'LPBank' },
    lpbank: { bin: '970449', label: 'LPBank' },
    '970431': { bin: '970431', label: 'Eximbank' },
    eib: { bin: '970431', label: 'Eximbank' },
    eximbank: { bin: '970431', label: 'Eximbank' },
    '970428': { bin: '970428', label: 'Nam A Bank' },
    nab: { bin: '970428', label: 'Nam A Bank' },
    namabank: { bin: '970428', label: 'Nam A Bank' },
  };

  function stripVietnameseDiacritics(input: string): string {
    return input
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/g, 'd')
      .replace(/Đ/g, 'D');
  }

  function getBankQrConfig() {
    const rawBank = (process.env.BANK_CODE || process.env.VIETQR_BANK_ID || '').trim();
    const rawAccountNo = (process.env.BANK_ACCOUNT_NO || process.env.VIETQR_ACCOUNT_NO || '').trim();
    const rawQrAccountNo = (process.env.BANK_QR_ACCOUNT_NO || '').trim();
    const rawAccountName = (process.env.BANK_ACCOUNT_NAME || process.env.VIETQR_ACCOUNT_NAME || '').trim();
    const rawDisplayName = (process.env.BANK_DISPLAY_NAME || '').trim();

    const configured = Boolean(rawBank && rawAccountNo);
    const normalizedBankKey = rawBank.toLowerCase().replace(/[^a-z0-9]/g, '');
    const mapped = VIETNAM_BANK_BIN_MAP[normalizedBankKey];

    const bankBin = mapped?.bin || (normalizedBankKey ? rawBank.replace(/[^A-Za-z0-9]/g, '') : '970422');
    const bankLabel = rawDisplayName || mapped?.label || (rawBank ? rawBank : 'MBBank');
    const accountNo = (rawAccountNo || '37083266778899').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    const qrAccountNo = (rawQrAccountNo || rawAccountNo || 'VQRQAOSEW9987')
      .replace(/[^A-Za-z0-9]/g, '')
      .toUpperCase();
    const accountName = rawAccountName
      ? stripVietnameseDiacritics(rawAccountName).toUpperCase().replace(/[^A-Z0-9\s]/g, '').trim()
      : 'TRAN THAI TOAN';

    return {
      bankCode: bankBin,
      bankBin,
      bankLabel,
      accountNo,
      qrAccountNo,
      accountName,
      configured,
    };
  }

  function emvTlv(id: string, value: string): string {
    return `${id}${String(value.length).padStart(2, '0')}${value}`;
  }

  function crc16CcittFalse(input: string): string {
    let crc = 0xffff;
    for (let i = 0; i < input.length; i++) {
      crc ^= input.charCodeAt(i) << 8;
      for (let j = 0; j < 8; j++) {
        crc = (crc & 0x8000) !== 0 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
      }
    }
    return crc.toString(16).toUpperCase().padStart(4, '0');
  }

  function buildVietQrPayload(amount: number, addInfo: string): string {
    const cfg = getBankQrConfig();
    const cleanAmount = Math.max(0, Math.floor(Number(amount) || 0));
    const cleanInfo = stripVietnameseDiacritics(String(addInfo || ''))
      .replace(/[^A-Za-z0-9\s-]/g, '')
      .trim()
      .slice(0, 25);

    const beneficiary = emvTlv('00', cfg.bankBin) + emvTlv('01', cfg.qrAccountNo);
    const merchantInfo = emvTlv('00', 'A000000727') + emvTlv('01', beneficiary) + emvTlv('02', 'QRIBFTTA');

    let payload = '';
    payload += emvTlv('00', '01');
    payload += emvTlv('01', cleanAmount > 0 || cleanInfo ? '12' : '11');
    payload += emvTlv('38', merchantInfo);
    payload += emvTlv('53', '704');
    if (cleanAmount > 0) {
      payload += emvTlv('54', String(cleanAmount));
    }
    payload += emvTlv('58', 'VN');
    if (cleanInfo) {
      payload += emvTlv('62', emvTlv('08', cleanInfo));
    }
    payload += '6304';
    return payload + crc16CcittFalse(payload);
  }

  function buildVietQrImageUrl(amount: number, addInfo: string): string {
    const cfg = getBankQrConfig();
    return `https://img.vietqr.io/image/${encodeURIComponent(cfg.bankBin)}-${encodeURIComponent(
      cfg.qrAccountNo
    )}-compact2.png?amount=${Math.max(0, Math.floor(amount))}&addInfo=${encodeURIComponent(
      addInfo
    )}&accountName=${encodeURIComponent(cfg.accountName)}`;
  }

  async function buildVietQrDataUrl(amount: number, addInfo: string): Promise<string> {
    try {
      const payload = buildVietQrPayload(amount, addInfo);
      return await QRCode.toDataURL(payload, {
        errorCorrectionLevel: 'M',
        margin: 2,
        width: 420,
        color: { dark: '#000000', light: '#FFFFFF' },
      });
    } catch {
      return buildVietQrImageUrl(amount, addInfo);
    }
  }

  app.get('/api/bank/info', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    return res.json({
      ok: true,
      bankInfo: getBankQrConfig(),
    });
  });

  app.get('/api/bank/qr.png', async (req, res) => {
    const amount = Math.max(0, Math.min(100_000_000, Math.floor(Number(req.query.amount) || 0)));
    const addInfo = String(req.query.addInfo || '').trim().slice(0, 25);
    try {
      const payload = buildVietQrPayload(amount, addInfo);
      const buf = await QRCode.toBuffer(payload, {
        errorCorrectionLevel: 'M',
        margin: 2,
        width: 420,
        color: { dark: '#000000', light: '#FFFFFF' },
      });
      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      return res.send(buf);
    } catch {
      return res.status(500).json({ error: 'Không thể tạo mã QR.' });
    }
  });

  const PENDING_PAYMENT_TTL_MS = 12 * 60 * 60 * 1000;

  function isPendingOrderExpired(status: unknown, createdAt: unknown, nowMs = Date.now()): boolean {
    if (status !== 'pending_payment') return false;
    const createdMs = Date.parse(String(createdAt || ''));
    if (!Number.isFinite(createdMs)) return false;
    return nowMs - createdMs >= PENDING_PAYMENT_TTL_MS;
  }

  function pruneExpiredPendingDonateOrders(): DonateQrOrderRecord[] {
    const orders = readJson<DonateQrOrderRecord[]>('donate-orders.json', []);
    const nowMs = Date.now();
    const kept = orders.filter((o) => !isPendingOrderExpired(o?.status, o?.createdAt, nowMs));
    if (kept.length !== orders.length) {
      writeJson('donate-orders.json', kept);
    }
    return kept;
  }

  function pruneExpiredPendingBattleCards(): BattleUltraSeaCardRecord[] {
    const cards = readJson<BattleUltraSeaCardRecord[]>('battle-cards.json', []);
    const nowMs = Date.now();
    const kept = cards.filter((c) => !isPendingOrderExpired(c?.status, c?.createdAt, nowMs));
    if (kept.length !== cards.length) {
      writeJson('battle-cards.json', kept);
    }
    return kept;
  }

  if (!process.env.VERCEL) {
    try {
      pruneExpiredPendingDonateOrders();
      pruneExpiredPendingBattleCards();
    } catch {
      // Ignore startup cleanup error
    }
    const cleanupTimer = setInterval(() => {
      try {
        pruneExpiredPendingDonateOrders();
        pruneExpiredPendingBattleCards();
      } catch {
        // Ignore periodic cleanup error
      }
    }, 15 * 60 * 1000);
    if (typeof cleanupTimer.unref === 'function') {
      cleanupTimer.unref();
    }
  }

  app.post('/api/donate/qr-order', async (req, res) => {
    const auth = getAuthUser(req);
    if (!auth) {
      return res.status(401).json({ error: 'Vui lòng đăng nhập tài khoản để tạo đơn nạp QR tự động.' });
    }
    await ensureRemoteKvHydrated(true);
    const state = readJson<any>('portal-state.json', {});
    if (state.qrMaintenance?.enabled) {
      return res.status(503).json({
        error:
          state.qrMaintenance.message ||
          'Hệ thống nạp Chuyển Khoản / Mã QR đang bảo trì tạm thời.',
      });
    }

    const rawAmount = Number(req.body?.amount);
    if (!Number.isFinite(rawAmount) || !Number.isInteger(rawAmount) || rawAmount < 1000 || rawAmount > 100_000_000) {
      return res.status(400).json({
        error: 'Số tiền nạp QR không hợp lệ (tối thiểu 1.000 VNĐ, tối đa 100.000.000 VNĐ).',
      });
    }

    const amount = Math.floor(rawAmount);
    const linhThachAmount = Math.floor(amount / 500);
    if (linhThachAmount <= 0) {
      return res.status(400).json({
        error: 'Số tiền tối thiểu để quy đổi Linh Thạch là 1.000 VNĐ.',
      });
    }

    const orders = pruneExpiredPendingDonateOrders();
    const existingCodes = new Set(orders.map((o) => String(o.digits || '').trim()));
    let digits = '';
    for (let i = 0; i < 40; i++) {
      const candidate = String(crypto.randomInt(100000, 999999));
      if (!existingCodes.has(candidate)) {
        digits = candidate;
        break;
      }
    }
    if (!digits) {
      digits = String(crypto.randomInt(100000, 999999));
    }

    const orderCode = `Donate-${digits}`;
    const nowIso = new Date().toISOString();
    const order: DonateQrOrderRecord = {
      id: crypto.randomUUID(),
      orderCode,
      digits,
      userIdentifier: auth.user.identifier,
      userAuthType: auth.user.authType,
      amount,
      linhThachAmount,
      status: 'pending_payment',
      qrUrl: buildVietQrImageUrl(amount, orderCode),
      createdAt: nowIso,
      creditedAt: null,
    };

    orders.unshift(order);
    if (orders.length > 500) {
      orders.length = 500;
    }
    writeJson('donate-orders.json', orders);

    const qrDataUrl = await buildVietQrDataUrl(amount, orderCode);
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    return res.json({
      ok: true,
      order: { ...order, qrUrl: qrDataUrl },
      bankInfo: getBankQrConfig(),
    });
  });

  app.get('/api/donate/qr-orders/my', async (req, res) => {
    const auth = getAuthUser(req);
    if (!auth) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    await ensureRemoteKvHydrated(true);
    await reconcileUnmatchedBankTransactions();
    const initialOrders = pruneExpiredPendingDonateOrders();
    if (
      (process.env.BANK_HISTORY_API_URL || '').trim() &&
      initialOrders.some((o) => o.status === 'pending_payment')
    ) {
      await syncCustomBankHistoryApi(false).catch(() => null);
    }
    const orders = pruneExpiredPendingDonateOrders();
    await flushPendingRemoteWrites();
    const filteredOrders = orders
      .filter(
        (o) =>
          String(o.userIdentifier || '').trim().toLowerCase() ===
            auth.user.identifier.trim().toLowerCase() &&
          o.userAuthType === auth.user.authType
      )
      .slice(0, 20);
    const myOrders = await Promise.all(
      filteredOrders.map(async (o) =>
        o.status === 'pending_payment'
          ? { ...o, qrUrl: await buildVietQrDataUrl(o.amount, o.orderCode) }
          : o
      )
    );
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    return res.json({
      ok: true,
      orders: myOrders,
      bankInfo: getBankQrConfig(),
      profile: getOrBuildProfile(auth.user),
    });
  });

  app.post('/api/donate/qr-orders/:id/check', async (req, res) => {
    const auth = getAuthUser(req);
    if (!auth) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    await ensureRemoteKvHydrated(true);
    await reconcileUnmatchedBankTransactions();
    const orderId = String(req.params.id || '').trim();
    const initialOrders = pruneExpiredPendingDonateOrders();
    const existing = initialOrders.find((o) => o.id === orderId);
    if (!existing) {
      return res.status(404).json({
        error: 'Đơn nạp QR không tồn tại hoặc đã tự động xóa do quá 12 giờ chưa thanh toán.',
        expired: true,
      });
    }
    const isSameOwner =
      String(existing.userIdentifier || '').trim().toLowerCase() ===
        auth.user.identifier.trim().toLowerCase() &&
      existing.userAuthType === auth.user.authType;
    if (!isSameOwner && !isOwnerIdentifier(auth.user.identifier)) {
      return res.status(403).json({ error: 'Bạn không có quyền kiểm tra đơn nạp này.' });
    }

    if (
      existing.status === 'pending_payment' &&
      (process.env.BANK_HISTORY_API_URL || '').trim()
    ) {
      await syncCustomBankHistoryApi(true).catch(() => null);
    }

    const updatedOrders = pruneExpiredPendingDonateOrders();
    await flushPendingRemoteWrites();
    const rawLatest = updatedOrders.find((o) => o.id === orderId);
    if (!rawLatest) {
      return res.status(404).json({
        error: 'Đơn nạp QR đã hết hạn (quá 12 giờ chưa thanh toán) và đã được tự động xóa.',
        expired: true,
      });
    }
    const latest =
      rawLatest.status === 'pending_payment'
        ? { ...rawLatest, qrUrl: await buildVietQrDataUrl(rawLatest.amount, rawLatest.orderCode) }
        : rawLatest;
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    return res.json({
      ok: true,
      order: latest,
      bankInfo: getBankQrConfig(),
      credited: latest.status === 'credited',
      profile: getOrBuildProfile(auth.user),
    });
  });

  const BATTLE_CARD_TYPE_LABEL = 'BATTLE ULTRA SEA';
  const BATTLE_CARD_DENOMINATIONS = [10000, 20000, 50000, 100000, 200000, 500000] as const;
  const BATTLE_CARD_WARNING =
    'LƯU Ý! THẺ NÀY CHỈ TÁC DỤNG VỚI GAME CỦA CHÚNG TÔI KHÔNG HOẠT ĐỘNG BÊN KHÁC HÃY LƯU Ý TRƯỚC KHI NẠP';
  const ALPHANUMERIC_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  const ALPHA_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const DIGIT_CHARS = '0123456789';

  interface BattleUltraSeaCardRecord {
    id: string;
    orderCode: string;
    cardType: 'BATTLE ULTRA SEA';
    amount: number;
    linhThachValue: number;
    serial: string; // 14 ký tự chữ & số
    code: string; // 12 ký tự chữ & số (mã thẻ)
    buyerIdentifier: string;
    buyerAuthType: 'gmail' | 'roblox';
    buyerDisplayName: string;
    recipientEmail: string;
    paymentMethod: 'linh_thach' | 'qr' | 'admin_issue' | 'owner_test';
    isTestCard?: boolean;
    status: 'pending_payment' | 'issued' | 'redeemed' | 'cancelled' | 'revoked';
    emailSent: boolean;
    emailSentAt: string | null;
    emailNote?: string;
    note?: string;
    bankTransactionId?: string;
    createdAt: string;
    issuedAt: string | null;
    issuedBy: string | null;
    redeemedAt: string | null;
    redeemedBy: string | null;
    redeemedAuthType: 'gmail' | 'roblox' | null;
  }

  function generateRandomAlphanumeric(length: number): string {
    const chars: string[] = [];
    for (let i = 0; i < length; i++) {
      chars.push(ALPHANUMERIC_CHARS[crypto.randomInt(0, ALPHANUMERIC_CHARS.length)]);
    }
    const resultHasLetter = chars.some((c) => ALPHA_CHARS.includes(c));
    const resultHasDigit = chars.some((c) => DIGIT_CHARS.includes(c));
    if (!resultHasLetter) {
      chars[crypto.randomInt(0, length)] = ALPHA_CHARS[crypto.randomInt(0, ALPHA_CHARS.length)];
    }
    if (!resultHasDigit) {
      let idx = crypto.randomInt(0, length);
      if (length > 1 && chars.filter((c) => ALPHA_CHARS.includes(c)).length === 1 && ALPHA_CHARS.includes(chars[idx])) {
        idx = (idx + 1) % length;
      }
      chars[idx] = DIGIT_CHARS[crypto.randomInt(0, DIGIT_CHARS.length)];
    }
    return chars.join('');
  }

  function generateUniqueBattleCardPair(existingCards: BattleUltraSeaCardRecord[]): {
    serial: string;
    code: string;
  } {
    const usedSerials = new Set(existingCards.map((c) => String(c.serial || '').toUpperCase()).filter(Boolean));
    const usedCodes = new Set(existingCards.map((c) => String(c.code || '').toUpperCase()).filter(Boolean));
    let serial = '';
    let code = '';
    for (let attempt = 0; attempt < 100; attempt++) {
      const candidateSerial = generateRandomAlphanumeric(14);
      const candidateCode = generateRandomAlphanumeric(12);
      if (
        !usedSerials.has(candidateSerial) &&
        !usedCodes.has(candidateCode) &&
        candidateSerial !== candidateCode
      ) {
        serial = candidateSerial;
        code = candidateCode;
        break;
      }
    }
    if (!serial || !code) {
      throw new Error('Không thể tạo mã thẻ ngẫu nhiên duy nhất. Vui lòng thử lại.');
    }
    return { serial, code };
  }

  let cachedBattleCardFont: opentype.Font | null | undefined;

  function loadBattleCardFont(): opentype.Font | null {
    if (cachedBattleCardFont !== undefined) return cachedBattleCardFont;
    const candidates = [
      path.join(PUBLIC_FONTS_DIR, BATTLE_CARD_FONT_FILENAME),
      '/usr/share/fonts/truetype/jetbrains-mono/JetBrainsMono-ExtraBold.ttf',
      '/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf',
    ];
    for (const fontPath of candidates) {
      try {
        if (!fs.existsSync(fontPath)) continue;
        const buf = fs.readFileSync(fontPath);
        const arrayBuf = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
        cachedBattleCardFont = opentype.parse(arrayBuf);
        return cachedBattleCardFont;
      } catch (err) {
        console.warn('Could not load card font from', fontPath, err);
      }
    }
    cachedBattleCardFont = null;
    return null;
  }

  function buildCenteredVectorTextSvg(opts: {
    font: opentype.Font | null;
    text: string;
    centerX: number;
    centerY: number;
    maxWidth: number;
    fontSize: number;
    letterSpacing?: number;
    fill: string;
    stroke?: string;
    strokeWidth?: number;
  }): string {
    const {
      font,
      text,
      centerX,
      centerY,
      maxWidth,
      fontSize,
      letterSpacing = 0.06,
      fill,
      stroke = '#020617',
      strokeWidth = 6,
    } = opts;
    if (!text) return '';
    if (!font) {
      return `<text x="${centerX}" y="${centerY + Math.round(fontSize * 0.34)}" text-anchor="middle" font-family="DejaVu Sans Mono, JetBrains Mono, Liberation Mono, monospace" font-size="${fontSize}" font-weight="900" fill="${fill}" stroke="${stroke}" stroke-width="${strokeWidth}" stroke-linejoin="round">${escapeHtml(text)}</text>`;
    }

    const computePath = (size: number) => {
      const pathObj = font.getPath(text, 0, 0, size, {
        kerning: true,
        letterSpacing,
      });
      const bbox = pathObj.getBoundingBox();
      return { pathObj, width: bbox.x2 - bbox.x1, height: bbox.y2 - bbox.y1, bbox };
    };

    let activeSize = fontSize;
    let measured = computePath(activeSize);
    if (measured.width > maxWidth && measured.width > 0) {
      activeSize = Math.max(14, (activeSize * maxWidth) / measured.width);
      measured = computePath(activeSize);
    }

    const offsetX = centerX - (measured.bbox.x1 + measured.bbox.x2) / 2;
    const offsetY = centerY - (measured.bbox.y1 + measured.bbox.y2) / 2;
    const finalPath = font.getPath(text, offsetX, offsetY, activeSize, {
      kerning: true,
      letterSpacing,
    });
    const d = finalPath.toPathData(2);
    return [
      `<path d="${d}" fill="${stroke}" stroke="${stroke}" stroke-width="${strokeWidth}" stroke-linejoin="round"/>`,
      `<path d="${d}" fill="${fill}"/>`,
    ].join('\n  ');
  }

  async function generateBattleCardImageBuffer(
    card: Pick<BattleUltraSeaCardRecord, 'serial' | 'code' | 'amount' | 'orderCode' | 'isTestCard'>
  ): Promise<Buffer | null> {
    try {
      const templatePath = path.join(PUBLIC_ASSETS_DIR, BATTLE_CARD_TEMPLATE_FILENAME);
      if (!fs.existsSync(templatePath)) {
        console.warn('Battle card template image not found at:', templatePath);
        return null;
      }
      const cleanSerial = String(card.serial || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      const cleanCode = String(card.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      const qrPayload = buildCardQrPayload(cleanSerial, cleanCode);
      const qrPngBuf = await QRCode.toBuffer(qrPayload, {
        type: 'png',
        errorCorrectionLevel: 'M',
        margin: 1,
        width: CARD_LAYOUT.qr.size - 8,
        color: {
          dark: '#000000',
          light: '#ffffff',
        },
      });

      const badgeLabel =
        card.isTestCard || Number(card.amount) === 0
          ? 'TEST 0đ'
          : `${Number(card.amount || 0).toLocaleString('vi-VN')}đ`;

      const font = loadBattleCardFont();
      const badgeX = CARD_TEMPLATE_WIDTH - 284;
      const badgeY = 26;
      const badgeW = 250;
      const badgeH = 66;
      const badgeSvg = buildCenteredVectorTextSvg({
        font,
        text: badgeLabel,
        centerX: badgeX + badgeW / 2,
        centerY: badgeY + badgeH / 2,
        maxWidth: badgeW - 28,
        fontSize: 34,
        letterSpacing: 0.02,
        fill: '#fef08a',
        stroke: '#020617',
        strokeWidth: 4,
      });

      const serialCenterX = CARD_LAYOUT.serial.x + CARD_LAYOUT.serial.w / 2;
      const serialSvg = buildCenteredVectorTextSvg({
        font,
        text: cleanSerial,
        centerX: serialCenterX,
        centerY: CARD_LAYOUT.serial.midY,
        maxWidth: CARD_LAYOUT.serial.w - 30,
        fontSize: 52,
        letterSpacing: 0.05,
        fill: '#fef08a',
        stroke: '#020617',
        strokeWidth: 7,
      });

      const codeCenterX = CARD_LAYOUT.code.x + CARD_LAYOUT.code.w / 2;
      const codeSvg = buildCenteredVectorTextSvg({
        font,
        text: cleanCode,
        centerX: codeCenterX,
        centerY: CARD_LAYOUT.code.midY,
        maxWidth: CARD_LAYOUT.code.w - 30,
        fontSize: 56,
        letterSpacing: 0.06,
        fill: '#a5f3fc',
        stroke: '#020617',
        strokeWidth: 7,
      });

      const qx = CARD_LAYOUT.qr.x;
      const qy = CARD_LAYOUT.qr.y;
      const qs = CARD_LAYOUT.qr.size;

      const svgOverlay = Buffer.from(`<svg width="${CARD_TEMPLATE_WIDTH}" height="${CARD_TEMPLATE_HEIGHT}" xmlns="http://www.w3.org/2000/svg">
  <rect x="${badgeX}" y="${badgeY}" width="${badgeW}" height="${badgeH}" rx="14" fill="#050c18" fill-opacity="0.92" stroke="#fbbf24" stroke-width="3"/>
  ${badgeSvg}
  ${serialSvg}
  ${codeSvg}
  <rect x="${qx}" y="${qy}" width="${qs}" height="${qs}" rx="12" fill="#ffffff"/>
</svg>`);

      return await sharp(templatePath)
        .resize(CARD_TEMPLATE_WIDTH, CARD_TEMPLATE_HEIGHT)
        .composite([
          { input: svgOverlay, top: 0, left: 0 },
          { input: qrPngBuf, top: qy + 4, left: qx + 4 },
        ])
        .png({ compressionLevel: 6 })
        .toBuffer();
    } catch (err) {
      console.error('generateBattleCardImageBuffer error:', err);
      return null;
    }
  }

  async function sendBattleCardEmail(
    recipientEmail: string,
    card: BattleUltraSeaCardRecord
  ): Promise<{ sent: boolean; configured: boolean; note: string }> {
    const cleanRecipient = recipientEmail.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanRecipient)) {
      return {
        sent: false,
        configured: false,
        note: 'Địa chỉ Gmail nhận thẻ không hợp lệ.',
      };
    }

    const formattedMoney =
      card.isTestCard || Number(card.amount) === 0
        ? '0 VNĐ (THẺ TEST OWNER)'
        : `${Number(card.amount || 0).toLocaleString('vi-VN')} VNĐ`;
    const smtp = createSmtpTransporter();
    if (!smtp) {
      console.log(
        `[BATTLE ULTRA SEA CARD EMAIL DEMO -> ${cleanRecipient}] Order: ${card.orderCode} | Mệnh giá: ${formattedMoney} | SERI (14): ${card.serial} | MÃ THẺ (12): ${card.code}`
      );
      return {
        sent: false,
        configured: false,
        note: 'Chưa cấu hình SMTP_USER / SMTP_PASS trên máy chủ nên thẻ (kèm ảnh QR) đã được lưu ngay trong mục Thẻ Đã Mua (chưa gửi ra Gmail ngoài).',
      };
    }

    const cardImageBuf = await generateBattleCardImageBuffer(card);
    const cardCid = 'battle-ultra-sea-card-png';
    const cardFileName = `BattleUltraSea-${card.orderCode}.png`;

    const safeOrder = escapeHtml(card.orderCode);
    const safeBuyer = escapeHtml(card.buyerDisplayName || card.buyerIdentifier || 'Thành viên');
    const safeSerial = escapeHtml(card.serial);
    const safeCode = escapeHtml(card.code);
    const safeMoney = escapeHtml(formattedMoney);
    const safeWarning = escapeHtml(BATTLE_CARD_WARNING);

    const textBody = [
      'BATTLE ULTRA SEA - THÔNG BÁO GIAO DỊCH THẺ THÀNH CÔNG',
      `Xin chào ${card.buyerDisplayName || card.buyerIdentifier || 'bạn'},`,
      `Bạn đã mua thành công thẻ Battle Ultra Sea mệnh giá ${formattedMoney} (Mã đơn: ${card.orderCode}).`,
      '',
      `LOẠI THẺ: Battle Ultra Sea`,
      `MỆNH GIÁ: ${formattedMoney} (+${card.linhThachValue} Linh Thạch)`,
      '',
      ...(cardImageBuf
        ? [
            'Số Seri (14 ký tự), Mã Thẻ (12 ký tự) và mã QR đã được in trực tiếp trong ảnh thẻ đính kèm email này.',
          ]
        : [
            `SỐ SERI (14 ký tự chữ & số): ${card.serial}`,
            `MÃ THẺ (12 ký tự chữ & số): ${card.code}`,
          ]),
      '',
      BATTLE_CARD_WARNING,
      '',
      'Vui lòng giữ bí mật ảnh thẻ để tránh bị người khác sử dụng.',
    ].join('\n');

    const htmlBody = `
      <div style="font-family:Arial,sans-serif;background:#071222;color:#f1f5f9;padding:28px;border-radius:16px;max-width:600px;margin:0 auto;border:1px solid #38bdf8;">
        <h2 style="margin:0 0 8px 0;color:#fbbf24;font-size:20px;text-align:center;">
          BATTLE ULTRA SEA · GIAO DỊCH THẺ THÀNH CÔNG
        </h2>
        <p style="margin:0 0 18px 0;color:#cbd5e1;font-size:14px;line-height:1.5;text-align:center;">
          Xin chào <strong>${safeBuyer}</strong>! Giao dịch mua thẻ <strong>Battle Ultra Sea</strong>
          mệnh giá <strong style="color:#34d399;">${safeMoney}</strong> (Mã đơn: <code>${safeOrder}</code>) đã hoàn tất.
        </p>

        ${
          cardImageBuf
            ? `<div style="margin:14px 0 18px 0;text-align:center;">
                 <img src="cid:${cardCid}" alt="Thẻ Battle Ultra Sea ${safeOrder}" style="width:100%;max-width:580px;height:auto;border-radius:14px;border:2px solid #fbbf24;display:block;margin:0 auto;" />
                 <div style="font-size:12px;color:#cbd5e1;margin-top:8px;">
                   Lưu ảnh thẻ để quét <strong>mã QR góc phải dưới</strong> và tự nạp ngay trên web.
                 </div>
               </div>`
            : `<div style="background:#0d1e36;border:1px solid #334155;border-radius:12px;padding:16px 18px;margin:16px 0;">
                 <div style="margin-bottom:14px;padding-bottom:12px;border-bottom:1px solid #1e293b;">
                   <div style="font-size:11px;font-weight:bold;color:#94a3b8;text-transform:uppercase;letter-spacing:1px;margin-bottom:4px;">
                     SỐ SERI (14 ký tự chữ &amp; số)
                   </div>
                   <div style="font-family:'Courier New',monospace;font-size:21px;font-weight:bold;color:#fef08a;letter-spacing:3px;word-break:break-all;">
                     ${safeSerial}
                   </div>
                 </div>
                 <div>
                   <div style="font-size:11px;font-weight:bold;color:#94a3b8;text-transform:uppercase;letter-spacing:1px;margin-bottom:4px;">
                     MÃ THẺ (12 ký tự chữ &amp; số)
                   </div>
                   <div style="font-family:'Courier New',monospace;font-size:23px;font-weight:bold;color:#a5f3fc;letter-spacing:3px;word-break:break-all;">
                     ${safeCode}
                   </div>
                 </div>
               </div>`
        }

        <div style="background:#0d1e36;border:1px solid #1e293b;border-radius:10px;padding:12px 16px;margin:14px 0;text-align:center;font-size:12px;color:#cbd5e1;">
          Loại thẻ: <strong style="color:#ffffff;">Battle Ultra Sea</strong> &nbsp;·&nbsp;
          Mệnh giá: <strong style="color:#34d399;">${safeMoney}</strong> (+${card.linhThachValue} Linh Thạch)
        </div>

        <div style="background:#450a0a;border:2px solid #ef4444;border-radius:12px;padding:14px 16px;margin:18px 0;text-align:center;">
          <p style="margin:0;color:#fecaca;font-size:13px;font-weight:bold;line-height:1.6;">
            ${safeWarning}
          </p>
        </div>

        <p style="margin:14px 0 0 0;color:#94a3b8;font-size:12px;text-align:center;">
          Hãy bảo mật ảnh thẻ của bạn. Vào mục Cổng Nạp Linh Thạch hoặc Thẻ Game → Quét QR &amp; Tự Nạp.
        </p>
      </div>
    `;

    try {
      await smtp.transporter.sendMail({
        from: smtp.from,
        replyTo: smtp.smtpUser,
        to: cleanRecipient,
        subject: `[BATTLE ULTRA SEA] Mã Thẻ, Số Seri & QR ${formattedMoney} (${card.orderCode})`,
        text: textBody,
        html: htmlBody,
        ...(cardImageBuf
          ? {
              attachments: [
                {
                  filename: cardFileName,
                  content: cardImageBuf,
                  contentType: 'image/png',
                  cid: cardCid,
                },
              ],
            }
          : {}),
      });
      return {
        sent: true,
        configured: true,
        note: `Đã gửi thông báo Mã thẻ, Số seri & ảnh thẻ QR tới Gmail ${cleanRecipient}.`,
      };
    } catch (err: any) {
      console.error('Failed to send Battle Ultra Sea card email:', err);
      return {
        sent: false,
        configured: true,
        note:
          err?.message ||
          'Lỗi gửi Gmail (kiểm tra lại cấu hình SMTP_USER / SMTP_PASS). Thẻ vẫn đã được lưu trong mục Thẻ Đã Mua.',
      };
    }
  }

  function normalizeBattleCardType(raw: string): 'BATTLE ULTRA SEA' | '' {
    const cleaned = String(raw || '')
      .trim()
      .toUpperCase()
      .replace(/[_-]+/g, ' ')
      .replace(/\s+/g, ' ');
    if (
      cleaned === 'BATTLE ULTRA SEA' ||
      cleaned === 'BATTLEULTRASEA' ||
      cleaned === 'BUS'
    ) {
      return BATTLE_CARD_TYPE_LABEL;
    }
    return '';
  }

  function evaluateCardUsability(
    cardType: string,
    serial: string,
    pin: string,
    existingCards: any[],
    excludeId?: string,
    options?: { allowSelfApproved?: boolean }
  ) {
    const cleanType = normalizeBattleCardType(cardType) || cardType.toUpperCase();
    const cleanSerial = serial.trim().toUpperCase();
    const cleanPin = pin.trim().toUpperCase();

    const duplicateDetected = existingCards.some(
      (c) =>
        c.id !== excludeId &&
        c.status !== 'rejected' &&
        ((cleanPin && String(c.pin || '').trim().toUpperCase() === cleanPin) ||
          (cleanSerial && String(c.serial || '').trim().toUpperCase() === cleanSerial))
    );

    let formatValid = false;
    let formatDetail = '';

    if (cleanType === BATTLE_CARD_TYPE_LABEL) {
      const okSerial = /^[A-Z0-9]{14}$/.test(cleanSerial);
      const okPin = /^[A-Z0-9]{12}$/.test(cleanPin);
      formatValid = okSerial && okPin;
      formatDetail = formatValid
        ? 'Chuẩn thẻ Battle Ultra Sea (Seri 14 ký tự chữ & số, Mã thẻ 12 ký tự chữ & số).'
        : `Sai chuẩn thẻ Battle Ultra Sea (Số seri cần đúng 14 ký tự chữ & số, hiện ${cleanSerial.length}; Mã thẻ cần đúng 12 ký tự chữ & số, hiện ${cleanPin.length}).`;
    } else {
      formatValid = false;
      formatDetail =
        'Hệ thống hiện chỉ hỗ trợ duy nhất thẻ Battle Ultra Sea (Seri 14 ký tự chữ & số, Mã thẻ 12 ký tự chữ & số).';
    }

    if (duplicateDetected) {
      return {
        formatValid,
        duplicateDetected: true,
        usableAssessment: 'duplicate' as const,
        detail: 'Cảnh báo trùng lặp: Số Seri hoặc Mã Thẻ Battle Ultra Sea này đã được sử dụng trước đó.',
      };
    }

    if (!formatValid) {
      return {
        formatValid: false,
        duplicateDetected: false,
        usableAssessment: 'invalid' as const,
        detail: formatDetail,
      };
    }

    const battleCards = readJson<BattleUltraSeaCardRecord[]>('battle-cards.json', []);
    const matchedBattle = battleCards.find(
      (c) =>
        String(c.serial || '').trim().toUpperCase() === cleanSerial &&
        String(c.code || '').trim().toUpperCase() === cleanPin
    );
    if (!matchedBattle) {
      const partialSerial = battleCards.some(
        (c) => String(c.serial || '').trim().toUpperCase() === cleanSerial
      );
      const partialCode = battleCards.some(
        (c) => String(c.code || '').trim().toUpperCase() === cleanPin
      );
      return {
        formatValid: true,
        duplicateDetected: false,
        usableAssessment: 'invalid' as const,
        detail:
          partialSerial || partialCode
            ? 'Số Seri và Mã Thẻ không khớp nhau trên hệ thống Battle Ultra Sea.'
            : 'Thẻ không tồn tại hoặc chưa được phát hành trên hệ thống Battle Ultra Sea.',
      };
    }

    if (matchedBattle.status === 'cancelled' || matchedBattle.status === 'revoked') {
      return {
        formatValid: true,
        duplicateDetected: false,
        usableAssessment: 'invalid' as const,
        detail: `Thẻ ${matchedBattle.orderCode} đã bị ${matchedBattle.status === 'cancelled' ? 'hủy' : 'thu hồi'} và không còn hiệu lực.`,
      };
    }

    if (matchedBattle.status === 'pending_payment') {
      return {
        formatValid: true,
        duplicateDetected: false,
        usableAssessment: 'invalid' as const,
        detail: `Đơn ${matchedBattle.orderCode} đang chờ xác nhận thanh toán nên chưa thể nạp.`,
      };
    }

    if (matchedBattle.status === 'redeemed' && !options?.allowSelfApproved) {
      return {
        formatValid: true,
        duplicateDetected: true,
        usableAssessment: 'duplicate' as const,
        detail: `Thẻ ${matchedBattle.orderCode} đã được nạp trước đó.`,
      };
    }

    const moneyLabel = matchedBattle.isTestCard
      ? '0 VNĐ (Thẻ Test)'
      : `${Number(matchedBattle.amount || 0).toLocaleString('vi-VN')} VNĐ`;
    return {
      formatValid: true,
      duplicateDetected: false,
      usableAssessment: 'valid_format' as const,
      detail: `Thẻ Battle Ultra Sea hợp lệ (${matchedBattle.orderCode} · ${moneyLabel}).`,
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

    const cleanSerial = String(target.serial || '').trim().toUpperCase();
    const cleanPin = String(target.pin || '').trim().toUpperCase();
    const battleCards = readJson<BattleUltraSeaCardRecord[]>('battle-cards.json', []);
    const matchedBattleIdx = battleCards.findIndex(
      (c) =>
        String(c.serial || '').trim().toUpperCase() === cleanSerial &&
        String(c.code || '').trim().toUpperCase() === cleanPin
    );

    if (matchedBattleIdx !== -1) {
      const matchedBattle = battleCards[matchedBattleIdx];
      if (matchedBattle.status === 'redeemed') {
        return { ok: false, status: 400, error: 'Thẻ Battle Ultra Sea này đã được nạp trước đó.' };
      }
      if (matchedBattle.status !== 'issued') {
        return {
          ok: false,
          status: 400,
          error: 'Thẻ Battle Ultra Sea này chưa thanh toán hoặc đã bị hủy / thu hồi.',
        };
      }
    } else if (processedBy === 'Hệ Thống Tự Động') {
      return {
        ok: false,
        status: 400,
        error: 'Mã thẻ hoặc Số seri Battle Ultra Sea không tồn tại hoặc chưa được phát hành.',
      };
    }

    const matchedBattle = matchedBattleIdx !== -1 ? battleCards[matchedBattleIdx] : null;
    const finalAmount =
      typeof overrideAmount === 'number' && Number.isFinite(overrideAmount) && overrideAmount >= 10000
        ? Math.floor(overrideAmount)
        : matchedBattle
        ? Number(matchedBattle.amount || target.declaredAmount || 0)
        : Number(target.declaredAmount) || 0;

    if (finalAmount < 10000 && !matchedBattle?.isTestCard) {
      return {
        ok: false,
        status: 400,
        error: 'Mệnh giá thẻ hợp lệ tối thiểu là 10.000 VNĐ.',
      };
    }

    const linhThachAdded = matchedBattle?.isTestCard ? 0 : Math.floor((finalAmount * 15) / 10000);
    const cardTypeName = String(target.cardType || BATTLE_CARD_TYPE_LABEL).toUpperCase();
    const formattedMoney = finalAmount.toLocaleString('vi-VN') + ' VNĐ';
    const noteText = `Đã Nạp ${cardTypeName} ${formattedMoney} Đã Cộng Vào Tài Khoản +${linhThachAdded} Linh Thạch`;
    const nowIso = new Date().toISOString();

    if (matchedBattleIdx !== -1) {
      battleCards[matchedBattleIdx] = {
        ...battleCards[matchedBattleIdx],
        status: 'redeemed',
        redeemedAt: nowIso,
        redeemedBy: target.userIdentifier,
        redeemedAuthType: target.userAuthType,
      };
      writeJson('battle-cards.json', battleCards);
    }

    const profiles = readJson<Record<string, any>>('user-profiles.json', {});
    const pKey = resolveRecordKey(profiles, `${target.userAuthType}:${target.userIdentifier}`);
    if (!profiles[pKey]) {
      profiles[pKey] = {
        authType: target.userAuthType,
        identifier: target.userIdentifier,
        linhThach: 0,
        linhThachExact: '0',
        linhThachInf: false,
        linhThachUnlocked: true,
      };
    }
    const targetProfile = profiles[pKey];
    if (!targetProfile.linhThachInf && linhThachAdded > 0) {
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
      serial: cleanSerial.slice(0, 4) + '******',
      createdAt: nowIso,
    };
    txs.unshift(newTx);
    writeJson('linh-thach-transactions.json', txs);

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

  function recordFailedCardAttempt(params: {
    user: StoredUser;
    cardType?: string;
    declaredAmount?: number;
    serial: string;
    pin: string;
    reason: string;
    assessment: 'invalid' | 'duplicate' | 'warning_format';
    detail?: string;
    formatValid?: boolean;
    duplicateDetected?: boolean;
  }) {
    const cleanSerial = String(params.serial || '').trim().toUpperCase();
    const cleanPin = String(params.pin || '').trim().toUpperCase();
    if (!cleanSerial && !cleanPin) return;

    const cards = readJson<any[]>('card-recharges.json', []);
    const nowMs = Date.now();
    const recentDup = cards.find(
      (c) =>
        c.status === 'rejected' &&
        String(c.userIdentifier || '').trim().toLowerCase() ===
          params.user.identifier.trim().toLowerCase() &&
        c.userAuthType === params.user.authType &&
        String(c.serial || '').trim().toUpperCase() === cleanSerial &&
        String(c.pin || '').trim().toUpperCase() === cleanPin &&
        c.rejectReason === params.reason &&
        nowMs - Date.parse(c.createdAt || '') < 10_000
    );
    if (recentDup) return;

    const profiles = readJson<Record<string, any>>('user-profiles.json', {});
    const pKey = resolveRecordKey(profiles, `${params.user.authType}:${params.user.identifier}`);
    const userDisplayName =
      String(profiles[pKey]?.displayName || '').trim() || params.user.identifier;
    const nowIso = new Date(nowMs).toISOString();
    const safeAmount =
      typeof params.declaredAmount === 'number' &&
      Number.isFinite(params.declaredAmount) &&
      params.declaredAmount > 0
        ? Math.floor(params.declaredAmount)
        : 0;

    cards.unshift({
      id: crypto.randomUUID(),
      cardType: params.cardType || BATTLE_CARD_TYPE_LABEL,
      declaredAmount: safeAmount,
      actualAmount: 0,
      linhThachAmount: 0,
      serial: cleanSerial,
      pin: cleanPin,
      userIdentifier: params.user.identifier,
      userAuthType: params.user.authType,
      userDisplayName,
      status: 'rejected',
      validationCheck: {
        formatValid: Boolean(params.formatValid),
        duplicateDetected: Boolean(params.duplicateDetected),
        usableAssessment: params.assessment,
        detail: params.detail || params.reason,
      },
      rejectReason: params.reason,
      checkedAt: nowIso,
      checkedBy: 'Hệ Thống Battle Ultra Sea',
      createdAt: nowIso,
      processedAt: nowIso,
      processedBy: 'Hệ Thống Battle Ultra Sea',
    });
    writeJson('card-recharges.json', cards);
  }

  function syncBattleCardsIntoRecharges() {
    const battleCards = readJson<BattleUltraSeaCardRecord[]>('battle-cards.json', []);
    if (battleCards.length === 0) return;
    const cards = readJson<any[]>('card-recharges.json', []);
    const profiles = readJson<Record<string, any>>('user-profiles.json', {});
    let changed = false;

    for (const bc of battleCards) {
      const cleanSerial = String(bc.serial || '').trim().toUpperCase();
      const cleanCode = String(bc.code || '').trim().toUpperCase();
      if (!cleanSerial || !cleanCode) continue;

      if (bc.status === 'redeemed') {
        const hasRecharge = cards.some(
          (c) =>
            c.status !== 'rejected' &&
            String(c.serial || '').trim().toUpperCase() === cleanSerial &&
            String(c.pin || '').trim().toUpperCase() === cleanCode
        );
        if (!hasRecharge) {
          const userId = String(bc.redeemedBy || bc.buyerIdentifier || '').trim();
          const userAuth = bc.redeemedAuthType || bc.buyerAuthType || 'gmail';
          const pKey = resolveRecordKey(profiles, `${userAuth}:${userId}`);
          const displayName =
            String(profiles[pKey]?.displayName || bc.buyerDisplayName || '').trim() || userId;
          const amount = Number(bc.amount || 0);
          const lt = bc.isTestCard ? 0 : Number(bc.linhThachValue ?? Math.floor((amount * 15) / 10000));
          const whenIso = bc.redeemedAt || bc.issuedAt || bc.createdAt || new Date().toISOString();
          cards.unshift({
            id: crypto.randomUUID(),
            cardType: BATTLE_CARD_TYPE_LABEL,
            declaredAmount: amount,
            actualAmount: amount,
            linhThachAmount: lt,
            serial: cleanSerial,
            pin: cleanCode,
            userIdentifier: userId,
            userAuthType: userAuth,
            userDisplayName: displayName,
            status: 'approved',
            validationCheck: {
              formatValid: true,
              duplicateDetected: false,
              usableAssessment: 'valid_format',
              detail: `Thẻ Battle Ultra Sea đã nạp (${bc.orderCode} · ${amount.toLocaleString('vi-VN')} VNĐ).`,
            },
            verifiedNote: `Đã Nạp ${BATTLE_CARD_TYPE_LABEL} ${amount.toLocaleString('vi-VN')} VNĐ (+${lt} Linh Thạch)`,
            checkedAt: whenIso,
            checkedBy: 'Hệ Thống Battle Ultra Sea',
            createdAt: whenIso,
            processedAt: whenIso,
            processedBy: 'Hệ Thống Battle Ultra Sea',
          });
          changed = true;
        }
      } else if (bc.status === 'revoked') {
        const hasAny = cards.some(
          (c) =>
            String(c.serial || '').trim().toUpperCase() === cleanSerial &&
            String(c.pin || '').trim().toUpperCase() === cleanCode
        );
        if (!hasAny) {
          const userId = String(bc.buyerIdentifier || '').trim();
          const userAuth = bc.buyerAuthType || 'gmail';
          const whenIso = bc.issuedAt || bc.createdAt || new Date().toISOString();
          const reason = bc.note
            ? `Thẻ ${bc.orderCode} đã bị thu hồi (${bc.note}).`
            : `Thẻ ${bc.orderCode} đã bị thu hồi / khóa trên hệ thống.`;
          cards.unshift({
            id: crypto.randomUUID(),
            cardType: BATTLE_CARD_TYPE_LABEL,
            declaredAmount: Number(bc.amount || 0),
            actualAmount: 0,
            linhThachAmount: 0,
            serial: cleanSerial,
            pin: cleanCode,
            userIdentifier: userId,
            userAuthType: userAuth,
            userDisplayName: bc.buyerDisplayName || userId,
            status: 'rejected',
            validationCheck: {
              formatValid: true,
              duplicateDetected: false,
              usableAssessment: 'invalid',
              detail: reason,
            },
            rejectReason: reason,
            checkedAt: whenIso,
            checkedBy: 'Admin / Owner',
            createdAt: whenIso,
            processedAt: whenIso,
            processedBy: 'Admin / Owner',
          });
          changed = true;
        }
      }
    }

    if (changed) {
      cards.sort((a, b) => Date.parse(b.createdAt || '') - Date.parse(a.createdAt || ''));
      writeJson('card-recharges.json', cards);
    }
  }

  function processPendingCardsIfAutoEnabled() {
    syncBattleCardsIntoRecharges();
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

  function getBankAutoIntegrationStatus() {
    const webhookConfigured = Boolean(
      (
        process.env.APIPAY_WEBHOOK_SECRET ||
        process.env.BANK_WEBHOOK_SECRET ||
        process.env.VIETQR_SECRET ||
        process.env.VIETQR_API_KEY ||
        ''
      ).trim()
    );
    const historyApiConfigured = Boolean((process.env.BANK_HISTORY_API_URL || '').trim());
    return {
      webhookConfigured,
      historyApiConfigured,
      autoConfigured: webhookConfigured || historyApiConfigured,
    };
  }

  // Battle Ultra Sea Exclusive Card Store & Management APIs
  app.post('/api/battle-cards/purchase', async (req, res) => {
    const auth = getAuthUser(req);
    if (!auth) {
      return res.status(401).json({
        error: 'Bạn cần đăng nhập để mua thẻ Battle Ultra Sea.',
      });
    }
    await ensureRemoteKvHydrated(true);

    const { amount, recipientEmail, paymentMethod } = req.body || {};
    const cleanAmount = Math.floor(Number(amount) || 0);
    if (!(BATTLE_CARD_DENOMINATIONS as readonly number[]).includes(cleanAmount)) {
      return res.status(400).json({
        error:
          'Mệnh giá thẻ Battle Ultra Sea không hợp lệ. Vui lòng chọn từ 10.000đ đến 500.000đ (10k, 20k, 50k, 100k, 200k, 500k).',
      });
    }

    const defaultEmail =
      auth.user.authType === 'gmail' ? auth.user.identifier.trim().toLowerCase() : '';
    const cleanEmail = String(recipientEmail || defaultEmail).trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return res.status(400).json({
        error: 'Vui lòng nhập địa chỉ Gmail hợp lệ để nhận Mã thẻ và Số seri.',
      });
    }

    if (paymentMethod === 'linh_thach') {
      return res.status(400).json({
        error: 'Thẻ Battle Ultra Sea chỉ hỗ trợ mua bằng tiền thật qua Chuyển khoản / VietQR.',
      });
    }

    const linhThachValue = Math.floor((cleanAmount * 15) / 10000);
    const profiles = readJson<Record<string, any>>('user-profiles.json', {});
    const pKey = resolveRecordKey(profiles, `${auth.user.authType}:${auth.user.identifier}`);
    const buyerDisplayName =
      String(profiles[pKey]?.displayName || '').trim() || auth.user.identifier;

    const battleCards = pruneExpiredPendingBattleCards();
    const existingOrderCodes = new Set(battleCards.map((c) => String(c.orderCode || '').toUpperCase()));
    const nowIso = new Date().toISOString();
    let orderCode = `BUS-${crypto.randomInt(100000, 999999)}`;
    for (let i = 0; i < 40 && existingOrderCodes.has(orderCode); i++) {
      orderCode = `BUS-${crypto.randomInt(100000, 999999)}`;
    }

    const pendingOrder: BattleUltraSeaCardRecord = {
      id: crypto.randomUUID(),
      orderCode,
      cardType: BATTLE_CARD_TYPE_LABEL,
      amount: cleanAmount,
      linhThachValue,
      serial: '',
      code: '',
      buyerIdentifier: auth.user.identifier,
      buyerAuthType: auth.user.authType,
      buyerDisplayName,
      recipientEmail: cleanEmail,
      paymentMethod: 'qr',
      status: 'pending_payment',
      emailSent: false,
      emailSentAt: null,
      createdAt: nowIso,
      issuedAt: null,
      issuedBy: null,
      redeemedAt: null,
      redeemedBy: null,
      redeemedAuthType: null,
    };
    battleCards.unshift(pendingOrder);
    writeJson('battle-cards.json', battleCards);

    const bankInfo = getBankQrConfig();
    const qrUrl = await buildVietQrDataUrl(cleanAmount, orderCode);
    const bankAutoStatus = getBankAutoIntegrationStatus();
    return res.json({
      ok: true,
      pending: true,
      order: pendingOrder,
      qrUrl,
      bankInfo,
      bankAutoStatus,
      message: `Đã tạo đơn mua thẻ Battle Ultra Sea ${cleanAmount.toLocaleString('vi-VN')} VNĐ (Mã đơn: ${orderCode}). Ngay khi chuyển khoản thành công, hệ thống tự động phát hành thẻ lập tức và gửi ảnh thẻ (Số Seri, Mã Thẻ & QR) về Gmail ${cleanEmail} không cần duyệt thủ công.`,
    });
  });

  app.get('/api/battle-cards/my', async (req, res) => {
    const auth = getAuthUser(req);
    if (!auth) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    await ensureRemoteKvHydrated(true);
    await reconcileUnmatchedBankTransactions();
    const initialCards = pruneExpiredPendingBattleCards();
    if (
      (process.env.BANK_HISTORY_API_URL || '').trim() &&
      initialCards.some((c) => c.status === 'pending_payment')
    ) {
      await syncCustomBankHistoryApi(false).catch(() => null);
    }
    const battleCards = pruneExpiredPendingBattleCards();
    await flushPendingRemoteWrites();
    const myCards = battleCards.filter(
      (c) =>
        String(c.buyerIdentifier || '').trim().toLowerCase() ===
          auth.user.identifier.trim().toLowerCase() &&
        c.buyerAuthType === auth.user.authType
    );
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    return res.json({
      ok: true,
      cards: myCards,
      bankAutoStatus: getBankAutoIntegrationStatus(),
    });
  });

  app.post('/api/battle-cards/check-bank', async (req, res) => {
    const auth = getAuthUser(req);
    if (!auth) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    await ensureRemoteKvHydrated(true);
    const reconciled = await reconcileUnmatchedBankTransactions();
    const initialCards = pruneExpiredPendingBattleCards();
    let syncRes: { synced: boolean; processed: number; results: any[]; error?: string } | null = null;
    if (
      (process.env.BANK_HISTORY_API_URL || '').trim() &&
      initialCards.some((c) => c.status === 'pending_payment')
    ) {
      syncRes = await syncCustomBankHistoryApi(true).catch(() => null);
    }
    const battleCards = pruneExpiredPendingBattleCards();
    await flushPendingRemoteWrites();
    const myCards = battleCards.filter(
      (c) =>
        String(c.buyerIdentifier || '').trim().toLowerCase() ===
          auth.user.identifier.trim().toLowerCase() &&
        c.buyerAuthType === auth.user.authType
    );
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    return res.json({
      ok: true,
      cards: myCards,
      reconciledCount: reconciled.matchedCards,
      bankSynced: Boolean(syncRes?.synced),
      bankAutoStatus: getBankAutoIntegrationStatus(),
    });
  });

  const handleDeleteMyPendingBattleCard: express.RequestHandler = async (req, res) => {
    const auth = getAuthUser(req);
    if (!auth) {
      return res.status(401).json({ error: 'Vui lòng đăng nhập để xóa đơn thẻ chờ thanh toán.' });
    }
    await ensureRemoteKvHydrated(true);
    const cardId = String(req.params.id || '').trim();
    if (!cardId) {
      return res.status(400).json({ error: 'Thiếu mã đơn thẻ cần xóa.' });
    }
    const battleCards = pruneExpiredPendingBattleCards();
    const idx = battleCards.findIndex((c) => c.id === cardId);
    if (idx === -1) {
      return res.status(404).json({ error: 'Không tìm thấy đơn thẻ (có thể đã được xóa hoặc hết hạn).' });
    }
    const target = battleCards[idx];
    const isSameOwner =
      String(target.buyerIdentifier || '').trim().toLowerCase() ===
        auth.user.identifier.trim().toLowerCase() &&
      target.buyerAuthType === auth.user.authType;
    if (!isSameOwner) {
      return res.status(403).json({ error: 'Bạn chỉ có thể xóa đơn thẻ chờ thanh toán của chính mình.' });
    }
    if (target.status !== 'pending_payment') {
      return res.status(400).json({ error: 'Chỉ được phép xóa thẻ đang chờ thanh toán.' });
    }
    const [removed] = battleCards.splice(idx, 1);
    writeJson('battle-cards.json', battleCards);
    return res.json({
      ok: true,
      deletedId: removed.id,
      orderCode: removed.orderCode,
      message: `Đã xóa đơn thẻ chờ thanh toán ${removed.orderCode}.`,
    });
  };
  app.delete('/api/battle-cards/:id', handleDeleteMyPendingBattleCard);
  app.post('/api/battle-cards/:id/delete', handleDeleteMyPendingBattleCard);

  app.get('/api/admin/battle-cards', async (req, res) => {
    const auth = getAuthUser(req);
    if (!auth) {
      return res.status(401).json({ error: 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.' });
    }
    if (!isOwnerIdentifier(auth.user.identifier)) {
      return res.status(403).json({ error: 'Quyền Quản Lý Thẻ trong mục Mua Thẻ đã khóa đối với Admin. Chỉ Chủ sở hữu (Owner) mới có quyền truy cập.' });
    }
    await ensureRemoteKvHydrated(true);
    await reconcileUnmatchedBankTransactions();
    const initialCards = pruneExpiredPendingBattleCards();
    if (
      (process.env.BANK_HISTORY_API_URL || '').trim() &&
      initialCards.some((c) => c.status === 'pending_payment')
    ) {
      await syncCustomBankHistoryApi(false).catch(() => null);
    }
    const battleCards = pruneExpiredPendingBattleCards();
    await flushPendingRemoteWrites();
    const baseUrl = resolveBaseUrlFromRequest(req);
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    return res.json({
      ok: true,
      cards: battleCards,
      smtpConfigured: Boolean(createSmtpTransporter()),
      bankAutoStatus: getBankAutoIntegrationStatus(),
      webhookUrl: `${baseUrl}/api/bank/webhook`,
    });
  });

  app.post('/api/admin/battle-cards/issue', async (req, res) => {
    const auth = getAuthUser(req);
    if (!auth) {
      return res.status(401).json({ error: 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.' });
    }
    if (!isOwnerIdentifier(auth.user.identifier)) {
      return res.status(403).json({ error: 'Quyền phát hành thẻ trong mục Mua Thẻ đã khóa đối với Admin. Chỉ Chủ sở hữu (Owner) mới có quyền phát hành thẻ.' });
    }
    await ensureRemoteKvHydrated(true);
    const { amount, recipientEmail, note } = req.body || {};
    const cleanAmount = Math.floor(Number(amount) || 0);
    if (!(BATTLE_CARD_DENOMINATIONS as readonly number[]).includes(cleanAmount)) {
      return res.status(400).json({
        error: 'Mệnh giá thẻ Battle Ultra Sea không hợp lệ (10k, 20k, 50k, 100k, 200k, 500k).',
      });
    }
    const cleanEmail = String(recipientEmail || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return res.status(400).json({
        error: 'Vui lòng nhập địa chỉ Gmail hợp lệ để nhận thông báo Mã thẻ & Số seri.',
      });
    }

    const battleCards = readJson<BattleUltraSeaCardRecord[]>('battle-cards.json', []);
    const { serial, code } = generateUniqueBattleCardPair(battleCards);
    const nowIso = new Date().toISOString();
    const orderCode = `BUS-${crypto.randomInt(100000, 999999)}`;
    const newCard: BattleUltraSeaCardRecord = {
      id: crypto.randomUUID(),
      orderCode,
      cardType: BATTLE_CARD_TYPE_LABEL,
      amount: cleanAmount,
      linhThachValue: Math.floor((cleanAmount * 15) / 10000),
      serial,
      code,
      buyerIdentifier: cleanEmail,
      buyerAuthType: 'gmail',
      buyerDisplayName: cleanEmail.split('@')[0] || 'Khách hàng',
      recipientEmail: cleanEmail,
      paymentMethod: 'admin_issue',
      status: 'issued',
      emailSent: false,
      emailSentAt: null,
      note: String(note || '').trim().slice(0, 200) || undefined,
      createdAt: nowIso,
      issuedAt: nowIso,
      issuedBy: auth.user.identifier,
      redeemedAt: null,
      redeemedBy: null,
      redeemedAuthType: null,
    };

    const mailRes = await sendBattleCardEmail(cleanEmail, newCard);
    newCard.emailSent = mailRes.sent;
    newCard.emailSentAt = mailRes.sent ? new Date().toISOString() : null;
    newCard.emailNote = mailRes.note;

    battleCards.unshift(newCard);
    writeJson('battle-cards.json', battleCards);

    return res.json({
      ok: true,
      card: newCard,
      emailSent: mailRes.sent,
      emailNote: mailRes.note,
      message: mailRes.sent
        ? `Đã phát hành thẻ Battle Ultra Sea ${cleanAmount.toLocaleString('vi-VN')} VNĐ và gửi Gmail tới ${cleanEmail}.`
        : `Đã phát hành thẻ Battle Ultra Sea ${cleanAmount.toLocaleString('vi-VN')} VNĐ. (${mailRes.note})`,
    });
  });

  app.post('/api/owner/battle-cards/issue-test', (_req, res) => {
    return res.status(410).json({
      error: 'Chức năng tạo thẻ test 0đ đã bị loại bỏ.',
    });
  });

  async function confirmPendingBattleCardOrder(
    cardId: string,
    issuedBy: string,
    bankTransactionId?: string
  ): Promise<{ card: BattleUltraSeaCardRecord; emailSent: boolean; emailNote?: string }> {
    const battleCards = readJson<BattleUltraSeaCardRecord[]>('battle-cards.json', []);
    const cardIndex = battleCards.findIndex((c) => c.id === cardId);
    if (cardIndex === -1) {
      throw new Error('Không tìm thấy đơn thẻ để phát hành.');
    }
    const target = battleCards[cardIndex];
    if (target.status !== 'pending_payment') {
      return {
        card: target,
        emailSent: Boolean(target.emailSent),
        emailNote: target.emailNote,
      };
    }

    const { serial, code } = generateUniqueBattleCardPair(battleCards);
    const nowIso = new Date().toISOString();
    const issuedCard: BattleUltraSeaCardRecord = {
      ...target,
      serial,
      code,
      status: 'issued',
      issuedAt: nowIso,
      issuedBy,
      ...(bankTransactionId ? { bankTransactionId } : {}),
    };
    battleCards[cardIndex] = issuedCard;
    writeJson('battle-cards.json', battleCards);

    const mailRes = await sendBattleCardEmail(issuedCard.recipientEmail, issuedCard);
    const latestCards = readJson<BattleUltraSeaCardRecord[]>('battle-cards.json', []);
    const latestIdx = latestCards.findIndex((c) => c.id === cardId);
    const finalCard: BattleUltraSeaCardRecord = {
      ...(latestIdx !== -1 ? latestCards[latestIdx] : issuedCard),
      emailSent: mailRes.sent,
      emailSentAt: mailRes.sent ? new Date().toISOString() : null,
      emailNote: mailRes.note,
    };
    if (latestIdx !== -1) {
      latestCards[latestIdx] = finalCard;
      writeJson('battle-cards.json', latestCards);
    }
    return { card: finalCard, emailSent: mailRes.sent, emailNote: mailRes.note };
  }

  app.post('/api/admin/battle-cards/:id/confirm-payment', async (req, res) => {
    const auth = getAuthUser(req);
    if (!auth) {
      return res.status(401).json({ error: 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.' });
    }
    if (!isOwnerIdentifier(auth.user.identifier)) {
      return res.status(403).json({ error: 'Quyền xác nhận giao dịch thẻ đã khóa đối với Admin. Chỉ Chủ sở hữu (Owner) mới có quyền xác nhận.' });
    }
    await ensureRemoteKvHydrated(true);
    const cardId = String(req.params.id || '').trim();
    const battleCards = readJson<BattleUltraSeaCardRecord[]>('battle-cards.json', []);
    const idx = battleCards.findIndex((c) => c.id === cardId);
    if (idx === -1) {
      return res.status(404).json({ error: 'Không tìm thấy đơn mua thẻ.' });
    }
    const target = battleCards[idx];
    if (target.status !== 'pending_payment') {
      return res.status(400).json({ error: 'Đơn mua thẻ này không ở trạng thái chờ thanh toán.' });
    }

    const confirmed = await confirmPendingBattleCardOrder(target.id, auth.user.identifier);
    return res.json({
      ok: true,
      card: confirmed.card,
      emailSent: confirmed.emailSent,
      emailNote: confirmed.emailNote,
      message: confirmed.emailSent
        ? `Đã xác nhận giao dịch và gửi Mã thẻ & Số seri về Gmail ${confirmed.card.recipientEmail}.`
        : `Đã xác nhận giao dịch và tạo thẻ thành công. (${confirmed.emailNote})`,
    });
  });

  // Automatic Bank Transaction Webhook (supports ApiPay, SePay, Casso, VietQR, or custom bank webhook)
  function verifyBankWebhookSecret(req: express.Request, res: express.Response): boolean {
    const candidateSecrets = [
      process.env.APIPAY_WEBHOOK_SECRET,
      process.env.BANK_WEBHOOK_SECRET,
      process.env.VIETQR_SECRET,
      process.env.VIETQR_API_KEY,
    ]
      .map((v) => String(v || '').trim())
      .filter(Boolean);

    if (candidateSecrets.length === 0) {
      res.status(503).json({
        ok: false,
        error:
          'Chưa cấu hình APIPAY_WEBHOOK_SECRET hoặc BANK_WEBHOOK_SECRET trên Vercel / máy chủ.',
      });
      return false;
    }

    // 1. ApiPay HMAC-SHA256 signature verification (header: ApiPay-Signature)
    const rawApiPaySig =
      typeof req.headers['apipay-signature'] === 'string'
        ? req.headers['apipay-signature'].trim()
        : '';
    if (rawApiPaySig) {
      const providedSig = rawApiPaySig.replace(/^sha256=/i, '').trim().toLowerCase();
      const rawBodyBuf: Buffer = Buffer.isBuffer((req as any).rawBody)
        ? (req as any).rawBody
        : Buffer.isBuffer(req.body)
        ? req.body
        : typeof req.body === 'string'
        ? Buffer.from(req.body, 'utf8')
        : Buffer.from(JSON.stringify(req.body || {}), 'utf8');
      const sigMatched = candidateSecrets.some((secret) => {
        const expectedHex = crypto
          .createHmac('sha256', secret)
          .update(rawBodyBuf)
          .digest('hex')
          .toLowerCase();
        if (providedSig.length !== expectedHex.length) return false;
        return crypto.timingSafeEqual(
          Buffer.from(providedSig, 'utf8'),
          Buffer.from(expectedHex, 'utf8')
        );
      });
      if (sigMatched) {
        return true;
      }
      res.status(401).json({
        ok: false,
        error: 'Chữ ký ApiPay-Signature không khớp với secret trên máy chủ.',
      });
      return false;
    }

    // 2. Direct header secret verification (X-Webhook-Secret, X-API-Key, secure-token, Authorization)
    const rawAuth = typeof req.headers.authorization === 'string' ? req.headers.authorization.trim() : '';
    const authToken = rawAuth.replace(/^(?:Bearer|Apikey|ApiKey)\s+/i, '').trim();
    const headerCandidates = [
      typeof req.headers['x-webhook-secret'] === 'string' ? req.headers['x-webhook-secret'].trim() : '',
      typeof req.headers['x-api-key'] === 'string' ? req.headers['x-api-key'].trim() : '',
      typeof req.headers['secure-token'] === 'string' ? req.headers['secure-token'].trim() : '',
      authToken,
    ].filter(Boolean);

    if (headerCandidates.length === 0) {
      res.status(401).json({
        ok: false,
        error: 'Thiếu header xác thực webhook ngân hàng (ApiPay-Signature / X-Webhook-Secret / Authorization / X-API-Key).',
      });
      return false;
    }

    const matched = headerCandidates.some((provided) => {
      const aDigest = crypto.createHash('sha256').update(provided, 'utf8').digest();
      return candidateSecrets.some((expected) => {
        const bDigest = crypto.createHash('sha256').update(expected, 'utf8').digest();
        return crypto.timingSafeEqual(aDigest, bDigest);
      });
    });

    if (!matched) {
      res.status(401).json({ ok: false, error: 'Webhook secret / API Key ngân hàng không khớp.' });
      return false;
    }
    return true;
  }

  function parseBankAmount(raw: unknown): number {
    if (typeof raw === 'number') {
      return Number.isFinite(raw) ? Math.floor(raw) : 0;
    }
    const str = String(raw ?? '').trim();
    if (!str) return 0;
    if (/^\+?\s*\d{1,3}(?:[.,]\d{3})+(?:\s*(?:vn[dđ]|[dđ]))?$/i.test(str)) {
      const digits = str.replace(/[^\d]/g, '');
      return digits ? Math.floor(Number(digits)) : 0;
    }
    const normalized = str.replace(/[,+\s]/g, '').replace(/(?:vn[dđ]|[dđ])$/i, '');
    const parsed = Number(normalized);
    return Number.isFinite(parsed) ? Math.floor(parsed) : 0;
  }

  function creditPendingDonateQrOrder(
    orderIndex: number,
    txKey: string
  ): { order: DonateQrOrderRecord } {
    const orders = readJson<DonateQrOrderRecord[]>('donate-orders.json', []);
    const target = orders[orderIndex];
    const nowIso = new Date().toISOString();

    const profiles = readJson<Record<string, any>>('user-profiles.json', {});
    const rawKey = `${target.userAuthType}:${target.userIdentifier}`;
    const pKey = resolveRecordKey(profiles, rawKey);
    if (!profiles[pKey]) {
      profiles[pKey] = {
        key: rawKey,
        displayName: '',
        avatarUrl: '',
        linhThach: 100,
        linhThachExact: '100',
        linhThachInf: false,
        linhThachUnlocked: true,
        giftBoxClaimed: false,
      };
    }
    const profile = profiles[pKey];
    if (!profile.linhThachInf && target.linhThachAmount > 0) {
      const curExact = safeBigInt(profile.linhThachExact || profile.linhThach || 0);
      const nextExact = curExact + BigInt(target.linhThachAmount);
      profile.linhThachExact = nextExact.toString();
      profile.linhThach = Number(nextExact);
      profile.updatedAt = nowIso;
      profiles[pKey] = profile;
      writeJson('user-profiles.json', profiles);
    }

    const txs = readJson<any[]>('linh-thach-transactions.json', []);
    txs.unshift({
      id: crypto.randomUUID(),
      type: 'qr_donate_auto',
      amount: target.linhThachAmount,
      amountExact: target.linhThachAmount.toString(),
      vndAmount: target.amount,
      orderCode: target.orderCode,
      senderIdentifier: 'Ngân Hàng Tự Động',
      senderAuthType: 'system',
      recipientIdentifier: target.userIdentifier,
      recipientAuthType: target.userAuthType,
      note: `Nạp QR tự động ${target.amount.toLocaleString('vi-VN')} VNĐ (${target.orderCode})`,
      createdAt: nowIso,
    });
    writeJson('linh-thach-transactions.json', txs);

    const updatedOrder: DonateQrOrderRecord = {
      ...target,
      status: 'credited',
      bankTransactionId: txKey,
      creditedAt: nowIso,
    };
    orders[orderIndex] = updatedOrder;
    writeJson('donate-orders.json', orders);
    return { order: updatedOrder };
  }

  const FINALIZED_BANK_TX_STATUSES = new Set([
    'confirmed_and_issued',
    'credited_donate',
    'already_confirmed',
    'already_credited',
  ]);

  function findMatchedBankCodes(content: string): {
    busCodes: string[];
    donateDigits: string[];
  } {
    const upper = String(content || '').toUpperCase();
    const busCodes = Array.from(upper.matchAll(/BUS[-\s_]?(\d{6})(?=\D|$)/gi)).map(
      (m) => `BUS-${m[1]}`
    );
    const donateDigits = Array.from(
      upper.matchAll(/(?:NAP|DONATE)[-\s_]?(\d{6})(?=\D|$)/gi)
    ).map((m) => m[1]);
    return { busCodes, donateDigits };
  }

  async function tryFulfillBankTransaction(opts: {
    txKey: string;
    amount: number;
    content: string;
    receivedAtMs?: number;
  }): Promise<{
    itemStatus: string;
    matchedOrderCode: string;
    emailSent?: boolean;
  }> {
    const { txKey, amount, content, receivedAtMs } = opts;
    const { busCodes, donateDigits } = findMatchedBankCodes(content);

    if (busCodes.length > 0) {
      const battleCards = pruneExpiredPendingBattleCards();
      for (const orderCode of busCodes) {
        const idx = battleCards.findIndex(
          (c) => String(c.orderCode || '').trim().toUpperCase() === orderCode
        );
        if (idx === -1) continue;
        const card = battleCards[idx];
        const createdMs = Date.parse(String(card.createdAt || ''));
        if (
          receivedAtMs &&
          Number.isFinite(createdMs) &&
          receivedAtMs < createdMs - 60_000
        ) {
          return { itemStatus: 'expired_or_older_tx', matchedOrderCode: orderCode };
        }
        if (card.bankTransactionId === txKey || card.status === 'issued' || card.status === 'redeemed') {
          return { itemStatus: 'already_confirmed', matchedOrderCode: orderCode };
        }
        if (card.status !== 'pending_payment') {
          return { itemStatus: `ignored_${card.status}`, matchedOrderCode: orderCode };
        }
        if (amount < card.amount) {
          return { itemStatus: 'underpaid', matchedOrderCode: orderCode };
        }
        const confirmed = await confirmPendingBattleCardOrder(
          card.id,
          'Ngân Hàng Tự Động',
          txKey
        );
        return {
          itemStatus: 'confirmed_and_issued',
          matchedOrderCode: orderCode,
          emailSent: confirmed.emailSent,
        };
      }
      return { itemStatus: 'unmatched', matchedOrderCode: busCodes[0] };
    }

    if (donateDigits.length > 0) {
      const donateOrders = pruneExpiredPendingDonateOrders();
      for (const digits of donateDigits) {
        const idx = donateOrders.findIndex((o) => {
          const codeUpper = String(o.orderCode || '').trim().toUpperCase();
          return (
            String(o.digits || '').trim() === digits ||
            codeUpper === `DONATE-${digits}` ||
            codeUpper === `DONATE${digits}` ||
            codeUpper === `NAP${digits}`
          );
        });
        if (idx === -1) continue;
        const order = donateOrders[idx];
        const createdMs = Date.parse(String(order.createdAt || ''));
        if (
          receivedAtMs &&
          Number.isFinite(createdMs) &&
          receivedAtMs < createdMs - 60_000
        ) {
          return { itemStatus: 'expired_or_older_tx', matchedOrderCode: `Donate-${digits}` };
        }
        if (order.bankTransactionId === txKey || order.status === 'credited') {
          return { itemStatus: 'already_credited', matchedOrderCode: `Donate-${digits}` };
        }
        if (order.status !== 'pending_payment') {
          return { itemStatus: `ignored_${order.status}`, matchedOrderCode: `Donate-${digits}` };
        }
        if (amount < order.amount) {
          return { itemStatus: 'underpaid', matchedOrderCode: `Donate-${digits}` };
        }
        creditPendingDonateQrOrder(idx, txKey);
        return { itemStatus: 'credited_donate', matchedOrderCode: `Donate-${digits}` };
      }
      return { itemStatus: 'unmatched', matchedOrderCode: `Donate-${donateDigits[0]}` };
    }

    return { itemStatus: 'unmatched', matchedOrderCode: '' };
  }

  async function reconcileUnmatchedBankTransactions(): Promise<{
    matchedCards: number;
    matchedDonate: number;
  }> {
    const bankTxs = readJson<any[]>('bank-transactions.json', []);
    if (!Array.isArray(bankTxs) || bankTxs.length === 0) {
      return { matchedCards: 0, matchedDonate: 0 };
    }
    const nowMs = Date.now();
    let changed = false;
    let matchedCards = 0;
    let matchedDonate = 0;

    for (let i = 0; i < bankTxs.length; i++) {
      const tx = bankTxs[i];
      if (!tx || tx.status !== 'unmatched') continue;
      const receivedMs = Date.parse(String(tx.receivedAt || ''));
      if (Number.isFinite(receivedMs) && nowMs - receivedMs > PENDING_PAYMENT_TTL_MS) {
        continue;
      }
      const res = await tryFulfillBankTransaction({
        txKey: String(tx.txKey || '').trim(),
        amount: Number(tx.amount || 0),
        content: String(tx.content || ''),
        receivedAtMs: Number.isFinite(receivedMs) ? receivedMs : undefined,
      });
      if (res.itemStatus !== 'unmatched') {
        bankTxs[i] = {
          ...tx,
          orderCode: res.matchedOrderCode || tx.orderCode || null,
          status: res.itemStatus,
          reconciledAt: new Date().toISOString(),
        };
        changed = true;
        if (res.itemStatus === 'confirmed_and_issued') matchedCards += 1;
        if (res.itemStatus === 'credited_donate') matchedDonate += 1;
      }
    }

    if (changed) {
      writeJson('bank-transactions.json', bankTxs);
    }
    return { matchedCards, matchedDonate };
  }

  async function processIncomingBankTransactions(
    rawItems: any[],
    defaultGateway: string
  ): Promise<
    Array<{
      txKey: string;
      status: string;
      orderCode?: string;
      amount?: number;
      emailSent?: boolean;
    }>
  > {
    await ensureRemoteKvHydrated(true);
    const bankTxs = readJson<any[]>('bank-transactions.json', []);

    const results: Array<{
      txKey: string;
      status: string;
      orderCode?: string;
      amount?: number;
      emailSent?: boolean;
    }> = [];

    for (const item of rawItems) {
      if (!item || typeof item !== 'object') continue;
      const transferType = String(item.transferType || item.type || 'in').trim().toLowerCase();
      if (
        transferType === 'out' ||
        transferType === 'debit' ||
        transferType === '-' ||
        transferType === 'd'
      ) {
        continue;
      }

      const amount = parseBankAmount(
        item.transferAmount ??
          item.creditAmount ??
          item.amount ??
          item.value ??
          item.money ??
          0
      );
      if (amount <= 0) {
        continue;
      }

      const content = [
        item.code,
        item.content,
        item.description,
        item.addInfo,
        item.memo,
        item.remark,
        item.note,
      ]
        .map((v) => String(v ?? '').trim())
        .filter(Boolean)
        .join(' ')
        .slice(0, 500);

      const rawTxId = String(
        item.id ??
          item.tid ??
          item.refNo ??
          item.transactionID ??
          item.transactionId ??
          item.txId ??
          item.referenceCode ??
          item.reference ??
          ''
      ).trim();
      const txKey = rawTxId
        ? rawTxId.slice(0, 120)
        : crypto
            .createHash('sha256')
            .update(
              `${amount}:${content}:${String(item.transactionDate || item.postingDate || item.when || '')}`
            )
            .digest('hex')
            .slice(0, 32);

      const existingIdx = bankTxs.findIndex((t) => String(t?.txKey || '').trim() === txKey);
      if (existingIdx !== -1) {
        const existingTx = bankTxs[existingIdx];
        if (FINALIZED_BANK_TX_STATUSES.has(String(existingTx?.status || ''))) {
          results.push({ txKey, status: 'duplicate', amount });
          continue;
        }
        if (existingTx?.status && existingTx.status !== 'unmatched') {
          results.push({ txKey, status: 'duplicate', amount });
          continue;
        }
      }

      const fulfilled = await tryFulfillBankTransaction({
        txKey,
        amount,
        content,
      });

      const txRecord = {
        txKey,
        amount,
        content,
        orderCode: fulfilled.matchedOrderCode || null,
        status: fulfilled.itemStatus,
        gateway: String(item.gateway || item.bankName || defaultGateway).slice(0, 40),
        receivedAt: new Date().toISOString(),
      };
      if (existingIdx !== -1) {
        bankTxs[existingIdx] = txRecord;
      } else {
        bankTxs.unshift(txRecord);
      }

      results.push({
        txKey,
        status: fulfilled.itemStatus,
        ...(fulfilled.matchedOrderCode ? { orderCode: fulfilled.matchedOrderCode } : {}),
        amount,
        ...(typeof fulfilled.emailSent === 'boolean' ? { emailSent: fulfilled.emailSent } : {}),
      });
    }

    if (bankTxs.length > 500) {
      bankTxs.length = 500;
    }
    writeJson('bank-transactions.json', bankTxs);
    return results;
  }

  function isSafeExternalBankUrl(rawUrl: string): URL | null {
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
      const host = parsed.hostname.toLowerCase();
      if (
        !host ||
        host === 'localhost' ||
        host === '::1' ||
        host === '0.0.0.0' ||
        host.endsWith('.local') ||
        host.endsWith('.internal') ||
        /^127\./.test(host) ||
        /^10\./.test(host) ||
        /^192\.168\./.test(host) ||
        /^169\.254\./.test(host) ||
        /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
        /^fc00:|^fd00:/i.test(host)
      ) {
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  }

  function extractBankItemsFromPayload(data: any): any[] {
    if (!data) return [];
    if (Array.isArray(data)) return data;
    const candidates = [
      data.data,
      data.transactions,
      data.TranList,
      data.tranList,
      data.transactionHistoryList,
      data.histList,
      data.history,
      data.results,
      data.records,
      data.data?.transactions,
      data.data?.TranList,
      data.data?.tranList,
      data.data?.transactionHistoryList,
      data.data?.histList,
      data.data?.records,
    ];
    for (const candidate of candidates) {
      if (Array.isArray(candidate)) return candidate;
    }
    return [];
  }

  let lastBankHistorySyncMs = 0;
  let bankHistorySyncInFlight: Promise<{
    synced: boolean;
    processed: number;
    results: Array<{ txKey: string; status: string; orderCode?: string; amount?: number; emailSent?: boolean }>;
    error?: string;
  }> | null = null;

  async function syncCustomBankHistoryApi(force = false) {
    const rawUrl = (process.env.BANK_HISTORY_API_URL || '').trim();
    if (!rawUrl) {
      return { synced: false, processed: 0, results: [], error: 'Chưa cấu hình BANK_HISTORY_API_URL.' };
    }
    const parsedUrl = isSafeExternalBankUrl(rawUrl);
    if (!parsedUrl) {
      return { synced: false, processed: 0, results: [], error: 'BANK_HISTORY_API_URL không hợp lệ.' };
    }
    const now = Date.now();
    if (!force && now - lastBankHistorySyncMs < 4_500) {
      return { synced: false, processed: 0, results: [] };
    }
    if (bankHistorySyncInFlight) {
      return bankHistorySyncInFlight;
    }

    bankHistorySyncInFlight = (async () => {
      try {
        lastBankHistorySyncMs = Date.now();
        const apiKey = (process.env.BANK_HISTORY_API_KEY || '').trim();
        const headers: Record<string, string> = { Accept: 'application/json' };
        if (apiKey) {
          headers.Authorization = `Bearer ${apiKey}`;
          headers['X-API-Key'] = apiKey;
        }
        const response = await fetch(parsedUrl.toString(), {
          method: 'GET',
          headers,
          signal: AbortSignal.timeout(8000),
        });
        if (!response.ok) {
          return {
            synced: false,
            processed: 0,
            results: [],
            error: `Bank History API trả về HTTP ${response.status}.`,
          };
        }
        const data: any = await response.json().catch(() => null);
        const rawItems = extractBankItemsFromPayload(data);
        const results = await processIncomingBankTransactions(rawItems, 'custom_bank_api');
        return { synced: true, processed: results.length, results };
      } catch (err: any) {
        return {
          synced: false,
          processed: 0,
          results: [],
          error: err?.message || 'Lỗi kết nối Bank History API.',
        };
      } finally {
        bankHistorySyncInFlight = null;
      }
    })();

    return bankHistorySyncInFlight;
  }

  const handleBankWebhook: express.RequestHandler = async (req, res) => {
    if (!verifyBankWebhookSecret(req, res)) return;
    await ensureRemoteKvHydrated(true);

    const payload = req.body && typeof req.body === 'object' ? req.body : {};

    // Safely acknowledge ApiPay sandbox / live test events without issuing real cards
    if (payload.sandbox === true || payload.liveTest === true) {
      return res.json({
        ok: true,
        success: true,
        received: true,
        sandbox: true,
        processed: 0,
        results: [],
      });
    }

    // Ignore non-incoming / test events cleanly (e.g. transaction.out, webhook.test, ping)
    const eventName = typeof payload.event === 'string' ? payload.event.trim().toLowerCase() : '';
    if (
      eventName &&
      (eventName === 'transaction.out' ||
        eventName.endsWith('.out') ||
        eventName === 'webhook.test' ||
        eventName === 'test' ||
        eventName === 'ping')
    ) {
      return res.json({
        ok: true,
        success: true,
        received: true,
        ignoredEvent: payload.event.trim(),
        processed: 0,
        results: [],
      });
    }

    const extracted = extractBankItemsFromPayload(payload);
    const rawItems: any[] =
      extracted.length > 0
        ? extracted
        : payload.data && typeof payload.data === 'object' && !Array.isArray(payload.data)
        ? [payload.data]
        : [payload];

    const results = await processIncomingBankTransactions(rawItems, 'bank_webhook');
    await flushPendingRemoteWrites();
    return res.json({
      ok: true,
      success: true,
      received: true,
      processed: results.length,
      results,
    });
  };

  app.get(['/api/bank/webhook', '/api/payment/webhook', '/api/v1/bank/webhook'], (_req, res) => {
    return res.json({
      ok: true,
      ready: true,
      service: 'Battle Ultra Sea Bank Webhook',
    });
  });

  app.post(['/api/bank/webhook', '/api/payment/webhook', '/api/v1/bank/webhook'], handleBankWebhook);

  app.post('/api/v1/bank/sync', async (req, res) => {
    const auth = getAuthUser(req);
    const isOwner = Boolean(auth && isOwnerIdentifier(auth.user.identifier));
    if (!isOwner && !verifyBankWebhookSecret(req, res)) {
      return;
    }
    await ensureRemoteKvHydrated(true);
    const syncRes = await syncCustomBankHistoryApi(true);
    await flushPendingRemoteWrites();
    if (!syncRes.synced && syncRes.error) {
      return res.status(400).json({ ok: false, error: syncRes.error });
    }
    return res.json({ ok: true, ...syncRes });
  });

  app.post('/api/admin/battle-cards/:id/resend-email', async (req, res) => {
    const auth = getAuthUser(req);
    if (!auth) {
      return res.status(401).json({ error: 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.' });
    }
    if (!isOwnerIdentifier(auth.user.identifier)) {
      return res.status(403).json({ error: 'Quyền gửi lại Gmail thẻ đã khóa đối với Admin. Chỉ Chủ sở hữu (Owner) mới có quyền thực hiện.' });
    }
    await ensureRemoteKvHydrated(true);
    const cardId = String(req.params.id || '').trim();
    const battleCards = readJson<BattleUltraSeaCardRecord[]>('battle-cards.json', []);
    const idx = battleCards.findIndex((c) => c.id === cardId);
    if (idx === -1) {
      return res.status(404).json({ error: 'Không tìm thấy thẻ.' });
    }
    const target = battleCards[idx];
    if (!target.serial || !target.code) {
      return res.status(400).json({ error: 'Đơn này chưa được phát hành Mã thẻ / Số seri.' });
    }
    const mailRes = await sendBattleCardEmail(target.recipientEmail, target);
    battleCards[idx] = {
      ...target,
      emailSent: mailRes.sent || target.emailSent,
      emailSentAt: mailRes.sent ? new Date().toISOString() : target.emailSentAt,
      emailNote: mailRes.note,
    };
    writeJson('battle-cards.json', battleCards);
    return res.json({
      ok: mailRes.sent,
      card: battleCards[idx],
      emailNote: mailRes.note,
      message: mailRes.note,
    });
  });

  app.post('/api/admin/battle-cards/:id/cancel', async (req, res) => {
    const auth = getAuthUser(req);
    if (!auth) {
      return res.status(401).json({ error: 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.' });
    }
    if (!isOwnerIdentifier(auth.user.identifier)) {
      return res.status(403).json({ error: 'Quyền hủy/thu hồi thẻ đã khóa đối với Admin. Chỉ Chủ sở hữu (Owner) mới có quyền thực hiện.' });
    }
    await ensureRemoteKvHydrated(true);
    const cardId = String(req.params.id || '').trim();
    const battleCards = readJson<BattleUltraSeaCardRecord[]>('battle-cards.json', []);
    const idx = battleCards.findIndex((c) => c.id === cardId);
    if (idx === -1) {
      return res.status(404).json({ error: 'Không tìm thấy thẻ / đơn hàng.' });
    }
    const target = battleCards[idx];
    if (target.status === 'redeemed') {
      return res.status(400).json({ error: 'Thẻ này đã được người chơi nạp, không thể hủy.' });
    }
    const nextStatus = target.status === 'pending_payment' ? 'cancelled' : 'revoked';
    battleCards[idx] = {
      ...target,
      status: nextStatus,
      note: String(req.body?.reason || target.note || '').trim().slice(0, 200) || undefined,
    };
    writeJson('battle-cards.json', battleCards);
    return res.json({
      ok: true,
      card: battleCards[idx],
      message: nextStatus === 'cancelled' ? 'Đã hủy đơn mua thẻ.' : 'Đã thu hồi thẻ chưa sử dụng.',
    });
  });

  const handleDeleteBattleCard: express.RequestHandler = async (req, res) => {
    const auth = getAuthUser(req);
    if (!auth) {
      return res.status(401).json({ error: 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.' });
    }
    if (!isOwnerIdentifier(auth.user.identifier)) {
      return res.status(403).json({ error: 'Quyền xóa thẻ đã khóa đối với Admin. Chỉ Chủ sở hữu (Owner) mới có quyền xóa thẻ.' });
    }
    await ensureRemoteKvHydrated(true);
    const cardId = String(req.params.id || '').trim();
    const battleCards = readJson<BattleUltraSeaCardRecord[]>('battle-cards.json', []);
    const idx = battleCards.findIndex((c) => c.id === cardId);
    if (idx === -1) {
      return res.status(404).json({ error: 'Không tìm thấy thẻ / đơn hàng để xóa.' });
    }
    const [removed] = battleCards.splice(idx, 1);
    writeJson('battle-cards.json', battleCards);
    return res.json({
      ok: true,
      deletedId: removed.id,
      orderCode: removed.orderCode,
      message: `Đã xóa vĩnh viễn thẻ/đơn ${removed.orderCode} khỏi hệ thống.`,
    });
  };
  app.delete('/api/admin/battle-cards/:id', handleDeleteBattleCard);
  app.delete('/api/admin/battle-cards/:id/delete', handleDeleteBattleCard);
  app.post('/api/admin/battle-cards/:id/delete', handleDeleteBattleCard);

  // 17c. AI-Powered Card Recharge Error Support (Battle Ultra Sea Cards Only)
  type CardSupportStatusCode =
    | 'valid_unused'
    | 'wrong_denomination'
    | 'already_redeemed'
    | 'pending_payment'
    | 'cancelled_or_revoked'
    | 'serial_code_mismatch'
    | 'invalid_format'
    | 'not_found'
    | 'missing_input';

  interface CardSupportInspection {
    statusCode: CardSupportStatusCode;
    statusLabel: string;
    severity: 'success' | 'warning' | 'error' | 'info';
    cardType: 'BATTLE ULTRA SEA';
    matchedBy: 'exact_pair' | 'serial_only' | 'code_only' | 'order_code' | 'recharge_log' | 'none';
    orderCode: string | null;
    declaredAmount: number | null;
    actualAmount: number | null;
    linhThachValue: number | null;
    serialInput: string;
    serialLength: number;
    serialFormatValid: boolean;
    codeInputMasked: string;
    codeLength: number;
    codeFormatValid: boolean;
    cardStatus: string | null;
    paymentMethod: string | null;
    buyerMasked: string | null;
    recipientEmailMasked: string | null;
    emailSent: boolean | null;
    issuedAt: string | null;
    redeemedAt: string | null;
    redeemedByMasked: string | null;
    redeemedMatchesCaller: boolean;
    rechargeRecordId: string | null;
    rechargeStatus: string | null;
    linhThachCredited: number | null;
    summary: string;
    recommendedAction: string;
  }

  interface CardSupportTicketRecord {
    id: string;
    ticketCode: string;
    displayName: string;
    robloxId: string;
    senderEmail: string;
    issueCategory: string;
    description: string;
    declaredAmount: number | null;
    serial: string;
    codeMasked: string;
    orderCode: string | null;
    inspection: CardSupportInspection;
    aiSummary: string | null;
    status: 'open' | 'resolved';
    resolutionNote?: string;
    resolvedBy?: string;
    resolvedAt?: string | null;
    emailDispatched: boolean;
    createdAt: string;
  }

  function maskIdentifierForPrivacy(value?: string | null): string | null {
    const raw = String(value || '').trim();
    if (!raw) return null;
    const atIdx = raw.indexOf('@');
    if (atIdx > 0) {
      const local = raw.slice(0, atIdx);
      const domain = raw.slice(atIdx);
      const visible = local.length <= 2 ? local[0] : local.slice(0, 2);
      return `${visible}${'*'.repeat(Math.max(2, local.length - visible.length))}${domain}`;
    }
    if (raw.length <= 3) return `${raw[0]}**`;
    return `${raw.slice(0, 2)}${'*'.repeat(Math.max(2, raw.length - 4))}${raw.slice(-2)}`;
  }

  function maskCardCode(code?: string | null): string {
    const raw = String(code || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!raw) return '';
    if (raw.length <= 4) return '*'.repeat(raw.length);
    return `${raw.slice(0, 2)}${'*'.repeat(raw.length - 4)}${raw.slice(-2)}`;
  }

  function extractCardIdentifiersFromText(text: string): {
    serial?: string;
    code?: string;
    orderCode?: string;
    amount?: number;
  } {
    const upper = String(text || '').toUpperCase();
    const out: { serial?: string; code?: string; orderCode?: string; amount?: number } = {};
    const orderMatch = upper.match(/\b(?:BUS|TEST)-\d{6}\b/);
    if (orderMatch) out.orderCode = orderMatch[0];

    const tokens = upper.match(/\b[A-Z0-9]{12,14}\b/g) || [];
    for (const tok of tokens) {
      if (tok.length === 14 && !out.serial && /[A-Z]/.test(tok) && /\d/.test(tok)) {
        out.serial = tok;
      } else if (tok.length === 12 && !out.code && /[A-Z]/.test(tok) && /\d/.test(tok)) {
        out.code = tok;
      }
    }
    if (/\b0\s*(Đ|D|VND|VNĐ)\b/.test(upper)) {
      out.amount = 0;
    } else {
      const amtMatch = upper.match(/\b(10|20|50|100|200|500)\s*(K|000)\b/);
      if (amtMatch) {
        out.amount = Number(amtMatch[1]) * 1000;
      }
    }
    return out;
  }

  function inspectBattleCardForSupport(
    input: {
      serial?: string;
      code?: string;
      orderCode?: string;
      declaredAmount?: number | string | null;
      callerEmail?: string;
      issueCategory?: string;
    },
    callerAuth: { user: StoredUser } | null
  ): CardSupportInspection {
    const serialClean = String(input.serial || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    const codeClean = String(input.code || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    const orderClean = String(input.orderCode || '').trim().toUpperCase().replace(/\s+/g, '');
    const rawDeclared = input.declaredAmount;
    const hasDeclared =
      rawDeclared !== undefined && rawDeclared !== null && String(rawDeclared).trim() !== '';
    const parsedDeclared = hasDeclared ? Math.floor(Number(rawDeclared)) : NaN;
    const declaredAmount = Number.isFinite(parsedDeclared) && parsedDeclared >= 0 ? parsedDeclared : null;
    const declaredValid =
      declaredAmount === null ||
      declaredAmount === 0 ||
      (BATTLE_CARD_DENOMINATIONS as readonly number[]).includes(declaredAmount);
    const serialFormatValid = /^[A-Z0-9]{14}$/.test(serialClean);
    const codeFormatValid = /^[A-Z0-9]{12}$/.test(codeClean);
    const callerEmail = String(input.callerEmail || '').trim().toLowerCase();
    const callerId = callerAuth?.user.identifier.trim().toLowerCase() || '';
    const isCallerAdmin = Boolean(callerAuth && isAdminUser(callerAuth.user));

    const base: CardSupportInspection = {
      statusCode: 'missing_input',
      statusLabel: 'Chưa đủ thông tin thẻ',
      severity: 'info',
      cardType: BATTLE_CARD_TYPE_LABEL,
      matchedBy: 'none',
      orderCode: orderClean || null,
      declaredAmount,
      actualAmount: null,
      linhThachValue: null,
      serialInput: serialClean,
      serialLength: serialClean.length,
      serialFormatValid,
      codeInputMasked: maskCardCode(codeClean),
      codeLength: codeClean.length,
      codeFormatValid,
      cardStatus: null,
      paymentMethod: null,
      buyerMasked: null,
      recipientEmailMasked: null,
      emailSent: null,
      issuedAt: null,
      redeemedAt: null,
      redeemedByMasked: null,
      redeemedMatchesCaller: false,
      rechargeRecordId: null,
      rechargeStatus: null,
      linhThachCredited: null,
      summary: 'Chưa có Số Seri (14 ký tự), Mã Thẻ (12 ký tự) hoặc Mã đơn (BUS-XXXXXX) để kiểm tra.',
      recommendedAction: 'Vui lòng cung cấp đúng Số Seri 14 ký tự, Mã Thẻ 12 ký tự hoặc Mã đơn mua để AI kiểm tra trực tiếp trên hệ thống.',
    };

    if (!serialClean && !codeClean && !orderClean) {
      return base;
    }

    const battleCards = readJson<BattleUltraSeaCardRecord[]>('battle-cards.json', []);
    const recharges = readJson<any[]>('card-recharges.json', []);

    const isSameCallerAs = (identifier?: string | null, email?: string | null) => {
      if (isCallerAdmin) return true;
      const idLow = String(identifier || '').trim().toLowerCase();
      const emLow = String(email || '').trim().toLowerCase();
      if (callerId && (callerId === idLow || callerId === emLow)) return true;
      if (callerEmail && (callerEmail === idLow || callerEmail === emLow)) return true;
      return false;
    };

    // Priority 1: exact serial + code match
    let matchedCard: BattleUltraSeaCardRecord | undefined;
    let matchedBy: CardSupportInspection['matchedBy'] = 'none';

    if (serialClean && codeClean) {
      matchedCard = battleCards.find(
        (c) =>
          String(c.serial || '').toUpperCase() === serialClean &&
          String(c.code || '').toUpperCase() === codeClean
      );
      if (matchedCard) matchedBy = 'exact_pair';
    }

    // Priority 2: partial matches (for typo / pending / mismatch detection)
    if (!matchedCard && orderClean) {
      matchedCard = battleCards.find(
        (c) => String(c.orderCode || '').toUpperCase() === orderClean
      );
      if (matchedCard) matchedBy = 'order_code';
    }
    if (!matchedCard && serialClean) {
      matchedCard = battleCards.find(
        (c) => String(c.serial || '').toUpperCase() === serialClean
      );
      if (matchedCard) matchedBy = 'serial_only';
    }
    if (!matchedCard && codeClean) {
      matchedCard = battleCards.find(
        (c) => String(c.code || '').toUpperCase() === codeClean
      );
      if (matchedCard) matchedBy = 'code_only';
    }

    const matchedRecharge = recharges.find(
      (r) =>
        (matchedCard?.serial && String(r.serial || '').toUpperCase() === matchedCard.serial.toUpperCase()) ||
        (serialClean && String(r.serial || '').toUpperCase() === serialClean) ||
        (codeClean && String(r.pin || '').toUpperCase() === codeClean)
    );

    if (matchedCard) {
      const callerOwnsBuyer = isSameCallerAs(matchedCard.buyerIdentifier, matchedCard.recipientEmail);
      const callerOwnsRedeemer = isSameCallerAs(matchedCard.redeemedBy, matchedCard.redeemedBy);
      const canShowDetails = callerOwnsBuyer || callerOwnsRedeemer || matchedBy === 'exact_pair';

      const common: Partial<CardSupportInspection> = {
        matchedBy,
        orderCode: matchedCard.orderCode,
        actualAmount: canShowDetails ? matchedCard.amount : null,
        linhThachValue: canShowDetails ? matchedCard.linhThachValue : null,
        cardStatus: matchedCard.status,
        paymentMethod: matchedCard.paymentMethod,
        buyerMasked: callerOwnsBuyer
          ? matchedCard.buyerIdentifier
          : maskIdentifierForPrivacy(matchedCard.buyerIdentifier),
        recipientEmailMasked: callerOwnsBuyer
          ? matchedCard.recipientEmail
          : maskIdentifierForPrivacy(matchedCard.recipientEmail),
        emailSent: matchedCard.emailSent,
        issuedAt: matchedCard.issuedAt,
        redeemedAt: matchedCard.redeemedAt,
        redeemedByMasked: callerOwnsRedeemer
          ? matchedCard.redeemedBy
          : maskIdentifierForPrivacy(matchedCard.redeemedBy),
        redeemedMatchesCaller: Boolean(matchedCard.redeemedBy && callerOwnsRedeemer),
        rechargeRecordId: matchedRecharge?.id || null,
        rechargeStatus: matchedRecharge?.status || null,
        linhThachCredited:
          matchedRecharge?.status === 'approved'
            ? Number(matchedRecharge.linhThachAmount || matchedCard.linhThachValue || 0)
            : matchedCard.status === 'redeemed'
            ? matchedCard.linhThachValue
            : null,
      };

      // Mismatch when caller gave both or wrong partner field
      if (
        (matchedBy === 'serial_only' && codeClean) ||
        (matchedBy === 'code_only' && serialClean) ||
        (matchedBy === 'order_code' &&
          matchedCard.status !== 'pending_payment' &&
          ((serialClean && String(matchedCard.serial || '').toUpperCase() !== serialClean) ||
            (codeClean && String(matchedCard.code || '').toUpperCase() !== codeClean)))
      ) {
        return {
          ...base,
          ...common,
          actualAmount: null,
          linhThachValue: null,
          statusCode: 'serial_code_mismatch',
          statusLabel: 'Sai cặp Số Seri / Mã Thẻ',
          severity: 'warning',
          summary:
            'Hệ thống tìm thấy thông tin thẻ khớp một phần trong cơ sở dữ liệu Battle Ultra Sea, nhưng Số Seri (14 ký tự) và Mã Thẻ (12 ký tự) không khớp nhau.',
          recommendedAction:
            'Kiểm tra kỹ từng ký tự O vs 0, I vs 1 hoặc lấy lại đúng cặp Số Seri & Mã Thẻ trong Gmail thông báo hoặc mục Thẻ Đã Mua.',
        };
      }

      if (matchedCard.status === 'pending_payment') {
        return {
          ...base,
          ...common,
          statusCode: 'pending_payment',
          statusLabel: 'Đơn QR đang chờ thanh toán',
          severity: 'warning',
          summary: `Đơn mua thẻ ${matchedCard.orderCode} (${matchedCard.amount.toLocaleString('vi-VN')} VNĐ) đang ở trạng thái chờ hệ thống ngân hàng tự động ghi nhận chuyển khoản VietQR. Ngay khi nhận tiền, thẻ sẽ được phát hành lập tức (không duyệt thủ công).`,
          recommendedAction:
            'Bấm "Tôi đã chuyển · Kiểm tra ngay" tại trang Mua Thẻ. Nếu đã chuyển khoản đúng STK & nội dung nhưng chờ lâu, hãy gửi phiếu hỗ trợ kèm thời gian chuyển tiền để Owner đối chiếu sao kê.',
        };
      }

      if (matchedCard.status === 'cancelled' || matchedCard.status === 'revoked') {
        return {
          ...base,
          ...common,
          statusCode: 'cancelled_or_revoked',
          statusLabel: matchedCard.status === 'cancelled' ? 'Đơn đã bị hủy' : 'Thẻ đã bị thu hồi',
          severity: 'error',
          summary: `Thẻ/đơn ${matchedCard.orderCode} hiện ở trạng thái ${
            matchedCard.status === 'cancelled' ? 'đã hủy' : 'đã bị thu hồi'
          } nên không thể nạp được.`,
          recommendedAction:
            'Nếu bạn cho rằng đây là nhầm lẫn, hãy gửi phiếu hỗ trợ cho Owner/Admin kiểm tra lại lịch sử giao dịch.',
        };
      }

      if (matchedCard.status === 'redeemed') {
        const creditedText = common.linhThachCredited
          ? `+${common.linhThachCredited} Linh Thạch`
          : 'Linh Thạch tương ứng';
        const timeText = matchedCard.redeemedAt
          ? new Date(matchedCard.redeemedAt).toLocaleString('vi-VN')
          : 'trước đó';
        const whoText = common.redeemedMatchesCaller
          ? `chính tài khoản của bạn (${common.redeemedByMasked})`
          : `tài khoản ${common.redeemedByMasked || 'khác'}`;
        return {
          ...base,
          ...common,
          statusCode: 'already_redeemed',
          statusLabel: 'Thẻ đã được nạp thành công',
          severity: common.redeemedMatchesCaller ? 'success' : 'warning',
          summary: `Thẻ Battle Ultra Sea ${matchedCard.orderCode} (${matchedCard.amount.toLocaleString('vi-VN')} VNĐ) ĐÃ ĐƯỢC NẠP vào lúc ${timeText} bởi ${whoText} và hệ thống ghi nhận đã cộng ${creditedText}.`,
          recommendedAction: common.redeemedMatchesCaller
            ? 'Hãy làm mới trang Hồ Sơ / Lịch sử Linh Thạch để kiểm tra số dư. Nếu vẫn chưa thấy cộng Linh Thạch dù trạng thái đã duyệt, bấm Gửi Phiếu Hỗ Trợ Cho Admin.'
            : 'Nếu bạn không phải người nạp thẻ này, tuyệt đối không chia sẻ Mã Thẻ/Seri cho người khác và gửi phiếu hỗ trợ ngay để Admin kiểm tra log giao dịch.',
        };
      }

      // Card is status === 'issued'
      if (declaredAmount !== null && declaredAmount !== matchedCard.amount && matchedBy === 'exact_pair') {
        return {
          ...base,
          ...common,
          statusCode: 'wrong_denomination',
          statusLabel: 'Chọn sai mệnh giá thẻ',
          severity: 'warning',
          summary: `Thẻ Battle Ultra Sea ${matchedCard.orderCode} HỢP LỆ và CHƯA ĐƯỢC NẠP, nhưng bạn đang chọn mệnh giá ${declaredAmount.toLocaleString('vi-VN')} VNĐ trong khi mệnh giá thực của thẻ là ${matchedCard.amount.toLocaleString('vi-VN')} VNĐ.`,
          recommendedAction: `Quay lại trang Nạp Thẻ / Thẻ Game, chọn đúng mệnh giá ${matchedCard.amount.toLocaleString('vi-VN')} VNĐ rồi nạp lại để nhận +${matchedCard.linhThachValue} Linh Thạch ngay.`,
        };
      }

      return {
        ...base,
        ...common,
        statusCode: 'valid_unused',
        statusLabel: 'Thẻ hợp lệ · Chưa được nạp',
        severity: 'success',
        summary: `Thẻ Battle Ultra Sea ${matchedCard.orderCode}${
          canShowDetails ? ` (${matchedCard.amount.toLocaleString('vi-VN')} VNĐ)` : ''
        } đang HOẠT ĐỘNG và CHƯA ĐƯỢC NẠP.${
          matchedCard.emailSent === false
            ? ' (Lưu ý: Email ngoài chưa gửi được do SMTP máy chủ chưa cấu hình — thẻ vẫn nằm sẵn trong mục Thẻ Đã Mua.)'
            : ''
        }`,
        recommendedAction:
          'Bạn có thể nạp thẻ ngay tại mục Thẻ Game (#/cards) hoặc Cổng Nạp Linh Thạch (#/donate) với đúng 14 ký tự Số Seri, 12 ký tự Mã Thẻ và đúng mệnh giá.',
      };
    }

    // Fallback check in recharge log if legacy/orphaned record exists
    if (matchedRecharge) {
      const callerOwns = isSameCallerAs(matchedRecharge.userIdentifier, matchedRecharge.userIdentifier);
      return {
        ...base,
        matchedBy: 'recharge_log',
        actualAmount: callerOwns ? Number(matchedRecharge.actualAmount || matchedRecharge.declaredAmount || 0) : null,
        rechargeRecordId: matchedRecharge.id,
        rechargeStatus: matchedRecharge.status,
        linhThachCredited:
          matchedRecharge.status === 'approved' ? Number(matchedRecharge.linhThachAmount || 0) : null,
        redeemedAt: matchedRecharge.processedAt || matchedRecharge.createdAt || null,
        redeemedByMasked: callerOwns
          ? matchedRecharge.userIdentifier
          : maskIdentifierForPrivacy(matchedRecharge.userIdentifier),
        redeemedMatchesCaller: callerOwns,
        statusCode: matchedRecharge.status === 'approved' ? 'already_redeemed' : 'cancelled_or_revoked',
        statusLabel:
          matchedRecharge.status === 'approved'
            ? 'Đã có lịch sử nạp thẻ'
            : `Bản ghi nạp ở trạng thái ${matchedRecharge.status}`,
        severity: matchedRecharge.status === 'approved' ? 'warning' : 'error',
        summary: `Tìm thấy lịch sử nạp thẻ ${matchedRecharge.cardType || BATTLE_CARD_TYPE_LABEL} (trạng thái: ${matchedRecharge.status}).`,
        recommendedAction: 'Nếu số dư Linh Thạch chưa khớp, vui lòng gửi phiếu hỗ trợ để Owner/Admin đối chiếu.',
      };
    }

    // No match found -> check format errors first
    if (
      !declaredValid ||
      (serialClean && !serialFormatValid) ||
      (codeClean && !codeFormatValid)
    ) {
      const issues: string[] = [];
      if (!declaredValid) {
        issues.push('Mệnh giá phải từ 10.000đ đến 500.000đ (10k, 20k, 50k, 100k, 200k, 500k)');
      }
      if (serialClean && !serialFormatValid) {
        issues.push(`Số Seri hiện có ${serialClean.length} ký tự (cần đúng 14 ký tự chữ và số)`);
      }
      if (codeClean && !codeFormatValid) {
        issues.push(`Mã Thẻ hiện có ${codeClean.length} ký tự (cần đúng 12 ký tự chữ và số)`);
      }
      return {
        ...base,
        statusCode: 'invalid_format',
        statusLabel: 'Sai định dạng thẻ Battle Ultra Sea',
        severity: 'error',
        summary: `Thông tin thẻ không đúng chuẩn Battle Ultra Sea: ${issues.join('; ')}.`,
        recommendedAction:
          'Kiểm tra lại Số Seri (đúng 14 ký tự chữ & số), Mã Thẻ (đúng 12 ký tự chữ & số) và lưu ý hệ thống chỉ hỗ trợ duy nhất thẻ Battle Ultra Sea (không nhận Viettel, Zing, Garena).',
      };
    }

    return {
      ...base,
      statusCode: 'not_found',
      statusLabel: 'Không tìm thấy thẻ trong hệ thống',
      severity: 'error',
      summary:
        'Không tìm thấy thẻ Battle Ultra Sea nào khớp với Số Seri / Mã Thẻ / Mã đơn bạn vừa nhập. Có thể thẻ thuộc game khác hoặc bị nhập sai ký tự.',
      recommendedAction:
        'Kiểm tra lại Gmail nhận thẻ hoặc mục Thẻ Đã Mua (#/cards). Lưu ý: thẻ chỉ có tác dụng với game Battle Ultra Sea. Nếu bạn chắc chắn đã mua thẻ nhưng không thấy, hãy gửi phiếu hỗ trợ cho Admin.',
    };
  }

  function buildCardSupportSystemInstruction(
    inspection: CardSupportInspection,
    context?: {
      displayName?: string;
      robloxId?: string;
      issueCategory?: string;
      isInitialCheck?: boolean;
    }
  ): string {
    const playerName = context?.displayName?.trim() || 'bạn';
    return `Bạn là Chuyên viên Hỗ Trợ Nạp Thẻ & Thanh Toán chính thức của cổng game BATTLE ULTRA SEA, giao tiếp thân thiện, đồng cảm và hỏi đáp từng bước theo phong cách Roblox Support.

QUY TẮC BẮT BUỘC:
1. Chỉ hỗ trợ duy nhất loại thẻ "Battle Ultra Sea" (Số Seri: 14 ký tự chữ & số, Mã Thẻ: 12 ký tự chữ & số, mệnh giá 10.000đ - 500.000đ). Hệ thống không hỗ trợ Viettel, Zing, Garena.
2. Dựa TUYỆT ĐỐI vào dữ liệu kiểm tra thực tế từ máy chủ bên dưới — KHÔNG được bịa đặt số dư, mệnh giá, trạng thái hay hứa cộng Linh Thạch tự động.
3. Cách trả lời chuẩn phong cách Roblox Support:
   - Xưng hô thân thiện với người chơi ("${playerName}"), phản hồi đúng vấn đề họ vừa nhắn hoặc thắc mắc thay vì chỉ liệt kê thông số khô khan.
   - Trình bày ngắn gọn, dễ hiểu tình trạng thực tế mà máy chủ vừa kiểm tra được (statusCode: ${inspection.statusCode}).
   - Đặt 1-2 câu hỏi kiểm tra/làm rõ cụ thể tùy trường hợp:
     * Nếu statusCode = "missing_input" (chưa có Số Seri/Mã Thẻ/Mã đơn): hỏi rõ họ mua thẻ qua chuyển khoản QR hay được cấp phát, lúc nạp màn hình báo lỗi gì, và nhờ họ gửi Số Seri (14 ký tự), Mã Thẻ (12 ký tự) hoặc Mã đơn (BUS-XXXXXX) ngay vào khung chat để tra cứu trực tiếp.
     * Nếu statusCode = "pending_payment": trấn an đơn đang chờ hệ thống ngân hàng tự động ghi nhận chuyển khoản VietQR (thẻ tự phát hành & gửi Gmail lập tức khi tiền vào, không cần duyệt thủ công), hỏi họ đã chuyển khoản lúc mấy giờ và đúng nội dung mã đơn chưa, gợi ý bấm "Tôi đã chuyển · Kiểm tra ngay" hoặc "Gửi Phiếu Hỗ Trợ Cho Admin" nếu đã chuyển lâu.
     * Nếu statusCode = "valid_unused": báo tin vui thẻ đang hợp lệ và chưa nạp, hỏi họ đã nạp tại mục Thẻ Game (#/cards) hay Cổng Nạp (#/donate) và gặp lỗi gì để hướng dẫn kiểm tra ký tự O/0, I/1 và đúng mệnh giá.
     * Nếu statusCode = "wrong_denomination": chỉ rõ sự chênh lệch giữa mệnh giá họ chọn và mệnh giá thực của thẻ, hướng dẫn chọn lại đúng mệnh giá để nạp thành công ngay.
     * Nếu statusCode = "already_redeemed":
       - Nếu redeemedMatchesCaller = true: xác nhận thẻ đã nạp vào chính tài khoản của họ và thời gian ghi nhận; hỏi xem họ đã tải lại Hồ Sơ để xem biến động Linh Thạch chưa, nếu vẫn thiếu thì hướng dẫn bấm "Gửi Phiếu Hỗ Trợ Cho Admin".
       - Nếu redeemedMatchesCaller = false: cảnh báo nhẹ nhàng giống Roblox Support, hỏi có ai khác từng xem ảnh thẻ/Gmail không và khuyên gửi phiếu hỗ trợ ngay để Chủ sở hữu kiểm tra log.
     * Nếu statusCode = "not_found" / "invalid_format" / "serial_code_mismatch": hỏi lại xem có phải họ nhập nhầm thẻ ngoài hệ thống không và nhắc lại: "${BATTLE_CARD_WARNING}", đồng thời mời kiểm tra lại ảnh thẻ trong Gmail hoặc mục Thẻ Đã Mua.
4. KHÔNG dùng ký tự Markdown như **, __, \`, #; chỉ viết tiếng Việt thuần, xuống dòng tự nhiên và gạch đầu dòng bằng dấu "-".

=== THÔNG TIN NGƯỜI CHƠI & KẾT QUẢ KIỂM TRA THỰC TẾ ===
Người chơi: ${playerName}${context?.robloxId ? ` (ID: ${context.robloxId})` : ''}
Nhóm sự cố đã chọn: ${context?.issueCategory || 'Lỗi nạp thẻ'}
Giai đoạn: ${context?.isInitialCheck ? 'Tiếp nhận & kiểm tra ban đầu' : 'Trò chuyện hỏi đáp tiếp theo'}
${JSON.stringify(inspection, null, 2)}
===========================================================`;
  }

  function buildCardSupportFallbackReply(
    inspection: CardSupportInspection,
    context?: {
      displayName?: string;
      issueCategory?: string;
      isInitialCheck?: boolean;
      userMessage?: string;
    }
  ): string {
    const playerName = context?.displayName?.trim() || 'bạn';
    switch (inspection.statusCode) {
      case 'missing_input':
        return `Chào ${playerName}, mình đã tiếp nhận yêu cầu hỗ trợ về "${context?.issueCategory || 'Lỗi nạp thẻ'}" của bạn.\n\nHiện tại trên hồ sơ chưa có Số Seri, Mã Thẻ hoặc Mã đơn để mình tra cứu trực tiếp trên máy chủ. Để mình kiểm tra chuẩn xác như quy trình hỗ trợ thẻ, bạn cho mình biết thêm:\n- Bạn đã mua thẻ Battle Ultra Sea qua QR lúc nào và đã nhận được ảnh thẻ trong Gmail chưa?\n- Khi bấm nạp trên web màn hình báo lỗi gì, và bạn có thể dán giúp mình Số Seri (14 ký tự), Mã Thẻ (12 ký tự) hoặc Mã đơn (BUS-XXXXXX) vào khung chat này không?`;
      case 'pending_payment':
        return `Chào ${playerName}, mình đã tìm thấy đơn ${inspection.orderCode || ''} trên hệ thống và hiện đơn đang ở trạng thái chờ hệ thống ngân hàng tự động ghi nhận chuyển khoản VietQR (thẻ sẽ phát hành & gửi Gmail lập tức khi tiền vào, không cần duyệt thủ công).\n\nBạn cho mình hỏi bạn đã chuyển khoản vào lúc mấy giờ và có ghi đúng nội dung mã đơn không? Hãy thử bấm "Tôi đã chuyển · Kiểm tra ngay", hoặc nếu đã chuyển lâu hãy bấm nút "Gửi Phiếu Hỗ Trợ Cho Admin" bên dưới để Chủ sở hữu đối chiếu sao kê nhé.`;
      case 'valid_unused':
        return `Chào ${playerName}, mình đã đối chiếu trực tiếp và xác nhận thẻ ${inspection.orderCode || ''} đang hợp lệ và CHƯA ĐƯỢC NẠP.\n\nBạn có thể cho mình biết khi thử nạp ở mục Thẻ Game (#/cards) hay Cổng Nạp (#/donate), hệ thống báo lỗi cụ thể thế nào không? Mình gợi ý kiểm tra kỹ các ký tự dễ nhầm như O/0, I/1 và chọn đúng mệnh giá thẻ nhé.`;
      case 'wrong_denomination':
        return `Chào ${playerName}, thẻ ${inspection.orderCode || ''} của bạn vẫn hợp lệ và chưa nạp, nhưng hệ thống phát hiện bạn đang chọn mệnh giá ${inspection.declaredAmount?.toLocaleString('vi-VN') || 'khác'} VNĐ trong khi mệnh giá thực của thẻ là ${inspection.actualAmount?.toLocaleString('vi-VN') || '—'} VNĐ.\n\nBạn hãy quay lại mục Nạp Thẻ, chọn đúng mệnh giá ${inspection.actualAmount?.toLocaleString('vi-VN') || ''} VNĐ rồi thử nạp lại xem có cộng đủ Linh Thạch chưa nhé. Nếu vẫn báo lỗi, cứ nhắn lại ngay cho mình!`;
      case 'already_redeemed':
        return inspection.redeemedMatchesCaller
          ? `Chào ${playerName}, mình đã kiểm tra và thấy thẻ ${inspection.orderCode || ''} đã được nạp thành công trên chính tài khoản của bạn (${inspection.linhThachCredited ? `+${inspection.linhThachCredited} Linh Thạch` : 'đã ghi nhận duyệt'}).\n\nBạn đã thử tải lại trang Hồ Sơ và xem lại Lịch sử Linh Thạch chưa? Nếu số dư vẫn chưa tăng dù thẻ báo đã nạp, bạn hãy nhắn rõ lại cho mình hoặc bấm "Gửi Phiếu Hỗ Trợ Cho Admin" bên dưới để đối chiếu cộng bù ngay nhé.`
          : `Chào ${playerName}, hệ thống ghi nhận thẻ ${inspection.orderCode || ''} đã được nạp trước đó bởi tài khoản ${inspection.redeemedByMasked || 'khác'}.\n\nCho mình hỏi trước giờ bạn có chia sẻ ảnh thẻ hoặc để lộ quyền truy cập Gmail cho ai khác không? Để bảo vệ quyền lợi, bạn tuyệt đối không chia sẻ thêm mã thẻ và bấm ngay nút "Gửi Phiếu Hỗ Trợ Cho Admin" bên dưới để kiểm tra nhật ký nạp nhé.`;
      case 'serial_code_mismatch':
        return `Chào ${playerName}, hệ thống tìm thấy một phần thông tin thẻ khớp nhưng Số Seri (14 ký tự) và Mã Thẻ (12 ký tự) bạn nhập hiện chưa khớp cùng một thẻ.\n\nBạn kiểm tra lại ảnh thẻ trong Gmail hoặc mục Thẻ Đã Mua xem có nhầm ký tự nào (như 0/O, 1/I) không, rồi dán lại cặp Seri & Mã Thẻ vào đây để mình kiểm tra lại cho bạn nhé.`;
      default:
        return `Chào ${playerName}, mình đã kiểm tra trên hệ thống Battle Ultra Sea nhưng chưa tìm thấy thẻ khớp với thông tin vừa nhập (${inspection.statusLabel}).\n\nBạn cho mình hỏi bạn mua thẻ này ở đâu và đã kiểm tra kỹ từng ký tự trong Gmail nhận thẻ chưa? Lưu ý: ${BATTLE_CARD_WARNING}. Nếu chắc chắn đã mua thẻ Battle Ultra Sea nhưng vẫn không thấy, bạn có thể nhắn lại Mã đơn (BUS-XXXXXX) hoặc bấm "Gửi Phiếu Hỗ Trợ Cho Admin" bên dưới nhé.`;
    }
  }

  function stripMarkdownSymbols(text: string): string {
    return text
      .replace(/\*\*/g, '')
      .replace(/__/g, '')
      .replace(/`/g, '')
      .replace(/^#{1,6}\s+/gm, '')
      .trim();
  }

  async function runCardSupportAiReply(
    inspection: CardSupportInspection,
    input: any,
    context?: {
      displayName?: string;
      robloxId?: string;
      issueCategory?: string;
      isInitialCheck?: boolean;
    }
  ): Promise<{ text: string | null; error: string | null }> {
    const ai = getGeminiClient();
    if (!ai) {
      return {
        text: buildCardSupportFallbackReply(inspection, context),
        error: null,
      };
    }
    try {
      const rawText = await createGeminiInteractionWithRetry(ai, {
        input,
        systemInstruction: buildCardSupportSystemInstruction(inspection, context),
        thinkingLevel: 'low',
      });
      return { text: stripMarkdownSymbols(rawText), error: null };
    } catch (err: any) {
      console.error('Gemini AI card support error:', err);
      if (isTransientGeminiError(err)) {
        return {
          text: buildCardSupportFallbackReply(inspection, context),
          error: null,
        };
      }
      const formatted = formatGeminiApiError(err);
      return { text: buildCardSupportFallbackReply(inspection, context), error: formatted.message };
    }
  }

  app.post('/api/support/ai-card-check', async (req, res) => {
    const auth = getAuthUser(req);
    const {
      serial,
      code,
      orderCode,
      declaredAmount,
      issueCategory,
      description,
      senderEmail,
      displayName,
      robloxId,
    } = req.body || {};

    const extracted = extractCardIdentifiersFromText(String(description || ''));
    const inspection = inspectBattleCardForSupport(
      {
        serial: serial || extracted.serial,
        code: code || extracted.code,
        orderCode: orderCode || extracted.orderCode,
        declaredAmount: declaredAmount ?? extracted.amount,
        callerEmail: String(senderEmail || '').trim().toLowerCase(),
        issueCategory: String(issueCategory || '').trim(),
      },
      auth
    );

    const userPrompt = [
      `Người chơi: ${String(displayName || 'Bạn').trim()}${robloxId ? ` (ID: ${String(robloxId).trim()})` : ''}`,
      `Tình trạng người chơi chọn: ${String(issueCategory || 'Lỗi nạp thẻ').trim()}`,
      `Mô tả chi tiết của người chơi: ${String(description || 'Vui lòng kiểm tra giúp tôi thẻ Battle Ultra Sea này.').trim()}`,
      `Hãy phản hồi thân thiện, tự nhiên như Roblox Support: phân tích đúng kết quả kiểm tra thực tế từ hệ thống ở trên và hỏi thêm 1-2 câu làm rõ nếu cần.`,
    ].join('\n');

    const aiRes = await runCardSupportAiReply(inspection, userPrompt, {
      displayName: String(displayName || '').trim(),
      robloxId: String(robloxId || '').trim(),
      issueCategory: String(issueCategory || '').trim(),
      isInitialCheck: true,
    });
    return res.json({
      ok: true,
      inspection,
      aiReply: aiRes.text,
      aiError: aiRes.error,
      aiAvailable: Boolean(aiRes.text),
    });
  });

  app.post('/api/support/card-ai-request-otp', async (req, res) => {
    const {
      senderEmail,
      serial,
      code,
      orderCode,
      declaredAmount,
      issueCategory,
    } = req.body || {};
    const cleanEmail = String(senderEmail || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return res.status(400).json({ error: 'Vui lòng cung cấp Gmail hợp lệ để nhận mã OTP xác thực.' });
    }
    const otp = Math.floor(100000 + Math.random() * 900000).toString();
    const salt = crypto.randomBytes(16).toString('hex');
    const otpDigest = computeOtpDigest(otp, salt);
    const otpToken = signStatelessToken(
      'card-ai-otp',
      {
        gmail: cleanEmail,
        serial: String(serial || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 14),
        code: String(code || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12),
        orderCode: String(orderCode || '').trim().toUpperCase(),
        declaredAmount: declaredAmount ?? null,
        issueCategory: String(issueCategory || 'Lỗi nạp thẻ').trim().slice(0, 120),
        salt,
        otpDigest,
      },
      15 * 60 * 1000
    );
    const mailRes = await sendOtpEmail(
      cleanEmail,
      'Mã OTP Xác Thực Phiếu Hỗ Trợ Lỗi Nạp Thẻ BATTLE ULTRA SEA',
      otp,
      `Trợ Lý AI đang xác thực Gmail ${cleanEmail} trước khi gửi phiếu hỗ trợ "${String(issueCategory || 'Lỗi nạp thẻ').trim()}".`
    );
    if (mailRes.configured && !mailRes.sent) {
      return res.status(502).json({
        error: mailRes.error || 'Không thể gửi mã OTP tới Gmail. Vui lòng kiểm tra cấu hình SMTP.',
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

  app.post('/api/support/ai-card-chat', async (req, res) => {
    const auth = getAuthUser(req);
    const {
      history,
      message,
      serial,
      code,
      orderCode,
      declaredAmount,
      issueCategory,
      senderEmail,
      displayName,
      robloxId,
      description,
      otpToken,
      ticketLocked,
    } = req.body || {};

    if (ticketLocked) {
      return res.status(409).json({
        error: 'Phiên hỗ trợ lỗi nạp thẻ đã hoàn tất và khóa lại. Vui lòng đánh giá hoặc mở phiên mới.',
      });
    }

    const cleanMessage = String(message || '').trim();
    if (!cleanMessage) {
      return res.status(400).json({ error: 'Vui lòng nhập nội dung câu hỏi hoặc thông tin thẻ.' });
    }

    const emailMatch = cleanMessage.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
    const cleanEmail = String(senderEmail || (emailMatch ? emailMatch[0] : '')).trim().toLowerCase();
    const extracted = extractCardIdentifiersFromText(cleanMessage);
    const nextSerial = extracted.serial || String(serial || '');
    const nextCode = extracted.code || String(code || '');
    const nextOrderCode = extracted.orderCode || String(orderCode || '');
    const nextAmount = extracted.amount ?? declaredAmount;

    // 1. Verify OTP if user enters a 6-digit code in chat while OTP is pending
    const digitsOnly = cleanMessage.replace(/\D/g, '');
    const sixDigitMatch =
      digitsOnly.length === 6 ? digitsOnly : cleanMessage.match(/\b\d{6}\b/)?.[0] || '';
    if (otpToken && sixDigitMatch && sixDigitMatch.length === 6) {
      const record = verifyStatelessToken<{
        kind: string;
        jti: string;
        exp: number;
        gmail: string;
        serial: string;
        code: string;
        orderCode: string;
        declaredAmount: number | null;
        issueCategory: string;
        salt: string;
        otpDigest: string;
      }>('card-ai-otp', otpToken);

      if (!record || !verifyOtpDigest(sixDigitMatch, record.salt, record.otpDigest)) {
        return res.json({
          ok: true,
          verified: false,
          otpFailed: true,
          aiReply: `Mã OTP "${sixDigitMatch}" bạn vừa nhập không chính xác hoặc đã hết hạn. Bạn vui lòng kiểm tra lại Gmail (${record?.gmail || cleanEmail || 'của bạn'}) rồi nhập lại 6 chữ số đúng vào khung chat này nhé!`,
        });
      }

      markJtiUsed(record.jti, record.exp);

      const finalSerial = record.serial || nextSerial;
      const finalCode = record.code || nextCode;
      const finalOrderCode = record.orderCode || nextOrderCode;
      const finalAmount = record.declaredAmount ?? nextAmount;
      const inspection = inspectBattleCardForSupport(
        {
          serial: finalSerial,
          code: finalCode,
          orderCode: finalOrderCode,
          declaredAmount: finalAmount,
          callerEmail: record.gmail,
          issueCategory: record.issueCategory || String(issueCategory || 'Lỗi nạp thẻ'),
        },
        auth
      );

      const transcriptSummary = Array.isArray(history)
        ? history
            .slice(-14)
            .filter((item: any) => item && typeof item.text === 'string')
            .map((item: any) => `${item.role === 'assistant' ? 'AI' : 'Người chơi'}: ${String(item.text).trim().slice(0, 400)}`)
            .join('\n')
        : '';
      const lastAiText = Array.isArray(history)
        ? [...history].reverse().find((m: any) => m && m.role === 'assistant' && typeof m.text === 'string')?.text || ''
        : '';

      const extraHtmlBlock = `
        <div style="background:#0d1e36;border:1px solid #334155;border-radius:10px;padding:14px;margin:14px 0;font-size:13px;">
          <div style="color:#38bdf8;font-weight:bold;margin-bottom:6px;">KẾT QUẢ KIỂM TRA THẺ: ${escapeHtml(inspection.statusLabel)}</div>
          <div><strong>Đơn hàng:</strong> ${escapeHtml(inspection.orderCode || '—')}</div>
          <div><strong>SỐ SERI (14 ký tự):</strong> ${escapeHtml(finalSerial || '—')}</div>
          <div><strong>MÃ THẺ (đã ẩn):</strong> ${escapeHtml(maskCardCode(finalCode) || '—')}</div>
          <div><strong>Mệnh giá khai / thực:</strong> ${inspection.declaredAmount ? inspection.declaredAmount.toLocaleString('vi-VN') + 'đ' : '—'} / ${inspection.actualAmount ? inspection.actualAmount.toLocaleString('vi-VN') + 'đ' : '—'}</div>
          <div style="margin-top:8px;color:#e2e8f0;">${escapeHtml(inspection.summary)}</div>
        </div>
        <div style="margin-top:12px;padding:10px;background:#450a0a;border:1px solid #ef4444;border-radius:8px;font-size:12px;color:#fecaca;font-weight:bold;">
          ${escapeHtml(BATTLE_CARD_WARNING)}
        </div>
      `;

      const mailRes = await dispatchSupportTicketEmails({
        source: 'ai_card',
        displayName: String(displayName || '').trim() || 'Người chơi',
        robloxId: String(robloxId || '').trim(),
        playerEmail: record.gmail,
        supportType: `Lỗi nạp thẻ · ${record.issueCategory || 'Battle Ultra Sea'}`,
        issueType: inspection.statusLabel,
        description: String(description || cleanMessage).trim().slice(0, 1500),
        transcriptSummary,
        extraHtmlBlock,
        extraTextBlock: `Kết quả kiểm tra thẻ: ${inspection.statusLabel} | Seri: ${finalSerial || '—'} | Đơn: ${inspection.orderCode || '—'}`,
      });

      const tickets = readJson<CardSupportTicketRecord[]>('card-support-tickets.json', []);
      const newTicket: CardSupportTicketRecord = {
        id: crypto.randomUUID(),
        ticketCode: mailRes.ticketCode,
        displayName: String(displayName || '').trim().slice(0, 80) || 'Người chơi',
        robloxId: String(robloxId || '').trim().slice(0, 80) || '—',
        senderEmail: record.gmail,
        issueCategory: String(record.issueCategory || issueCategory || 'Lỗi nạp thẻ').trim().slice(0, 120),
        description: String(description || cleanMessage).trim().slice(0, 1500),
        declaredAmount: inspection.declaredAmount,
        serial: String(finalSerial || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 14),
        codeMasked: maskCardCode(finalCode),
        orderCode: inspection.orderCode,
        inspection,
        aiSummary: String(lastAiText || '').trim().slice(0, 1500) || null,
        status: 'open',
        emailDispatched: mailRes.emailDispatched,
        createdAt: new Date().toISOString(),
      };
      tickets.unshift(newTicket);
      writeJson('card-support-tickets.json', tickets);

      const ratingToken = signAiRatingToken({
        ticketCode: mailRes.ticketCode,
        source: 'ai_card',
        senderEmail: record.gmail,
      });

      const emailNotice = mailRes.emailDispatched
        ? `Chúng tôi đã gửi phiếu hỗ trợ ${mailRes.ticketCode} kèm kết quả kiểm tra thẻ đến Gmail ${record.gmail} và bộ phận hỗ trợ.`
        : mailRes.smtpConfigured
        ? `Đã lưu phiếu hỗ trợ ${mailRes.ticketCode} trên hệ thống (gửi Gmail tạm gián đoạn, Admin sẽ kiểm tra trực tiếp).`
        : `Đã tạo phiếu hỗ trợ ${mailRes.ticketCode} cho Gmail ${record.gmail} (máy chủ chưa bật SMTP gửi thư ngoài).`;

      return res.json({
        ok: true,
        verified: true,
        chatLocked: true,
        inspection,
        ticketCode: mailRes.ticketCode,
        ticket: newTicket,
        emailDispatched: mailRes.emailDispatched,
        adminEmailSent: mailRes.adminEmailSent,
        playerEmailSent: mailRes.playerEmailSent,
        smtpConfigured: mailRes.smtpConfigured,
        ratingToken,
        aiReply: `Xác thực OTP thành công!\n\n${emailNotice}\n\nPhiên trò chuyện này đã được khóa lại. Bạn vui lòng đánh giá trải nghiệm hỗ trợ AI ở khung bên dưới giúp mình nhé!`,
      });
    }

    const inspection = inspectBattleCardForSupport(
      {
        serial: nextSerial,
        code: nextCode,
        orderCode: nextOrderCode,
        declaredAmount: nextAmount,
        callerEmail: cleanEmail,
        issueCategory: String(issueCategory || '').trim(),
      },
      auth
    );

    const safeHistory = Array.isArray(history)
      ? history
          .filter((h: any) => h && (h.role === 'user' || h.role === 'assistant') && typeof h.text === 'string')
          .slice(-10)
          .map((h: any) => ({
            type: h.role === 'assistant' ? 'model_output' : 'user_input',
            content: [{ type: 'text', text: String(h.text).slice(0, 1200) }],
          }))
      : [];

    const chatInput = [
      ...safeHistory,
      {
        type: 'user_input',
        content: [{ type: 'text', text: cleanMessage.slice(0, 1200) }],
      },
    ];

    const aiRes = await runCardSupportAiReply(inspection, chatInput, {
      displayName: String(displayName || '').trim(),
      robloxId: String(robloxId || '').trim(),
      issueCategory: String(issueCategory || '').trim(),
      isInitialCheck: false,
    });

    const userTurnsCount = Array.isArray(history)
      ? history.filter((h: any) => h && h.role === 'user').length + 1
      : 1;
    const hasValidGmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail);
    const wantsResendOtp =
      Boolean(otpToken) &&
      /(gửi\s*lại|chưa\s*nhận|không\s*thấy\s*(mã|thư|mail)|hết\s*hạn)/i.test(cleanMessage);
    const explicitTicketOrOtpIntent =
      /(gửi\s*phiếu|lập\s*phiếu|gửi\s*admin|nhờ\s*admin|gửi\s*otp|xác\s*thực|xác\s*minh|ok\s*gửi|đồng\s*ý|tiếp\s*tục\s*gửi|báo\s*admin)/i.test(
        cleanMessage
      );
    const hasCollectedEnoughCardInfo =
      hasValidGmail &&
      (explicitTicketOrOtpIntent ||
        (userTurnsCount >= 2 &&
          (inspection.statusCode !== 'missing_input' || Boolean(String(description || '').trim()))));

    let replyText = aiRes.text || '';
    let dispatchedOtp: { otpToken: string; mockOtp?: string; emailSent: boolean; smtpConfigured: boolean } | undefined;

    if (hasValidGmail && (wantsResendOtp || (!otpToken && hasCollectedEnoughCardInfo))) {
      const otp = Math.floor(100000 + Math.random() * 900000).toString();
      const salt = crypto.randomBytes(16).toString('hex');
      const otpDigest = computeOtpDigest(otp, salt);
      const nextOtpToken = signStatelessToken(
        'card-ai-otp',
        {
          gmail: cleanEmail,
          serial: String(nextSerial || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 14),
          code: String(nextCode || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12),
          orderCode: String(nextOrderCode || '').trim().toUpperCase(),
          declaredAmount: nextAmount ?? null,
          issueCategory: String(issueCategory || 'Lỗi nạp thẻ').trim().slice(0, 120),
          salt,
          otpDigest,
        },
        15 * 60 * 1000
      );
      const mailRes = await sendOtpEmail(
        cleanEmail,
        'Mã OTP Xác Thực Phiếu Hỗ Trợ Lỗi Nạp Thẻ BATTLE ULTRA SEA',
        otp,
        `Trợ Lý AI đang xác thực Gmail ${cleanEmail} để gửi phiếu hỗ trợ "${String(issueCategory || 'Lỗi nạp thẻ').trim()}" (${inspection.statusLabel}).`
      );
      if (!mailRes.configured || mailRes.sent) {
        dispatchedOtp = {
          otpToken: nextOtpToken,
          emailSent: mailRes.sent,
          smtpConfigured: mailRes.configured,
          ...(mailRes.sent ? {} : { mockOtp: otp }),
        };
        replyText = `${replyText ? `${replyText}\n\n` : ''}Mình đã thu thập đủ thông tin cần thiết để lập phiếu hỗ trợ. Để xác thực chính chủ, mình vừa gửi mã OTP 6 chữ số tới Gmail ${cleanEmail}.${dispatchedOtp.mockOtp ? ` (Do máy chủ chưa bật SMTP ngoài: Mã OTP thử nghiệm là ${dispatchedOtp.mockOtp}).` : ''} Bạn hãy nhập 6 chữ số đó trực tiếp vào khung chat này để mình gửi phiếu hỗ trợ đến Gmail nhé!`;
      }
    }

    return res.json({
      ok: true,
      inspection,
      extracted: { ...extracted, ...(emailMatch ? { email: cleanEmail } : {}) },
      aiReply: replyText || null,
      aiError: aiRes.error,
      aiAvailable: Boolean(replyText),
      ...(dispatchedOtp
        ? {
            otpDispatched: true,
            otpToken: dispatchedOtp.otpToken,
            emailSent: dispatchedOtp.emailSent,
            smtpConfigured: dispatchedOtp.smtpConfigured,
            ...(dispatchedOtp.mockOtp ? { mockOtp: dispatchedOtp.mockOtp } : {}),
          }
        : {}),
    });
  });

  app.post('/api/support/card-ticket', async (req, res) => {
    const auth = getAuthUser(req);
    const {
      displayName,
      robloxId,
      senderEmail,
      issueCategory,
      description,
      serial,
      code,
      orderCode,
      declaredAmount,
      aiSummary,
      otp,
      otpToken,
    } = req.body || {};

    let cleanEmail = String(senderEmail || '').trim().toLowerCase();
    if (otpToken) {
      const cleanOtp = String(otp || '').replace(/\D/g, '').trim();
      const record =
        typeof otpToken === 'string'
          ? verifyStatelessToken<{
              kind: string;
              jti: string;
              exp: number;
              gmail: string;
              salt: string;
              otpDigest: string;
            }>('card-ai-otp', otpToken)
          : null;
      if (!record || !verifyOtpDigest(cleanOtp, record.salt, record.otpDigest)) {
        return res.status(400).json({ error: 'Mã OTP không chính xác hoặc đã hết hạn.' });
      }
      cleanEmail = record.gmail;
      markJtiUsed(record.jti, record.exp);
    }

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return res.status(400).json({ error: 'Vui lòng nhập Gmail hợp lệ để nhận phản hồi hỗ trợ.' });
    }
    const cleanDesc = String(description || '').trim();
    if (!cleanDesc) {
      return res.status(400).json({ error: 'Vui lòng nhập mô tả chi tiết lỗi nạp thẻ.' });
    }

    const inspection = inspectBattleCardForSupport(
      {
        serial: String(serial || ''),
        code: String(code || ''),
        orderCode: String(orderCode || ''),
        declaredAmount,
        callerEmail: cleanEmail,
        issueCategory: String(issueCategory || ''),
      },
      auth
    );

    const cleanSerial = String(serial || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 14);
    const extraHtmlBlock = `
      <div style="background:#0d1e36;border:1px solid #334155;border-radius:10px;padding:14px;margin:14px 0;font-size:13px;">
        <div style="color:#38bdf8;font-weight:bold;margin-bottom:6px;">KẾT QUẢ AI & HỆ THỐNG KIỂM TRA THẺ: ${escapeHtml(inspection.statusLabel)}</div>
        <div><strong>Đơn hàng:</strong> ${escapeHtml(inspection.orderCode || '—')}</div>
        <div><strong>SỐ SERI (14 ký tự):</strong> ${escapeHtml(cleanSerial || '—')}</div>
        <div><strong>MÃ THẺ (đã ẩn bảo mật):</strong> ${escapeHtml(maskCardCode(String(code || '')) || '—')}</div>
        <div><strong>Mệnh giá khai / thực:</strong> ${inspection.declaredAmount ? inspection.declaredAmount.toLocaleString('vi-VN') + 'đ' : '—'} / ${inspection.actualAmount ? inspection.actualAmount.toLocaleString('vi-VN') + 'đ' : '—'}</div>
        <div style="margin-top:8px;color:#e2e8f0;">${escapeHtml(inspection.summary)}</div>
      </div>
      <div style="margin-top:14px;padding:10px;background:#450a0a;border:1px solid #ef4444;border-radius:8px;font-size:12px;color:#fecaca;font-weight:bold;">
        ${escapeHtml(BATTLE_CARD_WARNING)}
      </div>
    `;

    const mailRes = await dispatchSupportTicketEmails({
      source: 'ai_card',
      displayName: String(displayName || '').trim().slice(0, 80) || 'Người chơi',
      robloxId: String(robloxId || '').trim().slice(0, 80) || '—',
      playerEmail: cleanEmail,
      supportType: `Lỗi nạp thẻ · ${String(issueCategory || 'Battle Ultra Sea').trim()}`,
      issueType: inspection.statusLabel,
      description: cleanDesc.slice(0, 1500),
      transcriptSummary: String(aiSummary || '').trim().slice(0, 1500),
      extraHtmlBlock,
      extraTextBlock: `Kết quả kiểm tra thẻ: ${inspection.statusLabel} | Seri: ${cleanSerial || '—'} | Đơn: ${inspection.orderCode || '—'}`,
    });

    const tickets = readJson<CardSupportTicketRecord[]>('card-support-tickets.json', []);
    const newTicket: CardSupportTicketRecord = {
      id: crypto.randomUUID(),
      ticketCode: mailRes.ticketCode,
      displayName: String(displayName || '').trim().slice(0, 80) || 'Người chơi',
      robloxId: String(robloxId || '').trim().slice(0, 80) || '—',
      senderEmail: cleanEmail,
      issueCategory: String(issueCategory || 'Lỗi nạp thẻ').trim().slice(0, 120),
      description: cleanDesc.slice(0, 1500),
      declaredAmount: inspection.declaredAmount,
      serial: cleanSerial,
      codeMasked: maskCardCode(String(code || '')),
      orderCode: inspection.orderCode,
      inspection,
      aiSummary: String(aiSummary || '').trim().slice(0, 1500) || null,
      status: 'open',
      emailDispatched: mailRes.emailDispatched,
      createdAt: new Date().toISOString(),
    };

    tickets.unshift(newTicket);
    writeJson('card-support-tickets.json', tickets);

    const ratingToken = signAiRatingToken({
      ticketCode: mailRes.ticketCode,
      source: 'ai_card',
      senderEmail: cleanEmail,
    });

    return res.json({
      ok: true,
      ticketCode: mailRes.ticketCode,
      ticket: newTicket,
      emailDispatched: mailRes.emailDispatched,
      adminEmailSent: mailRes.adminEmailSent,
      playerEmailSent: mailRes.playerEmailSent,
      smtpConfigured: mailRes.smtpConfigured,
      chatLocked: true,
      ratingToken,
    });
  });

  app.get('/api/admin/card-support-tickets', (req, res) => {
    const auth = getAuthUser(req);
    if (!auth || !isAdminUser(auth.user)) {
      return res.status(403).json({ error: 'Chỉ Owner và Admin mới có quyền xem phiếu lỗi nạp thẻ.' });
    }
    const tickets = readJson<CardSupportTicketRecord[]>('card-support-tickets.json', []);
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    return res.json({ ok: true, tickets });
  });

  app.post('/api/admin/card-support-tickets/:id/resolve', (req, res) => {
    const auth = getAuthUser(req);
    if (!auth || !isAdminUser(auth.user)) {
      return res.status(403).json({ error: 'Chỉ Owner và Admin mới có quyền xử lý phiếu lỗi nạp thẻ.' });
    }
    const id = String(req.params.id || '').trim();
    const tickets = readJson<CardSupportTicketRecord[]>('card-support-tickets.json', []);
    const idx = tickets.findIndex((t) => t.id === id);
    if (idx === -1) {
      return res.status(404).json({ error: 'Không tìm thấy phiếu lỗi nạp thẻ.' });
    }
    tickets[idx] = {
      ...tickets[idx],
      status: 'resolved',
      resolutionNote: String(req.body?.note || '').trim().slice(0, 300) || 'Đã xử lý.',
      resolvedBy: auth.user.identifier,
      resolvedAt: new Date().toISOString(),
    };
    writeJson('card-support-tickets.json', tickets);
    return res.json({ ok: true, ticket: tickets[idx] });
  });

  // Live denomination auto-detection lookup: requires BOTH 14-char Serial AND 12-char Code
  app.post('/api/battle-cards/lookup', async (req, res) => {
    const auth = getAuthUser(req);
    if (!auth) {
      return res.status(401).json({ error: 'Vui lòng đăng nhập để kiểm tra mệnh giá thẻ.' });
    }
    await ensureRemoteKvHydrated(true);
    const cleanSerial = String(req.body?.serial || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    const cleanCode = String(req.body?.pin || req.body?.code || '')
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '');

    if (!/^[A-Z0-9]{14}$/.test(cleanSerial) || !/^[A-Z0-9]{12}$/.test(cleanCode)) {
      return res.status(400).json({
        found: false,
        error: 'Cần nhập đủ 14 ký tự Số Seri và 12 ký tự Mã Thẻ để tự nhận diện mệnh giá.',
      });
    }

    const battleCards = readJson<BattleUltraSeaCardRecord[]>('battle-cards.json', []);
    const matched = battleCards.find(
      (c) =>
        String(c.serial || '').toUpperCase() === cleanSerial &&
        String(c.code || '').toUpperCase() === cleanCode
    );

    if (!matched) {
      return res.json({
        ok: true,
        found: false,
        error: 'Không tìm thấy thẻ Battle Ultra Sea khớp với Số Seri và Mã Thẻ này.',
      });
    }

    const actualAmount = Number(matched.amount || 0);
    const linhThachValue = matched.isTestCard ? 0 : Math.floor((actualAmount * 15) / 10000);

    return res.json({
      ok: true,
      found: true,
      card: {
        amount: actualAmount,
        linhThachValue,
        isTestCard: Boolean(matched.isTestCard),
        orderCode: matched.orderCode,
        status: matched.status,
      },
    });
  });

  // Card Recharge endpoint: ONLY accepts issued Battle Ultra Sea cards (14-char serial, 12-char code)
  // Automatically detects the EXACT purchased denomination from the card record.
  app.post('/api/donate/card', async (req, res) => {
    const auth = getAuthUser(req);
    if (!auth) {
      return res.status(401).json({
        error: 'Bạn cần đăng nhập để nạp thẻ Battle Ultra Sea và cộng Linh Thạch vào tài khoản.',
      });
    }
    await ensureRemoteKvHydrated(true);
    const { cardType, amount, serial, pin } = req.body || {};
    const cleanSerial = String(serial || '').trim().toUpperCase().replace(/\s+/g, '');
    const cleanPin = String(pin || '').trim().toUpperCase().replace(/\s+/g, '');
    const parsedAttemptAmount =
      amount !== undefined && amount !== null && amount !== '' && Number.isFinite(Number(amount))
        ? Math.floor(Number(amount))
        : 0;

    const normalizedType = normalizeBattleCardType(String(cardType || BATTLE_CARD_TYPE_LABEL));
    if (!normalizedType) {
      const errMsg =
        'Hệ thống hiện chỉ hỗ trợ duy nhất thẻ Battle Ultra Sea (đã ngừng hỗ trợ Viettel, Zing, Garena).';
      recordFailedCardAttempt({
        user: auth.user,
        cardType: String(cardType || '').trim().toUpperCase() || BATTLE_CARD_TYPE_LABEL,
        declaredAmount: parsedAttemptAmount,
        serial: cleanSerial,
        pin: cleanPin,
        reason: errMsg,
        assessment: 'invalid',
      });
      return res.status(400).json({ error: errMsg });
    }

    if (!/^[A-Z0-9]{14}$/.test(cleanSerial)) {
      const errMsg = `Số seri thẻ Battle Ultra Sea phải gồm đúng 14 ký tự chữ và số (hiện có ${cleanSerial.length} ký tự).`;
      recordFailedCardAttempt({
        user: auth.user,
        declaredAmount: parsedAttemptAmount,
        serial: cleanSerial,
        pin: cleanPin,
        reason: errMsg,
        assessment: 'invalid',
      });
      return res.status(400).json({ error: errMsg });
    }
    if (!/^[A-Z0-9]{12}$/.test(cleanPin)) {
      const errMsg = `Mã thẻ Battle Ultra Sea phải gồm đúng 12 ký tự chữ và số (hiện có ${cleanPin.length} ký tự).`;
      recordFailedCardAttempt({
        user: auth.user,
        declaredAmount: parsedAttemptAmount,
        serial: cleanSerial,
        pin: cleanPin,
        reason: errMsg,
        assessment: 'invalid',
      });
      return res.status(400).json({ error: errMsg });
    }

    const battleCards = readJson<BattleUltraSeaCardRecord[]>('battle-cards.json', []);
    const matchedIdx = battleCards.findIndex(
      (c) =>
        String(c.serial || '').toUpperCase() === cleanSerial &&
        String(c.code || '').toUpperCase() === cleanPin
    );

    if (matchedIdx === -1) {
      const errMsg =
        'Mã thẻ hoặc Số seri Battle Ultra Sea không tồn tại hoặc chưa được phát hành. Vui lòng kiểm tra lại đúng 14 ký tự Số Seri và 12 ký tự Mã Thẻ.';
      recordFailedCardAttempt({
        user: auth.user,
        declaredAmount: parsedAttemptAmount,
        serial: cleanSerial,
        pin: cleanPin,
        reason: errMsg,
        assessment: 'invalid',
        formatValid: true,
      });
      return res.status(400).json({ error: errMsg });
    }

    const matchedCard = battleCards[matchedIdx];
    if (matchedCard.status === 'redeemed') {
      const errMsg = 'Thẻ Battle Ultra Sea này đã được nạp trước đó.';
      recordFailedCardAttempt({
        user: auth.user,
        declaredAmount: Number(matchedCard.amount || parsedAttemptAmount),
        serial: cleanSerial,
        pin: cleanPin,
        reason: errMsg,
        assessment: 'duplicate',
        formatValid: true,
        duplicateDetected: true,
      });
      return res.status(400).json({ error: errMsg });
    }
    if (matchedCard.status !== 'issued') {
      const errMsg = 'Thẻ Battle Ultra Sea này chưa thanh toán hoặc đã bị hủy / thu hồi.';
      recordFailedCardAttempt({
        user: auth.user,
        declaredAmount: Number(matchedCard.amount || parsedAttemptAmount),
        serial: cleanSerial,
        pin: cleanPin,
        reason: errMsg,
        assessment: 'invalid',
        formatValid: true,
      });
      return res.status(400).json({ error: errMsg });
    }

    // Authoritative purchased denomination automatically detected from the issued card record
    const actualAmount = Number(matchedCard.amount || 0);
    const parsedRequestedAmount =
      amount !== undefined && amount !== null && amount !== '' && Number.isFinite(Number(amount))
        ? Math.floor(Number(amount))
        : null;
    const declaredAmount = parsedRequestedAmount !== null ? parsedRequestedAmount : actualAmount;
    const autoCorrectedAmount =
      parsedRequestedAmount !== null && parsedRequestedAmount !== actualAmount;

    const cards = readJson<any[]>('card-recharges.json', []);
    const alreadyLogged = cards.some(
      (c) =>
        c.status !== 'rejected' &&
        (String(c.serial || '').toUpperCase() === cleanSerial ||
          String(c.pin || '').toUpperCase() === cleanPin)
    );
    if (alreadyLogged) {
      const errMsg = 'Thẻ Battle Ultra Sea này đã được gửi / sử dụng trên hệ thống.';
      recordFailedCardAttempt({
        user: auth.user,
        declaredAmount: actualAmount || parsedAttemptAmount,
        serial: cleanSerial,
        pin: cleanPin,
        reason: errMsg,
        assessment: 'duplicate',
        formatValid: true,
        duplicateDetected: true,
      });
      return res.status(400).json({ error: errMsg });
    }

    const nowIso = new Date().toISOString();
    const profiles = readJson<Record<string, any>>('user-profiles.json', {});
    const pKey = resolveRecordKey(profiles, `${auth.user.authType}:${auth.user.identifier}`);
    const userDisplayName =
      String(profiles[pKey]?.displayName || '').trim() || auth.user.identifier;
    const linhThachAmount = matchedCard.isTestCard ? 0 : Math.floor((actualAmount * 15) / 10000);
    const cardId = crypto.randomUUID();
    const formattedMoney = matchedCard.isTestCard
      ? '0 VNĐ (Thẻ Test Owner)'
      : `${actualAmount.toLocaleString('vi-VN')} VNĐ`;

    const portalState = readJson<any>('portal-state.json', {});
    const autoApproveValid = portalState.cardAutoApproveValid !== false;

    if (!autoApproveValid && !getCardGatewayConfig()) {
      const pendingRecord = {
        id: cardId,
        cardType: BATTLE_CARD_TYPE_LABEL,
        declaredAmount: actualAmount,
        actualAmount,
        linhThachAmount,
        serial: cleanSerial,
        pin: cleanPin,
        userIdentifier: auth.user.identifier,
        userAuthType: auth.user.authType,
        userDisplayName,
        status: 'pending',
        validationCheck: {
          formatValid: true,
          duplicateDetected: false,
          usableAssessment: 'valid_format' as const,
          detail: `Thẻ Battle Ultra Sea hợp lệ (${matchedCard.orderCode} · ${formattedMoney}) — đang chờ Owner duyệt.`,
        },
        checkedAt: nowIso,
        checkedBy: 'Hệ Thống Battle Ultra Sea',
        createdAt: nowIso,
        processedAt: null,
        processedBy: null,
      };
      cards.unshift(pendingRecord);
      writeJson('card-recharges.json', cards);
      void sendOwnerNewCardAlertEmail(pendingRecord);

      return res.json({
        ok: true,
        pending: true,
        autoApproved: false,
        autoDetectedAmount: actualAmount,
        autoCorrectedAmount,
        message: `Thẻ Battle Ultra Sea ${formattedMoney} hợp lệ và đang chờ Owner duyệt cộng +${linhThachAmount} Linh Thạch.`,
        profile: getOrBuildProfile(auth.user),
        card: {
          ...pendingRecord,
          pin: cleanPin.slice(0, 3) + '******' + cleanPin.slice(-3),
        },
      });
    }

    const noteText = matchedCard.isTestCard
      ? `Đã tự nhận diện & nạp Test ${BATTLE_CARD_TYPE_LABEL} ${formattedMoney} (${matchedCard.orderCode}) — +0 Linh Thạch`
      : autoCorrectedAmount
      ? `Đã tự nhận diện đúng mệnh giá mua ${formattedMoney} (${BATTLE_CARD_TYPE_LABEL}) và cộng vào tài khoản +${linhThachAmount} Linh Thạch`
      : `Đã Nạp ${BATTLE_CARD_TYPE_LABEL} ${formattedMoney} Đã Cộng Vào Tài Khoản +${linhThachAmount} Linh Thạch`;

    // Mark Battle Ultra Sea card redeemed atomically first to prevent double-spend
    battleCards[matchedIdx] = {
      ...matchedCard,
      status: 'redeemed',
      redeemedAt: nowIso,
      redeemedBy: auth.user.identifier,
      redeemedAuthType: auth.user.authType,
    };
    writeJson('battle-cards.json', battleCards);

    // Credit Linh Thạch
    if (!profiles[pKey]) {
      profiles[pKey] = getOrBuildProfile(auth.user);
    }
    if (!profiles[pKey].linhThachInf) {
      const curExact = safeBigInt(profiles[pKey].linhThachExact || profiles[pKey].linhThach || 0);
      const nextExact = curExact + BigInt(linhThachAmount);
      profiles[pKey].linhThachExact = nextExact.toString();
      profiles[pKey].linhThach = Number(nextExact);
      writeJson('user-profiles.json', profiles);
    }

    const txs = readJson<any[]>('linh-thach-transactions.json', []);
    txs.unshift({
      id: crypto.randomUUID(),
      type: 'card_recharge',
      cardType: BATTLE_CARD_TYPE_LABEL,
      cardAmount: actualAmount,
      amount: linhThachAmount,
      amountExact: linhThachAmount.toString(),
      senderIdentifier: 'Hệ Thống',
      senderAuthType: 'system',
      recipientIdentifier: auth.user.identifier,
      recipientAuthType: auth.user.authType,
      note: noteText,
      serial: cleanSerial.slice(0, 4) + '**********',
      createdAt: nowIso,
    });
    writeJson('linh-thach-transactions.json', txs);

    const rechargeRecord = {
      id: cardId,
      cardType: BATTLE_CARD_TYPE_LABEL,
      declaredAmount,
      actualAmount,
      linhThachAmount,
      serial: cleanSerial,
      pin: cleanPin,
      userIdentifier: auth.user.identifier,
      userAuthType: auth.user.authType,
      userDisplayName,
      status: 'approved',
      validationCheck: {
        formatValid: true,
        duplicateDetected: false,
        usableAssessment: 'valid_format' as const,
        detail: `Thẻ Battle Ultra Sea hợp lệ (${matchedCard.orderCode}) — tự nhận diện đúng mệnh giá ${formattedMoney}.`,
      },
      verifiedNote: noteText,
      checkedAt: nowIso,
      checkedBy: 'Hệ Thống Battle Ultra Sea',
      createdAt: nowIso,
      processedAt: nowIso,
      processedBy: 'Hệ Thống Battle Ultra Sea',
    };
    cards.unshift(rechargeRecord);
    writeJson('card-recharges.json', cards);

    return res.json({
      ok: true,
      pending: false,
      autoApproved: true,
      autoDetectedAmount: actualAmount,
      autoCorrectedAmount,
      message: noteText,
      profile: getOrBuildProfile(auth.user),
      card: {
        ...rechargeRecord,
        pin: cleanPin.slice(0, 3) + '******' + cleanPin.slice(-3),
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
      target.id,
      { allowSelfApproved: target.status === 'approved' }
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

    const battleCards = readJson<BattleUltraSeaCardRecord[]>('battle-cards.json', []);
    const cleanSerial = String(target.serial || '').trim().toUpperCase();
    const cleanPin = String(target.pin || '').trim().toUpperCase();
    const bcIdx = battleCards.findIndex(
      (c) =>
        String(c.serial || '').trim().toUpperCase() === cleanSerial &&
        String(c.code || '').trim().toUpperCase() === cleanPin
    );
    if (bcIdx !== -1) {
      battleCards[bcIdx] = {
        ...battleCards[bcIdx],
        status: 'revoked',
        note: reason.slice(0, 200),
      };
      writeJson('battle-cards.json', battleCards);
    }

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
        linhThachUnlocked: true,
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
