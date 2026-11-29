import 'dotenv/config';
import crypto from 'crypto';
import express from 'express';
import fs from 'fs';
import nodemailer, { type SendMailOptions } from 'nodemailer';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import type {
  AuthProviderType,
  AuthUser,
  GiftCodeRow,
  LinhThachTransaction,
  PortalState,
  UserProfile,
  UserRole,
  WebReview,
} from '../src/types.ts';
import {
  formatLinhThachCompact,
  formatLinhThachFull,
  getProfileLinhThachBigInt,
  MAX_FINITE_LINH_THACH_BIGINT,
  parseLinhThachValue,
} from '../src/lib/linhThach.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const IS_SERVERLESS = Boolean(
  process.env.VERCEL ||
    process.env.VERCEL_ENV ||
    process.env.AWS_LAMBDA_FUNCTION_NAME
);

function resolveSeedDataDir(): string {
  const candidates = [
    path.resolve(process.cwd(), 'data'),
    path.resolve(__dirname, '..', 'data'),
    path.resolve(__dirname, 'data'),
  ];
  for (const dir of candidates) {
    if (
      fs.existsSync(path.resolve(dir, 'portal-state.json')) ||
      fs.existsSync(path.resolve(dir, 'users.json')) ||
      fs.existsSync(dir)
    ) {
      return dir;
    }
  }
  return path.resolve(process.cwd(), 'data');
}

function isDirectoryWritable(dir: string): boolean {
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.accessSync(dir, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

const SEED_DATA_DIR = resolveSeedDataDir();
const USE_TMP_DATA_DIR = IS_SERVERLESS || !isDirectoryWritable(SEED_DATA_DIR);
const DATA_DIR = USE_TMP_DATA_DIR
  ? path.resolve(os.tmpdir(), 'battle-ultra-sea-data')
  : SEED_DATA_DIR;

function bootstrapWritableDataDir(): void {
  if (!USE_TMP_DATA_DIR) return;
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const seedFiles = [
      'portal-state.json',
      'users.json',
      'notification-subscribers.json',
      'submitted-tickets.json',
      'reviews.json',
    ];
    for (const fileName of seedFiles) {
      const srcFile = path.resolve(SEED_DATA_DIR, fileName);
      const dstFile = path.resolve(DATA_DIR, fileName);
      if (fs.existsSync(srcFile) && !fs.existsSync(dstFile)) {
        fs.copyFileSync(srcFile, dstFile);
      }
    }
  } catch {
    // Fallback gracefully to in-memory defaults if /tmp is unavailable
  }
}

bootstrapWritableDataDir();

const DATA_FILE = path.resolve(DATA_DIR, 'portal-state.json');
const USERS_FILE = path.resolve(DATA_DIR, 'users.json');
const NOTIFY_SUBSCRIBERS_FILE = path.resolve(DATA_DIR, 'notification-subscribers.json');
const TICKETS_LOG_FILE = path.resolve(DATA_DIR, 'submitted-tickets.json');
const USED_RESET_NONCES_FILE = path.resolve(DATA_DIR, 'used-reset-nonces.json');
const REVIEWS_FILE = path.resolve(DATA_DIR, 'reviews.json');
const USER_PROFILES_FILE = path.resolve(DATA_DIR, 'user-profiles.json');
const REGISTRATION_LOCKS_FILE = path.resolve(DATA_DIR, 'registration-locks.json');
const GIFT_BOX_CLAIMS_FILE = path.resolve(DATA_DIR, 'gift-box-claims.json');
const TRANSACTIONS_FILE = path.resolve(DATA_DIR, 'linh-thach-transactions.json');

const KV_KEY_STATE = 'bus:portal_state';
const KV_KEY_USERS = 'bus:users';
const KV_KEY_SUBSCRIBERS = 'bus:notification_subscribers';
const KV_KEY_TICKETS = 'bus:submitted_tickets';
const KV_KEY_SIGNING_KEY = 'bus:session_signing_key';
const KV_KEY_USED_RESET_NONCES = 'bus:used_reset_nonces';
const KV_KEY_REVIEWS = 'bus:web_reviews';
const KV_KEY_PROFILES = 'bus:user_profiles';
const KV_KEY_REG_LOCKS = 'bus:registration_locks';
const KV_KEY_GIFT_BOX_CLAIMS = 'bus:gift_box_claims';
const KV_KEY_TRANSACTIONS = 'bus:linh_thach_transactions';
const GIFT_BOX_REWARD_AMOUNT = 5n;

const SESSION_COOKIE_NAME = 'bus_session';
const DEVICE_COOKIE_NAME = 'bus_device_id';
// 400 days browser max cookie lifetime (renewed on every visit/status check so users stay signed in)
const SESSION_COOKIE_MAX_AGE_SEC = 400 * 24 * 60 * 60;
const SESSION_TTL_MS = 10 * 365 * 24 * 60 * 60 * 1000;
const RESET_LINK_TTL_MS = 24 * 60 * 60 * 1000; // 1 day (24 hours)

const DEFAULT_OWNER_EMAIL = 'battleultraseasupport@gmail.com';
const OWNER_EMAILS = new Set(
  [DEFAULT_OWNER_EMAIL, process.env.ADMIN_EMAIL || '']
    .map((v) => v.trim().toLowerCase())
    .filter(Boolean)
);
const DEFAULT_OWNER_ROBLOX_USERNAME = 'hieuchoyyyyy';
const OWNER_ROBLOX_USERNAMES = new Set(
  [DEFAULT_OWNER_ROBLOX_USERNAME, process.env.ADMIN_ROBLOX_USERNAME || '']
    .map((v) => v.trim().toLowerCase())
    .filter(Boolean)
);
const DEFAULT_SMTP_USER = 'battleultraseasupport@gmail.com';
const OTP_SENDER_EMAIL = (process.env.SMTP_FROM || DEFAULT_SMTP_USER).trim();
const DEFAULT_SUPPORT_ADDITIONAL_EMAILS = ['pkiet4515@gmail.com'];
const DEFAULT_DISCORD_URL = 'https://discord.gg/PgnM7nUz';
const SUPPORT_EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function parseSupportEmailList(value: string | string[] | undefined | null): string[] {
  const items = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(/[,;\n]+/)
      : [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const rawItem of items) {
    if (typeof rawItem !== 'string') continue;
    const trimmed = rawItem.trim().toLowerCase().slice(0, 160);
    if (!trimmed || !SUPPORT_EMAIL_REGEX.test(trimmed) || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

function resolveSupportNotificationRecipients(support: {
  recipientEmail?: string;
  additionalRecipientEmails?: string[];
}): string[] {
  const primaryList = parseSupportEmailList(support.recipientEmail || DEFAULT_OWNER_EMAIL);
  const primary = primaryList.length > 0 ? primaryList : [DEFAULT_OWNER_EMAIL];
  const additional = parseSupportEmailList(support.additionalRecipientEmails);
  return parseSupportEmailList([...primary, ...additional]);
}
const OTP_TTL_MS = 10 * 60 * 1000;

function loadLocalSigningKey(): Buffer | null {
  if (IS_SERVERLESS) return null;
  const secretFile = path.resolve(DATA_DIR, '.session-secret');
  try {
    if (fs.existsSync(secretFile)) {
      const saved = fs.readFileSync(secretFile, 'utf-8').trim();
      if (saved.length >= 32) {
        return Buffer.from(saved, 'hex');
      }
    }
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const generated = crypto.randomBytes(32);
    fs.writeFileSync(secretFile, generated.toString('hex'), { mode: 0o600 });
    return generated;
  } catch {
    return null;
  }
}

let cachedSigningKey: Buffer | null = (() => {
  const envSecret = process.env.SESSION_SECRET?.trim();
  if (envSecret) return Buffer.from(envSecret, 'utf-8');
  return loadLocalSigningKey();
})();

function getSigningKey(): Buffer {
  const envSecret = process.env.SESSION_SECRET?.trim();
  if (envSecret) {
    return Buffer.from(envSecret, 'utf-8');
  }
  if (!cachedSigningKey) {
    cachedSigningKey = loadLocalSigningKey() || crypto.randomBytes(32);
  }
  return cachedSigningKey;
}

function getRemoteKvConfig(): { url: string; token: string } | null {
  const url = (
    process.env.KV_REST_API_URL ||
    process.env.UPSTASH_REDIS_REST_URL ||
    ''
  )
    .trim()
    .replace(/\/+$/, '');
  const token = (
    process.env.KV_REST_API_TOKEN ||
    process.env.UPSTASH_REDIS_REST_TOKEN ||
    ''
  ).trim();
  if (!url || !token) return null;
  return { url, token };
}

async function kvGetRaw(key: string): Promise<string | null> {
  const cfg = getRemoteKvConfig();
  if (!cfg) return null;
  try {
    const res = await fetch(cfg.url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(['GET', key]),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { result?: unknown };
    return typeof data.result === 'string' ? data.result : null;
  } catch {
    return null;
  }
}

async function kvSetRaw(key: string, value: string): Promise<boolean> {
  const cfg = getRemoteKvConfig();
  if (!cfg) return false;
  try {
    const res = await fetch(cfg.url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(['SET', key, value]),
    });
    return res.ok;
  } catch {
    return false;
  }
}

async function kvSetRawNx(key: string, value: string): Promise<boolean> {
  const cfg = getRemoteKvConfig();
  if (!cfg) return false;
  try {
    const res = await fetch(cfg.url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(['SET', key, value, 'NX']),
    });
    return res.ok;
  } catch {
    return false;
  }
}

async function ensureSigningKeyReady(): Promise<Buffer> {
  const envSecret = process.env.SESSION_SECRET?.trim();
  if (envSecret) {
    return Buffer.from(envSecret, 'utf-8');
  }
  if (cachedSigningKey) {
    return cachedSigningKey;
  }
  if (getRemoteKvConfig()) {
    const existing = await kvGetRaw(KV_KEY_SIGNING_KEY);
    if (existing && /^[0-9a-f]{64,}$/i.test(existing.trim())) {
      cachedSigningKey = Buffer.from(existing.trim(), 'hex');
      return cachedSigningKey;
    }
    const generatedHex = crypto.randomBytes(32).toString('hex');
    await kvSetRawNx(KV_KEY_SIGNING_KEY, generatedHex);
    const confirmed = await kvGetRaw(KV_KEY_SIGNING_KEY);
    const finalHex =
      confirmed && /^[0-9a-f]{64,}$/i.test(confirmed.trim())
        ? confirmed.trim()
        : generatedHex;
    cachedSigningKey = Buffer.from(finalHex, 'hex');
    return cachedSigningKey;
  }
  return getSigningKey();
}

const DEFAULT_CATEGORIES = [
  'Tố cáo tài khoản hack',
  'Báo lỗi trong game',
  'Khiếu nại',
  'Mất đồ',
  'Không thể đăng nhập',
  'Khác',
];

const CODE_ROW_COUNT = 10;

function createEmptyCodeRows(): GiftCodeRow[] {
  return Array.from({ length: CODE_ROW_COUNT }, () => ({
    code: '',
    reward: '',
    duration: '',
  }));
}

function normalizeCodeRows(raw: unknown): GiftCodeRow[] {
  const rows = createEmptyCodeRows();
  if (!Array.isArray(raw)) return rows;
  for (let i = 0; i < CODE_ROW_COUNT; i++) {
    const item = raw[i];
    if (item && typeof item === 'object') {
      const rec = item as Record<string, unknown>;
      rows[i] = {
        code: typeof rec.code === 'string' ? rec.code.trim().slice(0, 60) : '',
        reward: typeof rec.reward === 'string' ? rec.reward.trim().slice(0, 80) : '',
        duration: typeof rec.duration === 'string' ? rec.duration.trim().slice(0, 60) : '',
      };
    }
  }
  return rows;
}

const DEFAULT_STATE: PortalState = {
  announcement: {
    title: 'Cập Nhật Hải Chiến Siêu Cấp - Vùng Biển Rực Lửa',
    version: 'Phiên bản 1.0',
    releaseDate: '24/11/2026',
    summary:
      'Khám phá hải đồ mới, nâng cấp chiến thuyền huyền thoại và tham gia đấu trường thủy chiến thời gian thực cùng đồng đội trên khắp đại dương.',
    highlights: [
      'Mở khóa Vùng Biển Rực Lửa với Boss Hải Vương xuất hiện mỗi 60 phút.',
      'Thêm hệ thống nâng cấp Bánh Lái Hoàng Kim và 4 kỹ năng Đại Bác mới.',
      'Cân bằng sức mạnh vũ khí PvP và tối ưu tốc độ khung hình khi hải chiến đông người.',
      'Sửa lỗi hiển thị túi đồ và cải thiện độ ổn định kết nối máy chủ Roblox.',
    ],
    interestCount: 0,
  },
  maintenance: {
    enabled: false,
    title: 'Thông Báo Bảo Trì Hệ Thống',
    message:
      'Máy chủ BATTLE ULTRA SEA đang tạm đóng để nâng cấp hạ tầng và đồng bộ dữ liệu bản cập nhật mới. Mong thuyền trưởng thông cảm và quay lại khi thời gian đếm ngược kết thúc.',
    startTime: '',
    endTime: '',
  },
  support: {
    recipientEmail: 'battleultraseasupport@gmail.com',
    additionalRecipientEmails: [...DEFAULT_SUPPORT_ADDITIONAL_EMAILS],
    categories: DEFAULT_CATEGORIES,
    nextTicketNumber: 0,
  },
  codes: createEmptyCodeRows(),
  discordUrl: DEFAULT_DISCORD_URL,
};

interface StoredUser {
  identifier: string;
  authType: AuthProviderType;
  salt: string;
  hash: string;
  role: UserRole;
  banned?: boolean;
  bannedAt?: string;
  bannedBy?: string;
  registeredIp?: string;
  registeredDeviceId?: string;
  createdAt: string;
}

interface SubmittedTicketRecord {
  ticketCode: string;
  displayNameRoblox: string;
  idRoblox: string;
  senderEmail: string;
  recipientEmail: string;
  recipientEmails?: string[];
  supportType: string;
  description: string;
  submittedAt: string;
  emailDispatched: boolean;
}

interface PendingOtpRegistration {
  email: string;
  salt: string;
  passwordHash: string;
  otpHash: string;
  expiresAt: number;
  attempts: number;
}

interface NotificationSubscriber {
  key: string;
  authType: AuthProviderType;
  identifier: string;
  enabled: boolean;
  updatedAt: string;
}

interface PendingPasswordChangeOtp {
  key: string;
  email: string;
  salt: string;
  newPasswordHash: string;
  otpHash: string;
  expiresAt: number;
  attempts: number;
}

interface PendingSupportOtp {
  email: string;
  loginIssueType: string;
  otpHash: string;
  expiresAt: number;
  attempts: number;
}

const authAttempts = new Map<string, { count: number; resetAt: number }>();
const pendingOtps = new Map<string, PendingOtpRegistration>();
const pendingPasswordOtps = new Map<string, PendingPasswordChangeOtp>();
const pendingSupportOtps = new Map<string, PendingSupportOtp>();
const consumedCaptchaNonces = new Map<string, number>();
const consumedHumanNonces = new Map<string, number>();
const consumedOtpNonces = new Map<string, number>();

const CAPTCHA_SHAPES = ['ship', 'anchor', 'sword', 'key'] as const;
const CAPTCHA_ANGLES = [0, 45, 90, 135, 180, 225, 270, 315] as const;

function createRotateStep(step: 1 | 2, excludeShape?: string) {
  const pool = excludeShape
    ? CAPTCHA_SHAPES.filter((s) => s !== excludeShape)
    : [...CAPTCHA_SHAPES];
  const shapeId = pool[crypto.randomInt(0, pool.length)];
  const targetAngle = CAPTCHA_ANGLES[crypto.randomInt(0, CAPTCHA_ANGLES.length)];
  const startChoices = CAPTCHA_ANGLES.filter((a) => a !== targetAngle);
  const startAngle = startChoices[crypto.randomInt(0, startChoices.length)];
  const exp = Date.now() + 5 * 60 * 1000;
  const challengeToken = signTimedPayload({
    nonce: crypto.randomBytes(12).toString('hex'),
    step,
    shapeId,
    targetAngle,
    exp,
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

function cleanupExpiredNonces(store: Map<string, number>): void {
  const now = Date.now();
  for (const [k, exp] of store.entries()) {
    if (exp <= now) store.delete(k);
  }
}

function signTimedPayload(payload: Record<string, unknown>): string {
  const payloadB64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sigB64 = crypto
    .createHmac('sha256', getSigningKey())
    .update(payloadB64)
    .digest('base64url');
  return `${payloadB64}.${sigB64}`;
}

function verifyTimedPayload<T extends { exp?: number; nonce?: string }>(
  token: unknown
): T | null {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payloadB64, sigB64] = parts;
  const expectedSig = crypto
    .createHmac('sha256', getSigningKey())
    .update(payloadB64)
    .digest('base64url');
  const sigBuf = Buffer.from(sigB64);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf-8')) as T;
    if (
      !parsed ||
      typeof parsed.nonce !== 'string' ||
      typeof parsed.exp !== 'number' ||
      parsed.exp <= Date.now()
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function verifyAndConsumeHumanToken(token: unknown): boolean {
  cleanupExpiredNonces(consumedHumanNonces);
  const parsed = verifyTimedPayload<{ nonce: string; exp: number; purpose?: string }>(token);
  if (!parsed || parsed.purpose !== 'human') return false;
  if (consumedHumanNonces.has(parsed.nonce)) return false;
  consumedHumanNonces.set(parsed.nonce, parsed.exp);
  return true;
}

function checkAuthRateLimit(ip: string): boolean {
  const now = Date.now();
  const entry = authAttempts.get(ip);
  if (!entry || now > entry.resetAt) {
    authAttempts.set(ip, { count: 1, resetAt: now + 15 * 60 * 1000 });
    return true;
  }
  if (entry.count >= 20) {
    return false;
  }
  entry.count += 1;
  return true;
}

function hashOtpCode(email: string, otp: string): string {
  return crypto
    .createHmac('sha256', getSigningKey())
    .update(`${email.trim().toLowerCase()}:${otp.trim()}`)
    .digest('hex');
}

function isOwnerAccount(authType: AuthProviderType, identifier: string): boolean {
  const normalized = identifier.trim().toLowerCase();
  if (authType === 'gmail') return OWNER_EMAILS.has(normalized);
  return OWNER_ROBLOX_USERNAMES.has(normalized);
}

function parseUsersArray(parsed: unknown): StoredUser[] {
  if (!Array.isArray(parsed)) return [];
  const results: StoredUser[] = [];
  for (const raw of parsed) {
    if (!raw || typeof raw !== 'object') continue;
    const obj = raw as Record<string, unknown>;
    const identifier =
      typeof obj.identifier === 'string'
        ? obj.identifier
        : typeof obj.email === 'string'
          ? obj.email
          : '';
    const authType: AuthProviderType = obj.authType === 'roblox' ? 'roblox' : 'gmail';
    if (identifier && typeof obj.salt === 'string' && typeof obj.hash === 'string') {
      const rawRole = obj.role;
      const ownerAccount = isOwnerAccount(authType, identifier);
      const role: UserRole = ownerAccount
        ? 'admin'
        : rawRole === 'admin' || rawRole === 'manager' || rawRole === 'tester' || rawRole === 'user'
          ? rawRole
          : 'user';
      results.push({
        identifier: identifier.trim().toLowerCase(),
        authType,
        salt: obj.salt,
        hash: obj.hash,
        role,
        banned: ownerAccount ? false : Boolean(obj.banned),
        bannedAt: ownerAccount ? undefined : typeof obj.bannedAt === 'string' ? obj.bannedAt : undefined,
        bannedBy: ownerAccount ? undefined : typeof obj.bannedBy === 'string' ? obj.bannedBy : undefined,
        registeredIp: typeof obj.registeredIp === 'string' ? obj.registeredIp : undefined,
        registeredDeviceId:
          typeof obj.registeredDeviceId === 'string' ? obj.registeredDeviceId : undefined,
        createdAt: typeof obj.createdAt === 'string' ? obj.createdAt : new Date().toISOString(),
      });
    }
  }
  return results;
}

function readUsersLocal(): StoredUser[] {
  const targetFile = fs.existsSync(USERS_FILE)
    ? USERS_FILE
    : path.resolve(SEED_DATA_DIR, 'users.json');
  if (!fs.existsSync(targetFile)) return [];
  try {
    return parseUsersArray(JSON.parse(fs.readFileSync(targetFile, 'utf-8')));
  } catch {
    return [];
  }
}

async function readUsersAsync(): Promise<StoredUser[]> {
  if (getRemoteKvConfig()) {
    const raw = await kvGetRaw(KV_KEY_USERS);
    if (raw) {
      try {
        return parseUsersArray(JSON.parse(raw));
      } catch {
        // Fallback to seed users
      }
    }
    const seed = readUsersLocal();
    if (seed.length > 0) {
      await kvSetRaw(KV_KEY_USERS, JSON.stringify(seed));
    }
    return seed;
  }
  return readUsersLocal();
}

async function writeUsersAsync(users: StoredUser[]): Promise<void> {
  if (getRemoteKvConfig()) {
    const ok = await kvSetRaw(KV_KEY_USERS, JSON.stringify(users));
    if (!ok) {
      throw new Error('Không thể lưu dữ liệu tài khoản lên cơ sở dữ liệu KV.');
    }
  }
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(USERS_FILE, JSON.stringify(users, null, 2), 'utf-8');
  } catch (err) {
    if (!getRemoteKvConfig()) {
      throw err;
    }
  }
}

async function findUserAsync(
  authType: AuthProviderType,
  identifier: string
): Promise<StoredUser | undefined> {
  const normalized = identifier.trim().toLowerCase();
  const users = await readUsersAsync();
  return users.find((u) => u.authType === authType && u.identifier === normalized);
}

async function isOwnerAccountConfiguredAsync(
  authType: AuthProviderType,
  identifier?: string
): Promise<boolean> {
  if (process.env.ADMIN_PASSCODE?.trim()) return true;
  const users = await readUsersAsync();
  if (identifier) {
    const normalized = identifier.trim().toLowerCase();
    return users.some((u) => u.authType === authType && u.identifier === normalized);
  }
  const ownerIds = authType === 'gmail' ? OWNER_EMAILS : OWNER_ROBLOX_USERNAMES;
  return Array.from(ownerIds).some((id) =>
    users.some((u) => u.authType === authType && u.identifier === id)
  );
}

function hashPasswordScrypt(password: string): { salt: string; hash: string } {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return { salt, hash };
}

function verifyPasswordScrypt(password: string, salt: string, hash: string): boolean {
  if (!password || !salt || !/^[0-9a-f]{128}$/i.test(hash)) {
    return false;
  }
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hash, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

function verifyEnvPasscode(input: string, envPasscode: string): boolean {
  const a = crypto.createHash('sha256').update(input).digest();
  const b = crypto.createHash('sha256').update(envPasscode).digest();
  return crypto.timingSafeEqual(a, b);
}

function issueUserToken(
  authType: AuthProviderType,
  identifier: string,
  userRole?: UserRole
): { token: string; user: AuthUser } {
  const normalized = identifier.trim().toLowerCase();
  const role: UserRole = isOwnerAccount(authType, normalized)
    ? 'admin'
    : userRole && ['admin', 'manager', 'tester', 'user'].includes(userRole)
      ? userRole
      : 'user';
  const payload = Buffer.from(
    JSON.stringify({ identifier: normalized, authType, role, exp: Date.now() + SESSION_TTL_MS })
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', getSigningKey()).update(payload).digest('base64url');
  return {
    token: `${payload}.${sig}`,
    user: { identifier: normalized, authType, role },
  };
}

function verifySessionToken(token: string): AuthUser | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payloadB64, sigB64] = parts;
  const expectedSig = crypto
    .createHmac('sha256', getSigningKey())
    .update(payloadB64)
    .digest('base64url');

  const sigBuf = Buffer.from(sigB64);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf-8')) as {
      identifier?: string;
      authType?: string;
      role?: string;
      exp?: number;
    };
    if (
      typeof parsed.identifier !== 'string' ||
      (parsed.authType !== 'gmail' && parsed.authType !== 'roblox') ||
      typeof parsed.exp !== 'number' ||
      parsed.exp <= Date.now()
    ) {
      return null;
    }
    const normalized = parsed.identifier.trim().toLowerCase();
    const role: UserRole = isOwnerAccount(parsed.authType, normalized)
      ? 'admin'
      : parsed.role === 'admin' || parsed.role === 'manager' || parsed.role === 'tester' || parsed.role === 'user'
        ? parsed.role
        : 'user';
    return { identifier: normalized, authType: parsed.authType, role };
  } catch {
    return null;
  }
}

function extractBearerToken(req: express.Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  return header.slice(7).trim() || null;
}

function extractCookieToken(req: express.Request): string | null {
  const cookieHeader = req.headers.cookie;
  if (!cookieHeader) return null;
  const pairs = cookieHeader.split(';');
  for (const part of pairs) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) continue;
    const key = part.slice(0, eqIdx).trim();
    if (key === SESSION_COOKIE_NAME) {
      const val = part.slice(eqIdx + 1).trim();
      try {
        return decodeURIComponent(val) || null;
      } catch {
        return val || null;
      }
    }
  }
  return null;
}

function isHttpsRequest(req: express.Request): boolean {
  const forwardedProto = req.headers['x-forwarded-proto'];
  if (typeof forwardedProto === 'string') {
    if (forwardedProto.split(',')[0].trim().toLowerCase() === 'https') {
      return true;
    }
  }
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin.trim().toLowerCase() : '';
  const referer = typeof req.headers.referer === 'string' ? req.headers.referer.trim().toLowerCase() : '';
  if (origin.startsWith('https://') || referer.startsWith('https://')) {
    return true;
  }
  return Boolean(req.secure);
}

function setSessionCookie(req: express.Request, res: express.Response, token: string): void {
  const encoded = encodeURIComponent(token);
  const parts = [
    `${SESSION_COOKIE_NAME}=${encoded}`,
    `Max-Age=${SESSION_COOKIE_MAX_AGE_SEC}`,
    'Path=/',
    'HttpOnly',
  ];
  if (isHttpsRequest(req)) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.append('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(req: express.Request, res: express.Response): void {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Max-Age=0',
    'Path=/',
    'HttpOnly',
  ];
  if (isHttpsRequest(req)) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.append('Set-Cookie', parts.join('; '));
}

const VALID_DEVICE_ID_REGEX = /^[a-zA-Z0-9_-]{16,128}$/;

function normalizeNetworkIp(rawIp: string | undefined | null): string {
  if (!rawIp || typeof rawIp !== 'string') return '';
  let ip = rawIp.split(',')[0].trim();
  if (ip.startsWith('::ffff:')) {
    ip = ip.slice(7);
  }
  return ip.toLowerCase().slice(0, 100);
}

function getClientNetworkIp(req: express.Request): string {
  const cfIp = req.headers['cf-connecting-ip'];
  const cfStr = Array.isArray(cfIp) ? cfIp[0] : cfIp;
  const xRealIp = req.headers['x-real-ip'];
  const xRealStr = Array.isArray(xRealIp) ? xRealIp[0] : xRealIp;
  const xff = req.headers['x-forwarded-for'];
  const xffStr = Array.isArray(xff) ? xff[0] : xff;
  return (
    normalizeNetworkIp(cfStr) ||
    normalizeNetworkIp(xRealStr) ||
    normalizeNetworkIp(xffStr) ||
    normalizeNetworkIp(req.ip) ||
    normalizeNetworkIp(req.socket?.remoteAddress) ||
    'unknown'
  );
}

function extractCookieByName(req: express.Request, targetName: string): string | null {
  const cookieHeader = req.headers.cookie;
  if (!cookieHeader) return null;
  const pairs = cookieHeader.split(';');
  for (const part of pairs) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) continue;
    const key = part.slice(0, eqIdx).trim();
    if (key === targetName) {
      const val = part.slice(eqIdx + 1).trim();
      try {
        return decodeURIComponent(val) || null;
      } catch {
        return val || null;
      }
    }
  }
  return null;
}

