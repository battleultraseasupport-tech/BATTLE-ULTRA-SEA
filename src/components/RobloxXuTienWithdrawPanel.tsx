import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Gamepad2,
  Loader2,
  RefreshCw,
  Send,
  ShieldCheck,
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

interface RobloxXuTienWithdrawPanelProps {
  currentUser: AuthUser | null;
  authToken?: string;
  userProfile?: UserProfile;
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
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const [withdrawals, setWithdrawals] = useState<RobloxWithdrawalRecord[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [confirmCancelId, setConfirmCancelId] = useState<string | null>(null);
  const [cancelingId, setCancelingId] = useState<string | null>(null);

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
          profile?: UserProfile;
        }>(res);
        if (!res.ok || !data.ok) return;
        if (typeof data.rate === 'number' && data.rate >= 1) {
          setRate(data.rate);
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
    [currentUser, authRequest, onProfileUpdated]
  );

  useEffect(() => {
    void fetchWithdrawals(true);
  }, [fetchWithdrawals]);

  const hasPendingWithdrawal = withdrawals.some((w) => w.status === 'pending');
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

  return (
    <div className="space-y-5 rounded-xl border border-emerald-500/35 bg-[#071222] p-4 sm:p-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-emerald-400/35 bg-emerald-500/10 p-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-sm font-extrabold text-emerald-200">
            <Gamepad2 className="h-4 w-4 text-emerald-300 shrink-0" />
            <span>Rút Linh Thạch trực tiếp thành Xu Tiên trong Roblox</span>
          </div>
          <p className="text-xs text-slate-300 leading-relaxed">
            Nhập đúng <strong>Username Roblox</strong> của bạn (ví dụ: <span className="font-mono text-emerald-200">hieuchoyyyyy</span>). Hệ thống tự kiểm tra tài khoản Roblox thật và tự lấy ID trước khi trừ Linh Thạch — sai tên sẽ bị chặn ngay để tránh mất Xu Tiên.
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
              placeholder="Ví dụ: hieuchoyyyyy"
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
            submitting ||
            verifyingId ||
            !isVerifiedMatchingInput ||
            parsedLinhThach < 1
          }
          className="flex w-full min-h-[46px] items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-emerald-600 to-cyan-600 px-5 py-3 text-xs sm:text-sm font-extrabold text-white shadow-lg hover:from-emerald-500 hover:to-cyan-500 cursor-pointer disabled:opacity-50"
        >
          {submitting ? (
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
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs sm:text-sm font-extrabold text-white">
              Lịch sử rút Xu Tiên về Roblox ({withdrawals.length})
            </h3>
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

                    {w.status === 'pending' &&
                      (confirmCancelId === w.id ? (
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
                      ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
