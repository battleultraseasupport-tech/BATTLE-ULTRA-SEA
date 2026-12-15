import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Anchor,
  ArrowLeft,
  CheckCircle2,
  Eye,
  EyeOff,
  Gamepad2,
  KeyRound,
  Loader2,
  Mail,
} from 'lucide-react';
import { apiFetch, readJsonSafe } from '../lib/http.ts';
import type { AuthProviderType } from '../types.ts';
import { ConfirmButton } from './TactileButtons.tsx';

interface ResetPasswordViewProps {
  onBackToLogin: () => void;
}

function extractResetTokenFromUrl(): string {
  if (typeof window === 'undefined') return '';
  const hash = window.location.hash || '';
  const qIdx = hash.indexOf('?');
  if (qIdx !== -1) {
    const params = new URLSearchParams(hash.slice(qIdx + 1));
    const fromHash = params.get('token');
    if (fromHash) return fromHash.trim();
  }
  const searchParams = new URLSearchParams(window.location.search || '');
  return (searchParams.get('token') || searchParams.get('reset_token') || '').trim();
}

export function ResetPasswordView({ onBackToLogin }: ResetPasswordViewProps) {
  const [token, setToken] = useState<string>(() => extractResetTokenFromUrl());
  const [verifying, setVerifying] = useState(true);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const [targetAccount, setTargetAccount] = useState<{
    identifier: string;
    authType: AuthProviderType;
    expiresAt: string;
  } | null>(null);

  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [completed, setCompleted] = useState(false);
  const [logoError, setLogoError] = useState(false);

  useEffect(() => {
    const syncTokenFromHash = () => {
      setToken(extractResetTokenFromUrl());
    };
    window.addEventListener('hashchange', syncTokenFromHash);
    return () => {
      window.removeEventListener('hashchange', syncTokenFromHash);
    };
  }, []);

  useEffect(() => {
    let active = true;
    const verify = async () => {
      if (!token) {
        setVerifying(false);
        setVerifyError('Thiếu mã xác thực trong đường dẫn đặt lại mật khẩu.');
        return;
      }
      setVerifying(true);
      setVerifyError(null);
      try {
        const res = await apiFetch(
          `/api/auth/reset-password/verify?token=${encodeURIComponent(token)}`
        );
        const data = await readJsonSafe<{
          ok?: boolean;
          identifier?: string;
          authType?: AuthProviderType;
          expiresAt?: string;
          error?: string;
        }>(res);
        if (!res.ok || !data.identifier || !data.authType) {
          throw new Error(
            data.error || 'Đường dẫn đặt lại mật khẩu không hợp lệ hoặc đã hết hạn.'
          );
        }
        if (active) {
          setTargetAccount({
            identifier: data.identifier,
            authType: data.authType,
            expiresAt: data.expiresAt || '',
          });
        }
      } catch (err) {
        if (active) {
          setVerifyError(
            err instanceof Error
              ? err.message
              : 'Không thể xác minh đường dẫn đặt lại mật khẩu.'
          );
        }
      } finally {
        if (active) setVerifying(false);
      }
    };
    void verify();
    return () => {
      active = false;
    };
  }, [token]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError(null);
    if (newPassword.length < 6) {
      setSubmitError('Mật khẩu mới phải có ít nhất 6 ký tự.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setSubmitError('Mật khẩu nhập lại xác nhận không khớp.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await apiFetch('/api/auth/reset-password/confirm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token,
          newPassword,
          confirmPassword,
        }),
      });
      const data = await readJsonSafe<{ ok?: boolean; error?: string }>(res);
      if (!res.ok) {
        throw new Error(data.error || 'Không thể đặt lại mật khẩu.');
      }
      setCompleted(true);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Lỗi đặt lại mật khẩu.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="mx-auto flex min-h-[calc(100vh-110px)] w-full max-w-md flex-col justify-center px-3.5 py-6 sm:px-6 sm:py-10">
      <div className="mb-5 sm:mb-6 flex flex-col items-center text-center">
        {!logoError ? (
          <img
            src="/assets/aistudio/BATTLE_ULTRA_SEA_dd84808b.png"
            alt="Logo BATTLE ULTRA SEA"
            referrerPolicy="no-referrer"
            onError={() => setLogoError(true)}
            className="h-24 w-auto object-contain drop-shadow-[0_12px_24px_rgba(6,182,212,0.28)] sm:h-28"
          />
        ) : (
          <div className="flex items-center gap-2 text-white">
            <Anchor className="h-8 w-8 text-amber-400" />
            <span className="font-display text-2xl font-extrabold tracking-tight">
              BATTLE ULTRA SEA
            </span>
          </div>
        )}
      </div>

      <section className="rounded-2xl border border-amber-400/45 bg-[#0d1e36]/95 p-4 sm:p-8 shadow-2xl backdrop-blur-md">
        <div className="mb-5 flex items-center gap-2.5 border-b border-slate-700/60 pb-4">
          <KeyRound className="h-5 w-5 text-amber-400 shrink-0" />
          <h1 className="font-display text-base sm:text-lg font-bold text-white">
            Đặt Lại Mật Khẩu Tài Khoản
          </h1>
        </div>

        {verifying ? (
          <div className="flex flex-col items-center justify-center gap-3 py-10 text-slate-300">
            <Loader2 className="h-7 w-7 animate-spin text-amber-400" />
            <span className="text-xs">Đang kiểm tra liên kết đặt lại mật khẩu...</span>
          </div>
        ) : verifyError ? (
          <div className="space-y-4">
            <div className="flex items-start gap-2.5 rounded-xl border border-red-500/50 bg-red-950/50 p-4 text-xs leading-relaxed text-red-200">
              <AlertTriangle className="h-4 w-4 text-red-400 shrink-0 mt-0.5" />
              <span>{verifyError}</span>
            </div>
            <button
              type="button"
              onClick={onBackToLogin}
              className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-slate-600 bg-[#071222] px-4 py-3 text-xs font-bold text-slate-200 hover:border-amber-400/60 hover:text-white cursor-pointer"
            >
              <ArrowLeft className="h-4 w-4" />
              <span>Quay lại trang Đăng nhập</span>
            </button>
          </div>
        ) : completed ? (
          <div className="space-y-4">
            <div className="flex items-start gap-2.5 rounded-xl border border-emerald-500/50 bg-emerald-950/50 p-4 text-xs leading-relaxed text-emerald-200">
              <CheckCircle2 className="h-5 w-5 text-emerald-400 shrink-0 mt-0.5" />
              <div>
                <p className="font-bold text-white">Đặt lại mật khẩu thành công!</p>
                <p className="mt-1">
                  Tài khoản{' '}
                  <strong className="font-mono text-emerald-100">
                    {targetAccount?.identifier}
                  </strong>{' '}
                  đã được cập nhật mật khẩu mới. Bạn có thể đăng nhập ngay bây giờ.
                </p>
              </div>
            </div>
            <ConfirmButton
              type="button"
              label="Đăng Nhập Ngay"
              onClick={onBackToLogin}
              className="w-full py-3.5 text-sm"
            />
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            {targetAccount && (
              <div className="rounded-xl border border-slate-700/80 bg-[#071222] p-3.5 text-xs space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-slate-400 shrink-0">Tài khoản:</span>
                  <span className="inline-flex min-w-0 max-w-full items-center gap-1.5 font-mono font-bold text-white">
                    {targetAccount.authType === 'gmail' ? (
                      <Mail className="h-3.5 w-3.5 text-amber-400 shrink-0" />
                    ) : (
                      <Gamepad2 className="h-3.5 w-3.5 text-cyan-400 shrink-0" />
                    )}
                    <span className="truncate">{targetAccount.identifier}</span>
                  </span>
                </div>
                {targetAccount.expiresAt && (
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-slate-400">Liên kết hết hạn sau 15 phút:</span>
                    <span className="text-amber-300 font-semibold">
                      {new Date(targetAccount.expiresAt).toLocaleString('vi-VN')}
                    </span>
                  </div>
                )}
              </div>
            )}

            {submitError && (
              <div className="rounded-xl border border-red-500/50 bg-red-950/50 px-3.5 py-2.5 text-xs text-red-200">
                {submitError}
              </div>
            )}

            <div>
              <label
                htmlFor="reset-page-password"
                className="mb-1.5 block text-xs font-semibold text-slate-200"
              >
                Mật khẩu mới
              </label>
              <div className="flex items-center overflow-hidden rounded-xl border border-slate-700 bg-[#071222] focus-within:border-amber-400">
                <input
                  id="reset-page-password"
                  type={showPassword ? 'text' : 'password'}
                  autoFocus
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="Nhập mật khẩu mới (tối thiểu 6 ký tự)..."
                  className="min-w-0 w-full bg-transparent px-4 py-2.5 text-sm text-white placeholder-slate-500 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
                  className="px-3.5 py-2.5 text-slate-400 hover:text-slate-200 shrink-0 cursor-pointer"
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            <div>
              <label
                htmlFor="reset-page-confirm"
                className="mb-1.5 block text-xs font-semibold text-slate-200"
              >
                Nhập lại mật khẩu xác nhận
              </label>
              <input
                id="reset-page-confirm"
                type={showPassword ? 'text' : 'password'}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Nhập lại mật khẩu mới để xác nhận..."
                className="w-full rounded-xl border border-slate-700 bg-[#071222] px-4 py-2.5 text-sm text-white placeholder-slate-500 focus:border-amber-400 focus:outline-none"
              />
            </div>

            <div className="pt-1.5">
              <ConfirmButton
                type="submit"
                label="Đặt lại mật khẩu"
                state={submitting ? 'loading' : 'idle'}
                className="w-full py-3.5 text-sm"
              />
            </div>
          </form>
        )}
      </section>
    </div>
  );
}