function extractSignedDeviceCookieId(req: express.Request): string | null {
  const raw = extractCookieByName(req, DEVICE_COOKIE_NAME);
  if (!raw) return null;
  const parsed = verifyTimedPayload<{ nonce: string; exp: number; deviceId?: string }>(raw);
  if (parsed && typeof parsed.deviceId === 'string' && VALID_DEVICE_ID_REGEX.test(parsed.deviceId)) {
    return parsed.deviceId;
  }
  return null;
}

function extractClientDeviceIds(req: express.Request): string[] {
  const ids = new Set<string>();
  const fromCookie = extractSignedDeviceCookieId(req);
  if (fromCookie) ids.add(fromCookie);

  const headerVal = req.headers['x-device-id'];
  const headerStr = (Array.isArray(headerVal) ? headerVal[0] : headerVal || '').trim();
  if (VALID_DEVICE_ID_REGEX.test(headerStr)) {
    ids.add(headerStr);
  }

  const bodyVal = typeof req.body?.deviceId === 'string' ? req.body.deviceId.trim() : '';
  if (VALID_DEVICE_ID_REGEX.test(bodyVal)) {
    ids.add(bodyVal);
  }

  return Array.from(ids);
}

function setDeviceIdCookie(req: express.Request, res: express.Response, deviceId: string): void {
  if (!VALID_DEVICE_ID_REGEX.test(deviceId)) return;
  const signed = signTimedPayload({
    nonce: crypto.randomBytes(8).toString('hex'),
    deviceId,
    exp: Date.now() + 10 * 365 * 24 * 60 * 60 * 1000,
  });
  const encoded = encodeURIComponent(signed);
  const parts = [
    `${DEVICE_COOKIE_NAME}=${encoded}`,
    `Max-Age=${SESSION_COOKIE_MAX_AGE_SEC}`,
    'Path=/',
    'HttpOnly',
  ];
  if (isHttpsRequest(req)) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.append('Set-Cookie', parts.join('; '));
}

interface RegistrationLockEntry {
  accountKey: string;
  createdAt: string;
}

interface ProviderRegistrationLockSlot {
  gmail?: RegistrationLockEntry;
  roblox?: RegistrationLockEntry;
}

interface RegistrationLocksStore {
  ipLocks: Record<string, ProviderRegistrationLockSlot>;
  deviceLocks: Record<string, ProviderRegistrationLockSlot>;
}

function parseRegistrationLockEntry(raw: unknown): RegistrationLockEntry | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const entry = raw as Record<string, unknown>;
  if (typeof entry.accountKey === 'string' && entry.accountKey.trim()) {
    return {
      accountKey: entry.accountKey.trim(),
      createdAt: typeof entry.createdAt === 'string' ? entry.createdAt : new Date().toISOString(),
    };
  }
  return null;
}

function parseRegistrationLocks(parsed: unknown): RegistrationLocksStore {
  const empty: RegistrationLocksStore = { ipLocks: {}, deviceLocks: {} };
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return empty;
  const obj = parsed as Record<string, unknown>;
  const parseSection = (raw: unknown) => {
    const out: Record<string, ProviderRegistrationLockSlot> = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
      const entry = v as Record<string, unknown>;
      const slot: ProviderRegistrationLockSlot = {};
      const legacy = parseRegistrationLockEntry(entry);
      if (legacy) {
        const provider: AuthProviderType = legacy.accountKey.startsWith('roblox:')
          ? 'roblox'
          : 'gmail';
        slot[provider] = legacy;
      } else {
        const gmailEntry = parseRegistrationLockEntry(entry.gmail);
        const robloxEntry = parseRegistrationLockEntry(entry.roblox);
        if (gmailEntry) slot.gmail = gmailEntry;
        if (robloxEntry) slot.roblox = robloxEntry;
      }
      if (slot.gmail || slot.roblox) {
        out[k] = slot;
      }
    }
    return out;
  };
  return {
    ipLocks: parseSection(obj.ipLocks),
    deviceLocks: parseSection(obj.deviceLocks),
  };
}

async function readRegistrationLocksAsync(): Promise<RegistrationLocksStore> {
  if (getRemoteKvConfig()) {
    const raw = await kvGetRaw(KV_KEY_REG_LOCKS);
    if (raw) {
      try {
        return parseRegistrationLocks(JSON.parse(raw));
      } catch {
        return { ipLocks: {}, deviceLocks: {} };
      }
    }
  }
  if (!fs.existsSync(REGISTRATION_LOCKS_FILE)) {
    return { ipLocks: {}, deviceLocks: {} };
  }
  try {
    return parseRegistrationLocks(JSON.parse(fs.readFileSync(REGISTRATION_LOCKS_FILE, 'utf-8')));
  } catch {
    return { ipLocks: {}, deviceLocks: {} };
  }
}

async function writeRegistrationLocksAsync(store: RegistrationLocksStore): Promise<void> {
  if (getRemoteKvConfig()) {
    const ok = await kvSetRaw(KV_KEY_REG_LOCKS, JSON.stringify(store));
    if (!ok) {
      throw new Error('Không thể lưu dữ liệu chống trùng thiết bị/IP lên cơ sở dữ liệu KV.');
    }
  }
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(REGISTRATION_LOCKS_FILE, JSON.stringify(store, null, 2), 'utf-8');
  } catch (err) {
    if (!getRemoteKvConfig()) {
      throw err;
    }
  }
}

async function checkRegistrationDeviceOrIpBlockedAsync(
  req: express.Request,
  users: StoredUser[],
  authType: AuthProviderType
): Promise<{ blocked: boolean; reason?: string }> {
  const networkIp = getClientNetworkIp(req);
  const deviceIds = extractClientDeviceIds(req);
  const locks = await readRegistrationLocksAsync();
  const providerLabel = authType === 'gmail' ? 'Gmail' : 'Roblox';

  if (networkIp && networkIp !== 'unknown') {
    if (
      locks.ipLocks[networkIp]?.[authType] ||
      users.some((u) => u.authType === authType && u.registeredIp === networkIp)
    ) {
      return {
        blocked: true,
        reason: `Địa chỉ IP mạng này đã tạo một tài khoản ${providerLabel} trước đó. Mỗi IP mạng và mỗi thiết bị chỉ được lập tối đa 1 tài khoản Gmail và 1 tài khoản Roblox.`,
      };
    }
  }

  for (const devId of deviceIds) {
    if (
      locks.deviceLocks[devId]?.[authType] ||
      users.some((u) => u.authType === authType && u.registeredDeviceId === devId)
    ) {
      return {
        blocked: true,
        reason: `Thiết bị này đã tạo một tài khoản ${providerLabel} trước đó. Mỗi thiết bị và mỗi IP mạng chỉ được lập tối đa 1 tài khoản Gmail và 1 tài khoản Roblox.`,
      };
    }
  }

  return { blocked: false };
}

async function recordRegistrationDeviceAndIpAsync(
  req: express.Request,
  res: express.Response,
  authType: AuthProviderType,
  identifier: string
): Promise<{ networkIp: string; primaryDeviceId: string }> {
  const networkIp = getClientNetworkIp(req);
  const deviceIds = extractClientDeviceIds(req);
  const primaryDeviceId =
    deviceIds[0] || `dev_${crypto.randomBytes(16).toString('hex')}`;
  const allDeviceIds = Array.from(new Set([primaryDeviceId, ...deviceIds]));
  const locks = await readRegistrationLocksAsync();
  const accountKey = `${authType}:${identifier.trim().toLowerCase()}`;
  const nowIso = new Date().toISOString();

  if (networkIp && networkIp !== 'unknown') {
    locks.ipLocks[networkIp] = {
      ...(locks.ipLocks[networkIp] || {}),
      [authType]: { accountKey, createdAt: nowIso },
    };
  }
  for (const devId of allDeviceIds) {
    locks.deviceLocks[devId] = {
      ...(locks.deviceLocks[devId] || {}),
      [authType]: { accountKey, createdAt: nowIso },
    };
  }
  await writeRegistrationLocksAsync(locks);
  setDeviceIdCookie(req, res, primaryDeviceId);
  return { networkIp, primaryDeviceId };
}

interface GiftBoxClaimEntry {
  accountKey: string;
  authType: AuthProviderType;
  identifier: string;
  claimedAt: string;
}

interface GiftBoxClaimsStore {
  accountClaims: Record<string, GiftBoxClaimEntry>;
  ipClaims: Record<string, GiftBoxClaimEntry>;
  deviceClaims: Record<string, GiftBoxClaimEntry>;
}

function parseGiftBoxClaimEntry(raw: unknown): GiftBoxClaimEntry | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.accountKey !== 'string' || !obj.accountKey.trim()) return null;
  const authType: AuthProviderType = obj.authType === 'roblox' ? 'roblox' : 'gmail';
  return {
    accountKey: obj.accountKey.trim(),
    authType,
    identifier: typeof obj.identifier === 'string' ? obj.identifier.trim().toLowerCase() : '',
    claimedAt: typeof obj.claimedAt === 'string' ? obj.claimedAt : new Date().toISOString(),
  };
}

function parseGiftBoxClaims(parsed: unknown): GiftBoxClaimsStore {
  const empty: GiftBoxClaimsStore = { accountClaims: {}, ipClaims: {}, deviceClaims: {} };
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return empty;
  const obj = parsed as Record<string, unknown>;
  const parseSection = (raw: unknown) => {
    const out: Record<string, GiftBoxClaimEntry> = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      const entry = parseGiftBoxClaimEntry(v);
      if (entry) out[k] = entry;
    }
    return out;
  };
  return {
    accountClaims: parseSection(obj.accountClaims),
    ipClaims: parseSection(obj.ipClaims),
    deviceClaims: parseSection(obj.deviceClaims),
  };
}

async function readGiftBoxClaimsAsync(): Promise<GiftBoxClaimsStore> {
  if (getRemoteKvConfig()) {
    const raw = await kvGetRaw(KV_KEY_GIFT_BOX_CLAIMS);
    if (raw) {
      try {
        return parseGiftBoxClaims(JSON.parse(raw));
      } catch {
        return { accountClaims: {}, ipClaims: {}, deviceClaims: {} };
      }
    }
  }
  if (!fs.existsSync(GIFT_BOX_CLAIMS_FILE)) {
    return { accountClaims: {}, ipClaims: {}, deviceClaims: {} };
  }
  try {
    return parseGiftBoxClaims(JSON.parse(fs.readFileSync(GIFT_BOX_CLAIMS_FILE, 'utf-8')));
  } catch {
    return { accountClaims: {}, ipClaims: {}, deviceClaims: {} };
  }
}

async function writeGiftBoxClaimsAsync(store: GiftBoxClaimsStore): Promise<void> {
  if (getRemoteKvConfig()) {
    const ok = await kvSetRaw(KV_KEY_GIFT_BOX_CLAIMS, JSON.stringify(store));
    if (!ok) {
      throw new Error('Không thể lưu dữ liệu nhận hộp quà lên cơ sở dữ liệu KV.');
    }
  }
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(GIFT_BOX_CLAIMS_FILE, JSON.stringify(store, null, 2), 'utf-8');
  } catch (err) {
    if (!getRemoteKvConfig()) {
      throw err;
    }
  }
}

function buildGiftBoxBlockedMessage(
  currentAuthType: AuthProviderType,
  claimedEntry: GiftBoxClaimEntry,
  scope: 'ip' | 'device'
): string {
  if (claimedEntry.authType !== currentAuthType) {
    const claimedLabel = claimedEntry.authType === 'gmail' ? 'Gmail' : 'Roblox';
    const currentLabel = currentAuthType === 'gmail' ? 'Gmail' : 'Roblox';
    return `Bạn đã nhận hộp quà 5 Linh Thạch trên tài khoản ${claimedLabel} cùng IP/thiết bị này rồi, nên tài khoản ${currentLabel} không thể nhận thêm.`;
  }
  return scope === 'ip'
    ? 'Địa chỉ IP mạng này đã nhận hộp quà 5 Linh Thạch trước đó. Mỗi IP chỉ nhận được 1 lần.'
    : 'Thiết bị này đã nhận hộp quà 5 Linh Thạch trước đó. Mỗi thiết bị chỉ nhận được 1 lần.';
}

async function getGiftBoxClaimStatusAsync(
  req: express.Request,
  user: AuthUser,
  storedUser?: StoredUser | null,
  profileRecord?: StoredUserProfileRecord | null
): Promise<{ giftBoxClaimed: boolean; giftBoxBlockedReason?: string }> {
  if (user.authType !== 'gmail' && user.authType !== 'roblox') {
    return {
      giftBoxClaimed: false,
      giftBoxBlockedReason: 'Hộp quà chỉ tích hợp cho tài khoản Gmail và Roblox.',
    };
  }

  const normalizedId = user.identifier.trim().toLowerCase();
  const accountKey = `${user.authType}:${normalizedId}`;
  const claims = await readGiftBoxClaimsAsync();

  if (profileRecord?.giftBoxClaimed || claims.accountClaims[accountKey]) {
    return { giftBoxClaimed: true };
  }

  const candidateIps = Array.from(
    new Set(
      [getClientNetworkIp(req), storedUser?.registeredIp]
        .map((ip) => (typeof ip === 'string' ? ip.trim().toLowerCase() : ''))
        .filter((ip) => Boolean(ip) && ip !== 'unknown')
    )
  );
  for (const ip of candidateIps) {
    const ipClaim = claims.ipClaims[ip];
    if (ipClaim) {
      if (ipClaim.accountKey === accountKey) {
        return { giftBoxClaimed: true };
      }
      return {
        giftBoxClaimed: false,
        giftBoxBlockedReason: buildGiftBoxBlockedMessage(user.authType, ipClaim, 'ip'),
      };
    }
  }

  const candidateDevices = Array.from(
    new Set(
      [...extractClientDeviceIds(req), storedUser?.registeredDeviceId]
        .map((d) => (typeof d === 'string' ? d.trim() : ''))
        .filter(Boolean)
    )
  );
  for (const devId of candidateDevices) {
    const deviceClaim = claims.deviceClaims[devId];
    if (deviceClaim) {
      if (deviceClaim.accountKey === accountKey) {
        return { giftBoxClaimed: true };
      }
      return {
        giftBoxClaimed: false,
        giftBoxBlockedReason: buildGiftBoxBlockedMessage(user.authType, deviceClaim, 'device'),
      };
    }
  }

  return { giftBoxClaimed: false };
}

