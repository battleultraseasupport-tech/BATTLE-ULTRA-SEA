import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Gamepad2,
  KeyRound,
  Loader2,
  Lock,
  QrCode,
  RefreshCw,
  Send,
  ShieldCheck,
  ShoppingBag,
  Trash2,
  XCircle,
} from 'lucide-react';
import { apiFetch, readJsonSafe } from '../lib/http.ts';
import { formatLinhThachCompact, LINH_THACH_ICON_URL } from '../lib/linhThach.ts';
import type { AuthUser, UserProfile } from '../types.ts';

interface RobloxWithdrawalRecord {
  id: string;
  withdrawalCode: string;
  robloxUserId: string;
  robloxUsername: string;
  robloxDisplayName: string;
  robloxVerified?: boolean;
  linhThachAmount: number;
  xuTienAmount: number;
  rate: number;
  status: 'pending' | 'delivered' | 'refunded';
  openCloudPushed?: boolean;
  createdAt: string;
  deliveredAt: string | null;
  refundedAt: string | null;
  note?: string;
}

interface VerifiedRobloxUser {
  robloxUserId: string;
  username: string;
  displayName: string;
  hasVerifiedBadge?: boolean;
}

export interface WithdrawEligibility {
  unlocked: boolean;
  bypassedAsAdmin: boolean;
  hasCard20k: boolean;
  hasBankTransfer: boolean;
  totalPaidCardAmount: number;
  totalQrTransferAmount: number;
  minCardRequired: number;
  missingText: string | null;
}

interface RobloxXuTienWithdrawPanelProps {
  currentUser: AuthUser | null;
  authToken?: string;
  userProfile?: UserProfile;
  canManageApiKey?: boolean;
  onOpenCardStore?: () => void;
  onOpenDonateQr?: () => void;
  onEligibilityChange?: (eligibility: WithdrawEligibility) => void;
  onRecoverToken?: () => Promise<string | null>;
  onProfileUpdated?: (profile: any) => void;
}

