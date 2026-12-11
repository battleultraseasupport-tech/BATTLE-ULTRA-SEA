import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowLeftRight,
  Check,
  CheckCircle2,
  Eye,
  EyeOff,
  Gamepad2,
  KeyRound,
  LogIn,
  LogOut,
  Mail,
  Menu,
  Plus,
  ShieldCheck,
  UserPlus,
} from 'lucide-react';
import { apiFetch, readJsonSafe } from '../lib/http.ts';
import type { AuthUser } from '../types.ts';
import { HumanVerifyModal } from './HumanVerifyBox.tsx';
import { ConfirmButton } from './TactileButtons.tsx';

export interface SavedAccountSession {
  token: string;
  user: AuthUser;
}

interface AccountMenuProps {
  currentUser: AuthUser;
  authToken: string;
  savedSessions: SavedAccountSession[];
  onSwitchSession: (session: SavedAccountSession) => Promise<void>;
  onOpenAuthGate: (mode: 'login' | 'register') => void;
  onLogout: () => Promise<void>;
}

type MenuView = 'main' | 'accounts' | 'password';

export function AccountMenu({
  currentUser,
  authToken,
  savedSessions,
  onSwitchSession,
  onOpenAuthGate,
  onLogout,
}: AccountMenuProps) {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<MenuView>('main');
  const [showAddOptions, setShowAddOptions] = useState(false);

  // Change password states
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [showPasswords, setShowPasswords] = useState(false);
  const [pwOtpStep, setPwOtpStep] = useState(false);
  const [pwOtpCode, setPwOtpCode] = useState('');
  const [pwOtpToken, setPwOtpToken] = useState('');
  const [pwMockOtp, setPwMockOtp] = useState<string | null>(null);
  const [pwEmailSent, setPwEmailSent] = useState(true);
  const [pwLoading, setPwLoading] = useState(false);
  const [pwError, setPwError] = useState<string | null>(null);
  const [pwSuccess, setPwSuccess] = useState<string | null>(null);
  const [pwCaptchaOpen, setPwCaptchaOpen] = useState(false);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const pwOtpInputRef = useRef<HTMLInputElement | null>(null);
  const verifyingPwOtpRef = useRef(false);

  const isGmail = currentUser.authType === 'gmail';

  const resetPasswordState = () => {
    setCurrentPassword('');
    setNewPassword('');
    setConfirmNewPassword('');
    setShowPasswords(false);
    setPwOtpStep(false);
    setPwOtpCode('');
    setPwOtpToken('');
    setPwMockOtp(null);
    setPwEmailSent(true);
    setPwCaptchaOpen(false);
    setPwError(null);
    setPwSuccess(null);
  };

  const resetMenuViews = () => {
    setView('main');
    setShowAddOptions(false);
    resetPasswordState();
  };

  const handleToggleOpen = () => {
    setOpen((prev) => {
      const next = !prev;
      if (next) {
        resetMenuViews();
      }
      return next;
    });
  };

  useEffect(() => {
    if (!open || pwCaptchaOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [open, pwCaptchaOpen]);

  const handleRequestPasswordChange = (e: React.FormEvent) => {
    e.preventDefault();
    setPwError(null);
    setPwSuccess(null);

    if (!currentPassword || !newPassword || !confirmNewPassword) {
      setPwError('Vui lòng nhập đầy đủ 3 ô mật khẩu.');
      return;
    }
    if (newPassword.length < 6) {
      setPwError('Mật khẩu mới phải có ít nhất 6 ký tự.');
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setPwError('Mật khẩu xác nhận không khớp.');
      return;
    }
    if (newPassword === currentPassword) {
      setPwError('Mật khẩu mới phải khác mật khẩu hiện tại.');
      return;
    }
    setPwCaptchaOpen(true);
  };

  const executePasswordChangeAfterCaptcha = async (verifiedToken: string) => {
    setPwLoading(true);
    setPwError(null);
    try {
      if (isGmail) {
        const res = await apiFetch('/api/auth/change-password/request-otp', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${authToken}`,
          },
          body: JSON.stringify({
            currentPassword,
            newPassword,
            confirmNewPassword,
            humanToken: verifiedToken,
          }),
        });
        const data = await readJsonSafe<{
          error?: string;
          otpToken?: string;
          emailSent?: boolean;
          mockOtp?: string;
        }>(res);
        if (!res.ok) {
          throw new Error(data.error || 'Không thể gửi mã OTP đổi mật khẩu.');
        }
        setPwOtpToken(data.otpToken || '');
        setPwMockOtp(data.mockOtp || null);
        setPwEmailSent(Boolean(data.emailSent));
        setPwOtpCode('');
        setPwOtpStep(true);
      } else {
        // Roblox account: direct password update without OTP
        const res = await apiFetch('/api/auth/change-password', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${authToken}`,
          },
          body: JSON.stringify({
            currentPassword,
            newPassword,
            confirmNewPassword,
            humanToken: verifiedToken,
          }),
        });
        const data = await readJsonSafe<{ error?: string }>(res);
        if (!res.ok) {
          throw new Error(data.error || 'Không thể đổi mật khẩu.');
        }
        setCurrentPassword('');
        setNewPassword('');
        setConfirmNewPassword('');
        setPwSuccess('Đổi mật khẩu thành công!');
      }
    } catch (err) {
      setPwError(err instanceof Error ? err.message : 'Không thể đổi mật khẩu.');
    } finally {
      setPwLoading(false);
    }
  };

  const submitPasswordOtp = async (rawOtp: string) => {
    const cleanOtp = rawOtp.replace(/\D/g, '');
    if (cleanOtp.length !== 6) {
      setPwError('Vui lòng nhập đủ 6 chữ số mã OTP.');
      return;
    }
    if (verifyingPwOtpRef.current) return;

    verifyingPwOtpRef.current = true;
    setPwError(null);
    setPwLoading(true);
    try {
      const res = await apiFetch('/api/auth/change-password/verify-otp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({ otp: cleanOtp, otpToken: pwOtpToken }),
      });
      const data = await readJsonSafe<{ error?: string }>(res);
      if (!res.ok) {
        throw new Error(data.error || 'Mã OTP không chính xác.');
      }

      setPwOtpStep(false);
      setPwOtpCode('');
      setPwOtpToken('');
      setPwMockOtp(null);
      setPwEmailSent(true);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmNewPassword('');
      setPwSuccess('Đổi mật khẩu Gmail thành công!');
    } catch (err) {
      setPwError(err instanceof Error ? err.message : 'Mã OTP không đúng.');
      window.setTimeout(() => {
        pwOtpInputRef.current?.focus();
      }, 0);
    } finally {
      verifyingPwOtpRef.current = false;
      setPwLoading(false);
    }
  };

  const handlePasswordOtpChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const nextOtp = e.target.value.replace(/\D/g, '').slice(0, 6);
    setPwOtpCode(nextOtp);
    setPwError(null);
    if (nextOtp.length === 6) {
      void submitPasswordOtp(nextOtp);
    }
  };

  const handleVerifyPasswordOtpForm = async (e: React.FormEvent) => {
    e.preventDefault();
    await submitPasswordOtp(pwOtpCode);
  };

  const handleResendPasswordOtp = async () => {
    setPwError(null);
    setPwLoading(true);
    try {
      const res = await apiFetch('/api/auth/change-password/request-otp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({
          currentPassword,
          newPassword,
          confirmNewPassword,
          resend: true,
          otpToken: pwOtpToken,
        }),
      });
      const data = await readJsonSafe<{
        error?: string;
        otpToken?: string;
        emailSent?: boolean;
        mockOtp?: string;
      }>(res);
      if (!res.ok) {
        throw new Error(data.error || 'Không thể gửi lại mã OTP.');
      }
      setPwOtpToken(data.otpToken || '');
      setPwMockOtp(data.mockOtp || null);
      setPwEmailSent(Boolean(data.emailSent));
      setPwOtpCode('');
    } catch (err) {
      setPwError(err instanceof Error ? err.message : 'Lỗi gửi lại mã OTP.');
    } finally {
      setPwLoading(false);
    }
  };

  const isOwnerUser =
    currentUser.identifier.toLowerCase() === 'battleultraseasupport@gmail.com' ||
    currentUser.identifier.toLowerCase() === 'battleultraseasupport' ||
    currentUser.identifier.toLowerCase() === 'hieuchoyyyyy';

  return (
    <div ref={containerRef} className="relative">
      {/* 3-line Menu Icon Button (no text on trigger) */}
      <button
        type="button"
        onClick={handleToggleOpen}
        aria-label="Mở menu tài khoản"
        aria-expanded={open}
        className={`inline-flex h-11 w-11 sm:h-10 sm:w-10 items-center justify-center rounded-xl border transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 ${
          open
            ? 'border-amber-400/75 bg-amber-400/15 text-amber-200'
            : 'border-slate-600 bg-[#0d1e36] text-slate-100 hover:border-amber-400/60 hover:text-amber-200'
        }`}
      >
        <Menu className="h-5 w-5" />
      </button>

      {open && (
        <div className="absolute right-0 mt-2.5 w-[min(calc(100vw-1.5rem),340px)] max-h-[80vh] overflow-y-auto rounded-2xl border border-slate-700/80 bg-[#0b1628]/98 p-3.5 sm:p-4 shadow-2xl backdrop-blur-xl z-50">
          {/* Top Account Identity Header */}
          <div className="mb-3 flex items-center gap-3 rounded-xl border border-slate-700/60 bg-[#071222] px-3.5 py-2.5">
            {isGmail ? (
              <Mail className="h-4 w-4 text-amber-400 shrink-0" />
            ) : (
              <Gamepad2 className="h-4 w-4 text-cyan-400 shrink-0" />
            )}
            <div className="min-w-0 flex-1">
              <div className="text-[11px] font-semibold text-slate-400">
                {isOwnerUser
                  ? 'Chủ sở hữu (Owner)'
                  : currentUser.role === 'admin'
                  ? 'Quản trị viên (Admin)'
                  : currentUser.role === 'manager'
                  ? 'Quản lý (Manager)'
                  : currentUser.role === 'tester'
                  ? 'Người kiểm tra (Tester)'
                  : isGmail
                  ? 'Thành viên (Gmail)'
                  : 'Thành viên (Roblox)'}
              </div>
              <div className="truncate text-sm font-bold text-white">
                {currentUser.identifier}
              </div>
            </div>
            {currentUser.role === 'admin' && (
              <ShieldCheck className="h-4 w-4 text-amber-400 shrink-0" />
            )}
            {currentUser.role === 'manager' && (
              <ShieldCheck className="h-4 w-4 text-cyan-400 shrink-0" />
            )}
            {currentUser.role === 'tester' && (
              <ShieldCheck className="h-4 w-4 text-purple-400 shrink-0" />
            )}
          </div>

          {/* VIEW 1: Main Vertical Menu Buttons */}
          {view === 'main' && (
            <div className="space-y-2">
              <button
                type="button"
                onClick={() => {
                  setView('accounts');
                  setShowAddOptions(false);
                }}
                className="flex w-full items-center justify-between rounded-xl border border-slate-700/80 bg-[#0d1e36] px-4 py-3 text-left text-sm font-semibold text-slate-100 transition-colors hover:border-cyan-400/60 hover:bg-[#112645] cursor-pointer"
              >
                <span className="inline-flex items-center gap-2.5">
                  <ArrowLeftRight className="h-4 w-4 text-cyan-300 shrink-0" />
                  <span>Đổi Tài Khoản</span>
                </span>
              </button>

              <button
                type="button"
                onClick={() => {
                  resetPasswordState();
                  setView('password');
                }}
                className="flex w-full items-center justify-between rounded-xl border border-slate-700/80 bg-[#0d1e36] px-4 py-3 text-left text-sm font-semibold text-slate-100 transition-colors hover:border-amber-400/60 hover:bg-[#112645] cursor-pointer"
              >
                <span className="inline-flex items-center gap-2.5">
                  <KeyRound className="h-4 w-4 text-amber-300 shrink-0" />
                  <span>Đổi Mật Khẩu</span>
                </span>
              </button>

              <button
                type="button"
                onClick={async () => {
                  setOpen(false);
                  await onLogout();
                }}
                className="flex w-full items-center justify-between rounded-xl border border-red-500/40 bg-red-950/30 px-4 py-3 text-left text-sm font-semibold text-red-200 transition-colors hover:border-red-400/70 hover:bg-red-950/60 cursor-pointer"
              >
                <span className="inline-flex items-center gap-2.5">
                  <LogOut className="h-4 w-4 text-red-300 shrink-0" />
                  <span>Đăng Xuất</span>
                </span>
              </button>
            </div>
          )}

          {/* VIEW 2: Đổi Tài Khoản */}
          {view === 'accounts' && (
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setView('main');
                    setShowAddOptions(false);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#071222] px-3 py-1.5 text-xs font-bold text-slate-200 hover:border-amber-400/60 hover:text-amber-200 cursor-pointer"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  <span>Quay lại</span>
                </button>
                <span className="text-xs font-bold text-slate-300">Đổi Tài Khoản</span>
              </div>

              {/* Current & Saved Accounts */}
              <div className="space-y-2">
                <div className="text-[11px] font-semibold text-slate-400">
                  Tài khoản hiện tại
                </div>
                {savedSessions.map((session) => {
                  const isActive =
                    session.user.authType === currentUser.authType &&
                    session.user.identifier === currentUser.identifier;
                  return (
                    <button
                      key={`${session.user.authType}:${session.user.identifier}`}
                      type="button"
                      disabled={isActive}
                      onClick={async () => {
                        setOpen(false);
                        await onSwitchSession(session);
                      }}
                      className={`flex w-full items-center justify-between gap-2.5 rounded-xl border px-3.5 py-2.5 text-left transition-colors ${
                        isActive
                          ? 'border-emerald-400/60 bg-emerald-950/35 text-white cursor-default'
                          : 'border-slate-700/80 bg-[#0d1e36] text-slate-200 hover:border-cyan-400/60 hover:bg-[#112645] cursor-pointer'
                      }`}
                    >
                      <span className="flex min-w-0 items-center gap-2.5">
                        {session.user.authType === 'gmail' ? (
                          <Mail className="h-4 w-4 text-amber-400 shrink-0" />
                        ) : (
                          <Gamepad2 className="h-4 w-4 text-cyan-400 shrink-0" />
                        )}
                        <span className="min-w-0 truncate text-xs font-bold">
                          {session.user.identifier}
                        </span>
                      </span>
                      {isActive ? (
                        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-300 shrink-0">
                          <Check className="h-3.5 w-3.5" />
                          <span>Đang dùng</span>
                        </span>
                      ) : (
                        <span className="text-[11px] font-semibold text-cyan-300 shrink-0">
                          Chọn
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>

              {/* Plus Button: Thêm tài khoản mới */}
              <div className="border-t border-slate-700/60 pt-3">
                <button
                  type="button"
                  onClick={() => setShowAddOptions((prev) => !prev)}
                  className="flex w-full items-center justify-center gap-2 rounded-xl border border-dashed border-cyan-400/60 bg-cyan-500/10 px-4 py-2.5 text-xs font-bold text-cyan-200 transition-colors hover:bg-cyan-500/20 cursor-pointer"
                >
                  <Plus className="h-4 w-4 shrink-0" />
                  <span>Thêm tài khoản mới</span>
                </button>

                {showAddOptions && (
                  <div className="mt-2.5 space-y-2">
                    <button
                      type="button"
                      onClick={() => {
                        setOpen(false);
                        onOpenAuthGate('login');
                      }}
                      className="flex w-full items-center justify-center gap-2 rounded-xl border border-amber-400/60 bg-amber-400/15 px-4 py-2.5 text-xs font-bold text-amber-200 transition-colors hover:bg-amber-400/25 cursor-pointer"
                    >
                      <LogIn className="h-3.5 w-3.5 shrink-0" />
                      <span>Đăng nhập tài khoản hiện có</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setOpen(false);
                        onOpenAuthGate('register');
                      }}
                      className="flex w-full items-center justify-center gap-2 rounded-xl border border-cyan-400/60 bg-cyan-400/15 px-4 py-2.5 text-xs font-bold text-cyan-200 transition-colors hover:bg-cyan-400/25 cursor-pointer"
                    >
                      <UserPlus className="h-3.5 w-3.5 shrink-0" />
                      <span>Tạo tài khoản mới</span>
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* VIEW 3: Đổi Mật Khẩu */}
          {view === 'password' && (
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => {
                    if (pwOtpStep) {
                      setPwOtpStep(false);
                      setPwError(null);
                    } else {
                      resetPasswordState();
                      setView('main');
                    }
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#071222] px-3 py-1.5 text-xs font-bold text-slate-200 hover:border-amber-400/60 hover:text-amber-200 cursor-pointer"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  <span>Quay lại</span>
                </button>
                <span className="text-xs font-bold text-slate-300">Đổi Mật Khẩu</span>
              </div>

              {pwSuccess && (
                <div className="flex items-center gap-2 rounded-xl border border-emerald-500/50 bg-emerald-950/50 px-3 py-2.5 text-xs font-semibold text-emerald-200">
                  <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
                  <span>{pwSuccess}</span>
                </div>
              )}

              {pwError && (
                <div className="rounded-xl border border-red-500/50 bg-red-950/50 px-3 py-2.5 text-xs text-red-200">
                  {pwError}
                </div>
              )}

              {isGmail && pwOtpStep ? (
                <form onSubmit={handleVerifyPasswordOtpForm} className="space-y-3">
                  {pwEmailSent ? (
                    <p className="text-xs leading-relaxed text-slate-300">
                      Mã OTP 6 số đã được gửi tới{' '}
                      <strong className="font-mono text-amber-300">{currentUser.identifier}</strong>.
                      Nhập mã để hoàn tất đổi mật khẩu.
                    </p>
                  ) : (
                    <div className="space-y-2">
                      <p className="text-xs leading-relaxed text-slate-300">
                        Máy chủ chưa cấu hình SMTP gửi Gmail thực tế tới{' '}
                        <strong className="font-mono text-amber-300">{currentUser.identifier}</strong>. Dùng mã OTP xác nhận bên dưới:
                      </p>
                      {pwMockOtp && (
                        <div className="rounded-lg border border-amber-400/50 bg-amber-950/40 p-2 text-center font-mono text-xs text-amber-200">
                          Mã OTP xác nhận:{' '}
                          <strong className="text-sm tracking-widest text-amber-300 select-all">
                            {pwMockOtp}
                          </strong>
                        </div>
                      )}
                    </div>
                  )}
                  <div>
                    <label
                      htmlFor="change-pw-otp-code"
                      className="mb-1 block text-xs font-semibold text-slate-200"
                    >
                      Mã OTP (6 chữ số)
                    </label>
                    <input
                      ref={pwOtpInputRef}
                      id="change-pw-otp-code"
                      type="text"
                      inputMode="numeric"
                      maxLength={6}
                      autoFocus
                      readOnly={pwLoading}
                      value={pwOtpCode}
                      onChange={handlePasswordOtpChange}
                      placeholder="000000"
                      className="w-full rounded-xl border border-amber-400/60 bg-[#071222] px-3 py-2.5 text-center font-mono text-xl font-bold tracking-[0.28em] sm:tracking-[0.4em] text-amber-300 placeholder-slate-600 focus:border-amber-400 focus:outline-none"
                    />
                    <p className="mt-1.5 text-center text-[11px] text-slate-400">
                      {pwLoading
                        ? 'Đang tự động kiểm tra và đổi mật khẩu...'
                        : 'Nhập đủ 6 chữ số sẽ tự động xác nhận ngay.'}
                    </p>
                  </div>
                  <div className="text-center">
                    <button
                      type="button"
                      disabled={pwLoading}
                      onClick={handleResendPasswordOtp}
                      className="text-xs font-semibold text-cyan-300 underline underline-offset-4 hover:text-cyan-200 cursor-pointer disabled:opacity-50"
                    >
                      Gửi lại mã OTP 6 số
                    </button>
                  </div>
                </form>
              ) : (
                <form onSubmit={handleRequestPasswordChange} className="space-y-3">
                  <div>
                    <label
                      htmlFor="menu-current-password"
                      className="mb-1 block text-xs font-semibold text-slate-200"
                    >
                      Mật khẩu hiện tại
                    </label>
                    <div className="flex items-center overflow-hidden rounded-xl border border-slate-700 bg-[#071222] focus-within:border-amber-400">
                      <input
                        id="menu-current-password"
                        type={showPasswords ? 'text' : 'password'}
                        value={currentPassword}
                        onChange={(e) => setCurrentPassword(e.target.value)}
                        placeholder="Nhập mật khẩu hiện tại..."
                        className="min-w-0 w-full bg-transparent px-3 py-2 text-xs text-white placeholder-slate-500 focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPasswords((prev) => !prev)}
                        aria-label={showPasswords ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
                        className="px-2.5 py-2 text-slate-400 hover:text-slate-200 shrink-0 cursor-pointer"
                      >
                        {showPasswords ? (
                          <EyeOff className="h-3.5 w-3.5" />
                        ) : (
                          <Eye className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </div>
                  </div>

                  <div>
                    <label
                      htmlFor="menu-new-password"
                      className="mb-1 block text-xs font-semibold text-slate-200"
                    >
                      Mật khẩu mới
                    </label>
                    <input
                      id="menu-new-password"
                      type={showPasswords ? 'text' : 'password'}
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      placeholder="Nhập mật khẩu mới..."
                      className="w-full rounded-xl border border-slate-700 bg-[#071222] px-3 py-2 text-xs text-white placeholder-slate-500 focus:border-amber-400 focus:outline-none"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="menu-confirm-new-password"
                      className="mb-1 block text-xs font-semibold text-slate-200"
                    >
                      Nhập lại xác nhận mật khẩu mới
                    </label>
                    <input
                      id="menu-confirm-new-password"
                      type={showPasswords ? 'text' : 'password'}
                      value={confirmNewPassword}
                      onChange={(e) => setConfirmNewPassword(e.target.value)}
                      placeholder="Nhập lại mật khẩu mới..."
                      className="w-full rounded-xl border border-slate-700 bg-[#071222] px-3 py-2 text-xs text-white placeholder-slate-500 focus:border-amber-400 focus:outline-none"
                    />
                  </div>

                  <ConfirmButton
                    type="submit"
                    label="Xác Nhận"
                    state={pwLoading ? 'loading' : 'idle'}
                    className="w-full py-2.5 text-xs"
                  />
                </form>
              )}
            </div>
          )}
        </div>
      )}

      <HumanVerifyModal
        open={pwCaptchaOpen}
        onClose={() => setPwCaptchaOpen(false)}
        onVerified={async (verifiedToken) => {
          setPwCaptchaOpen(false);
          await executePasswordChangeAfterCaptcha(verifiedToken);
        }}
      />
    </div>
  );
}