function parseLinhThachTransactions(parsed: unknown): LinhThachTransaction[] {
  if (!Array.isArray(parsed)) return [];
  return parsed
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
    .map((item) => {
      const id =
        typeof item.id === 'string' && item.id.trim()
          ? item.id.trim()
          : `tx_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const senderIdentifier =
        typeof item.senderIdentifier === 'string' ? item.senderIdentifier.trim().toLowerCase() : '';
      const senderAuthType: AuthProviderType = item.senderAuthType === 'roblox' ? 'roblox' : 'gmail';
      const recipientIdentifier =
        typeof item.recipientIdentifier === 'string'
          ? item.recipientIdentifier.trim().toLowerCase()
          : '';
      const recipientAuthType: AuthProviderType =
        item.recipientAuthType === 'roblox' ? 'roblox' : 'gmail';
      const amount =
        typeof item.amount === 'number' && Number.isFinite(item.amount) ? item.amount : 0;
      const amountExact =
        typeof item.amountExact === 'string' && /^\d+$/.test(item.amountExact)
          ? item.amountExact
          : String(amount);
      const createdAt =
        typeof item.createdAt === 'string' && item.createdAt ? item.createdAt : new Date().toISOString();
      return {
        id,
        senderIdentifier,
        senderAuthType,
        recipientIdentifier,
        recipientAuthType,
        amount,
        amountExact,
        createdAt,
      };
    })
    .filter((tx) => Boolean(tx.senderIdentifier && tx.recipientIdentifier));
}

async function readLinhThachTransactionsAsync(): Promise<LinhThachTransaction[]> {
  if (getRemoteKvConfig()) {
    const raw = await kvGetRaw(KV_KEY_TRANSACTIONS);
    if (raw) {
      try {
        return parseLinhThachTransactions(JSON.parse(raw));
      } catch {
        return [];
      }
    }
  }
  if (!fs.existsSync(TRANSACTIONS_FILE)) return [];
  try {
    return parseLinhThachTransactions(JSON.parse(fs.readFileSync(TRANSACTIONS_FILE, 'utf-8')));
  } catch {
    return [];
  }
}

async function writeLinhThachTransactionsAsync(transactions: LinhThachTransaction[]): Promise<void> {
  const safeList = transactions.slice(0, 1000);
  if (getRemoteKvConfig()) {
    const ok = await kvSetRaw(KV_KEY_TRANSACTIONS, JSON.stringify(safeList));
    if (!ok) {
      throw new Error('Không thể lưu lịch sử giao dịch Linh Thạch lên cơ sở dữ liệu KV.');
    }
  }
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(TRANSACTIONS_FILE, JSON.stringify(safeList, null, 2), 'utf-8');
  } catch (err) {
    if (!getRemoteKvConfig()) {
      throw err;
    }
  }
}

async function recordLinhThachTransactionAsync(entry: {
  senderIdentifier: string;
  senderAuthType: AuthProviderType;
  recipientIdentifier: string;
  recipientAuthType: AuthProviderType;
  amount: number;
  amountExact: string;
}): Promise<LinhThachTransaction> {
  const transactions = await readLinhThachTransactionsAsync();
  const newTx: LinhThachTransaction = {
    id: `tx_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
    senderIdentifier: entry.senderIdentifier.trim().toLowerCase(),
    senderAuthType: entry.senderAuthType,
    recipientIdentifier: entry.recipientIdentifier.trim().toLowerCase(),
    recipientAuthType: entry.recipientAuthType,
    amount: entry.amount,
    amountExact: entry.amountExact,
    createdAt: new Date().toISOString(),
  };
  transactions.unshift(newTx);
  await writeLinhThachTransactionsAsync(transactions);
  return newTx;
}

function getRequestHostCandidates(req: express.Request): string[] {
  const rawForwarded =
    typeof req.headers['x-forwarded-host'] === 'string'
      ? req.headers['x-forwarded-host']
      : Array.isArray(req.headers['x-forwarded-host'])
        ? req.headers['x-forwarded-host'].join(',')
        : '';
  const rawHost = typeof req.headers.host === 'string' ? req.headers.host : '';
  return `${rawForwarded},${rawHost}`
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
}

function isSameHostOrigin(req: express.Request): boolean {
  const hostHeader = getRequestHostCandidates(req).join(',');
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
  if (origin) {
    return isOriginAllowed(origin, hostHeader);
  }
  const referer = typeof req.headers.referer === 'string' ? req.headers.referer.trim() : '';
  if (referer) {
    try {
      return isOriginAllowed(new URL(referer).origin, hostHeader);
    } catch {
      return false;
    }
  }
  return false;
}

function hasValidCookieCsrf(req: express.Request): boolean {
  if (extractBearerToken(req)) return true;
  const xrw = req.headers['x-requested-with'];
  if (typeof xrw === 'string' && xrw.trim().length > 0) {
    return true;
  }
  return isSameHostOrigin(req);
}

function extractAuthUser(req: express.Request): AuthUser | null {
  const bearer = extractBearerToken(req);
  if (bearer) {
    const bearerUser = verifySessionToken(bearer);
    if (bearerUser) return bearerUser;
  }
  const cookieToken = extractCookieToken(req);
  if (!cookieToken) return null;
  return verifySessionToken(cookieToken);
}

function isUserOwner(user: AuthUser): boolean {
  return (
    isOwnerAccount(user.authType, user.identifier) ||
    user.identifier.toLowerCase() === DEFAULT_OWNER_EMAIL ||
    user.identifier.toLowerCase() === DEFAULT_OWNER_ROBLOX_USERNAME
  );
}

function isUserAdmin(user: AuthUser): boolean {
  return (
    user.role === 'admin' ||
    isOwnerAccount(user.authType, user.identifier) ||
    user.identifier.toLowerCase() === DEFAULT_OWNER_EMAIL
  );
}

function isUserManager(user: AuthUser): boolean {
  return user.role === 'manager';
}

function isUserTester(user: AuthUser): boolean {
  return user.role === 'tester';
}

async function extractActiveAuthUserAsync(
  req: express.Request,
  res: express.Response
): Promise<AuthUser | null | 'banned'> {
  const user = extractAuthUser(req);
  if (!user) return null;
  const stored = await findUserAsync(user.authType, user.identifier);
  const ownerAccount = isUserOwner(user);
  if (stored?.banned && !ownerAccount) {
    clearSessionCookie(req, res);
    res.status(403).json({ error: 'Tài khoản của bạn đã bị cấm (Ban) và không thể truy cập hệ thống.' });
    return 'banned';
  }
  const effectiveRole: UserRole = ownerAccount
    ? 'admin'
    : stored?.role || user.role;
  return { ...user, role: effectiveRole };
}

function sendUnauthorizedError(
  req: express.Request,
  res: express.Response,
  defaultMessage: string
): void {
  const hadCredentials = Boolean(extractBearerToken(req) || extractCookieToken(req));
  const missingServerlessSecret =
    IS_SERVERLESS && !process.env.SESSION_SECRET?.trim() && !getRemoteKvConfig();
  res.status(401).json({
    error:
      hadCredentials && missingServerlessSecret
        ? 'Phiên đăng nhập vừa bị mất hiệu lực do máy chủ serverless khởi động lại mà chưa cấu hình SESSION_SECRET hoặc KV_REST_API_URL / KV_REST_API_TOKEN. Hãy thêm biến môi trường rồi đăng nhập lại.'
        : defaultMessage,
  });
}

function requireOwnerRole(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
): void {
  if (!hasValidCookieCsrf(req)) {
    res.status(403).json({ error: 'Yêu cầu bị từ chối do thiếu xác thực nguồn gốc.' });
    return;
  }
  Promise.resolve(extractActiveAuthUserAsync(req, res))
    .then((user) => {
      if (user === 'banned') return;
      if (!user) {
        sendUnauthorizedError(req, res, 'Vui lòng đăng nhập tài khoản Chủ sở hữu (Owner).');
        return;
      }
      if (!isUserOwner(user)) {
        res.status(403).json({ error: 'Chỉ Chủ sở hữu (Owner) mới có quyền bổ nhiệm hoặc thay đổi vai trò thành viên.' });
        return;
      }
      next();
    })
    .catch(next);
}

function requireAdminRole(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
): void {
  if (!hasValidCookieCsrf(req)) {
    res.status(403).json({ error: 'Yêu cầu bị từ chối do thiếu xác thực nguồn gốc.' });
    return;
  }
  Promise.resolve(extractActiveAuthUserAsync(req, res))
    .then((user) => {
      if (user === 'banned') return;
      if (!user) {
        sendUnauthorizedError(req, res, 'Vui lòng đăng nhập tài khoản Quản trị viên.');
        return;
      }
      if (!isUserAdmin(user)) {
        res.status(403).json({ error: 'Chỉ Quản trị viên (Admin) mới có quyền thực hiện thao tác này.' });
        return;
      }
      next();
    })
    .catch(next);
}

function requireContentEditor(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
): void {
  if (!hasValidCookieCsrf(req)) {
    res.status(403).json({ error: 'Yêu cầu bị từ chối do thiếu xác thực nguồn gốc.' });
    return;
  }
  Promise.resolve(extractActiveAuthUserAsync(req, res))
    .then((user) => {
      if (user === 'banned') return;
      if (!user) {
        sendUnauthorizedError(req, res, 'Vui lòng đăng nhập để chỉnh sửa.');
        return;
      }
      if (!isUserAdmin(user) && !isUserManager(user)) {
        res.status(403).json({ error: 'Chỉ Quản trị viên (Admin) và Quản lý mới có quyền chỉnh sửa thông báo và code.' });
        return;
      }
      next();
    })
    .catch(next);
}

function requireMemberListAccess(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
): void {
  if (!hasValidCookieCsrf(req)) {
    res.status(403).json({ error: 'Yêu cầu bị từ chối do thiếu xác thực nguồn gốc.' });
    return;
  }
  Promise.resolve(extractActiveAuthUserAsync(req, res))
    .then((user) => {
      if (user === 'banned') return;
      if (!user) {
        sendUnauthorizedError(req, res, 'Vui lòng đăng nhập để xem danh sách thành viên.');
        return;
      }
      if (!isUserAdmin(user) && !isUserManager(user) && !isUserTester(user)) {
        res.status(403).json({ error: 'Chỉ Quản trị viên, Quản lý và Người kiểm tra mới có quyền xem danh sách thành viên.' });
        return;
      }
      next();
    })
    .catch(next);
}

function requireBanPermission(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
): void {
  if (!hasValidCookieCsrf(req)) {
    res.status(403).json({ error: 'Yêu cầu bị từ chối do thiếu xác thực nguồn gốc.' });
    return;
  }
  Promise.resolve(extractActiveAuthUserAsync(req, res))
    .then((user) => {
      if (user === 'banned') return;
      if (!user) {
        sendUnauthorizedError(req, res, 'Vui lòng đăng nhập để thực hiện.');
        return;
      }
      if (!isUserAdmin(user) && !isUserManager(user)) {
        res.status(403).json({ error: 'Chỉ Owner, Admin và Quản lý mới có quyền cấm thành viên.' });
        return;
      }
      next();
    })
    .catch(next);
}

const requireAdmin = requireAdminRole;

function ensureLoginIssueCategory(categories: string[]): string[] {
  const cleaned = categories.map((c) => c.trim()).filter(Boolean);
  if (cleaned.includes('Không thể đăng nhập')) return cleaned;
  const khacIndex = cleaned.findIndex((c) => c.toLowerCase() === 'khác');
  if (khacIndex >= 0) {
    return [
      ...cleaned.slice(0, khacIndex),
      'Không thể đăng nhập',
      ...cleaned.slice(khacIndex),
    ];
  }
  return [...cleaned, 'Không thể đăng nhập'];
}

function normalizePortalState(parsed: Partial<PortalState> | null | undefined): PortalState {
  if (!parsed || typeof parsed !== 'object') {
    return structuredClone(DEFAULT_STATE);
  }
  const rawCategories = Array.isArray(parsed.support?.categories)
    ? parsed.support.categories
    : DEFAULT_CATEGORIES;
  const normalizedPrimaryEmail =
    typeof parsed.support?.recipientEmail === 'string' &&
    parsed.support.recipientEmail.trim()
      ? parsed.support.recipientEmail.trim()
      : DEFAULT_STATE.support.recipientEmail;
  const primarySet = new Set(parseSupportEmailList(normalizedPrimaryEmail));
  const rawAdditionalEmails = Array.isArray(parsed.support?.additionalRecipientEmails)
    ? parsed.support.additionalRecipientEmails
    : DEFAULT_SUPPORT_ADDITIONAL_EMAILS;
  const normalizedAdditionalEmails = parseSupportEmailList(rawAdditionalEmails).filter(
    (email) => !primarySet.has(email)
  );
  return {
    announcement: { ...DEFAULT_STATE.announcement, ...(parsed.announcement || {}) },
    maintenance: { ...DEFAULT_STATE.maintenance, ...(parsed.maintenance || {}) },
    support: {
      ...DEFAULT_STATE.support,
      ...(parsed.support || {}),
      recipientEmail: normalizedPrimaryEmail,
      additionalRecipientEmails: normalizedAdditionalEmails,
      categories: ensureLoginIssueCategory(rawCategories),
    },
    codes: normalizeCodeRows(parsed.codes),
    discordUrl:
      typeof parsed.discordUrl === 'string' && parsed.discordUrl.trim()
        ? parsed.discordUrl.trim().slice(0, 300)
        : DEFAULT_DISCORD_URL,
  };
}

function ensureStoreLocal(): PortalState {
  const targetFile = fs.existsSync(DATA_FILE)
    ? DATA_FILE
    : path.resolve(SEED_DATA_DIR, 'portal-state.json');

  if (!fs.existsSync(targetFile)) {
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(DATA_FILE, JSON.stringify(DEFAULT_STATE, null, 2), 'utf-8');
    } catch {
      // Ignore write error on read-only fallback
    }
    return structuredClone(DEFAULT_STATE);
  }
  try {
    const raw = fs.readFileSync(targetFile, 'utf-8');
    return normalizePortalState(JSON.parse(raw) as Partial<PortalState>);
  } catch {
    return structuredClone(DEFAULT_STATE);
  }
}

async function ensureStoreAsync(): Promise<PortalState> {
  if (getRemoteKvConfig()) {
    const raw = await kvGetRaw(KV_KEY_STATE);
    if (raw) {
      try {
        return normalizePortalState(JSON.parse(raw) as Partial<PortalState>);
      } catch {
        // Fallback to seed state
      }
    }
    const seed = ensureStoreLocal();
    await kvSetRaw(KV_KEY_STATE, JSON.stringify(seed));
    return seed;
  }
  return ensureStoreLocal();
}

async function saveStoreAsync(state: PortalState): Promise<void> {
  if (getRemoteKvConfig()) {
    const ok = await kvSetRaw(KV_KEY_STATE, JSON.stringify(state));
    if (!ok) {
      throw new Error('Không thể lưu dữ liệu trang web lên cơ sở dữ liệu KV.');
    }
  }
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(DATA_FILE, JSON.stringify(state, null, 2), 'utf-8');
  } catch (err) {
    if (!getRemoteKvConfig()) {
      throw err;
    }
  }
}

async function appendTicketLogAsync(record: SubmittedTicketRecord): Promise<void> {
  let existing: SubmittedTicketRecord[] = [];
  if (getRemoteKvConfig()) {
    const raw = await kvGetRaw(KV_KEY_TICKETS);
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) existing = parsed;
      } catch {
        existing = [];
      }
    }
    existing.push(record);
    await kvSetRaw(KV_KEY_TICKETS, JSON.stringify(existing));
  } else if (fs.existsSync(TICKETS_LOG_FILE)) {
    try {
      const raw = fs.readFileSync(TICKETS_LOG_FILE, 'utf-8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) existing = parsed;
    } catch {
      existing = [];
    }
    existing.push(record);
  } else {
    existing.push(record);
  }

  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(TICKETS_LOG_FILE, JSON.stringify(existing, null, 2), 'utf-8');
  } catch {
    // Ignore local write error when remote KV is active
  }
}

function formatTicketCode(num: number): string {
  return `TICKET-${String(Math.max(0, Math.floor(num))).padStart(7, '0')}`;
}

function formatVietnamDateTime(date: Date = new Date()): string {
  return `${date.toLocaleString('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  })} (GMT+7)`;
}

async function sendMailWithPortFallback(
  mailOptions: SendMailOptions
): Promise<boolean> {
  const smtpUser = process.env.SMTP_USER?.trim() || DEFAULT_SMTP_USER;
  const rawPass = process.env.SMTP_PASS?.trim() || '';
  const smtpPass = rawPass.replace(/\s+/g, '');
  if (!smtpPass || smtpPass.includes('@')) {
    return false;
  }

  const smtpHost = process.env.SMTP_HOST || 'smtp.gmail.com';
  const primaryPort = Number(process.env.SMTP_PORT || 465);

  const attemptSend = async (port: number, secure: boolean) => {
    const transporter = nodemailer.createTransport({
      host: smtpHost,
      port,
      secure,
      auth: {
        user: smtpUser,
        pass: smtpPass,
      },
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 15000,
    });
    await transporter.sendMail(mailOptions);
  };

  try {
    await attemptSend(primaryPort, primaryPort === 465);
    return true;
  } catch (err) {
    if (primaryPort === 465 && smtpHost === 'smtp.gmail.com') {
      await attemptSend(587, false);
      return true;
    }
    throw err;
  }
}

function formatSmtpErrorMessage(err: unknown, fallbackMsg: string): string {
  const rec = err && typeof err === 'object' ? (err as Record<string, unknown>) : {};
  const code = typeof rec.code === 'string' ? rec.code : '';
  const responseCode = typeof rec.responseCode === 'number' ? rec.responseCode : 0;
  if (
    code === 'ETIMEDOUT' ||
    code === 'ECONNREFUSED' ||
    code === 'ENOTFOUND' ||
    code === 'ESOCKET' ||
    code === 'ENETUNREACH'
  ) {
    return `Máy chủ web hiện tại không kết nối được tới smtp.gmail.com (${code}). Có thể host đang chặn cổng SMTP 465/587.`;
  }
  if (code === 'EAUTH' || responseCode === 535 || responseCode === 534) {
    return 'Sai thông tin đăng nhập SMTP Gmail. Hãy kiểm tra lại Mật khẩu ứng dụng Gmail 16 ký tự trong biến môi trường SMTP_PASS.';
  }
  return fallbackMsg;
}

async function trySendEmailViaSmtp(record: SubmittedTicketRecord): Promise<boolean> {
  const smtpUser = process.env.SMTP_USER?.trim() || DEFAULT_SMTP_USER;
  const rawPass = process.env.SMTP_PASS?.trim() || '';
  const smtpPass = rawPass.replace(/\s+/g, '');
  if (!smtpPass || smtpPass.includes('@')) {
    return false;
  }

  const textBody = [
    `PHIẾU HỖ TRỢ NGƯỜI CHƠI - BATTLE ULTRA SEA`,
    `================================================`,
    `Mã phiếu hỗ trợ: ${record.ticketCode}`,
    `Thời gian gửi: ${record.submittedAt}`,
    ``,
    `THÔNG TIN NGƯỜI GỬI:`,
    `- Tên hiển thị: ${record.displayNameRoblox}`,
    `- ID: ${record.idRoblox}`,
    `- Gmail người gửi: ${record.senderEmail}`,
    `- Loại hỗ trợ: ${record.supportType}`,
    ``,
    `MÔ TẢ CHI TIẾT:`,
    record.description,
    `================================================`,
  ].join('\n');

  const recipients = resolveSupportNotificationRecipients({
    recipientEmail: record.recipientEmail,
    additionalRecipientEmails: record.recipientEmails,
  });
  const toRecipients = recipients.length > 0 ? recipients : [DEFAULT_OWNER_EMAIL];

  return sendMailWithPortFallback({
    from: `"${record.ticketCode}" <${smtpUser}>`,
    to: toRecipients,
    replyTo: `"${record.ticketCode}" <${record.senderEmail}>`,
    subject: `${record.ticketCode} - ${record.supportType}`,
    text: textBody,
  });
}

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function resolveSupportLogoAttachmentPath(): string | null {
  const fileNames = [
    'file_00000000cea4820bac20e8512f3c088e_dd84808b.png',
    'BATTLE_ULTRA_SEA_dd84808b.png',
  ];
  const baseDirs = [
    path.resolve(process.cwd(), 'public', 'assets', 'aistudio'),
    path.resolve(__dirname, '..', 'public', 'assets', 'aistudio'),
    path.resolve(process.cwd(), 'dist', 'assets', 'aistudio'),
    path.resolve(__dirname, '..', 'dist', 'assets', 'aistudio'),
  ];
  for (const dir of baseDirs) {
    for (const fileName of fileNames) {
      const candidate = path.resolve(dir, fileName);
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
  }
  return null;
}

async function trySendUserSupportConfirmationEmail(
  record: SubmittedTicketRecord,
  publicOrigin?: string
): Promise<boolean> {
  const smtpUser = process.env.SMTP_USER?.trim() || DEFAULT_SMTP_USER;
  const rawPass = process.env.SMTP_PASS?.trim() || '';
  const smtpPass = rawPass.replace(/\s+/g, '');
  if (!smtpPass || smtpPass.includes('@')) {
    return false;
  }

  const logoPath = resolveSupportLogoAttachmentPath();
  const cleanOrigin = (publicOrigin || '').trim().replace(/\/+$/, '');
  const imgSrc = logoPath
    ? 'cid:battle-ultra-sea-logo'
    : cleanOrigin
      ? `${cleanOrigin}/assets/aistudio/file_00000000cea4820bac20e8512f3c088e_dd84808b.png`
      : '';

  const textBody = [
    `Mã phiếu hỗ trợ: ${record.ticketCode}`,
    ``,
    `Hi bạn`,
    ``,
    `Chúng tôi đã nhận được mail của bạn và chúng tôi cố hoàn thành support dự kiến 2-3 ngày vui lòng bạn đợi trong thời gian này xin chân trọng cảm ơn`,
  ].join('\n');

  const htmlBody = `
<div style="font-family:Arial,Helvetica,sans-serif;max-width:560px;margin:0 auto;padding:24px 20px;background-color:#ffffff;color:#0f172a;border:1px solid #e2e8f0;border-radius:12px;">
  <p style="margin:0 0 12px 0;font-size:13px;font-weight:700;color:#475569;">
    Mã phiếu hỗ trợ: <span style="font-family:monospace;color:#0f172a;">${escapeHtmlAttr(record.ticketCode)}</span>
  </p>
  <p style="margin:0 0 16px 0;font-size:16px;font-weight:700;color:#0f172a;">
    Hi bạn
  </p>
  ${
    imgSrc
      ? `<div style="text-align:center;margin:16px 0 20px 0;"><img src="${escapeHtmlAttr(imgSrc)}" alt="BATTLE ULTRA SEA" style="display:block;max-width:240px;width:100%;height:auto;margin:0 auto;" /></div>`
      : ''
  }
  <p style="margin:0;font-size:15px;line-height:1.6;color:#1e293b;">
    Chúng tôi đã nhận được mail của bạn và chúng tôi cố hoàn thành support dự kiến 2-3 ngày vui lòng bạn đợi trong thời gian này xin chân trọng cảm ơn
  </p>
</div>`.trim();

  const primaryReplyTo = parseSupportEmailList(record.recipientEmail)[0] || smtpUser;

  return sendMailWithPortFallback({
    from: `"${record.ticketCode}" <${smtpUser}>`,
    sender: smtpUser,
    to: record.senderEmail,
    replyTo: primaryReplyTo,
    subject: `${record.ticketCode} - Xác nhận tiếp nhận hỗ trợ BATTLE ULTRA SEA`,
    text: textBody,
    html: htmlBody,
    attachments: logoPath
      ? [
          {
            filename: 'battle-ultra-sea-logo.png',
            path: logoPath,
            cid: 'battle-ultra-sea-logo',
            contentDisposition: 'inline',
          },
        ]
      : undefined,
  });
}

async function sendRegistrationOtpEmail(
  toEmail: string,
  otp: string
): Promise<'sent' | 'missing_pass' | 'invalid_pass_email'> {
  const rawPass = process.env.SMTP_PASS?.trim() || '';
  const smtpPass = rawPass.replace(/\s+/g, '');
  if (!smtpPass) {
    return 'missing_pass';
  }
  if (smtpPass.includes('@')) {
    return 'invalid_pass_email';
  }

  const textBody = [
    `XÁC MINH ĐĂNG KÝ TÀI KHOẢN - BATTLE ULTRA SEA`,
    `================================================`,
    `Mã OTP 6 số của bạn là: ${otp}`,
    ``,
    `Mã có hiệu lực trong 10 phút. Tuyệt đối không chia sẻ mã này cho người khác.`,
    `Nếu bạn không thực hiện đăng ký, hãy bỏ qua email này.`,
    `================================================`,
  ].join('\n');

  await sendMailWithPortFallback({
    from: `"BATTLE ULTRA SEA" <${OTP_SENDER_EMAIL}>`,
    sender: OTP_SENDER_EMAIL,
    to: toEmail,
    replyTo: OTP_SENDER_EMAIL,
    subject: `[BATTLE ULTRA SEA] MÃ OTP CỦA BẠN LÀ: ${otp}`,
    text: textBody,
  });

  return 'sent';
}

async function sendPasswordChangeOtpEmail(
  toEmail: string,
  otp: string
): Promise<'sent' | 'missing_pass' | 'invalid_pass_email'> {
  const rawPass = process.env.SMTP_PASS?.trim() || '';
  const smtpPass = rawPass.replace(/\s+/g, '');
  if (!smtpPass) {
    return 'missing_pass';
  }
  if (smtpPass.includes('@')) {
    return 'invalid_pass_email';
  }

  const textBody = [
    `XÁC NHẬN ĐỔI MẬT KHẨU - BATTLE ULTRA SEA`,
    `================================================`,
    `Mã OTP 6 số xác nhận đổi mật khẩu của bạn là: ${otp}`,
    ``,
    `Mã có hiệu lực trong 10 phút. Tuyệt đối không chia sẻ mã này cho người khác.`,
    `Nếu bạn không yêu cầu đổi mật khẩu, hãy bỏ qua email này.`,
    `================================================`,
  ].join('\n');

  await sendMailWithPortFallback({
    from: `"BATTLE ULTRA SEA" <${OTP_SENDER_EMAIL}>`,
    sender: OTP_SENDER_EMAIL,
    to: toEmail,
    replyTo: OTP_SENDER_EMAIL,
    subject: `[BATTLE ULTRA SEA] MÃ OTP CỦA BẠN LÀ: ${otp}`,
    text: textBody,
  });

  return 'sent';
}

async function sendSupportOtpEmail(
  toEmail: string,
  otp: string,
  issueLabel: string
): Promise<'sent' | 'missing_pass' | 'invalid_pass_email'> {
  const rawPass = process.env.SMTP_PASS?.trim() || '';
  const smtpPass = rawPass.replace(/\s+/g, '');
  if (!smtpPass) {
    return 'missing_pass';
  }
  if (smtpPass.includes('@')) {
    return 'invalid_pass_email';
  }

  const textBody = [
    `XÁC NHẬN GỬI PHIẾU HỖ TRỢ - BATTLE ULTRA SEA`,
    `================================================`,
    `Loại hỗ trợ: ${issueLabel}`,
    `Mã OTP 6 số xác nhận của bạn là: ${otp}`,
    ``,
    `Mã có hiệu lực trong 10 phút. Tuyệt đối không chia sẻ mã này cho người khác.`,
    `Nếu bạn không yêu cầu hỗ trợ này, hãy bỏ qua email này.`,
    `================================================`,
  ].join('\n');

  await sendMailWithPortFallback({
    from: `"BATTLE ULTRA SEA" <${OTP_SENDER_EMAIL}>`,
    sender: OTP_SENDER_EMAIL,
    to: toEmail,
    replyTo: OTP_SENDER_EMAIL,
    subject: `[BATTLE ULTRA SEA] MÃ OTP HỖ TRỢ CỦA BẠN LÀ: ${otp}`,
    text: textBody,
  });

  return 'sent';
}

interface UsedResetNonceEntry {
  nonce: string;
  exp: number;
}

const usedResetNoncesMemory = new Map<string, number>();

async function readUsedResetNoncesAsync(): Promise<UsedResetNonceEntry[]> {
  const now = Date.now();
  let items: UsedResetNonceEntry[] = [];
  if (getRemoteKvConfig()) {
    const raw = await kvGetRaw(KV_KEY_USED_RESET_NONCES);
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) items = parsed;
      } catch {
        items = [];
      }
    }
  } else if (fs.existsSync(USED_RESET_NONCES_FILE)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(USED_RESET_NONCES_FILE, 'utf-8'));
      if (Array.isArray(parsed)) items = parsed;
    } catch {
      items = [];
    }
  }
  return items.filter(
    (entry): entry is UsedResetNonceEntry =>
      Boolean(entry) &&
      typeof entry.nonce === 'string' &&
      typeof entry.exp === 'number' &&
      entry.exp > now
  );
}

async function isResetNonceUsedAsync(nonce: string): Promise<boolean> {
  if (usedResetNoncesMemory.has(nonce)) return true;
  const items = await readUsedResetNoncesAsync();
  return items.some((entry) => entry.nonce === nonce);
}

async function markResetNonceUsedAsync(nonce: string, exp: number): Promise<void> {
  usedResetNoncesMemory.set(nonce, exp);
  const items = (await readUsedResetNoncesAsync()).filter((entry) => entry.nonce !== nonce);
  items.push({ nonce, exp });
  if (getRemoteKvConfig()) {
    await kvSetRaw(KV_KEY_USED_RESET_NONCES, JSON.stringify(items));
  }
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(USED_RESET_NONCES_FILE, JSON.stringify(items, null, 2), 'utf-8');
  } catch {
    // Ignore local write error when remote KV is active
  }
}

async function sendPasswordResetLinkEmail(
  toEmail: string,
  targetIdentifier: string,
  targetAuthType: AuthProviderType,
  resetUrl: string
): Promise<'sent' | 'missing_pass' | 'invalid_pass_email'> {
  const rawPass = process.env.SMTP_PASS?.trim() || '';
  const smtpPass = rawPass.replace(/\s+/g, '');
  if (!smtpPass) {
    return 'missing_pass';
  }
  if (smtpPass.includes('@')) {
    return 'invalid_pass_email';
  }

  const accountLabel = targetAuthType === 'roblox' ? `Roblox (${targetIdentifier})` : `Gmail (${targetIdentifier})`;
  const textBody = [
    `THÔNG BÁO ĐẶT LẠI MẬT KHẨU - BATTLE ULTRA SEA`,
    `================================================`,
    `Tài khoản được xác nhận khôi phục: ${accountLabel}`,
    ``,
    `Hệ thống đã tiếp nhận và tự động gửi thông báo đặt lại mật khẩu đến bạn (trong 2-3 ngày).`,
    `Vui lòng nhấn vào đường dẫn bên dưới để mở trang Đặt Lại Mật Khẩu:`,
    resetUrl,
    ``,
    `Lưu ý: Đường dẫn này có hiệu lực trong vòng 1 ngày (24 giờ) và chỉ sử dụng được 1 lần để bảo vệ tài khoản của bạn.`,
    `Nếu bạn không yêu cầu khôi phục mật khẩu, hãy bỏ qua email này.`,
    `================================================`,
  ].join('\n');

  await sendMailWithPortFallback({
    from: `"BATTLE ULTRA SEA" <${OTP_SENDER_EMAIL}>`,
    sender: OTP_SENDER_EMAIL,
    to: toEmail,
    replyTo: OTP_SENDER_EMAIL,
    subject: `[BATTLE ULTRA SEA] Thông Báo Đặt Lại Mật Khẩu (${targetIdentifier}) - Liên kết hết hạn sau 1 ngày`,
    text: textBody,
  });

  return 'sent';
}