const QUICK_LINH_THACH_AMOUNTS = [10, 50, 100, 200, 500, 1000];

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('vi-VN', {
    hour: '2-digit',
    minute: '2-digit',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
}

export function RobloxXuTienWithdrawPanel({
  currentUser,
  authToken = '',
  userProfile,
  canManageApiKey = false,
  onOpenCardStore,
  onOpenDonateQr,
  onEligibilityChange,
  onRecoverToken,
  onProfileUpdated,
}: RobloxXuTienWithdrawPanelProps) {
  const [robloxInput, setRobloxInput] = useState(() =>
    currentUser?.authType === 'roblox' && currentUser.identifier ? currentUser.identifier : ''
  );
  const [verifyingId, setVerifyingId] = useState(false);
  const [verifiedUser, setVerifiedUser] = useState<VerifiedRobloxUser | null>(null);
  const [verifyError, setVerifyError] = useState<string | null>(null);

  const [linhThachInput, setLinhThachInput] = useState('50');
  const [rate, setRate] = useState(1);
  const [eligibility, setEligibility] = useState<WithdrawEligibility | null>(() =>
    canManageApiKey
      ? {
          unlocked: true,
          bypassedAsAdmin: true,
          hasCard20k: true,
          hasBankTransfer: true,
          totalPaidCardAmount: 0,
          totalQrTransferAmount: 0,
          minCardRequired: 20000,
          missingText: null,
        }
      : null
  );
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const [withdrawals, setWithdrawals] = useState<RobloxWithdrawalRecord[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [confirmCancelId, setConfirmCancelId] = useState<string | null>(null);
  const [cancelingId, setCancelingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [clearingAll, setClearingAll] = useState(false);

  // Owner/Admin Xu Tiên Roblox API key states
  const [apiKeyStatus, setApiKeyStatus] = useState<{
    loaded: boolean;
    hasGeneratedKey: boolean;
    maskedKey: string | null;
    createdAt: string | null;
    createdBy: string | null;
    envRobloxKeyConfigured: boolean;
    envXuTienKeyConfigured: boolean;
  }>({
    loaded: false,
    hasGeneratedKey: false,
    maskedKey: null,
    createdAt: null,
    createdBy: null,
    envRobloxKeyConfigured: false,
    envXuTienKeyConfigured: false,
  });
  const [freshApiKey, setFreshApiKey] = useState<string | null>(null);
  const [copiedApiKey, setCopiedApiKey] = useState(false);
  const [copiedScript, setCopiedScript] = useState(false);
  const [apiKeyBusy, setApiKeyBusy] = useState(false);
  const [confirmRotateKey, setConfirmRotateKey] = useState(false);
  const [confirmRevokeKey, setConfirmRevokeKey] = useState(false);
  const [apiKeyNotice, setApiKeyNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const verifySeqRef = useRef(0);
  const verifyTimerRef = useRef<number | null>(null);

  const authRequest = useCallback(
    async (url: string, init: RequestInit = {}) => {
      const send = (tok: string) =>
        apiFetch(url, {
          ...init,
          headers: {
            ...(init.headers || {}),
            ...(tok ? { Authorization: `Bearer ${tok}` } : {}),
          },
        });
      let res = await send(authToken);
      if (res.status === 401 && onRecoverToken) {
        const recovered = await onRecoverToken();
        if (recovered) res = await send(recovered);
      }
      return res;
    },
    [authToken, onRecoverToken]
  );

  const fetchWithdrawals = useCallback(
    async (showSpinner = false) => {
      if (!currentUser) {
        setWithdrawals([]);
        return;
      }
      if (showSpinner) setLoadingList(true);
      try {
        const res = await authRequest('/api/roblox/withdrawals/my');
        const data = await readJsonSafe<{
          ok?: boolean;
          rate?: number;
          withdrawals?: RobloxWithdrawalRecord[];
          eligibility?: WithdrawEligibility;
          profile?: UserProfile;
        }>(res);
        if (!res.ok || !data.ok) return;
        if (typeof data.rate === 'number' && data.rate >= 1) {
          setRate(data.rate);
        }
        if (data.eligibility) {
          setEligibility(data.eligibility);
          if (onEligibilityChange) onEligibilityChange(data.eligibility);
        }
        if (Array.isArray(data.withdrawals)) {
          setWithdrawals(data.withdrawals);
        }
        if (data.profile && onProfileUpdated) {
          onProfileUpdated(data.profile);
        }
      } catch {
        // Ignore transient poll errors
      } finally {
        if (showSpinner) setLoadingList(false);
      }
    },
    [currentUser, authRequest, onProfileUpdated, onEligibilityChange]
  );

  const fetchApiKeyStatus = useCallback(async () => {
    if (!currentUser || !canManageApiKey) return;
    try {
      const res = await authRequest('/api/owner/roblox-xutien-api-key');
      const data = await readJsonSafe<{
        ok?: boolean;
        hasGeneratedKey?: boolean;
        maskedKey?: string | null;
        createdAt?: string | null;
        createdBy?: string | null;
        envRobloxKeyConfigured?: boolean;
        envXuTienKeyConfigured?: boolean;
      }>(res);
      if (res.ok && data.ok) {
        setApiKeyStatus({
          loaded: true,
          hasGeneratedKey: Boolean(data.hasGeneratedKey),
          maskedKey: data.maskedKey || null,
          createdAt: data.createdAt || null,
          createdBy: data.createdBy || null,
          envRobloxKeyConfigured: Boolean(data.envRobloxKeyConfigured),
          envXuTienKeyConfigured: Boolean(data.envXuTienKeyConfigured),
        });
      }
    } catch {
      // Ignore transient error
    }
  }, [currentUser, canManageApiKey, authRequest]);

  useEffect(() => {
    void fetchWithdrawals(true);
    void fetchApiKeyStatus();
  }, [fetchWithdrawals, fetchApiKeyStatus]);

  const hasPendingWithdrawal = withdrawals.some((w) => w.status === 'pending');
  const deletableHistoryCount = withdrawals.filter((w) => w.status !== 'pending').length;
  useEffect(() => {
    if (!currentUser || !hasPendingWithdrawal) return;
    const timer = window.setInterval(() => {
      void fetchWithdrawals(false);
    }, 5000);
    return () => window.clearInterval(timer);
  }, [currentUser, hasPendingWithdrawal, fetchWithdrawals]);

  const verifyRobloxAccount = useCallback(async (rawInput: string) => {
    const clean = rawInput.trim().replace(/^@+/, '').trim();
    if (!clean) {
      setVerifiedUser(null);
      setVerifyError(null);
      return;
    }
    const seq = ++verifySeqRef.current;
    setVerifyingId(true);
    setVerifyError(null);
    setVerifiedUser(null);
    try {
      const res = await apiFetch(`/api/roblox/verify-user/${encodeURIComponent(clean)}`);
      const data = await readJsonSafe<{
        ok?: boolean;
        exists?: boolean;
        robloxUserId?: string;
        username?: string;
        displayName?: string;
        hasVerifiedBadge?: boolean;
        error?: string;
      }>(res);
      if (seq !== verifySeqRef.current) return;
      if (res.ok && data.ok && data.exists && data.robloxUserId && data.username) {
        setVerifiedUser({
          robloxUserId: data.robloxUserId,
          username: data.username,
          displayName: data.displayName || data.username,
          hasVerifiedBadge: Boolean(data.hasVerifiedBadge),
        });
        setVerifyError(null);
      } else {
        setVerifiedUser(null);
        setVerifyError(data.error || 'Username Roblox không hợp lệ hoặc không tồn tại.');
      }
    } catch {
      if (seq === verifySeqRef.current) {
        setVerifiedUser(null);
        setVerifyError('Không kết nối được tới máy chủ để kiểm tra Username Roblox.');
      }
    } finally {
      if (seq === verifySeqRef.current) {
        setVerifyingId(false);
      }
    }
  }, []);

  // Auto-verify pre-filled Roblox username on mount when signed in with Roblox
  useEffect(() => {
    const initial = currentUser?.authType === 'roblox' && currentUser.identifier ? currentUser.identifier.trim() : '';
    if (initial.length >= 3) {
      void verifyRobloxAccount(initial);
    }
  }, [currentUser?.authType, currentUser?.identifier, verifyRobloxAccount]);

  useEffect(() => {
    return () => {
      if (verifyTimerRef.current !== null) {
        window.clearTimeout(verifyTimerRef.current);
      }
    };
  }, []);

  const handleRobloxInputChange = (value: string) => {
    const sanitized = value.replace(/[^A-Za-z0-9_@]/g, '').slice(0, 21);
    setRobloxInput(sanitized);
    setNotice(null);
    setVerifiedUser(null);
    setVerifyError(null);
    if (verifyTimerRef.current !== null) {
      window.clearTimeout(verifyTimerRef.current);
      verifyTimerRef.current = null;
    }
    const clean = sanitized.replace(/^@+/, '');
    if (clean.length >= 3) {
      verifyTimerRef.current = window.setTimeout(() => {
        void verifyRobloxAccount(clean);
      }, 500);
    }
  };

  const normalizedInput = robloxInput.trim().replace(/^@+/, '').toLowerCase();
  const isVerifiedMatchingInput = Boolean(
    verifiedUser &&
      normalizedInput &&
      (verifiedUser.username.toLowerCase() === normalizedInput ||
        verifiedUser.robloxUserId === normalizedInput)
  );

  const parsedLinhThach = Math.floor(Number(linhThachInput) || 0);
  const xuTienPreview = parsedLinhThach > 0 ? parsedLinhThach * rate : 0;
  const isInfBalance = Boolean(userProfile?.linhThachInf);
  const balanceDisplay = userProfile
    ? formatLinhThachCompact(userProfile.linhThach ?? 0, userProfile.linhThachExact, isInfBalance)
    : '—';

  const handleWithdrawSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setNotice(null);
    if (!currentUser) {
      setNotice({
        ok: false,
        text: 'Vui lòng đăng nhập tài khoản trước khi rút Xu Tiên về Roblox.',
      });
      return;
    }
    if (!canManageApiKey && !eligibility?.unlocked) {
      setNotice({
        ok: false,
        text:
          eligibility?.missingText ||
          'Nút rút Xu Tiên đang tạm khóa. Vui lòng mua thẻ Battle Ultra Sea 20.000 VNĐ và hoàn tất chuyển khoản để mở khóa.',
      });
      return;
    }
    const cleanInput = robloxInput.trim().replace(/^@+/, '').trim();
    if (!cleanInput) {
      setNotice({ ok: false, text: 'Vui lòng nhập Username Roblox của người nhận.' });
      return;
    }
    if (!Number.isInteger(parsedLinhThach) || parsedLinhThach < 1) {
      setNotice({ ok: false, text: 'Số Linh Thạch rút phải là số nguyên từ 1 trở lên.' });
      return;
    }
    if (!isVerifiedMatchingInput || !verifiedUser) {
      setNotice({
        ok: false,
        text: verifyError || 'Vui lòng kiểm tra và nhập đúng Username Roblox đang tồn tại trước khi rút.',
      });
      return;
    }

    setSubmitting(true);
    try {
      const res = await authRequest('/api/roblox/withdraw', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          robloxUsername: verifiedUser.username,
          robloxUserId: verifiedUser.robloxUserId,
          linhThachAmount: parsedLinhThach,
        }),
      });
      const data = await readJsonSafe<{
        ok?: boolean;
        withdrawal?: RobloxWithdrawalRecord;
        profile?: UserProfile;
        message?: string;
        error?: string;
      }>(res);
      if (!res.ok || !data.ok || !data.withdrawal) {
        setNotice({
          ok: false,
          text: data.error || 'Không thể tạo lệnh rút Xu Tiên về Roblox.',
        });
        return;
      }
      if (data.profile && onProfileUpdated) {
        onProfileUpdated(data.profile);
      }
      setWithdrawals((prev) => [data.withdrawal!, ...prev.filter((w) => w.id !== data.withdrawal!.id)]);
      setNotice({
        ok: true,
        text:
          data.message ||
          `Đã tạo lệnh rút +${data.withdrawal.xuTienAmount.toLocaleString('vi-VN')} Xu Tiên cho @${data.withdrawal.robloxUsername}!`,
      });
    } catch {
      setNotice({
        ok: false,
        text: 'Lỗi kết nối máy chủ khi rút Xu Tiên.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancelWithdrawal = async (id: string) => {
    if (!currentUser || cancelingId) return;
    setNotice(null);
    setCancelingId(id);
    try {
      const res = await authRequest(`/api/roblox/withdrawals/${encodeURIComponent(id)}/cancel`, {
        method: 'POST',
      });
      const data = await readJsonSafe<{
        ok?: boolean;
        withdrawal?: RobloxWithdrawalRecord;
        profile?: UserProfile;
        message?: string;
        error?: string;
      }>(res);
      if (!res.ok || !data.ok) {
        setNotice({
          ok: false,
          text: data.error || 'Không thể hủy lệnh rút Xu Tiên.',
        });
        return;
      }
      if (data.profile && onProfileUpdated) {
        onProfileUpdated(data.profile);
      }
      if (data.withdrawal) {
        setWithdrawals((prev) => prev.map((w) => (w.id === id ? data.withdrawal! : w)));
      }
      setConfirmCancelId(null);
      setNotice({
        ok: true,
        text: data.message || 'Đã hủy lệnh và hoàn lại Linh Thạch.',
      });
    } catch {
      setNotice({
        ok: false,
        text: 'Lỗi kết nối máy chủ khi hủy lệnh rút.',
      });
    } finally {
      setCancelingId(null);
    }
  };

  const handleDeleteWithdrawal = async (id: string) => {
    if (!currentUser || deletingId) return;
    setNotice(null);
    setDeletingId(id);
    try {
      const res = await authRequest(`/api/roblox/withdrawals/${encodeURIComponent(id)}/delete`, {
        method: 'POST',
      });
      const data = await readJsonSafe<{ ok?: boolean; message?: string; error?: string }>(res);
      if (!res.ok || !data.ok) {
        setNotice({
          ok: false,
          text: data.error || 'Không thể xóa mục lịch sử rút Xu Tiên này.',
        });
        return;
      }
      setWithdrawals((prev) => prev.filter((w) => w.id !== id));
      setConfirmDeleteId(null);
      setNotice({
        ok: true,
        text: data.message || 'Đã xóa lịch sử rút Xu Tiên.',
      });
    } catch {
      setNotice({
        ok: false,
        text: 'Lỗi kết nối máy chủ khi xóa lịch sử rút.',
      });
    } finally {
      setDeletingId(null);
    }
  };

  const handleClearCompletedHistory = async () => {
    if (!currentUser || clearingAll) return;
    setNotice(null);
    setClearingAll(true);
    try {
      const res = await authRequest('/api/roblox/withdrawals/clear-history', {
        method: 'POST',
      });
      const data = await readJsonSafe<{
        ok?: boolean;
        withdrawals?: RobloxWithdrawalRecord[];
        message?: string;
        error?: string;
      }>(res);
      if (!res.ok || !data.ok) {
        setNotice({
          ok: false,
          text: data.error || 'Không thể xóa lịch sử rút đã hoàn tất.',
        });
        return;
      }
      if (Array.isArray(data.withdrawals)) {
        setWithdrawals(data.withdrawals);
      } else {
        setWithdrawals((prev) => prev.filter((w) => w.status === 'pending'));
      }
      setConfirmClearAll(false);
      setConfirmDeleteId(null);
      setNotice({
        ok: true,
        text: data.message || 'Đã xóa toàn bộ lịch sử rút đã hoàn tất.',
      });
    } catch {
      setNotice({
        ok: false,
        text: 'Lỗi kết nối máy chủ khi xóa lịch sử rút.',
      });
    } finally {
      setClearingAll(false);
    }
  };

  const handleGenerateApiKey = async () => {
    if (!canManageApiKey || apiKeyBusy) return;
    setApiKeyBusy(true);
    setApiKeyNotice(null);
    setCopiedApiKey(false);
    try {
      const res = await authRequest('/api/owner/roblox-xutien-api-key/generate', {
        method: 'POST',
      });
      const data = await readJsonSafe<{
        ok?: boolean;
        apiKey?: string;
        maskedKey?: string | null;
        createdAt?: string | null;
        createdBy?: string | null;
        message?: string;
        error?: string;
      }>(res);
      if (!res.ok || !data.ok || !data.apiKey) {
        setApiKeyNotice({
          ok: false,
          text: data.error || 'Không thể tạo mã API Tiên Xu.',
        });
        return;
      }
      setFreshApiKey(data.apiKey);
      setConfirmRotateKey(false);
      setConfirmRevokeKey(false);
      setApiKeyStatus((prev) => ({
        ...prev,
        loaded: true,
        hasGeneratedKey: true,
        maskedKey: data.maskedKey || null,
        createdAt: data.createdAt || null,
        createdBy: data.createdBy || null,
      }));
      setApiKeyNotice({
        ok: true,
        text: data.message || 'Đã tạo mã API Tiên Xu mới cho Roblox.',
      });
    } catch {
      setApiKeyNotice({
        ok: false,
        text: 'Lỗi kết nối máy chủ khi tạo mã API Tiên Xu.',
      });
    } finally {
      setApiKeyBusy(false);
    }
  };

  const handleRevokeApiKey = async () => {
    if (!canManageApiKey || apiKeyBusy) return;
    setApiKeyBusy(true);
    setApiKeyNotice(null);
    try {
      const res = await authRequest('/api/owner/roblox-xutien-api-key/revoke', {
        method: 'POST',
      });
      const data = await readJsonSafe<{ ok?: boolean; message?: string; error?: string }>(res);
      if (!res.ok || !data.ok) {
        setApiKeyNotice({
          ok: false,
          text: data.error || 'Không thể thu hồi mã API Tiên Xu.',
        });
        return;
      }
      setFreshApiKey(null);
      setConfirmRevokeKey(false);
      setApiKeyStatus((prev) => ({
        ...prev,
        loaded: true,
        hasGeneratedKey: false,
        maskedKey: null,
        createdAt: null,
        createdBy: null,
      }));
      setApiKeyNotice({
        ok: true,
        text: data.message || 'Đã thu hồi mã API Tiên Xu.',
      });
    } catch {
      setApiKeyNotice({
        ok: false,
        text: 'Lỗi kết nối máy chủ khi thu hồi mã API Tiên Xu.',
      });
    } finally {
      setApiKeyBusy(false);
    }
  };

  const handleCopyFreshApiKey = async () => {
    if (!freshApiKey) return;
    try {
      await navigator.clipboard.writeText(freshApiKey);
      setCopiedApiKey(true);
      window.setTimeout(() => setCopiedApiKey(false), 2000);
    } catch {
      setApiKeyNotice({
        ok: false,
        text: 'Không tự sao chép được. Hãy bôi đen và copy mã API ở trên.',
      });
    }
  };

  const handleCopyRobloxScript = async () => {
    const origin =
      typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin
        : 'https://battle-ultra-sea.vercel.app';
    const keyPlaceholder = freshApiKey || 'DAN_MA_API_TIEN_XU_VAO_DAY';
    const lua = [
      '-- Đặt script này trong ServerScriptService (bật Allow HTTP Requests trong Game Settings -> Security)',
      'local HttpService = game:GetService("HttpService")',
      'local Players = game:GetService("Players")',
      '',
      `local BASE_URL = "${origin}"`,
      `local API_KEY = "${keyPlaceholder}"`,
      'local POLL_SECONDS = 8',
      'local processing = {}',
      '',
      'local function findXuTienValue(player)',
      '\t-- Tự chỉnh tên leaderstats hoặc DataStore theo game của bạn',
      '\tlocal stats = player:FindFirstChild("leaderstats")',
      '\tif not stats then return nil end',
      '\treturn stats:FindFirstChild("Xu Tiên") or stats:FindFirstChild("XuTien")',
      'end',
      '',
      'local function requestJson(method, path, bodyTable)',
      '\tlocal ok, res = pcall(function()',
      '\t\treturn HttpService:RequestAsync({',
      '\t\t\tUrl = BASE_URL .. path,',
      '\t\t\tMethod = method,',
      '\t\t\tHeaders = {',
      '\t\t\t\t["Content-Type"] = "application/json",',
      '\t\t\t\t["X-API-Key"] = API_KEY,',
      '\t\t\t},',
      '\t\t\tBody = bodyTable and HttpService:JSONEncode(bodyTable) or nil,',
      '\t\t})',
      '\tend)',
      '\tif not ok or not res then return nil end',
      '\tlocal decodedOk, data = pcall(function()',
      '\t\treturn HttpService:JSONDecode(res.Body)',
      '\tend)',
      '\tif not decodedOk then return nil end',
      '\treturn res.StatusCode, data',
      'end',
      '',
      'local function processPlayer(player)',
      '\tif not player or player.Parent ~= Players then return end',
      '\tif not findXuTienValue(player) then return end',
      '\tlocal status, data = requestJson("GET", "/api/v1/roblox/withdrawals/pending?robloxUserId=" .. tostring(player.UserId))',
      '\tif status ~= 200 or not data or not data.ok or type(data.withdrawals) ~= "table" then return end',
      '\tfor _, w in ipairs(data.withdrawals) do',
      '\t\tlocal id = tostring(w.id or "")',
      '\t\tlocal amount = tonumber(w.xuTienAmount) or 0',
      '\t\tif id ~= "" and amount > 0 and not processing[id] then',
      '\t\t\tlocal coin = findXuTienValue(player)',
      '\t\t\tif coin and player.Parent == Players then',
      '\t\t\t\tprocessing[id] = true',
      '\t\t\t\tlocal cStatus, cData = requestJson("POST", "/api/v1/roblox/withdrawals/confirm", { id = id })',
      '\t\t\t\tif cStatus == 200 and cData and cData.ok and cData.alreadyDelivered == false then',
      '\t\t\t\t\tlocal latestCoin = findXuTienValue(player) or coin',
      '\t\t\t\t\tlatestCoin.Value = latestCoin.Value + amount',
      '\t\t\t\tend',
      '\t\t\t\tprocessing[id] = nil',
      '\t\t\tend',
      '\t\tend',
      '\tend',
      'end',
      '',
      'Players.PlayerAdded:Connect(function(player)',
      '\ttask.wait(2)',
      '\tprocessPlayer(player)',
      'end)',
      '',
      'task.spawn(function()',
      '\twhile true do',
      '\t\tfor _, player in ipairs(Players:GetPlayers()) do',
      '\t\t\tprocessPlayer(player)',
      '\t\tend',
      '\t\ttask.wait(POLL_SECONDS)',
      '\tend',
      'end)',
    ].join('\n');
    try {
      await navigator.clipboard.writeText(lua);
      setCopiedScript(true);
      window.setTimeout(() => setCopiedScript(false), 2500);
    } catch {
      setApiKeyNotice({
        ok: false,
        text: 'Không tự sao chép được Script Roblox. Vui lòng thử lại.',
      });
    }
  };

  return (
    <div className="space-y-5 rounded-xl border border-emerald-500/35 bg-[#071222] p-4 sm:p-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-emerald-400/35 bg-emerald-500/10 p-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-sm font-extrabold text-emerald-200">
            <Gamepad2 className="h-4 w-4 text-emerald-300 shrink-0" />
            <span>Rút Linh Thạch trực tiếp thành Xu Tiên trong Roblox</span>
          </div>
          <p className="text-xs text-slate-300 leading-relaxed">
            Nhập đúng <strong>Username Roblox</strong> của bạn (ví dụ: <span className="font-mono text-emerald-200">abcd</span>). Hệ thống tự kiểm tra tài khoản Roblox thật và tự lấy ID trước khi trừ Linh Thạch — sai tên sẽ bị chặn ngay để tránh mất Xu Tiên.
          </p>
        </div>
        {currentUser && (
          <div className="shrink-0 rounded-xl border border-amber-400/45 bg-[#0b1628] px-3.5 py-2 text-center">
            <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
              Số dư hiện có
            </div>
            <div className="mt-0.5 flex items-center justify-center gap-1.5 font-mono text-sm font-black text-amber-300">
              <img src={LINH_THACH_ICON_URL} alt="" aria-hidden="true" className="h-4 w-4 object-contain" />
              <span>{balanceDisplay}</span>
            </div>
          </div>
        )}
      </div>

      {/* Lock Banner when user hasn't met 20k card + bank transfer requirements (Admin/Owner exempt) */}
      {currentUser && !canManageApiKey && eligibility && !eligibility.unlocked && (
        <div className="rounded-xl border border-amber-400/60 bg-amber-500/15 p-4 space-y-3">
          <div className="flex items-start gap-2.5 text-xs sm:text-sm font-extrabold text-amber-200">
            <Lock className="h-4 w-4 text-amber-300 shrink-0 mt-0.5" />
            <span>Nút Rút Xu Tiên đang tạm khóa — hoàn thành 2 điều kiện để mở khóa:</span>
          </div>
          <div className="space-y-2 text-xs">
            <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-700/70 bg-[#0b1628] px-3 py-2">
              <span className="inline-flex items-center gap-2 text-slate-200">
                {eligibility.hasCard20k ? (
                  <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
                ) : (
                  <XCircle className="h-4 w-4 text-red-400 shrink-0" />
                )}
                <span>
                  Mua thẻ Battle Ultra Sea từ{' '}
                  <strong className="text-amber-300">
                    {eligibility.minCardRequired.toLocaleString('vi-VN')} VNĐ
                  </strong>
                </span>
              </span>
              <span
                className={`font-mono text-[11px] font-bold ${
                  eligibility.hasCard20k ? 'text-emerald-300' : 'text-amber-300'
                }`}
              >
                {eligibility.hasCard20k
                  ? 'Đạt'
                  : `${eligibility.totalPaidCardAmount.toLocaleString('vi-VN')}/${eligibility.minCardRequired.toLocaleString('vi-VN')}đ`}
              </span>
            </div>

            <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-700/70 bg-[#0b1628] px-3 py-2">
              <span className="inline-flex items-center gap-2 text-slate-200">
                {eligibility.hasBankTransfer ? (
                  <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
                ) : (
                  <XCircle className="h-4 w-4 text-red-400 shrink-0" />
                )}
                <span>Hoàn tất chuyển khoản ngân hàng / VietQR</span>
              </span>
              <span
                className={`text-[11px] font-bold ${
                  eligibility.hasBankTransfer ? 'text-emerald-300' : 'text-amber-300'
                }`}
              >
                {eligibility.hasBankTransfer ? 'Đạt' : 'Chưa có'}
              </span>
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            {!eligibility.hasCard20k && onOpenCardStore && (
              <button
                type="button"
                onClick={onOpenCardStore}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-cyan-400/70 bg-cyan-600 px-3.5 text-xs font-bold text-white hover:bg-cyan-500 cursor-pointer"
              >
                <ShoppingBag className="h-3.5 w-3.5" />
                <span>Mua Thẻ 20k ngay</span>
              </button>
            )}
            {!eligibility.hasBankTransfer && onOpenDonateQr && (
              <button
                type="button"
                onClick={onOpenDonateQr}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-pink-400/70 bg-pink-600 px-3.5 text-xs font-bold text-white hover:bg-pink-500 cursor-pointer"
              >
                <QrCode className="h-3.5 w-3.5" />
                <span>Chuyển khoản VietQR</span>
              </button>
            )}
          </div>
        </div>
      )}

      {currentUser && canManageApiKey && (
        <div className="flex items-center gap-2 rounded-xl border border-emerald-400/45 bg-emerald-500/10 px-3.5 py-2 text-[11px] font-bold text-emerald-200">
          <ShieldCheck className="h-4 w-4 text-emerald-300 shrink-0" />
          <span>Tài khoản Owner / Admin được mở sẵn nút rút Xu Tiên (không cần điều kiện mua thẻ 20k &amp; chuyển khoản).</span>
        </div>
      )}

      <form onSubmit={handleWithdrawSubmit} className="space-y-4">
        {/* Roblox Username */}
        <div className="space-y-2">
          <label htmlFor="roblox-withdraw-username" className="block text-xs font-bold text-slate-200">
            1. Nhập Username Roblox nhận Xu Tiên:
          </label>
          <div className="flex flex-col sm:flex-row gap-2">
            <input
              id="roblox-withdraw-username"
              type="text"
              autoComplete="off"
              spellCheck={false}
              value={robloxInput}
              onChange={(e) => handleRobloxInputChange(e.target.value)}
              placeholder="Ví dụ: abcd"
              className="flex-1 rounded-xl border border-slate-700 bg-[#0b1628] px-4 py-2.5 font-mono text-sm text-white placeholder-slate-500 focus:border-emerald-400 focus:outline-none"
            />
            <button
              type="button"
              disabled={!robloxInput.trim() || verifyingId}
              onClick={() => void verifyRobloxAccount(robloxInput)}
              className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl border border-cyan-400/60 bg-cyan-500/15 px-4 text-xs font-bold text-cyan-200 hover:bg-cyan-500/25 cursor-pointer disabled:opacity-50 shrink-0"
            >
              {verifyingId ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <ShieldCheck className="h-4 w-4" />
              )}
              <span>{verifyingId ? 'Đang kiểm tra...' : 'Kiểm tra tài khoản'}</span>
            </button>
          </div>

          {verifiedUser && (
            <div className="flex items-center gap-2 rounded-xl border border-emerald-400/60 bg-emerald-500/15 px-3.5 py-2.5 text-xs text-emerald-100">
              <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
              <span>
                Đã xác minh tài khoản Roblox:{' '}
                <strong className="text-white">{verifiedUser.displayName}</strong>{' '}
                <span className="font-mono text-emerald-300">(@{verifiedUser.username})</span> · ID:{' '}
                <span className="font-mono text-amber-300">{verifiedUser.robloxUserId}</span>
              </span>
            </div>
          )}

          {verifyError && (
            <div className="flex items-center gap-2 rounded-xl border border-red-400/60 bg-red-500/15 px-3.5 py-2.5 text-xs text-red-200">
              <XCircle className="h-4 w-4 text-red-400 shrink-0" />
              <span>{verifyError}</span>
            </div>
          )}
        </div>

        {/* Amount selector */}
        <div className="space-y-2">
          <label htmlFor="roblox-withdraw-amount" className="block text-xs font-bold text-slate-200">
            2. Chọn hoặc nhập số Linh Thạch muốn rút (1 Linh Thạch = {rate.toLocaleString('vi-VN')} Xu Tiên):
          </label>
          <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
            {QUICK_LINH_THACH_AMOUNTS.map((val) => (
              <button
                key={val}
                type="button"
                onClick={() => setLinhThachInput(String(val))}
                className={`rounded-xl border px-3 py-2 text-xs font-bold transition-colors cursor-pointer ${
                  parsedLinhThach === val
                    ? 'border-emerald-400 bg-emerald-500/20 text-emerald-200'
                    : 'border-slate-700 bg-[#0b1628] text-slate-300 hover:text-white'
                }`}
              >
                {val.toLocaleString('vi-VN')}
              </button>
            ))}
          </div>
          <input
            id="roblox-withdraw-amount"
            type="number"
            min="1"
            step="1"
            value={linhThachInput}
            onChange={(e) => setLinhThachInput(e.target.value)}
            placeholder="Nhập số Linh Thạch muốn rút..."
            className="w-full rounded-xl border border-slate-700 bg-[#0b1628] px-4 py-2.5 font-mono text-sm text-white placeholder-slate-500 focus:border-emerald-400 focus:outline-none"
          />
          <div className="text-xs font-semibold text-slate-300">
            Xu Tiên nhận trực tiếp trong game:{' '}
            <strong className="font-mono text-sm font-black text-amber-300">
              +{xuTienPreview.toLocaleString('vi-VN')} Xu Tiên
            </strong>
          </div>
        </div>

        {notice && (
          <div
            className={`rounded-xl border p-3.5 text-xs font-medium leading-relaxed ${
              notice.ok
                ? 'border-emerald-500/50 bg-emerald-500/10 text-emerald-200'
                : 'border-red-500/50 bg-red-500/10 text-red-200'
            }`}
          >
            {notice.text}
          </div>
        )}

        <button
          type="submit"
          disabled={
            !currentUser ||
            (!canManageApiKey && !eligibility?.unlocked) ||
            submitting ||
            verifyingId ||
            !isVerifiedMatchingInput ||
            parsedLinhThach < 1
          }
          className="flex w-full min-h-[46px] items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-emerald-600 to-cyan-600 px-5 py-3 text-xs sm:text-sm font-extrabold text-white shadow-lg hover:from-emerald-500 hover:to-cyan-500 cursor-pointer disabled:opacity-50"
        >
          {!canManageApiKey && eligibility && !eligibility.unlocked ? (
            <>
              <Lock className="h-4 w-4" />
              <span>Đã khóa — cần mua thẻ 20k &amp; chuyển khoản để mở rút</span>
            </>
          ) : submitting ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>Đang gửi Xu Tiên về Roblox...</span>
            </>
          ) : (
            <>
              <Send className="h-4 w-4" />
              <span>
                Rút trực tiếp +{xuTienPreview.toLocaleString('vi-VN')} Xu Tiên vào game Roblox
              </span>
            </>
          )}
        </button>

        {!currentUser && (
          <p className="text-center text-xs text-amber-300">
            Vui lòng đăng nhập tài khoản để sử dụng chức năng rút Xu Tiên về Roblox.
          </p>
        )}
      </form>

      {/* Withdrawal History */}
      {currentUser && (
        <div className="space-y-3 pt-2 border-t border-slate-800">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs sm:text-sm font-extrabold text-white">
              Lịch sử rút Xu Tiên về Roblox ({withdrawals.length})
            </h3>
            <div className="flex flex-wrap items-center gap-2">
              {deletableHistoryCount > 0 &&
                (confirmClearAll ? (
                  <div className="inline-flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={clearingAll}
                      onClick={() => void handleClearCompletedHistory()}
                      className="inline-flex items-center gap-1 rounded-lg bg-red-600 px-2.5 py-1.5 text-[11px] font-bold text-white hover:bg-red-500 cursor-pointer disabled:opacity-50"
                    >
                      {clearingAll && <Loader2 className="h-3 w-3 animate-spin" />}
                      <span>Xác nhận xóa ({deletableHistoryCount})</span>
                    </button>
                    <button
                      type="button"
                      disabled={clearingAll}
                      onClick={() => setConfirmClearAll(false)}
                      className="rounded-lg border border-slate-600 bg-slate-800 px-2.5 py-1.5 text-[11px] font-semibold text-slate-200 hover:bg-slate-700 cursor-pointer"
                    >
                      Hủy
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmClearAll(true)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-red-400/50 bg-red-500/15 px-3 py-1.5 text-xs font-bold text-red-200 hover:bg-red-500/25 cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>Xóa lịch sử ({deletableHistoryCount})</span>
                  </button>
                ))}
              <button
                type="button"
                disabled={loadingList}
                onClick={() => void fetchWithdrawals(true)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#0b1628] px-3 py-1.5 text-xs font-semibold text-cyan-300 hover:border-cyan-400 cursor-pointer"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loadingList ? 'animate-spin' : ''}`} />
                <span>Làm mới</span>
              </button>
            </div>
          </div>

          {withdrawals.length === 0 ? (
            <p className="rounded-xl border border-slate-800 bg-[#0b1628] p-4 text-center text-xs text-slate-400">
              Bạn chưa có lệnh rút Xu Tiên nào.
            </p>
          ) : (
            <div className="space-y-2.5">
              {withdrawals.map((w) => (
                <div
                  key={w.id}
                  className="rounded-xl border border-slate-700/80 bg-[#0b1628] p-3.5 space-y-2 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono font-bold text-cyan-300">{w.withdrawalCode}</span>
                      <span className="font-black text-amber-300">
                        +{w.xuTienAmount.toLocaleString('vi-VN')} Xu Tiên
                      </span>
                      <span className="text-slate-400">
                        (-{w.linhThachAmount.toLocaleString('vi-VN')} Linh Thạch)
                      </span>
                    </div>
                    {w.status === 'delivered' ? (
                      <span className="inline-flex items-center gap-1 rounded-lg border border-emerald-400/50 bg-emerald-500/15 px-2 py-0.5 text-[11px] font-bold text-emerald-200">
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        <span>Đã nhận trong game</span>
                      </span>
                    ) : w.status === 'refunded' ? (
                      <span className="inline-flex items-center gap-1 rounded-lg border border-slate-500/50 bg-slate-700/40 px-2 py-0.5 text-[11px] font-bold text-slate-300">
                        <XCircle className="h-3.5 w-3.5" />
                        <span>Đã hoàn Linh Thạch</span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded-lg border border-amber-400/50 bg-amber-500/15 px-2 py-0.5 text-[11px] font-bold text-amber-200">
                        <Clock className="h-3.5 w-3.5" />
                        <span>Đang chờ game nhận</span>
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
                    <span>
                      Nhận: <strong className="text-slate-200">{w.robloxDisplayName}</strong>{' '}
                      <span className="font-mono text-emerald-300">(@{w.robloxUsername})</span> · ID{' '}
                      <span className="font-mono text-white">{w.robloxUserId}</span> ·{' '}
                      {formatDateTime(w.createdAt)}
                    </span>

                    {w.status === 'pending' ? (
                      confirmCancelId === w.id ? (
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            disabled={cancelingId === w.id}
                            onClick={() => void handleCancelWithdrawal(w.id)}
                            className="inline-flex items-center gap-1 rounded-lg bg-red-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-red-500 cursor-pointer disabled:opacity-50"
                          >
                            {cancelingId === w.id && <Loader2 className="h-3 w-3 animate-spin" />}
                            <span>Xác nhận hoàn</span>
                          </button>
                          <button
                            type="button"
                            disabled={cancelingId === w.id}
                            onClick={() => setConfirmCancelId(null)}
                            className="rounded-lg border border-slate-600 bg-slate-800 px-2 py-1 text-[11px] font-semibold text-slate-200 hover:bg-slate-700 cursor-pointer"
                          >
                            Giữ lại
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmCancelId(w.id)}
                          className="rounded-lg border border-red-400/50 bg-red-500/15 px-2.5 py-1 text-[11px] font-bold text-red-200 hover:bg-red-500/25 cursor-pointer"
                        >
                          Hủy &amp; hoàn Linh Thạch
                        </button>
                      )
                    ) : confirmDeleteId === w.id ? (
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          disabled={deletingId === w.id}
                          onClick={() => void handleDeleteWithdrawal(w.id)}
                          className="inline-flex items-center gap-1 rounded-lg bg-red-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-red-500 cursor-pointer disabled:opacity-50"
                        >
                          {deletingId === w.id && <Loader2 className="h-3 w-3 animate-spin" />}
                          <span>Xác nhận xóa</span>
                        </button>
                        <button
                          type="button"
                          disabled={deletingId === w.id}
                          onClick={() => setConfirmDeleteId(null)}
                          className="rounded-lg border border-slate-600 bg-slate-800 px-2 py-1 text-[11px] font-semibold text-slate-200 hover:bg-slate-700 cursor-pointer"
                        >
                          Hủy
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(w.id)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-600 bg-slate-800/80 px-2.5 py-1 text-[11px] font-semibold text-slate-200 hover:border-red-400/60 hover:bg-red-500/15 hover:text-red-200 cursor-pointer"
                      >
                        <Trash2 className="h-3 w-3" />
                        <span>Xóa</span>
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Owner/Admin: Dedicated Xu Tiên API Key Generator for Roblox */}
      {currentUser && canManageApiKey && (
        <div className="space-y-3 pt-4 border-t border-amber-500/30">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs sm:text-sm font-extrabold text-amber-200">
              <KeyRound className="h-4 w-4 text-amber-300 shrink-0" />
              <span>Mã API Tiên Xu cho Roblox (Owner / Admin)</span>
            </div>
            <span
              className={`rounded-lg border px-2.5 py-0.5 text-[11px] font-bold ${
                apiKeyStatus.hasGeneratedKey ||
                apiKeyStatus.envRobloxKeyConfigured ||
                apiKeyStatus.envXuTienKeyConfigured
                  ? 'border-emerald-400/50 bg-emerald-500/15 text-emerald-200'
                  : 'border-amber-400/50 bg-amber-500/15 text-amber-200'
              }`}
            >
              {apiKeyStatus.hasGeneratedKey ||
              apiKeyStatus.envRobloxKeyConfigured ||
              apiKeyStatus.envXuTienKeyConfigured
                ? 'Đã kích hoạt'
                : 'Chưa tạo mã'}
            </span>
          </div>

          <div className="rounded-xl border border-amber-500/30 bg-[#0b1628] p-3.5 space-y-3 text-xs">
            <div className="space-y-1 text-slate-300">
              <p>
                Mã API Tiên Xu dùng cho header <span className="font-mono text-cyan-300">X-API-Key</span> trong Script game Roblox để đọc đơn chờ rút, xác nhận đã cộng Xu Tiên và hoàn Linh Thạch khi lỗi.
              </p>
              {apiKeyStatus.hasGeneratedKey && (
                <p className="text-[11px] text-emerald-200">
                  Mã đang hoạt động: <span className="font-mono font-bold">{apiKeyStatus.maskedKey}</span>
                  {apiKeyStatus.createdAt ? ` · tạo lúc ${formatDateTime(apiKeyStatus.createdAt)}` : ''}
                </p>
              )}
              {(apiKeyStatus.envRobloxKeyConfigured || apiKeyStatus.envXuTienKeyConfigured) && (
                <p className="text-[11px] text-cyan-200">
                  Biến môi trường đang bật trên máy chủ:{' '}
                  {[
                    apiKeyStatus.envRobloxKeyConfigured ? 'ROBLOX_API_KEY' : null,
                    apiKeyStatus.envXuTienKeyConfigured ? 'XU_TIEN_API_KEY' : null,
                  ]
                    .filter(Boolean)
                    .join(', ')}
                </p>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {apiKeyStatus.hasGeneratedKey ? (
                confirmRotateKey ? (
                  <>
                    <button
                      type="button"
                      disabled={apiKeyBusy}
                      onClick={() => void handleGenerateApiKey()}
                      className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-amber-500 px-3 text-xs font-extrabold text-slate-950 hover:bg-amber-400 cursor-pointer disabled:opacity-50"
                    >
                      {apiKeyBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                      <span>Xác nhận tạo mã mới</span>
                    </button>
                    <button
                      type="button"
                      disabled={apiKeyBusy}
                      onClick={() => setConfirmRotateKey(false)}
                      className="min-h-[36px] rounded-lg border border-slate-600 bg-slate-800 px-3 text-xs font-semibold text-slate-200 hover:bg-slate-700 cursor-pointer"
                    >
                      Hủy
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    disabled={apiKeyBusy}
                    onClick={() => {
                      setConfirmRevokeKey(false);
                      setConfirmRotateKey(true);
                    }}
                    className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-amber-400/60 bg-amber-500/20 px-3.5 text-xs font-bold text-amber-100 hover:bg-amber-500/30 cursor-pointer disabled:opacity-50"
                  >
                    <KeyRound className="h-3.5 w-3.5" />
                    <span>Đổi mã API Tiên Xu mới</span>
                  </button>
                )
              ) : (
                <button
                  type="button"
                  disabled={apiKeyBusy}
                  onClick={() => void handleGenerateApiKey()}
                  className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-amber-500 px-3.5 text-xs font-extrabold text-slate-950 hover:bg-amber-400 cursor-pointer disabled:opacity-50"
                >
                  {apiKeyBusy ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <KeyRound className="h-3.5 w-3.5" />
                  )}
                  <span>Tạo mã API Tiên Xu</span>
                </button>
              )}

              {apiKeyStatus.hasGeneratedKey &&
                (confirmRevokeKey ? (
                  <>
                    <button
                      type="button"
                      disabled={apiKeyBusy}
                      onClick={() => void handleRevokeApiKey()}
                      className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-red-600 px-3 text-xs font-bold text-white hover:bg-red-500 cursor-pointer disabled:opacity-50"
                    >
                      {apiKeyBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                      <span>Xác nhận thu hồi</span>
                    </button>
                    <button
                      type="button"
                      disabled={apiKeyBusy}
                      onClick={() => setConfirmRevokeKey(false)}
                      className="min-h-[36px] rounded-lg border border-slate-600 bg-slate-800 px-3 text-xs font-semibold text-slate-200 hover:bg-slate-700 cursor-pointer"
                    >
                      Giữ lại
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    disabled={apiKeyBusy}
                    onClick={() => {
                      setConfirmRotateKey(false);
                      setConfirmRevokeKey(true);
                    }}
                    className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-red-400/50 bg-red-500/15 px-3 text-xs font-bold text-red-200 hover:bg-red-500/25 cursor-pointer disabled:opacity-50"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>Thu hồi mã</span>
                  </button>
                ))}
            </div>

            {freshApiKey && (
              <div className="rounded-xl border border-emerald-400/60 bg-emerald-950/35 p-3 space-y-2">
                <p className="text-[11px] font-bold text-emerald-200">
                  Mã API Tiên Xu mới (chỉ hiển thị một lần — hãy sao chép dán vào Script Roblox ngay):
                </p>
                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                  <code className="flex-1 break-all rounded-lg border border-emerald-500/40 bg-[#071222] px-3 py-2 font-mono text-xs text-amber-200 select-all">
                    {freshApiKey}
                  </code>
                  <button
                    type="button"
                    onClick={() => void handleCopyFreshApiKey()}
                    className="inline-flex min-h-[36px] shrink-0 items-center justify-center gap-1.5 rounded-lg border border-emerald-400/60 bg-emerald-500/20 px-3 text-xs font-bold text-emerald-100 hover:bg-emerald-500/30 cursor-pointer"
                  >
                    {copiedApiKey ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-emerald-300" />
                        <span>Đã sao chép</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" />
                        <span>Sao chép</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            )}

            {apiKeyNotice && (
              <p className={`text-[11px] font-medium ${apiKeyNotice.ok ? 'text-emerald-300' : 'text-red-300'}`}>
                {apiKeyNotice.text}
              </p>
            )}

            <div className="rounded-lg border border-slate-800 bg-[#071222] p-2.5 space-y-2 text-[11px] text-slate-400">
              <div className="font-mono break-all space-y-0.5">
                <div>GET /api/v1/roblox/withdrawals/pending</div>
                <div>POST /api/v1/roblox/withdrawals/confirm</div>
                <div>POST /api/v1/roblox/withdrawals/refund</div>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-800/80">
                <span className="text-slate-300">
                  Header: <span className="font-mono text-cyan-300">X-API-Key: &lt;mã vừa tạo&gt;</span>
                </span>
                <button
                  type="button"
                  onClick={() => void handleCopyRobloxScript()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-400/60 bg-cyan-500/15 px-2.5 py-1 text-[11px] font-bold text-cyan-200 hover:bg-cyan-500/25 cursor-pointer"
                >
                  {copiedScript ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-emerald-300" />
                      <span>Đã copy Script Roblox</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" />
                      <span>Copy Script Roblox</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