function parseSubscribersArray(parsed: unknown): NotificationSubscriber[] {
  if (!Array.isArray(parsed)) return [];
  return parsed.filter(
    (item): item is NotificationSubscriber =>
      Boolean(item) &&
      typeof item.key === 'string' &&
      typeof item.identifier === 'string' &&
      typeof item.enabled === 'boolean'
  );
}

async function readNotificationSubscribersAsync(): Promise<NotificationSubscriber[]> {
  if (getRemoteKvConfig()) {
    const raw = await kvGetRaw(KV_KEY_SUBSCRIBERS);
    if (raw) {
      try {
        return parseSubscribersArray(JSON.parse(raw));
      } catch {
        return [];
      }
    }
  }
  if (!fs.existsSync(NOTIFY_SUBSCRIBERS_FILE)) return [];
  try {
    return parseSubscribersArray(
      JSON.parse(fs.readFileSync(NOTIFY_SUBSCRIBERS_FILE, 'utf-8'))
    );
  } catch {
    return [];
  }
}

async function writeNotificationSubscribersAsync(
  items: NotificationSubscriber[]
): Promise<void> {
  if (getRemoteKvConfig()) {
    await kvSetRaw(KV_KEY_SUBSCRIBERS, JSON.stringify(items));
  }
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(NOTIFY_SUBSCRIBERS_FILE, JSON.stringify(items, null, 2), 'utf-8');
  } catch {
    // Ignore local write error when remote KV is active
  }
}

const ALLOWED_REVIEW_RATINGS = new Set([0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5]);

function parseReviewsArray(parsed: unknown): WebReview[] {
  if (!Array.isArray(parsed)) return [];
  return parsed.filter(
    (item): item is WebReview =>
      Boolean(item) &&
      typeof item.id === 'string' &&
      typeof item.rating === 'number' &&
      ALLOWED_REVIEW_RATINGS.has(item.rating) &&
      typeof item.comment === 'string' &&
      typeof item.authorIdentifier === 'string' &&
      (item.authorAuthType === 'gmail' || item.authorAuthType === 'roblox') &&
      typeof item.createdAt === 'string'
  );
}

async function readReviewsAsync(): Promise<WebReview[]> {
  if (getRemoteKvConfig()) {
    const raw = await kvGetRaw(KV_KEY_REVIEWS);
    if (raw) {
      try {
        return parseReviewsArray(JSON.parse(raw));
      } catch {
        return [];
      }
    }
  }
  if (!fs.existsSync(REVIEWS_FILE)) return [];
  try {
    return parseReviewsArray(JSON.parse(fs.readFileSync(REVIEWS_FILE, 'utf-8')));
  } catch {
    return [];
  }
}

async function writeReviewsAsync(items: WebReview[]): Promise<void> {
  if (getRemoteKvConfig()) {
    await kvSetRaw(KV_KEY_REVIEWS, JSON.stringify(items));
  }
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(REVIEWS_FILE, JSON.stringify(items, null, 2), 'utf-8');
  } catch {
    // Ignore local write error when remote KV is active
  }
}

interface StoredUserProfileRecord extends UserProfile {
  key: string;
  updatedAt: string;
}

const MAX_AVATAR_DATA_URL_LENGTH = 280_000;
const SAFE_AVATAR_DATA_URL_REGEX =
  /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/;

function sanitizeProfileDisplayName(raw: string): string {
  return raw.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, 40);
}

function isValidAvatarDataUrl(value: string): boolean {
  if (value === '') return true;
  if (value.length > MAX_AVATAR_DATA_URL_LENGTH) return false;
  return SAFE_AVATAR_DATA_URL_REGEX.test(value);
}

function parseUserProfilesMap(parsed: unknown): Record<string, StoredUserProfileRecord> {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  const result: Record<string, StoredUserProfileRecord> = {};
  for (const [k, rawVal] of Object.entries(parsed as Record<string, unknown>)) {
    if (!rawVal || typeof rawVal !== 'object' || Array.isArray(rawVal)) continue;
    const obj = rawVal as Record<string, unknown>;
    const displayName =
      typeof obj.displayName === 'string' ? sanitizeProfileDisplayName(obj.displayName) : '';
    const avatarUrl =
      typeof obj.avatarUrl === 'string' && isValidAvatarDataUrl(obj.avatarUrl)
        ? obj.avatarUrl
        : '';
    const fallbackNum =
      typeof obj.linhThach === 'number' && Number.isFinite(obj.linhThach) && obj.linhThach >= 0
        ? Math.floor(obj.linhThach)
        : 0;
    let exactAmount = BigInt(fallbackNum);
    if (typeof obj.linhThachExact === 'string' && /^\d+$/.test(obj.linhThachExact)) {
      const parsedExact = BigInt(obj.linhThachExact);
      if (parsedExact >= 0n && parsedExact <= MAX_FINITE_LINH_THACH_BIGINT) {
        exactAmount = parsedExact;
      }
    }
    const linhThach = Number(exactAmount);
    const linhThachInf = obj.linhThachInf === true;
    const linhThachUnlocked = obj.linhThachUnlocked === true;
    const giftBoxClaimed = obj.giftBoxClaimed === true;
    result[k] = {
      key: k,
      displayName,
      avatarUrl,
      linhThach,
      linhThachExact: exactAmount.toString(),
      linhThachInf,
      linhThachUnlocked,
      giftBoxClaimed,
      updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : new Date().toISOString(),
    };
  }
  return result;
}

async function readUserProfilesMapAsync(): Promise<Record<string, StoredUserProfileRecord>> {
  if (getRemoteKvConfig()) {
    const raw = await kvGetRaw(KV_KEY_PROFILES);
    if (raw) {
      try {
        return parseUserProfilesMap(JSON.parse(raw));
      } catch {
        return {};
      }
    }
  }
  if (!fs.existsSync(USER_PROFILES_FILE)) return {};
  try {
    return parseUserProfilesMap(JSON.parse(fs.readFileSync(USER_PROFILES_FILE, 'utf-8')));
  } catch {
    return {};
  }
}

async function writeUserProfilesMapAsync(
  map: Record<string, StoredUserProfileRecord>
): Promise<void> {
  if (getRemoteKvConfig()) {
    const ok = await kvSetRaw(KV_KEY_PROFILES, JSON.stringify(map));
    if (!ok) {
      throw new Error('Không thể lưu hồ sơ người dùng lên cơ sở dữ liệu KV.');
    }
  }
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(USER_PROFILES_FILE, JSON.stringify(map, null, 2), 'utf-8');
  } catch (err) {
    if (!getRemoteKvConfig()) {
      throw err;
    }
  }
}

async function getUserProfileAsync(
  authType: AuthProviderType,
  identifier: string
): Promise<UserProfile> {
  const normalizedId = identifier.trim().toLowerCase();
  const key = `${authType}:${normalizedId}`;
  const isOwner = isOwnerAccount(authType, normalizedId);
  const map = await readUserProfilesMapAsync();
  const found = map[key];
  if (!found) {
    return {
      displayName: '',
      avatarUrl: '',
      linhThach: 0,
      linhThachExact: '0',
      linhThachInf: false,
      linhThachUnlocked: isOwner,
      giftBoxClaimed: false,
    };
  }
  const exactStr =
    typeof found.linhThachExact === 'string' && /^\d+$/.test(found.linhThachExact)
      ? found.linhThachExact
      : String(Math.max(0, Math.floor(found.linhThach || 0)));
  return {
    displayName: found.displayName,
    avatarUrl: found.avatarUrl,
    linhThach: found.linhThach,
    linhThachExact: exactStr,
    linhThachInf: isOwner ? Boolean(found.linhThachInf) : false,
    linhThachUnlocked: isOwner ? true : Boolean(found.linhThachUnlocked),
    giftBoxClaimed: Boolean(found.giftBoxClaimed),
  };
}

async function enrichUserProfileWithGiftBoxAsync(
  req: express.Request,
  user: AuthUser,
  baseProfile: UserProfile,
  storedUser?: StoredUser | null,
  profileRecord?: StoredUserProfileRecord | null
): Promise<UserProfile> {
  const status = await getGiftBoxClaimStatusAsync(req, user, storedUser, profileRecord);
  return {
    ...baseProfile,
    giftBoxClaimed: status.giftBoxClaimed,
    giftBoxBlockedReason: status.giftBoxBlockedReason,
  };
}

async function ensureUserProfileInitializedAsync(
  authType: AuthProviderType,
  identifier: string
): Promise<void> {
  const normalizedId = identifier.trim().toLowerCase();
  if (!normalizedId) return;
  const key = `${authType}:${normalizedId}`;
  const isOwner = isOwnerAccount(authType, normalizedId);
  const map = await readUserProfilesMapAsync();
  const existing = map[key];
  if (!existing) {
    map[key] = {
      key,
      displayName: '',
      avatarUrl: '',
      linhThach: 0,
      linhThachExact: '0',
      linhThachInf: false,
      linhThachUnlocked: isOwner,
      giftBoxClaimed: false,
      updatedAt: new Date().toISOString(),
    };
    await writeUserProfilesMapAsync(map);
  } else if (isOwner && !existing.linhThachUnlocked) {
    map[key] = {
      ...existing,
      linhThachUnlocked: true,
      updatedAt: new Date().toISOString(),
    };
    await writeUserProfilesMapAsync(map);
  }
}

async function notifySubscribedGmails(subject: string, textBody: string): Promise<void> {
  const subs = await readNotificationSubscribersAsync();
  const emails = subs
    .filter((sub) => sub.enabled && sub.authType === 'gmail')
    .map((sub) => sub.identifier);
  if (emails.length === 0) {
    return;
  }

  for (const recipient of emails) {
    try {
      await sendMailWithPortFallback({
        from: `"BATTLE ULTRA SEA" <${OTP_SENDER_EMAIL}>`,
        to: recipient,
        replyTo: OTP_SENDER_EMAIL,
        subject,
        text: textBody,
      });
    } catch (err) {
      console.error('Subscriber notification warning:', err);
    }
  }
}

function isOriginAllowed(origin: string, hostHeader?: string): boolean {
  try {
    const parsed = new URL(origin);
    if (hostHeader) {
      const hostCandidates = hostHeader
        .split(',')
        .map((h) => h.trim().toLowerCase())
        .filter(Boolean);
      if (hostCandidates.includes(parsed.host.toLowerCase())) {
        return true;
      }
    }
    if (
      parsed.hostname === 'localhost' ||
      parsed.hostname === '127.0.0.1'
    ) {
      return true;
    }
    const configuredOrigins = [
      process.env.APP_URL,
      process.env.VITE_API_BASE,
      process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : undefined,
      process.env.VERCEL_PROJECT_PRODUCTION_URL
        ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
        : undefined,
      ...(process.env.ALLOWED_ORIGINS || '').split(','),
    ]
      .map((item) => (item || '').trim().replace(/\/+$/, '').toLowerCase())
      .filter(Boolean);
    return configuredOrigins.includes(parsed.origin.toLowerCase());
  } catch {
    return false;
  }
}

const asyncRoute =
  (
    fn: (
      req: express.Request,
      res: express.Response,
      next: express.NextFunction
    ) => Promise<void>
  ) =>
  (req: express.Request, res: express.Response, next: express.NextFunction) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };

export function createApiApp(): express.Express {
  const app = express();
  app.set('trust proxy', 1);
  app.use('/api', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');

    const origin = req.headers.origin;
    const hostHeader = getRequestHostCandidates(req).join(',');
    if (origin && isOriginAllowed(origin, hostHeader)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type, Authorization, X-Requested-With, X-Device-Id'
      );
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });
  app.use(express.json({ limit: '1mb' }));
  app.use(
    '/api',
    asyncRoute(async (_req, _res, next) => {
      await ensureSigningKeyReady();
      next();
    })
  );

  // Auth status, owner first-run activation, session cookie restore, user registration & login
  app.get(
    '/api/auth/status',
    asyncRoute(async (req, res) => {
      const usingEnv = Boolean(process.env.ADMIN_PASSCODE?.trim());
      const [gmailOwnerConfigured, robloxOwnerConfigured] = await Promise.all([
        isOwnerAccountConfiguredAsync('gmail'),
        isOwnerAccountConfiguredAsync('roblox'),
      ]);
      const rawUser = extractAuthUser(req);
      let effectiveUser: AuthUser | null = null;
      let token: string | null = null;
      if (rawUser) {
        const stored = await findUserAsync(rawUser.authType, rawUser.identifier);
        if (stored?.banned) {
          clearSessionCookie(req, res);
          res.json({
            gmailOwnerConfigured,
            robloxOwnerConfigured,
            usingEnv,
            persistentStorageConfigured: Boolean(getRemoteKvConfig()),
            sessionPersistent: Boolean(
              process.env.SESSION_SECRET?.trim() || getRemoteKvConfig() || !IS_SERVERLESS
            ),
            user: null,
            token: null,
            banned: true,
          });
          return;
        }
        const fresh = issueUserToken(
          rawUser.authType,
          rawUser.identifier,
          stored?.role || rawUser.role
        );
        token = fresh.token;
        effectiveUser = fresh.user;
        await ensureUserProfileInitializedAsync(fresh.user.authType, fresh.user.identifier);
        setSessionCookie(req, res, fresh.token);
      }
      res.json({
        gmailOwnerConfigured,
        robloxOwnerConfigured,
        usingEnv,
        persistentStorageConfigured: Boolean(getRemoteKvConfig()),
        sessionPersistent: Boolean(
          process.env.SESSION_SECRET?.trim() || getRemoteKvConfig() || !IS_SERVERLESS
        ),
        user: effectiveUser,
        token,
      });
    })
  );

  app.post('/api/auth/logout', (req, res) => {
    if (!hasValidCookieCsrf(req)) {
      res.status(403).json({ error: 'Yêu cầu bị từ chối do thiếu xác thực nguồn gốc.' });
      return;
    }
    clearSessionCookie(req, res);
    res.json({ ok: true });
  });

  app.post(
    '/api/auth/switch-session',
    asyncRoute(async (req, res) => {
      if (!hasValidCookieCsrf(req)) {
        res.status(403).json({ error: 'Yêu cầu bị từ chối do thiếu xác thực nguồn gốc.' });
        return;
      }
      const bearer = extractBearerToken(req);
      const verified = bearer ? verifySessionToken(bearer) : null;
      if (!verified) {
        res.status(401).json({ error: 'Phiên tài khoản đã hết hạn. Vui lòng đăng nhập lại.' });
        return;
      }
      const stored = await findUserAsync(verified.authType, verified.identifier);
      if (stored?.banned) {
        res.status(403).json({
          error: 'Tài khoản này đã bị cấm (Ban) và không thể đăng nhập lại.',
        });
        return;
      }
      const fresh = issueUserToken(
        verified.authType,
        verified.identifier,
        stored?.role || verified.role
      );
      setSessionCookie(req, res, fresh.token);
      res.json(fresh);
    })
  );

  app.get('/api/auth/captcha/challenge', (_req, res) => {
    res.json(createRotateStep(1));
  });

  app.post('/api/auth/captcha/verify', (req, res) => {
    cleanupExpiredNonces(consumedCaptchaNonces);
    const parsed = verifyTimedPayload<{
      nonce: string;
      step?: number;
      shapeId?: string;
      targetAngle?: number;
      exp: number;
    }>(req.body?.challengeToken);

    const rawAngle = Number(req.body?.angle);
    if (!parsed || consumedCaptchaNonces.has(parsed.nonce)) {
      res.status(400).json({ error: 'Thử thách xác minh đã hết hạn. Vui lòng thử lại.' });
      return;
    }
    consumedCaptchaNonces.set(parsed.nonce, parsed.exp);

    if (!Number.isFinite(rawAngle)) {
      res.status(400).json({ error: 'Góc xoay không hợp lệ.' });
      return;
    }

    const normalizedAngle = ((Math.round(rawAngle) % 360) + 360) % 360;
    if (normalizedAngle !== parsed.targetAngle) {
      res.status(400).json({ error: 'Hướng hình bên phải chưa giống bên trái. Vui lòng thử lại.' });
      return;
    }

    if (parsed.step === 1) {
      res.json({
        ok: true,
        stepComplete: 1,
        nextChallenge: createRotateStep(2, parsed.shapeId),
      });
      return;
    }

    const humanToken = signTimedPayload({
      nonce: crypto.randomBytes(16).toString('hex'),
      purpose: 'human',
      exp: Date.now() + 10 * 60 * 1000,
    });
    res.json({ ok: true, stepComplete: 2, humanToken });
  });

  app.post(
    '/api/auth/claim-owner',
    asyncRoute(async (req, res) => {
      const ip = req.ip || 'unknown';
      if (!checkAuthRateLimit(ip)) {
        res.status(429).json({ error: 'Thử quá nhiều lần. Vui lòng đợi ít phút.' });
        return;
      }

      const authType: AuthProviderType = req.body?.authType === 'roblox' ? 'roblox' : 'gmail';
      const rawId =
        typeof req.body?.identifier === 'string'
          ? req.body.identifier
          : typeof req.body?.email === 'string'
            ? req.body.email
            : '';
      const identifier = rawId.trim().toLowerCase();
      const password = typeof req.body?.password === 'string' ? req.body.password : '';

      if (!isOwnerAccount(authType, identifier)) {
        res.status(403).json({
          error:
            authType === 'roblox'
              ? 'Tên Roblox này không phải tài khoản chủ sở hữu được cấp quyền.'
              : 'Gmail này không phải tài khoản chủ sở hữu được cấp quyền.',
        });
        return;
      }

      if (await isOwnerAccountConfiguredAsync(authType, identifier)) {
        res.status(403).json({ error: 'Tài khoản chủ sở hữu đã được thiết lập trước đó.' });
        return;
      }
      if (password.length < 6 || password.length > 128) {
        res.status(400).json({ error: 'Mật khẩu phải từ 6 đến 128 ký tự.' });
        return;
      }

      const { salt, hash } = hashPasswordScrypt(password);
      const users = (await readUsersAsync()).filter(
        (u) => !(u.authType === authType && u.identifier === identifier)
      );
      users.push({
        identifier,
        authType,
        salt,
        hash,
        role: 'admin',
        createdAt: new Date().toISOString(),
      });
      await writeUsersAsync(users);

      const session = issueUserToken(authType, identifier);
      setSessionCookie(req, res, session.token);
      res.json(session);
    })
  );

  app.post(
    '/api/auth/register/request-otp',
    asyncRoute(async (req, res) => {
      const ip = req.ip || 'unknown';
      if (!checkAuthRateLimit(ip)) {
        res.status(429).json({ error: 'Thử quá nhiều lần. Vui lòng đợi ít phút.' });
        return;
      }

      const email =
        typeof req.body?.email === 'string'
          ? req.body.email.trim().toLowerCase()
          : typeof req.body?.identifier === 'string'
            ? req.body.identifier.trim().toLowerCase()
            : '';
      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      const confirmPassword =
        typeof req.body?.confirmPassword === 'string' ? req.body.confirmPassword : '';

      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!emailRegex.test(email) || email.length > 160) {
        res.status(400).json({ error: 'Vui lòng nhập địa chỉ Gmail hợp lệ.' });
        return;
      }

      if (isOwnerAccount('gmail', email)) {
        const configured = await isOwnerAccountConfiguredAsync('gmail', email);
        res.status(403).json({
          error: configured
            ? 'Gmail chủ sở hữu đã được kích hoạt. Vui lòng chuyển sang Đăng nhập.'
            : 'Gmail chủ sở hữu chưa được kích hoạt trên máy chủ này. Vui lòng dùng mục Kích hoạt chủ sở hữu.',
          needsOwnerClaim: !configured,
        });
        return;
      }

      if (password.length < 6 || password.length > 128) {
        res.status(400).json({ error: 'Mật khẩu phải từ 6 đến 128 ký tự.' });
        return;
      }
      if (password !== confirmPassword) {
        res.status(400).json({ error: 'Mật khẩu xác nhận không khớp.' });
        return;
      }

      const users = await readUsersAsync();
      const existingGmailUser = users.find((u) => u.authType === 'gmail' && u.identifier === email);
      if (existingGmailUser) {
        if (existingGmailUser.banned) {
          res.status(403).json({
            error: 'Tài khoản Gmail này đã bị cấm (Ban) và không thể đăng ký hoặc đăng nhập lại.',
          });
          return;
        }
        res.status(409).json({ error: 'Gmail này đã được đăng ký. Vui lòng chuyển sang Đăng nhập.' });
        return;
      }

      const duplicateCheck = await checkRegistrationDeviceOrIpBlockedAsync(req, users, 'gmail');
      if (duplicateCheck.blocked) {
        res.status(403).json({ error: duplicateCheck.reason });
        return;
      }

      const existingPendingReg = pendingOtps.get(email);
      const parsedResendRegToken =
        req.body?.resend === true
          ? verifyTimedPayload<{
              nonce: string;
              exp: number;
              purpose?: string;
              email?: string;
              salt?: string;
              passwordHash?: string;
            }>(req.body?.otpToken)
          : null;
      const isVerifiedRegResend =
        req.body?.resend === true &&
        ((Boolean(existingPendingReg) &&
          Date.now() <= (existingPendingReg?.expiresAt ?? 0) &&
          verifyPasswordScrypt(
            password,
            existingPendingReg!.salt,
            existingPendingReg!.passwordHash
          )) ||
          (Boolean(parsedResendRegToken) &&
            parsedResendRegToken?.purpose === 'reg-otp' &&
            parsedResendRegToken?.email === email &&
            typeof parsedResendRegToken.salt === 'string' &&
            typeof parsedResendRegToken.passwordHash === 'string' &&
            verifyPasswordScrypt(
              password,
              parsedResendRegToken.salt,
              parsedResendRegToken.passwordHash
            )));

      if (!isVerifiedRegResend && !verifyAndConsumeHumanToken(req.body?.humanToken)) {
        res.status(400).json({ error: 'Vui lòng xác nhận "Tôi không phải người máy" trước khi nhận OTP.' });
        return;
      }

      const otp = String(crypto.randomInt(100000, 1000000));
      const { salt, hash } = hashPasswordScrypt(password);

      try {
        const sendResult = await sendRegistrationOtpEmail(email, otp);
        if (sendResult === 'missing_pass') {
          res.status(400).json({
            error:
              'Chưa cấu hình biến môi trường SMTP_PASS trên máy chủ (nhập Mật khẩu ứng dụng Gmail 16 ký tự của battleultraseasupport@gmail.com vào Settings → Secrets hoặc Vercel Environment Variables).',
          });
          return;
        }
        if (sendResult === 'invalid_pass_email') {
          res.status(400).json({
            error:
              'SMTP_PASS phải là Mật khẩu ứng dụng Gmail 16 ký tự (App Password), không phải địa chỉ Gmail.',
          });
          return;
        }
      } catch (err) {
        console.error('OTP email error:', err);
        res.status(400).json({
          error: formatSmtpErrorMessage(
            err,
            'Không thể gửi OTP qua SMTP. Hãy kiểm tra biến môi trường SMTP_PASS trên máy chủ.'
          ),
        });
        return;
      }

      const otpHash = hashOtpCode(email, otp);
      const expiresAt = Date.now() + OTP_TTL_MS;
      pendingOtps.set(email, {
        email,
        salt,
        passwordHash: hash,
        otpHash,
        expiresAt,
        attempts: 0,
      });

      const otpToken = signTimedPayload({
        nonce: crypto.randomBytes(12).toString('hex'),
        purpose: 'reg-otp',
        email,
        salt,
        passwordHash: hash,
        otpHash,
        exp: expiresAt,
      });

      res.json({
        ok: true,
        senderEmail: OTP_SENDER_EMAIL,
        email,
        otpToken,
      });
    })
  );

  app.post(
    '/api/auth/register/verify-otp',
    asyncRoute(async (req, res) => {
      cleanupExpiredNonces(consumedOtpNonces);
      const ip = req.ip || 'unknown';
      if (!checkAuthRateLimit(ip)) {
        res.status(429).json({ error: 'Thử quá nhiều lần. Vui lòng đợi ít phút.' });
        return;
      }

      const email =
        typeof req.body?.email === 'string'
          ? req.body.email.trim().toLowerCase()
          : typeof req.body?.identifier === 'string'
            ? req.body.identifier.trim().toLowerCase()
            : '';
      const otp = typeof req.body?.otp === 'string' ? req.body.otp.trim() : '';

      if (!/^\d{6}$/.test(otp)) {
        res.status(400).json({ error: 'Mã OTP phải gồm đúng 6 chữ số.' });
        return;
      }

      const pending = pendingOtps.get(email);
      const parsedOtpToken = verifyTimedPayload<{
        nonce: string;
        exp: number;
        purpose?: string;
        email?: string;
        salt?: string;
        passwordHash?: string;
        otpHash?: string;
      }>(req.body?.otpToken);

      const validTokenPending =
        parsedOtpToken &&
        parsedOtpToken.purpose === 'reg-otp' &&
        parsedOtpToken.email === email &&
        typeof parsedOtpToken.salt === 'string' &&
        typeof parsedOtpToken.passwordHash === 'string' &&
        typeof parsedOtpToken.otpHash === 'string' &&
        !consumedOtpNonces.has(parsedOtpToken.nonce)
          ? parsedOtpToken
          : null;

      if (!pending && !validTokenPending) {
        res.status(400).json({ error: 'Không tìm thấy yêu cầu OTP cho Gmail này. Vui lòng đăng ký lại.' });
        return;
      }

      if (pending && Date.now() > pending.expiresAt && !validTokenPending) {
        pendingOtps.delete(email);
        res.status(400).json({ error: 'Mã OTP đã hết hạn. Vui lòng gửi lại mã mới.' });
        return;
      }

      if (pending && pending.attempts >= 5) {
        pendingOtps.delete(email);
        if (validTokenPending) {
          consumedOtpNonces.set(validTokenPending.nonce, validTokenPending.exp);
        }
        res.status(429).json({ error: 'Nhập sai mã OTP quá 5 lần. Vui lòng yêu cầu mã mới.' });
        return;
      }

      const targetOtpHash = validTokenPending?.otpHash || pending?.otpHash || '';
      const targetSalt = validTokenPending?.salt || pending?.salt || '';
      const targetPasswordHash =
        validTokenPending?.passwordHash || pending?.passwordHash || '';

      const expectedBuf = Buffer.from(targetOtpHash, 'hex');
      const actualBuf = Buffer.from(hashOtpCode(email, otp), 'hex');
      if (
        expectedBuf.length !== actualBuf.length ||
        !crypto.timingSafeEqual(expectedBuf, actualBuf)
      ) {
        if (pending) {
          pending.attempts += 1;
          res.status(400).json({
            error: `Mã OTP không chính xác (còn ${Math.max(0, 5 - pending.attempts)} lần thử).`,
          });
        } else {
          res.status(400).json({ error: 'Mã OTP không chính xác.' });
        }
        return;
      }

      const users = await readUsersAsync();
      const existingGmailUser = users.find((u) => u.authType === 'gmail' && u.identifier === email);
      if (existingGmailUser) {
        pendingOtps.delete(email);
        if (existingGmailUser.banned) {
          res.status(403).json({
            error: 'Tài khoản Gmail này đã bị cấm (Ban) và không thể đăng ký hoặc đăng nhập lại.',
          });
          return;
        }
        res.status(409).json({ error: 'Gmail này đã được đăng ký trước đó. Vui lòng đăng nhập.' });
        return;
      }

      const duplicateCheck = await checkRegistrationDeviceOrIpBlockedAsync(req, users, 'gmail');
      if (duplicateCheck.blocked) {
        res.status(403).json({ error: duplicateCheck.reason });
        return;
      }

      const { networkIp, primaryDeviceId } = await recordRegistrationDeviceAndIpAsync(
        req,
        res,
        'gmail',
        email
      );

      users.push({
        identifier: email,
        authType: 'gmail',
        salt: targetSalt,
        hash: targetPasswordHash,
        role: 'user',
        registeredIp: networkIp !== 'unknown' ? networkIp : undefined,
        registeredDeviceId: primaryDeviceId,
        createdAt: new Date().toISOString(),
      });
      await writeUsersAsync(users);
      await ensureUserProfileInitializedAsync('gmail', email);
      pendingOtps.delete(email);
      if (validTokenPending) {
        consumedOtpNonces.set(validTokenPending.nonce, validTokenPending.exp);
      }

      const accountProof = signTimedPayload({
        nonce: crypto.randomBytes(12).toString('hex'),
        purpose: 'account-sync',
        authType: 'gmail',
        identifier: email,
        salt: targetSalt,
        hash: targetPasswordHash,
        exp: Date.now() + 30 * 60 * 1000,
      });

      res.json({
        ok: true,
        email,
        accountProof,
      });
    })
  );

  app.post(
    '/api/auth/register',
    asyncRoute(async (req, res) => {
      const ip = req.ip || 'unknown';
      if (!checkAuthRateLimit(ip)) {
        res.status(429).json({ error: 'Thử quá nhiều lần. Vui lòng đợi ít phút.' });
        return;
      }

      const authType: AuthProviderType = req.body?.authType === 'roblox' ? 'roblox' : 'gmail';
      if (authType === 'gmail') {
        res.status(400).json({ error: 'Đăng ký Gmail cần xác minh qua mã OTP 6 số.' });
        return;
      }

      const rawId =
        typeof req.body?.identifier === 'string'
          ? req.body.identifier
          : typeof req.body?.email === 'string'
            ? req.body.email
            : '';
      const identifier = rawId.trim().toLowerCase();
      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      const confirmPassword =
        typeof req.body?.confirmPassword === 'string' ? req.body.confirmPassword : '';

      const robloxRegex = /^[a-zA-Z0-9_]{3,32}$/;
      if (!robloxRegex.test(rawId.trim())) {
        res.status(400).json({
          error: 'Tên tài khoản Roblox phải từ 3–32 ký tự (chữ cái, số hoặc dấu _).',
        });
        return;
      }

      const isRobloxOwner = isOwnerAccount('roblox', identifier);
      const ownerConfigured = isRobloxOwner
        ? await isOwnerAccountConfiguredAsync('roblox', identifier)
        : false;
      if (isRobloxOwner && ownerConfigured) {
        res.status(409).json({
          error: 'Tài khoản Roblox chủ sở hữu đã được kích hoạt. Vui lòng chuyển sang Đăng nhập.',
        });
        return;
      }

      if (password.length < 6 || password.length > 128) {
        res.status(400).json({ error: 'Mật khẩu phải từ 6 đến 128 ký tự.' });
        return;
      }
      if (password !== confirmPassword) {
        res.status(400).json({ error: 'Mật khẩu xác nhận không khớp.' });
        return;
      }

      const users = await readUsersAsync();
      const existingRobloxUser = users.find((u) => u.authType === 'roblox' && u.identifier === identifier);
      if (existingRobloxUser) {
        if (existingRobloxUser.banned && !isRobloxOwner) {
          res.status(403).json({
            error: 'Tài khoản Roblox này đã bị cấm (Ban) và không thể đăng ký hoặc đăng nhập lại.',
          });
          return;
        }
        res.status(409).json({
          error: 'Tài khoản Roblox này đã được đăng ký. Vui lòng chuyển sang Đăng nhập.',
        });
        return;
      }

      if (!isRobloxOwner) {
        const duplicateCheck = await checkRegistrationDeviceOrIpBlockedAsync(req, users, 'roblox');
        if (duplicateCheck.blocked) {
          res.status(403).json({ error: duplicateCheck.reason });
          return;
        }
      }

      if (!verifyAndConsumeHumanToken(req.body?.humanToken)) {
        res.status(400).json({ error: 'Vui lòng xác nhận "Tôi không phải người máy" trước khi đăng ký.' });
        return;
      }

      let recordedMeta: { networkIp?: string; primaryDeviceId?: string } = {};
      if (!isRobloxOwner) {
        recordedMeta = await recordRegistrationDeviceAndIpAsync(req, res, 'roblox', identifier);
      }

      const { salt, hash } = hashPasswordScrypt(password);
      users.push({
        identifier,
        authType: 'roblox',
        salt,
        hash,
        role: isRobloxOwner ? 'admin' : 'user',
        registeredIp:
          recordedMeta.networkIp && recordedMeta.networkIp !== 'unknown'
            ? recordedMeta.networkIp
            : undefined,
        registeredDeviceId: recordedMeta.primaryDeviceId,
        createdAt: new Date().toISOString(),
      });
      await writeUsersAsync(users);
      await ensureUserProfileInitializedAsync('roblox', identifier);

      const session = issueUserToken('roblox', identifier, isRobloxOwner ? 'admin' : 'user');
      setSessionCookie(req, res, session.token);
      res.json(session);
    })
  );

  app.post(
    '/api/auth/login',
    asyncRoute(async (req, res) => {
      const ip = req.ip || 'unknown';
      if (!checkAuthRateLimit(ip)) {
        res.status(429).json({ error: 'Thử quá nhiều lần. Vui lòng đợi ít phút.' });
        return;
      }

      const authType: AuthProviderType = req.body?.authType === 'roblox' ? 'roblox' : 'gmail';
      const rawId =
        typeof req.body?.identifier === 'string'
          ? req.body.identifier
          : typeof req.body?.email === 'string'
            ? req.body.email
            : '';
      const identifier = rawId.trim().toLowerCase();
      const password = typeof req.body?.password === 'string' ? req.body.password : '';

      if (!identifier || !password) {
        res.status(400).json({
          error:
            authType === 'roblox'
              ? 'Vui lòng nhập đầy đủ Tên tài khoản Roblox và mật khẩu.'
              : 'Vui lòng nhập đầy đủ Gmail và mật khẩu.',
        });
        return;
      }

      const invalidMsg =
        authType === 'roblox'
          ? 'Tên tài khoản Roblox hoặc mật khẩu không đúng.'
          : 'Gmail hoặc mật khẩu không đúng.';

      if (isOwnerAccount(authType, identifier)) {
        const envPasscode = process.env.ADMIN_PASSCODE?.trim();
        const ownerUser = await findUserAsync(authType, identifier);
        if (envPasscode && verifyEnvPasscode(password, envPasscode)) {
          const session = issueUserToken(authType, identifier);
          setSessionCookie(req, res, session.token);
          res.json(session);
          return;
        }
        if (ownerUser && verifyPasswordScrypt(password, ownerUser.salt, ownerUser.hash)) {
          const session = issueUserToken(authType, identifier);
          setSessionCookie(req, res, session.token);
          res.json(session);
          return;
        }
        if (!envPasscode && !ownerUser) {
          res.status(403).json({
            error:
              'Tài khoản chủ sở hữu chưa được kích hoạt trên máy chủ này. Vui lòng thiết lập mật khẩu ở mục Kích Hoạt Chủ Sở Hữu.',
            needsOwnerClaim: true,
          });
          return;
        }
        res.status(401).json({ error: invalidMsg });
        return;
      }

      const regularUser = await findUserAsync(authType, identifier);
      if (regularUser?.banned) {
        res.status(403).json({
          error: 'Tài khoản này đã bị cấm (Ban) và không thể đăng nhập lại.',
        });
        return;
      }
      if (regularUser && verifyPasswordScrypt(password, regularUser.salt, regularUser.hash)) {
        await ensureUserProfileInitializedAsync(authType, regularUser.identifier);
        const session = issueUserToken(authType, regularUser.identifier, regularUser.role);
        setSessionCookie(req, res, session.token);
        res.json(session);
        return;
      }

      if (!regularUser && authType === 'gmail') {
        const parsedProof = verifyTimedPayload<{
          nonce: string;
          exp: number;
          purpose?: string;
          authType?: string;
          identifier?: string;
          salt?: string;
          hash?: string;
        }>(req.body?.accountProof);
        if (
          parsedProof &&
          parsedProof.purpose === 'account-sync' &&
          parsedProof.authType === 'gmail' &&
          parsedProof.identifier === identifier &&
          typeof parsedProof.salt === 'string' &&
          typeof parsedProof.hash === 'string' &&
          verifyPasswordScrypt(password, parsedProof.salt, parsedProof.hash)
        ) {
          const users = await readUsersAsync();
          if (!users.some((u) => u.authType === 'gmail' && u.identifier === identifier)) {
            users.push({
              identifier,
              authType: 'gmail',
              salt: parsedProof.salt,
              hash: parsedProof.hash,
              role: 'user',
              createdAt: new Date().toISOString(),
            });
            await writeUsersAsync(users);
          }
          const session = issueUserToken('gmail', identifier);
          setSessionCookie(req, res, session.token);
          res.json(session);
          return;
        }
      }

      res.status(401).json({ error: invalidMsg });
    })
  );

  // Change password for Roblox accounts (direct, NO OTP)
  app.post(
    '/api/auth/change-password',
    asyncRoute(async (req, res) => {
      if (!hasValidCookieCsrf(req)) {
        res.status(403).json({ error: 'Yêu cầu bị từ chối do thiếu xác thực nguồn gốc.' });
        return;
      }
      const ip = req.ip || 'unknown';
      if (!checkAuthRateLimit(ip)) {
        res.status(429).json({ error: 'Thử quá nhiều lần. Vui lòng đợi ít phút.' });
        return;
      }

      const user = extractAuthUser(req);
      if (!user) {
        res.status(401).json({ error: 'Vui lòng đăng nhập để đổi mật khẩu.' });
        return;
      }
      if (user.authType !== 'roblox') {
        res.status(400).json({ error: 'Tài khoản Gmail cần xác minh qua mã OTP 6 số.' });
        return;
      }

      const currentPassword =
        typeof req.body?.currentPassword === 'string' ? req.body.currentPassword : '';
      const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';
      const confirmNewPassword =
        typeof req.body?.confirmNewPassword === 'string' ? req.body.confirmNewPassword : '';

      if (!currentPassword || !newPassword || !confirmNewPassword) {
        res.status(400).json({ error: 'Vui lòng nhập đầy đủ 3 ô mật khẩu.' });
        return;
      }
      if (newPassword.length < 6 || newPassword.length > 128) {
        res.status(400).json({ error: 'Mật khẩu mới phải từ 6 đến 128 ký tự.' });
        return;
      }
      if (newPassword !== confirmNewPassword) {
        res.status(400).json({ error: 'Mật khẩu xác nhận không khớp.' });
        return;
      }
      if (newPassword === currentPassword) {
        res.status(400).json({ error: 'Mật khẩu mới phải khác mật khẩu hiện tại.' });
        return;
      }

      if (isOwnerAccount('roblox', user.identifier) && process.env.ADMIN_PASSCODE?.trim()) {
        res.status(400).json({
          error:
            'Tài khoản chủ sở hữu đang dùng ADMIN_PASSCODE trong biến môi trường, hãy đổi trực tiếp ở cấu hình máy chủ.',
        });
        return;
      }

      const users = await readUsersAsync();
      const target = users.find((u) => u.authType === 'roblox' && u.identifier === user.identifier);
      if (target?.banned) {
        res.status(403).json({ error: 'Tài khoản này đã bị cấm (Ban).' });
        return;
      }
      if (!target || !verifyPasswordScrypt(currentPassword, target.salt, target.hash)) {
        res.status(401).json({ error: 'Mật khẩu hiện tại không đúng.' });
        return;
      }

      if (!verifyAndConsumeHumanToken(req.body?.humanToken)) {
        res.status(400).json({ error: 'Vui lòng xác nhận "Tôi không phải người máy" trước khi đổi mật khẩu.' });
        return;
      }

      const { salt, hash } = hashPasswordScrypt(newPassword);
      target.salt = salt;
      target.hash = hash;
      await writeUsersAsync(users);
      res.json({ ok: true });
    })
  );

  // Step 1: Request 6-digit OTP to change password for Gmail accounts
  app.post(
    '/api/auth/change-password/request-otp',
    asyncRoute(async (req, res) => {
      if (!hasValidCookieCsrf(req)) {
        res.status(403).json({ error: 'Yêu cầu bị từ chối do thiếu xác thực nguồn gốc.' });
        return;
      }
      const ip = req.ip || 'unknown';
      if (!checkAuthRateLimit(ip)) {
        res.status(429).json({ error: 'Thử quá nhiều lần. Vui lòng đợi ít phút.' });
        return;
      }

      const user = extractAuthUser(req);
      if (!user) {
        res.status(401).json({ error: 'Vui lòng đăng nhập để đổi mật khẩu.' });
        return;
      }
      if (user.authType !== 'gmail') {
        res.status(400).json({ error: 'Chỉ tài khoản Gmail mới dùng xác minh OTP.' });
        return;
      }

      const currentPassword =
        typeof req.body?.currentPassword === 'string' ? req.body.currentPassword : '';
      const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';
      const confirmNewPassword =
        typeof req.body?.confirmNewPassword === 'string' ? req.body.confirmNewPassword : '';

      if (!currentPassword || !newPassword || !confirmNewPassword) {
        res.status(400).json({ error: 'Vui lòng nhập đầy đủ 3 ô mật khẩu.' });
        return;
      }
      if (newPassword.length < 6 || newPassword.length > 128) {
        res.status(400).json({ error: 'Mật khẩu mới phải từ 6 đến 128 ký tự.' });
        return;
      }
      if (newPassword !== confirmNewPassword) {
        res.status(400).json({ error: 'Mật khẩu xác nhận không khớp.' });
        return;
      }
      if (newPassword === currentPassword) {
        res.status(400).json({ error: 'Mật khẩu mới phải khác mật khẩu hiện tại.' });
        return;
      }

      if (isOwnerAccount('gmail', user.identifier) && process.env.ADMIN_PASSCODE?.trim()) {
        res.status(400).json({
          error:
            'Tài khoản chủ sở hữu đang dùng ADMIN_PASSCODE trong biến môi trường, hãy đổi trực tiếp ở cấu hình máy chủ.',
        });
        return;
      }

      const existingUser = await findUserAsync('gmail', user.identifier);
      if (existingUser?.banned) {
        res.status(403).json({ error: 'Tài khoản này đã bị cấm (Ban).' });
        return;
      }
      if (!existingUser || !verifyPasswordScrypt(currentPassword, existingUser.salt, existingUser.hash)) {
        res.status(401).json({ error: 'Mật khẩu hiện tại không đúng.' });
        return;
      }

      const pwKey = `gmail:${user.identifier}`;
      const existingPendingPw = pendingPasswordOtps.get(pwKey);
      const parsedResendPwToken =
        req.body?.resend === true
          ? verifyTimedPayload<{
              nonce: string;
              exp: number;
              purpose?: string;
              email?: string;
              salt?: string;
              newPasswordHash?: string;
            }>(req.body?.otpToken)
          : null;
      const isVerifiedPwResend =
        req.body?.resend === true &&
        ((Boolean(existingPendingPw) &&
          Date.now() <= (existingPendingPw?.expiresAt ?? 0) &&
          verifyPasswordScrypt(
            newPassword,
            existingPendingPw!.salt,
            existingPendingPw!.newPasswordHash
          )) ||
          (Boolean(parsedResendPwToken) &&
            parsedResendPwToken?.purpose === 'pw-otp' &&
            parsedResendPwToken?.email === user.identifier &&
            typeof parsedResendPwToken.salt === 'string' &&
            typeof parsedResendPwToken.newPasswordHash === 'string' &&
            verifyPasswordScrypt(
              newPassword,
              parsedResendPwToken.salt,
              parsedResendPwToken.newPasswordHash
            )));

      if (!isVerifiedPwResend && !verifyAndConsumeHumanToken(req.body?.humanToken)) {
        res.status(400).json({ error: 'Vui lòng xác nhận "Tôi không phải người máy" trước khi nhận OTP.' });
        return;
      }

      const otp = String(crypto.randomInt(100000, 1000000));
      const { salt, hash } = hashPasswordScrypt(newPassword);

      try {
        const sendResult = await sendPasswordChangeOtpEmail(user.identifier, otp);
        if (sendResult === 'missing_pass') {
          res.status(400).json({
            error:
              'Chưa cấu hình biến môi trường SMTP_PASS trên máy chủ để gửi mã OTP đổi mật khẩu.',
          });
          return;
        }
        if (sendResult === 'invalid_pass_email') {
          res.status(400).json({
            error: 'SMTP_PASS phải là Mật khẩu ứng dụng Gmail 16 ký tự.',
          });
          return;
        }
      } catch (err) {
        console.error('Change password OTP error:', err);
        res.status(400).json({
          error: formatSmtpErrorMessage(
            err,
            'Không thể gửi mã OTP tới Gmail của bạn. Vui lòng kiểm tra biến môi trường SMTP_PASS.'
          ),
        });
        return;
      }

      const key = `gmail:${user.identifier}`;
      const otpHash = hashOtpCode(user.identifier, otp);
      const expiresAt = Date.now() + OTP_TTL_MS;
      pendingPasswordOtps.set(key, {
        key,
        email: user.identifier,
        salt,
        newPasswordHash: hash,
        otpHash,
        expiresAt,
        attempts: 0,
      });

      const otpToken = signTimedPayload({
        nonce: crypto.randomBytes(12).toString('hex'),
        purpose: 'pw-otp',
        email: user.identifier,
        salt,
        newPasswordHash: hash,
        otpHash,
        exp: expiresAt,
      });

      res.json({ ok: true, email: user.identifier, otpToken });
    })
  );

  // Step 2: Verify 6-digit OTP and commit Gmail password change
  app.post(
    '/api/auth/change-password/verify-otp',
    asyncRoute(async (req, res) => {
      if (!hasValidCookieCsrf(req)) {
        res.status(403).json({ error: 'Yêu cầu bị từ chối do thiếu xác thực nguồn gốc.' });
        return;
      }
      cleanupExpiredNonces(consumedOtpNonces);
      const ip = req.ip || 'unknown';
      if (!checkAuthRateLimit(ip)) {
        res.status(429).json({ error: 'Thử quá nhiều lần. Vui lòng đợi ít phút.' });
        return;
      }

      const user = extractAuthUser(req);
      if (!user) {
        res.status(401).json({ error: 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.' });
        return;
      }
      if (user.authType !== 'gmail') {
        res.status(400).json({ error: 'Chỉ tài khoản Gmail mới dùng xác minh OTP.' });
        return;
      }

      const otp = typeof req.body?.otp === 'string' ? req.body.otp.trim() : '';
      if (!/^\d{6}$/.test(otp)) {
        res.status(400).json({ error: 'Mã OTP phải gồm đúng 6 chữ số.' });
        return;
      }

      const key = `gmail:${user.identifier}`;
      const pending = pendingPasswordOtps.get(key);
      const parsedPwToken = verifyTimedPayload<{
        nonce: string;
        exp: number;
        purpose?: string;
        email?: string;
        salt?: string;
        newPasswordHash?: string;
        otpHash?: string;
      }>(req.body?.otpToken);

      const validTokenPending =
        parsedPwToken &&
        parsedPwToken.purpose === 'pw-otp' &&
        parsedPwToken.email === user.identifier &&
        typeof parsedPwToken.salt === 'string' &&
        typeof parsedPwToken.newPasswordHash === 'string' &&
        typeof parsedPwToken.otpHash === 'string' &&
        !consumedOtpNonces.has(parsedPwToken.nonce)
          ? parsedPwToken
          : null;

      if (!pending && !validTokenPending) {
        res.status(400).json({ error: 'Không tìm thấy yêu cầu đổi mật khẩu. Vui lòng thao tác lại.' });
        return;
      }

      if (pending && Date.now() > pending.expiresAt && !validTokenPending) {
        pendingPasswordOtps.delete(key);
        res.status(400).json({ error: 'Mã OTP đã hết hạn. Vui lòng yêu cầu gửi lại mã mới.' });
        return;
      }

      if (pending && pending.attempts >= 5) {
        pendingPasswordOtps.delete(key);
        if (validTokenPending) {
          consumedOtpNonces.set(validTokenPending.nonce, validTokenPending.exp);
        }
        res.status(429).json({ error: 'Nhập sai mã OTP quá 5 lần. Vui lòng thử lại từ đầu.' });
        return;
      }

      const targetOtpHash = validTokenPending?.otpHash || pending?.otpHash || '';
      const targetSalt = validTokenPending?.salt || pending?.salt || '';
      const targetNewPasswordHash =
        validTokenPending?.newPasswordHash || pending?.newPasswordHash || '';

      const expectedBuf = Buffer.from(targetOtpHash, 'hex');
      const actualBuf = Buffer.from(hashOtpCode(user.identifier, otp), 'hex');
      if (
        expectedBuf.length !== actualBuf.length ||
        !crypto.timingSafeEqual(expectedBuf, actualBuf)
      ) {
        if (pending) {
          pending.attempts += 1;
          res.status(400).json({
            error: `Mã OTP không chính xác (còn ${Math.max(0, 5 - pending.attempts)} lần thử).`,
          });
        } else {
          res.status(400).json({ error: 'Mã OTP không chính xác.' });
        }
        return;
      }

      const users = await readUsersAsync();
      const target = users.find((u) => u.authType === 'gmail' && u.identifier === user.identifier);
      if (target) {
        target.salt = targetSalt;
        target.hash = targetNewPasswordHash;
      } else {
        users.push({
          identifier: user.identifier,
          authType: 'gmail',
          salt: targetSalt,
          hash: targetNewPasswordHash,
          role: isOwnerAccount('gmail', user.identifier) ? 'admin' : 'user',
          createdAt: new Date().toISOString(),
        });
      }
      await writeUsersAsync(users);
      pendingPasswordOtps.delete(key);
      if (validTokenPending) {
        consumedOtpNonces.set(validTokenPending.nonce, validTokenPending.exp);
      }

      res.json({ ok: true });
    })
  );

  app.get(
    '/api/auth/profile',
    asyncRoute(async (req, res) => {
      const user = await extractActiveAuthUserAsync(req, res);
      if (user === 'banned') return;
      if (!user) {
        sendUnauthorizedError(req, res, 'Vui lòng đăng nhập để xem hồ sơ tài khoản.');
        return;
      }
      await ensureUserProfileInitializedAsync(user.authType, user.identifier);
      const [baseProfile, storedUser] = await Promise.all([
        getUserProfileAsync(user.authType, user.identifier),
        findUserAsync(user.authType, user.identifier),
      ]);
      const profile = await enrichUserProfileWithGiftBoxAsync(req, user, baseProfile, storedUser);
      res.json({ ok: true, profile });
    })
  );

  app.put(
    '/api/auth/profile',
    asyncRoute(async (req, res) => {
      if (!hasValidCookieCsrf(req)) {
        res.status(403).json({ error: 'Yêu cầu bị từ chối do thiếu xác thực nguồn gốc.' });
        return;
      }
      const user = extractAuthUser(req);
      if (!user) {
        sendUnauthorizedError(req, res, 'Vui lòng đăng nhập để cập nhật hồ sơ.');
        return;
      }

      const key = `${user.authType}:${user.identifier}`;
      const isOwner = isUserOwner(user);
      const map = await readUserProfilesMapAsync();
      const existing = map[key] || {
        key,
        displayName: '',
        avatarUrl: '',
        linhThach: 0,
        linhThachUnlocked: isOwner,
        giftBoxClaimed: false,
        updatedAt: new Date().toISOString(),
      };

      let nextDisplayName = existing.displayName;
      if (req.body && Object.prototype.hasOwnProperty.call(req.body, 'displayName')) {
        if (typeof req.body.displayName !== 'string') {
          res.status(400).json({ error: 'Tên tùy chỉnh không hợp lệ.' });
          return;
        }
        nextDisplayName = sanitizeProfileDisplayName(req.body.displayName);
      }

      let nextAvatarUrl = existing.avatarUrl;
      if (req.body && Object.prototype.hasOwnProperty.call(req.body, 'avatarUrl')) {
        if (typeof req.body.avatarUrl !== 'string') {
          res.status(400).json({ error: 'Ảnh đại diện không hợp lệ.' });
          return;
        }
        const trimmedAvatar = req.body.avatarUrl.trim();
        if (!isValidAvatarDataUrl(trimmedAvatar)) {
          res.status(400).json({
            error: 'Định dạng ảnh đại diện không hợp lệ hoặc vượt quá dung lượng cho phép.',
          });
          return;
        }
        nextAvatarUrl = trimmedAvatar;
      }

      const updated: StoredUserProfileRecord = {
        key,
        displayName: nextDisplayName,
        avatarUrl: nextAvatarUrl,
        linhThach: existing.linhThach,
        linhThachExact: existing.linhThachExact || String(Math.max(0, Math.floor(existing.linhThach || 0))),
        linhThachInf: isOwner ? Boolean(existing.linhThachInf) : false,
        linhThachUnlocked: isOwner ? true : Boolean(existing.linhThachUnlocked),
        giftBoxClaimed: Boolean(existing.giftBoxClaimed),
        updatedAt: new Date().toISOString(),
      };
      map[key] = updated;
      await writeUserProfilesMapAsync(map);

      const storedUser = await findUserAsync(user.authType, user.identifier);
      const enrichedProfile = await enrichUserProfileWithGiftBoxAsync(
        req,
        user,
        {
          displayName: updated.displayName,
          avatarUrl: updated.avatarUrl,
          linhThach: updated.linhThach,
          linhThachExact: updated.linhThachExact,
          linhThachInf: updated.linhThachInf,
          linhThachUnlocked: updated.linhThachUnlocked,
          giftBoxClaimed: updated.giftBoxClaimed,
        },
        storedUser,
        updated
      );

      res.json({
        ok: true,
        profile: enrichedProfile,
      });
    })
  );

  // Claim 5 Linh Thach Gift Box (once per account, integrated for Gmail & Roblox, cross-blocked on shared IP/device)
  app.post(
    '/api/auth/profile/claim-gift-box',
    asyncRoute(async (req, res) => {
      if (!hasValidCookieCsrf(req)) {
        res.status(403).json({ error: 'Yêu cầu bị từ chối do thiếu xác thực nguồn gốc.' });
        return;
      }
      const user = await extractActiveAuthUserAsync(req, res);
      if (user === 'banned') return;
      if (!user) {
        sendUnauthorizedError(req, res, 'Vui lòng đăng nhập Gmail hoặc Roblox để nhận hộp quà.');
        return;
      }
      if (user.authType !== 'gmail' && user.authType !== 'roblox') {
        res.status(403).json({ error: 'Hộp quà chỉ tích hợp cho tài khoản Gmail và Roblox.' });
        return;
      }

      const normalizedId = user.identifier.trim().toLowerCase();
      const key = `${user.authType}:${normalizedId}`;
      const isOwner = isUserOwner(user);

      await ensureUserProfileInitializedAsync(user.authType, normalizedId);
      const [storedUser, map] = await Promise.all([
        findUserAsync(user.authType, normalizedId),
        readUserProfilesMapAsync(),
      ]);

      const existing: StoredUserProfileRecord = map[key] || {
        key,
        displayName: '',
        avatarUrl: '',
        linhThach: 0,
        linhThachExact: '0',
        linhThachInf: false,
        linhThachUnlocked: isOwner,
        giftBoxClaimed: false,
        updatedAt: new Date().toISOString(),
      };

      const status = await getGiftBoxClaimStatusAsync(req, user, storedUser, existing);
      if (status.giftBoxClaimed) {
        res.status(409).json({
          error: 'Tài khoản này đã nhận hộp quà 5 Linh Thạch rồi. Mỗi tài khoản chỉ nhận được 1 lần.',
        });
        return;
      }
      if (status.giftBoxBlockedReason) {
        res.status(403).json({ error: status.giftBoxBlockedReason });
        return;
      }

      const currentState = getProfileLinhThachBigInt({
        linhThach: existing.linhThach,
        linhThachExact: existing.linhThachExact,
        linhThachInf: isOwner ? Boolean(existing.linhThachInf) : false,
      });

      const nextAmount = currentState.isInf
        ? currentState.amount
        : currentState.amount + GIFT_BOX_REWARD_AMOUNT;
      if (!currentState.isInf && nextAmount > MAX_FINITE_LINH_THACH_BIGINT) {
        res.status(400).json({ error: 'Số dư Linh Thạch đã đạt giới hạn tối đa.' });
        return;
      }

      const networkIp = getClientNetworkIp(req);
      const clientDevices = extractClientDeviceIds(req);
      const primaryDeviceId =
        clientDevices[0] ||
        storedUser?.registeredDeviceId ||
        `dev_${crypto.randomBytes(16).toString('hex')}`;
      const allDevices = Array.from(
        new Set(
          [primaryDeviceId, ...clientDevices, storedUser?.registeredDeviceId]
            .map((d) => (typeof d === 'string' ? d.trim() : ''))
            .filter(Boolean)
        )
      );
      const allIps = Array.from(
        new Set(
          [networkIp, storedUser?.registeredIp]
            .map((ip) => (typeof ip === 'string' ? ip.trim().toLowerCase() : ''))
            .filter((ip) => Boolean(ip) && ip !== 'unknown')
        )
      );

      const nowIso = new Date().toISOString();
      const claims = await readGiftBoxClaimsAsync();
      const claimEntry: GiftBoxClaimEntry = {
        accountKey: key,
        authType: user.authType,
        identifier: normalizedId,
        claimedAt: nowIso,
      };
      claims.accountClaims[key] = claimEntry;
      for (const ip of allIps) {
        claims.ipClaims[ip] = claimEntry;
      }
      for (const devId of allDevices) {
        claims.deviceClaims[devId] = claimEntry;
      }
      await writeGiftBoxClaimsAsync(claims);
      setDeviceIdCookie(req, res, primaryDeviceId);

      const updated: StoredUserProfileRecord = {
        ...existing,
        key,
        linhThach: currentState.isInf ? existing.linhThach : Number(nextAmount),
        linhThachExact: currentState.isInf ? existing.linhThachExact || '0' : nextAmount.toString(),
        linhThachInf: isOwner ? Boolean(existing.linhThachInf) : false,
        linhThachUnlocked: isOwner ? true : Boolean(existing.linhThachUnlocked),
        giftBoxClaimed: true,
        updatedAt: nowIso,
      };
      map[key] = updated;
      await writeUserProfilesMapAsync(map);

      await recordLinhThachTransactionAsync({
        senderIdentifier: 'he-thong',
        senderAuthType: 'gmail',
        recipientIdentifier: normalizedId,
        recipientAuthType: user.authType,
        amount: Number(GIFT_BOX_REWARD_AMOUNT),
        amountExact: GIFT_BOX_REWARD_AMOUNT.toString(),
      });

      res.json({
        ok: true,
        rewardedAmount: Number(GIFT_BOX_REWARD_AMOUNT),
        profile: {
          displayName: updated.displayName,
          avatarUrl: updated.avatarUrl,
          linhThach: updated.linhThach,
          linhThachExact: updated.linhThachExact,
          linhThachInf: updated.linhThachInf,
          linhThachUnlocked: updated.linhThachUnlocked,
          giftBoxClaimed: true,
        },
      });
    })
  );

  // Owner-only: Edit own Linh Thach balance (K -> Sp or INF)
  app.put(
    '/api/auth/profile/linh-thach',
    requireOwnerRole,
    asyncRoute(async (req, res) => {
      const user = extractAuthUser(req)!;
      const parsed = parseLinhThachValue(req.body?.linhThach);
      if (!parsed || (!parsed.isInf && parsed.amount < 0n)) {
        res.status(400).json({
          error: 'Số dư Linh Thạch không hợp lệ (hỗ trợ K, M, B, T, Qa, Qi, Sx, Sp hoặc INF).',
        });
        return;
      }

      const key = `${user.authType}:${user.identifier.trim().toLowerCase()}`;
      const map = await readUserProfilesMapAsync();
      const existing = map[key] || {
        key,
        displayName: '',
        avatarUrl: '',
        linhThach: 0,
        linhThachExact: '0',
        linhThachInf: false,
        linhThachUnlocked: true,
        giftBoxClaimed: false,
        updatedAt: new Date().toISOString(),
      };

      const updated: StoredUserProfileRecord = {
        ...existing,
        key,
        linhThach: parsed.isInf ? 0 : Number(parsed.amount),
        linhThachExact: parsed.isInf ? '0' : parsed.amount.toString(),
        linhThachInf: parsed.isInf,
        linhThachUnlocked: true,
        giftBoxClaimed: Boolean(existing.giftBoxClaimed),
        updatedAt: new Date().toISOString(),
      };
      map[key] = updated;
      await writeUserProfilesMapAsync(map);

      const storedUser = await findUserAsync(user.authType, user.identifier);
      const enrichedProfile = await enrichUserProfileWithGiftBoxAsync(
        req,
        user,
        {
          displayName: updated.displayName,
          avatarUrl: updated.avatarUrl,
          linhThach: updated.linhThach,
          linhThachExact: updated.linhThachExact,
          linhThachInf: updated.linhThachInf,
          linhThachUnlocked: true,
          giftBoxClaimed: updated.giftBoxClaimed,
        },
        storedUser,
        updated
      );

      res.json({
        ok: true,
        profile: enrichedProfile,
      });
    })
  );

  // Gift Linh Thach to another user (available to all unlocked users + Owner)
  app.post(
    '/api/auth/profile/gift',
    asyncRoute(async (req, res) => {
      if (!hasValidCookieCsrf(req)) {
        res.status(403).json({ error: 'Yêu cầu bị từ chối do thiếu xác thực nguồn gốc.' });
        return;
      }
      const sender = await extractActiveAuthUserAsync(req, res);
      if (sender === 'banned') return;
      if (!sender) {
        sendUnauthorizedError(req, res, 'Vui lòng đăng nhập để sử dụng tính năng Gift.');
        return;
      }

      const rawRecipient =
        typeof req.body?.recipientIdentifier === 'string'
          ? req.body.recipientIdentifier.trim().toLowerCase()
          : '';
      const parsedAmount = parseLinhThachValue(req.body?.amount);

      if (!rawRecipient) {
        res.status(400).json({ error: 'Vui lòng nhập tên đăng nhập (Gmail hoặc Roblox) của người nhận.' });
        return;
      }
      if (!parsedAmount) {
        res.status(400).json({
          error: 'Số dư Linh Thạch gửi đi không hợp lệ (hỗ trợ K, M, B, T, Qa, Qi, Sx, Sp).',
        });
        return;
      }
      if (parsedAmount.isInf) {
        res.status(400).json({
          error: 'Không thể gửi giá trị INF. Tài khoản thường và Admin chỉ nhận tối đa trong tầm Sp.',
        });
        return;
      }
      if (parsedAmount.amount <= 0n) {
        res.status(400).json({ error: 'Số dư Linh Thạch gửi đi phải lớn hơn 0.' });
        return;
      }

      const senderIsOwner = isUserOwner(sender);
      const senderKey = `${sender.authType}:${sender.identifier.trim().toLowerCase()}`;
      const map = await readUserProfilesMapAsync();
      const senderExisting: StoredUserProfileRecord = map[senderKey] || {
        key: senderKey,
        displayName: '',
        avatarUrl: '',
        linhThach: 0,
        linhThachExact: '0',
        linhThachInf: false,
        linhThachUnlocked: senderIsOwner,
        updatedAt: new Date().toISOString(),
      };

      const senderUnlocked = senderIsOwner || Boolean(senderExisting.linhThachUnlocked);
      if (!senderUnlocked) {
        res.status(403).json({
          error:
            'Số dư Linh Thạch của bạn đang bị khoá. Chỉ Owner hoặc Admin mới có quyền mở số dư cho bạn trước khi gửi Gift.',
        });
        return;
      }

      const senderState = getProfileLinhThachBigInt({
        linhThach: senderExisting.linhThach,
        linhThachExact: senderExisting.linhThachExact,
        linhThachInf: senderIsOwner ? Boolean(senderExisting.linhThachInf) : false,
      });

      if (!senderState.isInf && senderState.amount < parsedAmount.amount) {
        res.status(400).json({
          error: `Số dư Linh Thạch không đủ (hiện có ${formatLinhThachCompact(
            senderState.amount,
            senderState.amount.toString(),
            false
          )} · ${formatLinhThachFull(senderState.amount)}).`,
        });
        return;
      }

      const users = await readUsersAsync();
      const preferredType: AuthProviderType = rawRecipient.includes('@') ? 'gmail' : 'roblox';
      const targetUser =
        users.find((u) => u.authType === preferredType && u.identifier === rawRecipient) ||
        users.find((u) => u.identifier === rawRecipient);

      if (!targetUser) {
        res.status(404).json({
          error: `Không tìm thấy tài khoản "${rawRecipient}" trong hệ thống.`,
        });
        return;
      }

      if (targetUser.banned) {
        res.status(403).json({
          error: 'Không thể gửi Linh Thạch cho tài khoản đang bị cấm (Ban).',
        });
        return;
      }

      if (
        targetUser.authType === sender.authType &&
        targetUser.identifier === sender.identifier.trim().toLowerCase()
      ) {
        res.status(400).json({ error: 'Không thể tự gửi Gift cho chính tài khoản của bạn.' });
        return;
      }

      const targetIsOwner = isOwnerAccount(targetUser.authType, targetUser.identifier);
      const targetKey = `${targetUser.authType}:${targetUser.identifier}`;
      const targetExisting: StoredUserProfileRecord = map[targetKey] || {
        key: targetKey,
        displayName: '',
        avatarUrl: '',
        linhThach: 0,
        linhThachExact: '0',
        linhThachInf: false,
        linhThachUnlocked: targetIsOwner,
        updatedAt: new Date().toISOString(),
      };

      const targetUnlocked = targetIsOwner || Boolean(targetExisting.linhThachUnlocked);
      if (!targetUnlocked) {
        res.status(403).json({
          error: `Số dư Linh Thạch của tài khoản "${targetUser.identifier}" đang bị khoá. Cần Owner hoặc Admin mở số dư cho tài khoản này trước.`,
        });
        return;
      }

      const targetState = getProfileLinhThachBigInt({
        linhThach: targetExisting.linhThach,
        linhThachExact: targetExisting.linhThachExact,
        linhThachInf: targetIsOwner ? Boolean(targetExisting.linhThachInf) : false,
      });

      const nextTargetAmount = targetState.amount + parsedAmount.amount;
      if (!targetState.isInf && nextTargetAmount > MAX_FINITE_LINH_THACH_BIGINT) {
        res.status(400).json({
          error: 'Số dư của tài khoản nhận đã đạt giới hạn tối đa trong tầm Sp.',
        });
        return;
      }

      const nextSenderAmount = senderState.isInf
        ? 0n
        : senderState.amount - parsedAmount.amount;

      const nowIso = new Date().toISOString();
      const updatedSender: StoredUserProfileRecord = {
        ...senderExisting,
        key: senderKey,
        linhThach: senderState.isInf ? 0 : Number(nextSenderAmount),
        linhThachExact: senderState.isInf ? '0' : nextSenderAmount.toString(),
        linhThachInf: senderState.isInf,
        linhThachUnlocked: senderUnlocked,
        giftBoxClaimed: Boolean(senderExisting.giftBoxClaimed),
        updatedAt: nowIso,
      };
      const updatedTarget: StoredUserProfileRecord = {
        ...targetExisting,
        key: targetKey,
        linhThach: targetState.isInf ? 0 : Number(nextTargetAmount),
        linhThachExact: targetState.isInf ? '0' : nextTargetAmount.toString(),
        linhThachInf: targetState.isInf,
        linhThachUnlocked: targetUnlocked,
        giftBoxClaimed: Boolean(targetExisting.giftBoxClaimed),
        updatedAt: nowIso,
      };

      map[senderKey] = updatedSender;
      map[targetKey] = updatedTarget;
      await writeUserProfilesMapAsync(map);

      await recordLinhThachTransactionAsync({
        senderIdentifier: sender.identifier,
        senderAuthType: sender.authType,
        recipientIdentifier: targetUser.identifier,
        recipientAuthType: targetUser.authType,
        amount: Number(parsedAmount.amount),
        amountExact: parsedAmount.amount.toString(),
      });

      const senderStoredUser = await findUserAsync(sender.authType, sender.identifier);
      const enrichedSenderProfile = await enrichUserProfileWithGiftBoxAsync(
        req,
        sender,
        {
          displayName: updatedSender.displayName,
          avatarUrl: updatedSender.avatarUrl,
          linhThach: updatedSender.linhThach,
          linhThachExact: updatedSender.linhThachExact,
          linhThachInf: updatedSender.linhThachInf,
          linhThachUnlocked: updatedSender.linhThachUnlocked,
          giftBoxClaimed: updatedSender.giftBoxClaimed,
        },
        senderStoredUser,
        updatedSender
      );

      res.json({
        ok: true,
        giftedAmount: Number(parsedAmount.amount),
        giftedAmountExact: parsedAmount.amount.toString(),
        recipientIdentifier: targetUser.identifier,
        recipientAuthType: targetUser.authType,
        profile: enrichedSenderProfile,
      });
    })
  );

  // User: view personal transfer history (+ when received, - when sent)
  app.get(
    '/api/transactions/my',
    asyncRoute(async (req, res) => {
      const user = await extractActiveAuthUserAsync(req, res);
      if (user === 'banned') return;
      if (!user) {
        sendUnauthorizedError(req, res, 'Vui lòng đăng nhập để xem lịch sử giao dịch.');
        return;
      }
      const allTxs = await readLinhThachTransactionsAsync();
      const userNorm = user.identifier.trim().toLowerCase();
      const myTxs = allTxs.filter(
        (tx) =>
          (tx.senderIdentifier.toLowerCase() === userNorm && tx.senderAuthType === user.authType) ||
          (tx.recipientIdentifier.toLowerCase() === userNorm && tx.recipientAuthType === user.authType)
      );
      res.json({ ok: true, transactions: myTxs });
    })
  );

  // Admin & Owner: view ALL transfer history across the entire system (ai chuyển ai)
  app.get(
    '/api/transactions/all',
    asyncRoute(async (req, res) => {
      const user = await extractActiveAuthUserAsync(req, res);
      if (user === 'banned') return;
      if (!user) {
        sendUnauthorizedError(req, res, 'Vui lòng đăng nhập để xem lịch sử giao dịch.');
        return;
      }
      if (!isUserAdmin(user)) {
        res.status(403).json({
          error: 'Chỉ Quản trị viên và Chủ sở hữu mới có quyền xem toàn bộ lịch sử giao dịch.',
        });
        return;
      }
      const allTxs = await readLinhThachTransactionsAsync();
      res.json({ ok: true, transactions: allTxs });
    })
  );

  // Public state strips owner recipientEmail unless authenticated as an owner account
  app.get(
    '/api/state',
    asyncRoute(async (req, res) => {
      const state = await ensureStoreAsync();
      const user = extractAuthUser(req);
      const isPrivileged = Boolean(
        user && (isUserAdmin(user) || isUserManager(user))
      );
      if (isPrivileged) {
        res.json(state);
        return;
      }
      res.json({
        announcement: state.announcement,
        maintenance: state.maintenance,
        support: {
          categories: state.support.categories,
          nextTicketNumber: state.support.nextTicketNumber,
        },
        codes: state.codes,
        discordUrl: state.discordUrl || DEFAULT_DISCORD_URL,
      });
    })
  );

  // Content editor mutations (Admin & Manager)
  app.put(
    '/api/announcement',
    requireContentEditor,
    asyncRoute(async (req, res) => {
      const state = await ensureStoreAsync();
      const { title, version, releaseDate, summary, highlights } = req.body ?? {};

      if (typeof title !== 'string' || !title.trim()) {
        res.status(400).json({ error: 'Tiêu đề thông báo không được để trống.' });
        return;
      }

      state.announcement = {
        ...state.announcement,
        title: title.trim().slice(0, 180),
        version:
          typeof version === 'string' && version.trim()
            ? version.trim().slice(0, 60)
            : state.announcement.version,
        releaseDate:
          typeof releaseDate === 'string' && releaseDate.trim()
            ? releaseDate.trim().slice(0, 40)
            : state.announcement.releaseDate,
        summary:
          typeof summary === 'string'
            ? summary.trim().slice(0, 1500)
            : state.announcement.summary,
        highlights: Array.isArray(highlights)
          ? highlights
              .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
              .map((item) => item.trim().slice(0, 400))
              .slice(0, 20)
          : state.announcement.highlights,
      };

      await saveStoreAsync(state);
      void notifySubscribedGmails(
        `[BATTLE ULTRA SEA] ${state.announcement.version} - ${state.announcement.title}`,
        [
          `THÔNG BÁO CẬP NHẬT MỚI - BATTLE ULTRA SEA`,
          `================================================`,
          `Phiên bản: ${state.announcement.version}`,
          `Tiêu đề: ${state.announcement.title}`,
          `Ngày cập nhật: ${state.announcement.releaseDate}`,
          ``,
          state.announcement.summary,
          ``,
          ...state.announcement.highlights.map((h, i) => `${i + 1}. ${h}`),
          `================================================`,
        ].join('\n')
      );
      res.json(state.announcement);
    })
  );

  app.post(
    '/api/announcement/interest',
    asyncRoute(async (req, res) => {
      const state = await ensureStoreAsync();
      const delta = req.body?.delta === -1 ? -1 : 1;
      state.announcement.interestCount = Math.max(0, state.announcement.interestCount + delta);
      await saveStoreAsync(state);
      res.json({ interestCount: state.announcement.interestCount });
    })
  );

  app.get(
    '/api/announcement/notify-preference',
    asyncRoute(async (req, res) => {
      const user = extractAuthUser(req);
      if (!user) {
        sendUnauthorizedError(req, res, 'Vui lòng đăng nhập để xem cài đặt thông báo.');
        return;
      }
      const key = `${user.authType}:${user.identifier}`;
      const subs = await readNotificationSubscribersAsync();
      const found = subs.find((sub) => sub.key === key);
      res.json({ enabled: Boolean(found?.enabled) });
    })
  );

  app.post(
    '/api/announcement/notify-preference',
    asyncRoute(async (req, res) => {
      if (!hasValidCookieCsrf(req)) {
        res.status(403).json({ error: 'Yêu cầu bị từ chối do thiếu xác thực nguồn gốc.' });
        return;
      }
      const user = extractAuthUser(req);
      if (!user) {
        sendUnauthorizedError(req, res, 'Vui lòng đăng nhập để bật hoặc tắt thông báo.');
        return;
      }
      const enabled = Boolean(req.body?.enabled);
      const key = `${user.authType}:${user.identifier}`;
      const items = (await readNotificationSubscribersAsync()).filter((sub) => sub.key !== key);
      items.push({
        key,
        authType: user.authType,
        identifier: user.identifier,
        enabled,
        updatedAt: new Date().toISOString(),
      });
      await writeNotificationSubscribersAsync(items);
      res.json({ enabled });
    })
  );

  app.put(
    '/api/maintenance',
    requireContentEditor,
    asyncRoute(async (req, res) => {
      const state = await ensureStoreAsync();
      const { enabled, title, message, startTime, endTime } = req.body ?? {};

      const nextEnabled = Boolean(enabled);
      const nextStart = typeof startTime === 'string' ? startTime.trim() : '';
      const nextEnd = typeof endTime === 'string' ? endTime.trim() : '';

      if (nextEnabled) {
        if (!nextStart || !nextEnd) {
          res.status(400).json({ error: 'Vui lòng chọn đầy đủ thời gian bắt đầu và kết thúc bảo trì.' });
          return;
        }
        const startMs = Date.parse(nextStart);
        const endMs = Date.parse(nextEnd);
        if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs <= startMs) {
          res.status(400).json({ error: 'Thời gian kết thúc phải sau thời gian bắt đầu bảo trì.' });
          return;
        }
      }

      state.maintenance = {
        enabled: nextEnabled,
        title:
          typeof title === 'string' && title.trim()
            ? title.trim().slice(0, 180)
            : state.maintenance.title,
        message:
          typeof message === 'string' && message.trim()
            ? message.trim().slice(0, 1500)
            : state.maintenance.message,
        startTime: nextStart,
        endTime: nextEnd,
      };

      await saveStoreAsync(state);
      res.json(state.maintenance);
    })
  );

  app.put(
    '/api/support/config',
    requireAdminRole,
    asyncRoute(async (req, res) => {
      const state = await ensureStoreAsync();
      const { recipientEmail, additionalRecipientEmails, categories } = req.body ?? {};

      if (typeof recipientEmail === 'string') {
        const trimmedEmail = recipientEmail.trim();
        if (!SUPPORT_EMAIL_REGEX.test(trimmedEmail)) {
          res.status(400).json({ error: 'Địa chỉ Gmail không hợp lệ.' });
          return;
        }
        state.support.recipientEmail = trimmedEmail.slice(0, 160);
      }

      if (Array.isArray(additionalRecipientEmails)) {
        const cleanedAdditional: string[] = [];
        for (const item of additionalRecipientEmails) {
          if (typeof item !== 'string') {
            res.status(400).json({ error: 'Danh sách Gmail nhận thông báo phụ không hợp lệ.' });
            return;
          }
          const trimmedItem = item.trim().toLowerCase();
          if (!trimmedItem) continue;
          if (!SUPPORT_EMAIL_REGEX.test(trimmedItem) || trimmedItem.length > 160) {
            res.status(400).json({ error: 'Địa chỉ Gmail nhận thông báo phụ không hợp lệ.' });
            return;
          }
          cleanedAdditional.push(trimmedItem);
        }
        const primarySet = new Set(parseSupportEmailList(state.support.recipientEmail));
        state.support.additionalRecipientEmails = parseSupportEmailList(cleanedAdditional)
          .filter((email) => !primarySet.has(email))
          .slice(0, 10);
      }

      if (Array.isArray(categories)) {
        const cleaned = categories
          .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
          .map((item) => item.trim().slice(0, 100));
        state.support.categories = Array.from(new Set(cleaned)).slice(0, 40);
      }

      await saveStoreAsync(state);
      res.json(state.support);
    })
  );

  app.put(
    '/api/codes',
    requireContentEditor,
    asyncRoute(async (req, res) => {
      const state = await ensureStoreAsync();
      const { codes } = req.body ?? {};
      if (!Array.isArray(codes)) {
        res.status(400).json({ error: 'Dữ liệu bảng code không hợp lệ.' });
        return;
      }
      state.codes = normalizeCodeRows(codes);
      await saveStoreAsync(state);
      res.json({ codes: state.codes });
    })
  );

  app.put(
    '/api/discord-link',
    requireContentEditor,
    asyncRoute(async (req, res) => {
      const state = await ensureStoreAsync();
      const { discordUrl } = req.body ?? {};
      if (typeof discordUrl !== 'string' || !discordUrl.trim()) {
        res.status(400).json({ error: 'Đường dẫn Discord không được để trống.' });
        return;
      }
      const trimmed = discordUrl.trim().slice(0, 300);
      try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          res.status(400).json({ error: 'Đường dẫn Discord phải bắt đầu bằng http:// hoặc https://' });
          return;
        }
      } catch {
        res.status(400).json({ error: 'Đường dẫn Discord không hợp lệ.' });
        return;
      }
      state.discordUrl = trimmed;
      await saveStoreAsync(state);
      res.json({ ok: true, discordUrl: state.discordUrl });
    })
  );

  app.post(
    '/api/support/request-otp',
    asyncRoute(async (req, res) => {
      const ip = req.ip || 'unknown';
      if (!checkAuthRateLimit(ip)) {
        res.status(429).json({ error: 'Thử quá nhiều lần. Vui lòng đợi ít phút.' });
        return;
      }

      const senderEmail = typeof req.body?.senderEmail === 'string' ? req.body.senderEmail.trim() : '';
      const confirmSenderEmail =
        typeof req.body?.confirmSenderEmail === 'string'
          ? req.body.confirmSenderEmail.trim()
          : '';
      const supportType = typeof req.body?.supportType === 'string' ? req.body.supportType.trim() : '';
      const loginAccountType =
        req.body?.loginAccountType === 'gmail' || req.body?.loginAccountType === 'roblox'
          ? req.body.loginAccountType
          : '';
      const loginAccountIdentifier =
        typeof req.body?.loginAccountIdentifier === 'string'
          ? req.body.loginAccountIdentifier.trim()
          : '';
      const loginIssueType =
        typeof req.body?.loginIssueType === 'string' ? req.body.loginIssueType.trim() : '';

      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!emailRegex.test(senderEmail) || senderEmail.length > 160) {
        res.status(400).json({ error: 'Vui lòng nhập Gmail hợp lệ của bạn.' });
        return;
      }
      if (senderEmail.toLowerCase() !== confirmSenderEmail.toLowerCase()) {
        res.status(400).json({ error: 'Gmail xác nhận không khớp với Gmail đã nhập.' });
        return;
      }
      if (!supportType) {
        res.status(400).json({ error: 'Vui lòng chọn Loại hỗ trợ.' });
        return;
      }
      if (supportType === 'Không thể đăng nhập') {
        if (!loginAccountType) {
          res.status(400).json({ error: 'Vui lòng chọn Loại tài khoản (Gmail hoặc Roblox).' });
          return;
        }
        if (!loginAccountIdentifier) {
          res.status(400).json({ error: 'Vui lòng nhập thông tin đăng nhập của tài khoản.' });
          return;
        }
        if (loginIssueType !== 'Quên mật khẩu' && loginIssueType !== 'Tài khoản bị hack') {
          res.status(400).json({ error: 'Vui lòng chọn Lý do không thể đăng nhập.' });
          return;
        }
      }

      const normalizedEmail = senderEmail.toLowerCase();
      const parsedResendSupportToken = verifyTimedPayload<{
        nonce: string;
        exp: number;
        purpose?: string;
        email?: string;
      }>(req.body?.resendOtpToken);
      const isVerifiedSupportResend = Boolean(
        parsedResendSupportToken &&
          parsedResendSupportToken.purpose === 'support-otp' &&
          parsedResendSupportToken.email === normalizedEmail &&
          !consumedOtpNonces.has(parsedResendSupportToken.nonce)
      );

      if (!isVerifiedSupportResend && !verifyAndConsumeHumanToken(req.body?.humanToken)) {
        res.status(400).json({ error: 'Vui lòng xác nhận "Tôi không phải người máy" trước khi nhận OTP.' });
        return;
      }

      const otp = String(crypto.randomInt(100000, 1000000));
      const otpIssueLabel =
        supportType === 'Không thể đăng nhập'
          ? `Không thể đăng nhập - ${loginIssueType}`
          : supportType.slice(0, 100);

      try {
        const sendResult = await sendSupportOtpEmail(normalizedEmail, otp, otpIssueLabel);
        if (sendResult === 'missing_pass') {
          res.status(400).json({
            error:
              'Chưa cấu hình biến môi trường SMTP_PASS trên máy chủ (nhập Mật khẩu ứng dụng Gmail 16 ký tự vào Settings → Secrets hoặc Environment Variables).',
          });
          return;
        }
        if (sendResult === 'invalid_pass_email') {
          res.status(400).json({
            error:
              'SMTP_PASS phải là Mật khẩu ứng dụng Gmail 16 ký tự (App Password), không phải địa chỉ Gmail.',
          });
          return;
        }
      } catch (err) {
        console.error('Support OTP email error:', err);
        res.status(400).json({
          error: formatSmtpErrorMessage(
            err,
            'Không thể gửi mã OTP qua SMTP. Hãy kiểm tra biến môi trường SMTP_PASS trên máy chủ.'
          ),
        });
        return;
      }

      const otpHash = hashOtpCode(normalizedEmail, otp);
      const expiresAt = Date.now() + OTP_TTL_MS;
      pendingSupportOtps.set(normalizedEmail, {
        email: normalizedEmail,
        loginIssueType: otpIssueLabel,
        otpHash,
        expiresAt,
        attempts: 0,
      });

      const otpToken = signTimedPayload({
        nonce: crypto.randomBytes(12).toString('hex'),
        purpose: 'support-otp',
        email: normalizedEmail,
        loginIssueType: otpIssueLabel,
        otpHash,
        exp: expiresAt,
      });

      res.json({
        ok: true,
        email: normalizedEmail,
        otpToken,
      });
    })
  );

  app.post(
    '/api/support/submit',
    asyncRoute(async (req, res) => {
      cleanupExpiredNonces(consumedOtpNonces);
      const state = await ensureStoreAsync();
      const {
        displayName,
        robloxId,
        senderEmail,
        confirmSenderEmail,
        supportType,
        loginAccountType,
        loginAccountIdentifier,
        loginIssueType,
        description,
        otp,
        otpToken,
      } = req.body ?? {};

      const cleanName = typeof displayName === 'string' ? displayName.trim() : '';
      const cleanId = typeof robloxId === 'string' ? robloxId.trim() : '';
      const cleanEmail = typeof senderEmail === 'string' ? senderEmail.trim() : '';
      const cleanConfirmEmail =
        typeof confirmSenderEmail === 'string' ? confirmSenderEmail.trim() : '';
      const cleanType = typeof supportType === 'string' ? supportType.trim() : '';
      const cleanAccountType =
        loginAccountType === 'gmail' || loginAccountType === 'roblox' ? loginAccountType : '';
      const cleanLoginAccountId =
        typeof loginAccountIdentifier === 'string' ? loginAccountIdentifier.trim() : '';
      const cleanIssueType = typeof loginIssueType === 'string' ? loginIssueType.trim() : '';
      const cleanDesc = typeof description === 'string' ? description.trim() : '';
      const cleanOtp = typeof otp === 'string' ? otp.trim() : '';

      if (!cleanName) {
        res.status(400).json({ error: 'Vui lòng nhập Tên hiển thị.' });
        return;
      }
      if (!cleanId) {
        res.status(400).json({ error: 'Vui lòng nhập ID.' });
        return;
      }
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!emailRegex.test(cleanEmail)) {
        res.status(400).json({ error: 'Vui lòng nhập Gmail hợp lệ của bạn.' });
        return;
      }
      if (cleanEmail.toLowerCase() !== cleanConfirmEmail.toLowerCase()) {
        res.status(400).json({ error: 'Gmail xác nhận không khớp với Gmail đã nhập.' });
        return;
      }
      if (!cleanType) {
        res.status(400).json({ error: 'Vui lòng chọn Loại hỗ trợ.' });
        return;
      }
      if (!cleanDesc) {
        res.status(400).json({ error: 'Vui lòng nhập Mô tả chi tiết.' });
        return;
      }

      if (!/^\d{6}$/.test(cleanOtp)) {
        res.status(400).json({ error: 'Vui lòng nhập đủ 6 chữ số mã OTP xác nhận.' });
        return;
      }

      const normalizedEmail = cleanEmail.toLowerCase();
      const pending = pendingSupportOtps.get(normalizedEmail);
      const parsedSupportToken = verifyTimedPayload<{
        nonce: string;
        exp: number;
        purpose?: string;
        email?: string;
        loginIssueType?: string;
        otpHash?: string;
      }>(otpToken);

      const validTokenPending =
        parsedSupportToken &&
        parsedSupportToken.purpose === 'support-otp' &&
        parsedSupportToken.email === normalizedEmail &&
        typeof parsedSupportToken.otpHash === 'string' &&
        !consumedOtpNonces.has(parsedSupportToken.nonce)
          ? parsedSupportToken
          : null;

      if (!pending && !validTokenPending) {
        res.status(400).json({ error: 'Không tìm thấy yêu cầu OTP cho Gmail này. Vui lòng gửi lại OTP.' });
        return;
      }
      if (pending && Date.now() > pending.expiresAt && !validTokenPending) {
        pendingSupportOtps.delete(normalizedEmail);
        res.status(400).json({ error: 'Mã OTP đã hết hạn. Vui lòng yêu cầu mã mới.' });
        return;
      }
      if (pending && pending.attempts >= 5) {
        pendingSupportOtps.delete(normalizedEmail);
        if (validTokenPending) {
          consumedOtpNonces.set(validTokenPending.nonce, validTokenPending.exp);
        }
        res.status(429).json({ error: 'Nhập sai mã OTP quá 5 lần. Vui lòng yêu cầu mã mới.' });
        return;
      }

      const targetOtpHash = validTokenPending?.otpHash || pending?.otpHash || '';
      const expectedBuf = Buffer.from(targetOtpHash, 'hex');
      const actualBuf = Buffer.from(hashOtpCode(normalizedEmail, cleanOtp), 'hex');
      if (
        expectedBuf.length !== actualBuf.length ||
        !crypto.timingSafeEqual(expectedBuf, actualBuf)
      ) {
        if (pending) {
          pending.attempts += 1;
          res.status(400).json({
            error: `Mã OTP không chính xác (còn ${Math.max(0, 5 - pending.attempts)} lần thử).`,
          });
        } else {
          res.status(400).json({ error: 'Mã OTP không chính xác.' });
        }
        return;
      }

      pendingSupportOtps.delete(normalizedEmail);
      if (validTokenPending) {
        consumedOtpNonces.set(validTokenPending.nonce, validTokenPending.exp);
      }

      let finalSupportType = cleanType.slice(0, 100);
      let finalDescription = cleanDesc.slice(0, 3000);
      if (cleanType === 'Không thể đăng nhập') {
        if (!cleanAccountType) {
          res.status(400).json({ error: 'Vui lòng chọn Loại tài khoản (Gmail hoặc Roblox).' });
          return;
        }
        if (!cleanLoginAccountId) {
          res.status(400).json({ error: 'Vui lòng nhập thông tin đăng nhập của tài khoản.' });
          return;
        }
        if (cleanIssueType !== 'Quên mật khẩu' && cleanIssueType !== 'Tài khoản bị hack') {
          res.status(400).json({ error: 'Vui lòng chọn Lý do không thể đăng nhập.' });
          return;
        }
        const accountTypeLabel = cleanAccountType === 'gmail' ? 'Gmail' : 'Roblox';
        finalSupportType = `Không thể đăng nhập - ${cleanIssueType} (${accountTypeLabel})`.slice(0, 100);
        finalDescription = [
          `Loại tài khoản cần hỗ trợ: ${accountTypeLabel}`,
          `Thông tin đăng nhập: ${cleanLoginAccountId.slice(0, 160)}`,
          `Lý do không thể đăng nhập: ${cleanIssueType}`,
          ``,
          cleanDesc,
        ]
          .join('\n')
          .slice(0, 3000);
      }

      const ticketNumber = state.support.nextTicketNumber;
      const ticketCode = formatTicketCode(ticketNumber);
      state.support.nextTicketNumber = ticketNumber + 1;
      await saveStoreAsync(state);

      const supportRecipients = resolveSupportNotificationRecipients(state.support);
      const primaryRecipient = supportRecipients[0] || DEFAULT_OWNER_EMAIL;

      const record: SubmittedTicketRecord = {
        ticketCode,
        displayNameRoblox: `${cleanName.slice(0, 120)} Roblox`,
        idRoblox: `${cleanId.slice(0, 80)} Roblox`,
        senderEmail: cleanEmail.slice(0, 160),
        recipientEmail: primaryRecipient,
        recipientEmails: supportRecipients,
        supportType: finalSupportType,
        description: finalDescription,
        submittedAt: formatVietnamDateTime(),
        emailDispatched: false,
      };

      try {
        record.emailDispatched = await trySendEmailViaSmtp(record);
      } catch (err) {
        console.error('SMTP dispatch warning:', err);
        record.emailDispatched = false;
      }

      const originHeader =
        typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
      const hostHeader =
        typeof req.headers['x-forwarded-host'] === 'string'
          ? req.headers['x-forwarded-host'].split(',')[0].trim()
          : typeof req.headers.host === 'string'
            ? req.headers.host.trim()
            : '';
      const proto = isHttpsRequest(req) ? 'https' : 'http';
      const publicOrigin =
        originHeader && isOriginAllowed(originHeader, hostHeader)
          ? originHeader.replace(/\/+$/, '')
          : hostHeader
            ? `${proto}://${hostHeader}`
            : (process.env.APP_URL || '').trim().replace(/\/+$/, '');

      try {
        await trySendUserSupportConfirmationEmail(record, publicOrigin);
      } catch (err) {
        console.error('User support confirmation email warning:', err);
      }

      await appendTicketLogAsync(record);

      res.json({
        ok: true,
        ticketCode,
        emailDispatched: record.emailDispatched,
      });
    })
  );

  app.get(
    '/api/admin/users',
    requireMemberListAccess,
    asyncRoute(async (_req, res) => {
      const [users, profilesMap] = await Promise.all([
        readUsersAsync(),
        readUserProfilesMapAsync(),
      ]);
      res.json(
        users.map((u) => {
          const isOwner =
            isOwnerAccount(u.authType, u.identifier) ||
            u.identifier.toLowerCase() === DEFAULT_OWNER_EMAIL ||
            u.identifier.toLowerCase() === DEFAULT_OWNER_ROBLOX_USERNAME;
          const profileKey = `${u.authType}:${u.identifier.trim().toLowerCase()}`;
          const profileRecord = profilesMap[profileKey];
          const linhThachUnlocked = isOwner ? true : Boolean(profileRecord?.linhThachUnlocked);
          return {
            identifier: u.identifier,
            authType: u.authType,
            role: isOwner ? 'admin' : u.role,
            isOwner,
            banned: Boolean(u.banned),
            bannedAt: u.bannedAt || null,
            bannedBy: u.bannedBy || null,
            linhThachUnlocked,
            createdAt: u.createdAt,
          };
        })
      );
    })
  );

  // Owner & Admin: Unlock or Lock Linh Thach balance for other users
  app.put(
    '/api/admin/users/linh-thach-lock',
    requireAdminRole,
    asyncRoute(async (req, res) => {
      const authType: AuthProviderType = req.body?.authType === 'roblox' ? 'roblox' : 'gmail';
      const identifier =
        typeof req.body?.identifier === 'string' ? req.body.identifier.trim().toLowerCase() : '';
      const unlocked = Boolean(req.body?.unlocked);

      if (!identifier) {
        res.status(400).json({ error: 'Thông tin tài khoản không hợp lệ.' });
        return;
      }

      const isTargetOwner =
        isOwnerAccount(authType, identifier) ||
        identifier === DEFAULT_OWNER_EMAIL ||
        identifier === DEFAULT_OWNER_ROBLOX_USERNAME;
      if (isTargetOwner) {
        res.status(400).json({
          error: 'Số dư Linh Thạch của Chủ sở hữu (Owner) luôn được mở và không thể bị khoá.',
        });
        return;
      }

      const caller = extractAuthUser(req)!;
      const callerIsOwner = isUserOwner(caller);
      if (
        !callerIsOwner &&
        caller.authType === authType &&
        caller.identifier.trim().toLowerCase() === identifier
      ) {
        res.status(403).json({
          error:
            'Admin không thể tự mở hoặc khoá số dư Linh Thạch của chính mình. Chỉ Owner hoặc Admin khác mới có thể thao tác.',
        });
        return;
      }

      const users = await readUsersAsync();
      const target = users.find((u) => u.authType === authType && u.identifier === identifier);
      if (!target) {
        res.status(404).json({ error: 'Không tìm thấy thành viên trong hệ thống.' });
        return;
      }

      const key = `${target.authType}:${target.identifier}`;
      const map = await readUserProfilesMapAsync();
      const existing = map[key] || {
        key,
        displayName: '',
        avatarUrl: '',
        linhThach: 0,
        linhThachExact: '0',
        linhThachInf: false,
        linhThachUnlocked: false,
        updatedAt: new Date().toISOString(),
      };

      const updated: StoredUserProfileRecord = {
        ...existing,
        key,
        linhThachInf: false,
        linhThachUnlocked: unlocked,
        giftBoxClaimed: Boolean(existing.giftBoxClaimed),
        updatedAt: new Date().toISOString(),
      };
      map[key] = updated;
      await writeUserProfilesMapAsync(map);

      res.json({
        ok: true,
        user: {
          identifier: target.identifier,
          authType: target.authType,
          linhThachUnlocked: updated.linhThachUnlocked,
          linhThach: updated.linhThach,
          linhThachExact: updated.linhThachExact,
          linhThachInf: false,
        },
      });
    })
  );

  app.put(
    '/api/admin/users/role',
    requireOwnerRole,
    asyncRoute(async (req, res) => {
      const authType: AuthProviderType = req.body?.authType === 'roblox' ? 'roblox' : 'gmail';
      const identifier = typeof req.body?.identifier === 'string' ? req.body.identifier.trim().toLowerCase() : '';
      const newRole = req.body?.role;
      const validRoles: UserRole[] = ['admin', 'manager', 'tester', 'user'];

      if (!identifier || !validRoles.includes(newRole)) {
        res.status(400).json({ error: 'Thông tin tài khoản hoặc vai trò không hợp lệ.' });
        return;
      }

      const users = await readUsersAsync();
      const target = users.find((u) => u.authType === authType && u.identifier === identifier);
      if (!target) {
        res.status(404).json({ error: 'Không tìm thấy thành viên trong hệ thống.' });
        return;
      }

      const isOwner =
        isOwnerAccount(authType, identifier) ||
        identifier === DEFAULT_OWNER_EMAIL ||
        identifier === DEFAULT_OWNER_ROBLOX_USERNAME;
      target.role = isOwner ? 'admin' : newRole;
      await writeUsersAsync(users);
      res.json({
        ok: true,
        user: {
          identifier: target.identifier,
          authType: target.authType,
          role: target.role,
          isOwner,
        },
      });
    })
  );

  app.put(
    '/api/admin/users/ban',
    requireBanPermission,
    asyncRoute(async (req, res) => {
      const authType: AuthProviderType = req.body?.authType === 'roblox' ? 'roblox' : 'gmail';
      const identifier =
        typeof req.body?.identifier === 'string'
          ? req.body.identifier.trim().toLowerCase()
          : '';
      const banned = Boolean(req.body?.banned);

      if (!identifier) {
        res.status(400).json({ error: 'Tài khoản không hợp lệ.' });
        return;
      }

      if (
        isOwnerAccount(authType, identifier) ||
        identifier === DEFAULT_OWNER_EMAIL ||
        identifier === DEFAULT_OWNER_ROBLOX_USERNAME
      ) {
        res.status(400).json({ error: 'Không thể cấm tài khoản Chủ sở hữu (Owner).' });
        return;
      }

      const currentUser = extractAuthUser(req)!;
      if (
        currentUser.authType === authType &&
        currentUser.identifier.toLowerCase() === identifier
      ) {
        res.status(403).json({ error: 'Không thể tự cấm (Ban) tài khoản của chính mình.' });
        return;
      }

      const isCallerOwner =
        isOwnerAccount(currentUser.authType, currentUser.identifier) ||
        currentUser.identifier === DEFAULT_OWNER_EMAIL ||
        currentUser.identifier === DEFAULT_OWNER_ROBLOX_USERNAME;

      const users = await readUsersAsync();
      const target = users.find((u) => u.authType === authType && u.identifier === identifier);
      if (!target) {
        res.status(404).json({ error: 'Không tìm thấy thành viên trong hệ thống.' });
        return;
      }

      if (currentUser.role === 'manager' && !isCallerOwner) {
        if (
          target.role === 'admin' ||
          target.role === 'manager' ||
          isOwnerAccount(target.authType, target.identifier)
        ) {
          res.status(403).json({ error: 'Quản lý không có quyền cấm Quản trị viên, Quản lý khác hoặc Owner.' });
          return;
        }
      }

      if (currentUser.role === 'admin' && !isCallerOwner) {
        if (isOwnerAccount(target.authType, target.identifier)) {
          res.status(403).json({ error: 'Không thể cấm tài khoản Chủ sở hữu.' });
          return;
        }
      }

      target.banned = banned;
      target.bannedAt = banned ? new Date().toISOString() : undefined;
      target.bannedBy = banned ? currentUser.identifier : undefined;

      await writeUsersAsync(users);
      res.json({
        ok: true,
        user: {
          identifier: target.identifier,
          authType: target.authType,
          role: target.role,
          banned: target.banned,
          bannedAt: target.bannedAt,
          bannedBy: target.bannedBy,
        },
      });
    })
  );

  // Lookup target account for password reset (Owner & Admin only)
  app.post(
    '/api/admin/users/lookup',
    requireAdminRole,
    asyncRoute(async (req, res) => {
      const rawId = typeof req.body?.identifier === 'string' ? req.body.identifier.trim().toLowerCase() : '';
      const requestedType = req.body?.authType;
      if (!rawId) {
        res.status(400).json({ error: 'Vui lòng nhập Gmail hoặc tên tài khoản Roblox.' });
        return;
      }

      const caller = extractAuthUser(req)!;
      const callerIsOwner = isUserOwner(caller);
      const users = await readUsersAsync();

      const preferredType: AuthProviderType =
        requestedType === 'gmail' || requestedType === 'roblox'
          ? requestedType
          : rawId.includes('@')
            ? 'gmail'
            : 'roblox';

      const target =
        users.find((u) => u.authType === preferredType && u.identifier === rawId) ||
        users.find((u) => u.identifier === rawId);

      if (!target) {
        res.status(404).json({ error: 'Không tìm thấy tài khoản Gmail hoặc Roblox này trong hệ thống.' });
        return;
      }

      const targetIsOwner =
        isOwnerAccount(target.authType, target.identifier) ||
        target.identifier === DEFAULT_OWNER_EMAIL;
      if (targetIsOwner && !callerIsOwner) {
        res.status(403).json({ error: 'Chỉ Chủ sở hữu (Owner) mới có quyền reset tài khoản Owner.' });
        return;
      }

      res.json({
        ok: true,
        user: {
          identifier: target.identifier,
          authType: target.authType,
          role: targetIsOwner ? 'admin' : target.role,
          isOwner: targetIsOwner,
          banned: Boolean(target.banned),
          bannedAt: target.bannedAt || null,
          createdAt: target.createdAt,
          ...(callerIsOwner ? { passwordHash: target.hash } : {}),
        },
      });
    })
  );

  // Compare a candidate password against stored scrypt hash on server (Owner ONLY)
  const verifyCompareAttempts = new Map<string, { count: number; resetAt: number }>();
  app.post(
    '/api/admin/users/verify-password',
    requireOwnerRole,
    asyncRoute(async (req, res) => {
      const ip = req.ip || 'unknown';
      if (!checkAuthRateLimit(ip)) {
        res.status(429).json({ error: 'Thử quá nhiều lần. Vui lòng đợi ít phút.' });
        return;
      }

      const rawId =
        typeof req.body?.identifier === 'string'
          ? req.body.identifier.trim().toLowerCase()
          : '';
      const requestedType = req.body?.authType;
      const candidatePassword =
        typeof req.body?.candidatePassword === 'string' ? req.body.candidatePassword : '';

      if (!rawId) {
        res.status(400).json({ error: 'Vui lòng nhập Gmail hoặc tên tài khoản Roblox.' });
        return;
      }
      if (!candidatePassword || candidatePassword.length > 128) {
        res.status(400).json({ error: 'Vui lòng nhập mật khẩu cần xác minh (tối đa 128 ký tự).' });
        return;
      }

      const preferredType: AuthProviderType =
        requestedType === 'gmail' || requestedType === 'roblox'
          ? requestedType
          : rawId.includes('@')
            ? 'gmail'
            : 'roblox';

      const caller = extractAuthUser(req)!;
      const attemptKey = `${caller.identifier}:${preferredType}:${rawId}`;
      const now = Date.now();
      const attemptEntry = verifyCompareAttempts.get(attemptKey);
      if (attemptEntry && now <= attemptEntry.resetAt && attemptEntry.count >= 5) {
        res.status(429).json({
          error: 'Đã vượt quá giới hạn 5 lần thử cho tài khoản này. Vui lòng đợi 5 phút rồi thử lại.',
        });
        return;
      }
      if (!attemptEntry || now > attemptEntry.resetAt) {
        verifyCompareAttempts.set(attemptKey, { count: 1, resetAt: now + 5 * 60 * 1000 });
      } else {
        attemptEntry.count += 1;
      }

      const users = await readUsersAsync();
      let target =
        users.find((u) => u.authType === preferredType && u.identifier === rawId) ||
        users.find((u) => u.identifier === rawId);

      if (!target) {
        // Check raw stored records in case a malformed entry lacks salt or hash
        let rawList: unknown[] = [];
        try {
          if (getRemoteKvConfig()) {
            const rawKv = await kvGetRaw(KV_KEY_USERS);
            if (rawKv) rawList = JSON.parse(rawKv);
          } else {
            const targetFile = fs.existsSync(USERS_FILE)
              ? USERS_FILE
              : path.resolve(SEED_DATA_DIR, 'users.json');
            if (fs.existsSync(targetFile)) {
              rawList = JSON.parse(fs.readFileSync(targetFile, 'utf-8'));
            }
          }
        } catch {
          rawList = [];
        }
        if (Array.isArray(rawList)) {
          const rawMatch = rawList.find((item) => {
            if (!item || typeof item !== 'object') return false;
            const rec = item as Record<string, unknown>;
            const idVal =
              typeof rec.identifier === 'string'
                ? rec.identifier.trim().toLowerCase()
                : typeof rec.email === 'string'
                  ? rec.email.trim().toLowerCase()
                  : '';
            const typeVal = rec.authType === 'roblox' ? 'roblox' : 'gmail';
            return idVal === rawId && (typeVal === preferredType || !requestedType);
          }) as Record<string, unknown> | undefined;

          if (rawMatch) {
            target = {
              identifier: rawId,
              authType: rawMatch.authType === 'roblox' ? 'roblox' : 'gmail',
              salt: typeof rawMatch.salt === 'string' ? rawMatch.salt : '',
              hash: typeof rawMatch.hash === 'string' ? rawMatch.hash : '',
              role: 'user',
              createdAt: '',
            };
          }
        }
      }

      if (!target) {
        res.status(404).json({ error: 'Không tìm thấy tài khoản trong hệ thống.' });
        return;
      }

      if (typeof target.salt !== 'string' || target.salt.trim().length === 0) {
        res.status(422).json({
          error: 'Tài khoản thiếu dữ liệu salt nên không thể xác minh mật khẩu.',
        });
        return;
      }
      if (!/^[0-9a-f]{32}$/i.test(target.salt)) {
        res.status(422).json({
          error: 'Dữ liệu salt của tài khoản không hợp lệ (yêu cầu đúng 16 byte hex).',
        });
        return;
      }
      if (typeof target.hash !== 'string' || target.hash.trim().length === 0) {
        res.status(422).json({
          error: 'Tài khoản thiếu dữ liệu hash nên không thể xác minh mật khẩu.',
        });
        return;
      }
      if (!/^[0-9a-f]{128}$/i.test(target.hash)) {
        res.status(422).json({
          error: 'Dữ liệu hash scrypt của tài khoản không hợp lệ (yêu cầu đúng 64 byte hex).',
        });
        return;
      }

      const trimmedCandidate = candidatePassword.trim();
      const isDirectHexHash = /^[0-9a-f]{128}$/i.test(trimmedCandidate);

      let candidateHash = '';
      let matched = false;
      if (isDirectHexHash) {
        candidateHash = trimmedCandidate.toLowerCase();
        const candidateBuf = Buffer.from(candidateHash, 'hex');
        const expectedBuf = Buffer.from(target.hash, 'hex');
        if (candidateBuf.length === expectedBuf.length) {
          matched = crypto.timingSafeEqual(candidateBuf, expectedBuf);
        }
      } else {
        const passwordBuf = Buffer.from(candidatePassword, 'utf8');
        const saltBuf = Buffer.from(target.salt, 'utf8');
        const derived = crypto.scryptSync(passwordBuf, saltBuf, 64, {
          N: 16384,
          r: 8,
          p: 1,
        });
        candidateHash = derived.toString('hex');
        const expected = Buffer.from(target.hash, 'hex');
        if (derived.length === expected.length) {
          matched = crypto.timingSafeEqual(derived, expected);
        }
      }

      res.json({
        ok: true,
        matched,
        candidateHash,
      });
    })
  );

  // Reset password for target account (Owner & Admin only)
  app.put(
    '/api/admin/users/reset-password',
    requireAdminRole,
    asyncRoute(async (req, res) => {
      const rawId = typeof req.body?.identifier === 'string' ? req.body.identifier.trim().toLowerCase() : '';
      const requestedType = req.body?.authType;
      const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';
      const confirmPassword =
        typeof req.body?.confirmPassword === 'string' ? req.body.confirmPassword : '';

      if (!rawId) {
        res.status(400).json({ error: 'Vui lòng nhập Gmail hoặc tên tài khoản Roblox.' });
        return;
      }
      if (newPassword.length < 6 || newPassword.length > 128) {
        res.status(400).json({ error: 'Mật khẩu mới phải từ 6 đến 128 ký tự.' });
        return;
      }
      if (newPassword !== confirmPassword) {
        res.status(400).json({ error: 'Mật khẩu nhập lại xác nhận không khớp.' });
        return;
      }

      const caller = extractAuthUser(req)!;
      const callerIsOwner = isUserOwner(caller);
      const users = await readUsersAsync();

      const preferredType: AuthProviderType =
        requestedType === 'gmail' || requestedType === 'roblox'
          ? requestedType
          : rawId.includes('@')
            ? 'gmail'
            : 'roblox';

      const target =
        users.find((u) => u.authType === preferredType && u.identifier === rawId) ||
        users.find((u) => u.identifier === rawId);

      if (!target) {
        res.status(404).json({ error: 'Không tìm thấy tài khoản Gmail hoặc Roblox này trong hệ thống.' });
        return;
      }

      const targetIsOwner =
        isOwnerAccount(target.authType, target.identifier) ||
        target.identifier === DEFAULT_OWNER_EMAIL;
      if (targetIsOwner && !callerIsOwner) {
        res.status(403).json({ error: 'Chỉ Chủ sở hữu (Owner) mới có quyền đặt lại mật khẩu tài khoản Owner.' });
        return;
      }

      const { salt, hash } = hashPasswordScrypt(newPassword);
      target.salt = salt;
      target.hash = hash;
      await writeUsersAsync(users);

      res.json({
        ok: true,
        identifier: target.identifier,
        authType: target.authType,
      });
    })
  );

  // Create & email a 3-day password reset link (Owner & Admin only)
  app.post(
    '/api/admin/users/create-reset-link',
    requireAdminRole,
    asyncRoute(async (req, res) => {
      const rawId = typeof req.body?.identifier === 'string' ? req.body.identifier.trim().toLowerCase() : '';
      const requestedType = req.body?.authType;
      const rawRecipientEmail =
        typeof req.body?.recipientEmail === 'string' ? req.body.recipientEmail.trim().toLowerCase() : '';

      if (!rawId) {
        res.status(400).json({ error: 'Vui lòng nhập Gmail hoặc tên/ID Roblox.' });
        return;
      }

      const caller = extractAuthUser(req)!;
      const callerIsOwner = isUserOwner(caller);
      const users = await readUsersAsync();

      const preferredType: AuthProviderType =
        requestedType === 'gmail' || requestedType === 'roblox'
          ? requestedType
          : rawId.includes('@')
            ? 'gmail'
            : 'roblox';

      const target =
        users.find((u) => u.authType === preferredType && u.identifier === rawId) ||
        users.find((u) => u.identifier === rawId);

      if (!target) {
        res.status(404).json({ error: 'Không tìm thấy tài khoản Gmail hoặc Roblox này trong hệ thống.' });
        return;
      }
      if (target.banned) {
        res.status(403).json({ error: 'Tài khoản này đang bị cấm (Ban) và không thể đặt lại mật khẩu.' });
        return;
      }

      const targetIsOwner =
        isOwnerAccount(target.authType, target.identifier) ||
        target.identifier === DEFAULT_OWNER_EMAIL;
      if (targetIsOwner && !callerIsOwner) {
        res.status(403).json({ error: 'Chỉ Chủ sở hữu (Owner) mới có quyền tạo link reset tài khoản Owner.' });
        return;
      }

      const recipientEmail =
        rawRecipientEmail || (target.authType === 'gmail' ? target.identifier : '');
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!emailRegex.test(recipientEmail) || recipientEmail.length > 160) {
        res.status(400).json({
          error: 'Vui lòng nhập Gmail hợp lệ của người yêu cầu để gửi link đặt lại mật khẩu.',
        });
        return;
      }

      const expiresAt = Date.now() + RESET_LINK_TTL_MS;
      const resetToken = signTimedPayload({
        nonce: crypto.randomBytes(16).toString('hex'),
        purpose: 'pw-reset-link',
        authType: target.authType,
        identifier: target.identifier,
        recipientEmail,
        exp: expiresAt,
      });

      const originHeader = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
      const hostHeader =
        typeof req.headers['x-forwarded-host'] === 'string'
          ? req.headers['x-forwarded-host'].split(',')[0].trim()
          : typeof req.headers.host === 'string'
            ? req.headers.host.trim()
            : '';
      const proto = isHttpsRequest(req) ? 'https' : 'http';
      const baseUrl =
        originHeader && isOriginAllowed(originHeader, hostHeader)
          ? originHeader.replace(/\/+$/, '')
          : hostHeader
            ? `${proto}://${hostHeader}`
            : (process.env.APP_URL || '').trim().replace(/\/+$/, '');

      const resetUrl = `${baseUrl}/#/reset-password?token=${encodeURIComponent(resetToken)}`;

      let emailDispatched = false;
      let emailNote = '';
      try {
        const sendRes = await sendPasswordResetLinkEmail(
          recipientEmail,
          target.identifier,
          target.authType,
          resetUrl
        );
        if (sendRes === 'sent') {
          emailDispatched = true;
        } else if (sendRes === 'missing_pass') {
          emailNote = 'Chưa cấu hình SMTP_PASS trên máy chủ nên hệ thống tạo sẵn link để bạn sao chép gửi trực tiếp.';
        } else {
          emailNote = 'SMTP_PASS không hợp lệ nên chưa gửi email tự động; bạn có thể sao chép link bên dưới.';
        }
      } catch (err) {
        console.error('Password reset link email warning:', err);
        emailNote = formatSmtpErrorMessage(
          err,
          'Không gửi được email tự động qua SMTP; bạn có thể sao chép link bên dưới để gửi cho người yêu cầu.'
        );
      }

      res.json({
        ok: true,
        identifier: target.identifier,
        authType: target.authType,
        recipientEmail,
        expiresAt: new Date(expiresAt).toISOString(),
        resetUrl,
        emailDispatched,
        emailNote: emailNote || undefined,
      });
    })
  );

  // Verify a 3-day password reset link token before showing the reset form
  app.get(
    '/api/auth/reset-password/verify',
    asyncRoute(async (req, res) => {
      const ip = req.ip || 'unknown';
      if (!checkAuthRateLimit(ip)) {
        res.status(429).json({ error: 'Thử quá nhiều lần. Vui lòng đợi ít phút.' });
        return;
      }

      const token = typeof req.query?.token === 'string' ? req.query.token.trim() : '';
      const parsed = verifyTimedPayload<{
        nonce: string;
        exp: number;
        purpose?: string;
        authType?: AuthProviderType;
        identifier?: string;
      }>(token);

      if (
        !parsed ||
        parsed.purpose !== 'pw-reset-link' ||
        (parsed.authType !== 'gmail' && parsed.authType !== 'roblox') ||
        typeof parsed.identifier !== 'string'
      ) {
        res.status(400).json({ error: 'Đường dẫn đặt lại mật khẩu không hợp lệ hoặc đã hết hạn (quá 1 ngày).' });
        return;
      }

      if (await isResetNonceUsedAsync(parsed.nonce)) {
        res.status(400).json({ error: 'Đường dẫn đặt lại mật khẩu này đã được sử dụng trước đó.' });
        return;
      }

      const target = await findUserAsync(parsed.authType, parsed.identifier);
      if (!target) {
        res.status(404).json({ error: 'Tài khoản không còn tồn tại trong hệ thống.' });
        return;
      }
      if (target.banned) {
        res.status(403).json({ error: 'Tài khoản này đã bị cấm (Ban) và không thể đặt lại mật khẩu.' });
        return;
      }

      res.json({
        ok: true,
        identifier: target.identifier,
        authType: target.authType,
        expiresAt: new Date(parsed.exp).toISOString(),
      });
    })
  );

  // Confirm new password using the 3-day password reset link token
  app.post(
    '/api/auth/reset-password/confirm',
    asyncRoute(async (req, res) => {
      const ip = req.ip || 'unknown';
      if (!checkAuthRateLimit(ip)) {
        res.status(429).json({ error: 'Thử quá nhiều lần. Vui lòng đợi ít phút.' });
        return;
      }

      const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
      const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';
      const confirmPassword =
        typeof req.body?.confirmPassword === 'string' ? req.body.confirmPassword : '';

      const parsed = verifyTimedPayload<{
        nonce: string;
        exp: number;
        purpose?: string;
        authType?: AuthProviderType;
        identifier?: string;
      }>(token);

      if (
        !parsed ||
        parsed.purpose !== 'pw-reset-link' ||
        (parsed.authType !== 'gmail' && parsed.authType !== 'roblox') ||
        typeof parsed.identifier !== 'string'
      ) {
        res.status(400).json({ error: 'Đường dẫn đặt lại mật khẩu không hợp lệ hoặc đã hết hạn (quá 1 ngày).' });
        return;
      }

      if (await isResetNonceUsedAsync(parsed.nonce)) {
        res.status(400).json({ error: 'Đường dẫn đặt lại mật khẩu này đã được sử dụng trước đó.' });
        return;
      }

      if (newPassword.length < 6 || newPassword.length > 128) {
        res.status(400).json({ error: 'Mật khẩu mới phải từ 6 đến 128 ký tự.' });
        return;
      }
      if (newPassword !== confirmPassword) {
        res.status(400).json({ error: 'Mật khẩu nhập lại xác nhận không khớp.' });
        return;
      }

      const users = await readUsersAsync();
      const target = users.find(
        (u) => u.authType === parsed.authType && u.identifier === parsed.identifier
      );
      if (!target) {
        res.status(404).json({ error: 'Tài khoản không còn tồn tại trong hệ thống.' });
        return;
      }
      if (target.banned) {
        res.status(403).json({ error: 'Tài khoản này đã bị cấm (Ban) và không thể đặt lại mật khẩu.' });
        return;
      }

      const { salt, hash } = hashPasswordScrypt(newPassword);
      target.salt = salt;
      target.hash = hash;
      await writeUsersAsync(users);
      await markResetNonceUsedAsync(parsed.nonce, parsed.exp);

      res.json({
        ok: true,
        identifier: target.identifier,
        authType: target.authType,
      });
    })
  );

  // Public read of website reviews (visible outside login screen and inside portal)
  app.get(
    '/api/reviews',
    asyncRoute(async (_req, res) => {
      const reviews = await readReviewsAsync();
      const sorted = [...reviews].sort(
        (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)
      );
      res.json({ reviews: sorted });
    })
  );

  // Authenticated submit of a half-star review linked to the verified Gmail/Roblox session
  app.post(
    '/api/reviews',
    asyncRoute(async (req, res) => {
      if (!hasValidCookieCsrf(req)) {
        res.status(403).json({ error: 'Yêu cầu bị từ chối do thiếu xác thực nguồn gốc.' });
        return;
      }

      const ip = req.ip || 'unknown';
      if (!checkAuthRateLimit(ip)) {
        res.status(429).json({ error: 'Thao tác quá nhanh. Vui lòng đợi ít phút.' });
        return;
      }

      const user = await extractActiveAuthUserAsync(req, res);
      if (user === 'banned') return;
      if (!user) {
        sendUnauthorizedError(
          req,
          res,
          'Vui lòng đăng nhập bằng Gmail hoặc Roblox để gửi đánh giá.'
        );
        return;
      }

      const rawRating = Number(req.body?.rating);
      const normalizedRating = Math.round(rawRating * 2) / 2;
      if (!Number.isFinite(rawRating) || !ALLOWED_REVIEW_RATINGS.has(normalizedRating)) {
        res.status(400).json({ error: 'Vui lòng chọn số sao hợp lệ từ 0,5 đến 5 sao.' });
        return;
      }

      const comment =
        typeof req.body?.comment === 'string' ? req.body.comment.trim() : '';
      if (!comment) {
        res.status(400).json({ error: 'Vui lòng viết nội dung đánh giá trước khi gửi.' });
        return;
      }
      if (comment.length > 1000) {
        res.status(400).json({ error: 'Nội dung đánh giá tối đa 1000 ký tự.' });
        return;
      }

      const review: WebReview = {
        id: `rev_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`,
        rating: normalizedRating,
        comment,
        authorIdentifier: user.identifier,
        authorAuthType: user.authType,
        authorRole: user.role,
        isOwner: isUserOwner(user),
        createdAt: new Date().toISOString(),
      };

      const existing = await readReviewsAsync();
      const updated = [review, ...existing].slice(0, 1000);
      await writeReviewsAsync(updated);

      res.status(201).json({ ok: true, review });
    })
  );

  // Delete review (only the author or an Admin/Owner)
  app.delete(
    '/api/reviews/:id',
    asyncRoute(async (req, res) => {
      if (!hasValidCookieCsrf(req)) {
        res.status(403).json({ error: 'Yêu cầu bị từ chối do thiếu xác thực nguồn gốc.' });
        return;
      }

      const user = await extractActiveAuthUserAsync(req, res);
      if (user === 'banned') return;
      if (!user) {
        sendUnauthorizedError(req, res, 'Vui lòng đăng nhập để xóa đánh giá.');
        return;
      }

      const reviewId = typeof req.params?.id === 'string' ? req.params.id.trim() : '';
      if (!reviewId) {
        res.status(400).json({ error: 'Thiếu mã đánh giá cần xóa.' });
        return;
      }

      const reviews = await readReviewsAsync();
      const target = reviews.find((item) => item.id === reviewId);
      if (!target) {
        res.status(404).json({ error: 'Không tìm thấy đánh giá này.' });
        return;
      }

      const isAuthor =
        target.authorAuthType === user.authType &&
        target.authorIdentifier.toLowerCase() === user.identifier.toLowerCase();

      if (!isAuthor && !isUserAdmin(user)) {
        res.status(403).json({ error: 'Bạn chỉ có thể xóa đánh giá của chính mình.' });
        return;
      }

      const remaining = reviews.filter((item) => item.id !== reviewId);
      await writeReviewsAsync(remaining);

      res.json({ ok: true, deletedId: reviewId });
    })
  );

  // Ensure unknown /api/* requests and Express errors always return JSON instead of HTML
  app.all('/api/*', (_req, res) => {
    res.status(404).json({ error: 'API endpoint không tồn tại.' });
  });

  app.use(
    (
      err: unknown,
      req: express.Request,
      res: express.Response,
      next: express.NextFunction
    ) => {
      if (req.path.startsWith('/api/')) {
        console.error('API error:', err instanceof Error ? err.message : 'Unexpected error');
        res.status(400).json({ error: 'Yêu cầu không hợp lệ hoặc dữ liệu gửi lên bị lỗi.' });
        return;
      }
      next(err);
    }
  );

  return app;
}

let cachedVercelApp: express.Express | null = null;

export default function handler(req: express.Request, res: express.Response) {
  if (!cachedVercelApp) {
    cachedVercelApp = createApiApp();
  }
  return cachedVercelApp(req, res);
}
