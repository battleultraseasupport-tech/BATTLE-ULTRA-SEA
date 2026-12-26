import React, { useEffect, useRef, useState } from 'react';
import {
  Anchor,
  ArrowLeft,
  Bot,
  CheckCircle2,
  Eye,
  EyeOff,
  Gamepad2,
  KeyRound,
  LogIn,
  Mail,
  ShieldCheck,
  UserPlus,
} from 'lucide-react';
import { apiFetch, readJsonSafe } from '../lib/http.ts';
import type { AuthProviderType, AuthUser } from '../types.ts';
import { DiscordButton } from './DiscordButton.tsx';
import { HumanVerifyModal } from './HumanVerifyBox.tsx';
import { ConfirmButton } from './TactileButtons.tsx';

interface AuthViewProps {
  initialMode?: 'login' | 'register' | 'claim-owner';
  onSuccess: (session: { token: string; user: AuthUser }) => void;
  onBack?: () => void;
  onOpenLoginSupport?: () => void;
  discordUrl?: string;
  canManageDiscord?: boolean;
  onUpdateDiscordUrl?: (newUrl: string) => Promise<void>;
}

export function AuthView({
  initialMode = 'login',
  onSuccess,
  onBack,
  onOpenLoginSupport,
  discordUrl,
  canManageDiscord = false,
  onUpdateDiscordUrl,
}: AuthViewProps) {
  const [activeProvider, setActiveProvider] = useState<AuthProviderType>('gmail');
  const [mode, setMode] = useState<'login' | 'register' | 'claim-owner'>(initialMode);
  const [gmailOwnerConfigured, setGmailOwnerConfigured] = useState<boolean | null>(null);
  const [robloxOwnerConfigured, setRobloxOwnerConfigured] = useState<boolean | null>(null);

  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  // 6-digit OTP registration verification step (Gmail only)
  const [otpStep, setOtpStep] = useState(false);
  const [otpEmail, setOtpEmail] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [otpToken, setOtpToken] = useState('');
  const [otpMockCode, setOtpMockCode] = useState<string | null>(null);
  const [otpEmailSent, setOtpEmailSent] = useState(true);
  const [registeredProof, setRegisteredProof] = useState('');
  const verifyingOtpRef = useRef(false);
  const otpInputRef = useRef<HTMLInputElement | null>(null);

  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [captchaOpen, setCaptchaOpen] = useState(false);
  const [logoError, setLogoError] = useState(false);
  const [apiStatusError, setApiStatusError] = useState<string | null>(null);
  const [registerBlocked, setRegisterBlocked] = useState(false);
  const [registerBlockedReason, setRegisterBlockedReason] = useState<string | null>(null);

  const isRoblox = activeProvider === 'roblox';
  const currentOwnerConfigured = isRoblox ? robloxOwnerConfigured : gmailOwnerConfigured;

  const isTypedOwnerIdentifier = (() => {
    const clean = identifier.trim().toLowerCase();
    if (isRoblox) {
      return clean === 'hieuchoyyyyy';
    }
    return clean === 'battleultraseasupport@gmail.com';
  })();

  const refreshRegisterCheck = async (
    providerOverride?: AuthProviderType
  ): Promise<{ blocked: boolean; reason: string | null }> => {
    const provider = providerOverride ?? activeProvider;
    try {
      const res = await apiFetch(`/api/auth/register/check?authType=${encodeURIComponent(provider)}`);
      const data = await readJsonSafe<{ blocked?: boolean; reason?: string | null }>(res);
      if (res.ok) {
        const blocked = Boolean(data?.blocked);
        const reason = typeof data?.reason === 'string' && data.reason ? data.reason : null;
        setRegisterBlocked(blocked);
        setRegisterBlockedReason(reason);
        return { blocked, reason };
      }
    } catch {
      // Ignore precheck failure; backend POST endpoints still enforce strictly
    }
    return { blocked: registerBlocked, reason: registerBlockedReason };
  };

  const refreshAuthStatus = async () => {
    try {
      const res = await apiFetch('/api/auth/status');
      const data = await readJsonSafe<{
        gmailOwnerConfigured?: boolean;
        robloxOwnerConfigured?: boolean;
        registerBlocked?: boolean;
        registerBlockedReason?: string;
        gmailRegisterBlocked?: boolean;
        gmailRegisterBlockedReason?: string;
        robloxRegisterBlocked?: boolean;
        robloxRegisterBlockedReason?: string;
        error?: string;
      }>(res);
      if (!res.ok) {
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      setApiStatusError(null);
      setGmailOwnerConfigured(Boolean(data?.gmailOwnerConfigured));
      setRobloxOwnerConfigured(Boolean(data?.robloxOwnerConfigured));
      const blockedForActive = isRoblox
        ? Boolean(data?.robloxRegisterBlocked)
        : Boolean(data?.gmailRegisterBlocked ?? data?.registerBlocked);
      const reasonForActive = isRoblox
        ? data?.robloxRegisterBlockedReason
        : data?.gmailRegisterBlockedReason ?? data?.registerBlockedReason;
      setRegisterBlocked(blockedForActive);
      setRegisterBlockedReason(
        typeof reasonForActive === 'string' && reasonForActive ? reasonForActive : null
      );
    } catch (err) {
      setGmailOwnerConfigured(true);
      setRobloxOwnerConfigured(true);
      setApiStatusError(
        err instanceof Error
          ? err.message
          : 'Không kết nối được tới máy chủ API (/api).'
      );
    }
  };

  useEffect(() => {
    void refreshAuthStatus();
  }, []);

  useEffect(() => {
    setMode(initialMode);
  }, [initialMode]);

  useEffect(() => {
    if (mode === 'register') {
      void refreshRegisterCheck(activeProvider);
    }
  }, [mode, activeProvider]);

  useEffect(() => {
    if (initialMode === 'claim-owner' && currentOwnerConfigured === true) {
      setMode('login');
    }
  }, [initialMode, currentOwnerConfigured]);

  const switchProvider = (nextProvider: AuthProviderType) => {
    setActiveProvider(nextProvider);
    setMode('login');
    setOtpStep(false);
    setOtpCode('');
    setOtpEmail('');
    setOtpToken('');
    setOtpMockCode(null);
    setOtpEmailSent(true);
    setRegisteredProof('');
    setIdentifier('');
    setPassword('');
    setConfirmPassword('');
    setCaptchaOpen(false);
    setErrorMsg(null);
    setSuccessMsg(null);
  };

  const switchMode = (nextMode: 'login' | 'register' | 'claim-owner') => {
    setMode(nextMode);
    setOtpStep(false);
    setOtpCode('');
    setOtpToken('');
    setOtpMockCode(null);
    setOtpEmailSent(true);
    setRegisteredProof('');
    setCaptchaOpen(false);
    setErrorMsg(null);
    setSuccessMsg(null);
    setPassword('');
    setConfirmPassword('');
  };

  const executeGmailRequestOtp = async (
    verifiedToken: string | null,
    isResend = false
  ) => {
    const cleanEmail = identifier.trim().toLowerCase();
    setLoading(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await apiFetch('/api/auth/register/request-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: cleanEmail,
          password,
          confirmPassword,
          humanToken: verifiedToken,
          resend: isResend,
          otpToken: isResend ? otpToken : undefined,
        }),
      });
      const data = await readJsonSafe<{
        error?: string;
        otpToken?: string;
        emailSent?: boolean;
        mockOtp?: string;
        needsOwnerClaim?: boolean;
      }>(res);
      if (!res.ok) {
        if (data.needsOwnerClaim) {
          setMode('claim-owner');
          setPassword('');
          setConfirmPassword('');
          setErrorMsg(
            data.error ||
              'Tài khoản chủ sở hữu chưa được kích hoạt trên máy chủ này. Vui lòng thiết lập mật khẩu tại đây.'
          );
          return;
        }
        throw new Error(data.error || 'Không thể gửi mã OTP.');
      }
      setOtpEmail(cleanEmail);
      setOtpToken(data.otpToken || '');
      setOtpMockCode(data.mockOtp || null);
      setOtpEmailSent(Boolean(data.emailSent));
      setOtpCode('');
      setOtpStep(true);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Lỗi gửi mã OTP.');
    } finally {
      setLoading(false);
    }
  };

  const handleRequestOtp = async (skipHumanCheck = false) => {
    const cleanEmail = identifier.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setErrorMsg('Vui lòng nhập địa chỉ Gmail hợp lệ.');
      return;
    }
    if (password.length < 6) {
      setErrorMsg('Mật khẩu phải có ít nhất 6 ký tự.');
      return;
    }
    if (password !== confirmPassword) {
      setErrorMsg('Mật khẩu xác nhận không khớp.');
      return;
    }
    if (!skipHumanCheck) {
      if (!isTypedOwnerIdentifier) {
        const preCheck = await refreshRegisterCheck('gmail');
        if (preCheck.blocked) {
          setErrorMsg(
            preCheck.reason ||
              'Thiết bị hoặc IP mạng này đã đăng ký 1 tài khoản Gmail trước đó. Mỗi IP và thiết bị chỉ tạo được 1 Gmail.'
          );
          return;
        }
      }
      setErrorMsg(null);
      setCaptchaOpen(true);
      return;
    }
    await executeGmailRequestOtp(null, true);
  };

  const submitOtpCode = async (rawOtp: string) => {
    const cleanOtp = rawOtp.replace(/\D/g, '');
    if (cleanOtp.length !== 6) {
      setErrorMsg('Vui lòng nhập đủ 6 chữ số mã OTP.');
      return;
    }
    if (verifyingOtpRef.current) return;

    verifyingOtpRef.current = true;
    setErrorMsg(null);
    setLoading(true);
    try {
      const res = await apiFetch('/api/auth/register/verify-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: otpEmail,
          otp: cleanOtp,
          otpToken,
        }),
      });
      const data = await readJsonSafe<{ error?: string; accountProof?: string }>(res);
      if (!res.ok) {
        throw new Error(data.error || 'Xác minh mã OTP thất bại.');
      }

      // Return to Login tab after OTP verification succeeds
      setOtpStep(false);
      setOtpCode('');
      setOtpToken('');
      setOtpMockCode(null);
      setOtpEmailSent(true);
      setRegisteredProof(data.accountProof || '');
      setMode('login');
      setIdentifier(otpEmail);
      setPassword('');
      setConfirmPassword('');
      setSuccessMsg(
        'Xác minh mã OTP thành công! Tài khoản đã được tạo, vui lòng nhập mật khẩu để đăng nhập.'
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Mã OTP không đúng.');
      window.setTimeout(() => {
        otpInputRef.current?.focus();
      }, 0);
    } finally {
      verifyingOtpRef.current = false;
      setLoading(false);
    }
  };

  const handleOtpInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const nextOtp = e.target.value.replace(/\D/g, '').slice(0, 6);
    setOtpCode(nextOtp);
    setErrorMsg(null);

    if (nextOtp.length === 6) {
      void submitOtpCode(nextOtp);
    }
  };

  const handleVerifyOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    await submitOtpCode(otpCode);
  };

  const handleSubmitMainForm = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);

    if (!isRoblox && mode === 'register') {
      await handleRequestOtp();
      return;
    }

    const cleanId = identifier.trim();
    if (isRoblox) {
      if (!/^[a-zA-Z0-9_]{3,32}$/.test(cleanId)) {
        setErrorMsg('Tên tài khoản Roblox phải từ 3–32 ký tự (chữ, số hoặc dấu _).');
        return;
      }
    } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanId)) {
      setErrorMsg('Vui lòng nhập địa chỉ Gmail hợp lệ.');
      return;
    }

    if (mode === 'claim-owner') {
      if (password.length < 6) {
        setErrorMsg('Mật khẩu phải có ít nhất 6 ký tự.');
        return;
      }
      if (password !== confirmPassword) {
        setErrorMsg('Mật khẩu xác nhận không khớp.');
        return;
      }
      setLoading(true);
      try {
        const res = await apiFetch('/api/auth/claim-owner', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            authType: activeProvider,
            identifier: cleanId.toLowerCase(),
            password,
          }),
        });
        const data = await readJsonSafe<{ token: string; user: AuthUser; error?: string }>(res);
        if (!res.ok) {
          throw new Error(data.error || 'Không thể kích hoạt tài khoản chủ sở hữu.');
        }
        onSuccess(data);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Lỗi kích hoạt chủ sở hữu.');
      } finally {
        setLoading(false);
      }
      return;
    }

    if (isRoblox && mode === 'register') {
      if (password.length < 6) {
        setErrorMsg('Mật khẩu phải có ít nhất 6 ký tự.');
        return;
      }
      if (password !== confirmPassword) {
        setErrorMsg('Mật khẩu xác nhận không khớp.');
        return;
      }
      if (!isTypedOwnerIdentifier) {
        const preCheck = await refreshRegisterCheck('roblox');
        if (preCheck.blocked) {
          setErrorMsg(
            preCheck.reason ||
              'Thiết bị hoặc IP mạng này đã đăng ký 1 tài khoản Roblox trước đó. Mỗi IP và thiết bị chỉ tạo được 1 Roblox.'
          );
          return;
        }
      }
      setErrorMsg(null);
      setCaptchaOpen(true);
      return;
    }

    if (!password) {
      setErrorMsg('Vui lòng nhập mật khẩu.');
      return;
    }

    setLoading(true);
    try {
      const res = await apiFetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          authType: activeProvider,
          identifier: cleanId.toLowerCase(),
          password,
          accountProof: registeredProof || undefined,
        }),
      });
      const data = await readJsonSafe<{
        token: string;
        user: AuthUser;
        error?: string;
        needsOwnerClaim?: boolean;
      }>(res);
      if (!res.ok) {
        if (data.needsOwnerClaim) {
          setMode('claim-owner');
          if (!identifier.trim()) {
            setIdentifier(isRoblox ? 'hieuchoyyyyy' : 'battleultraseasupport@gmail.com');
          }
          setPassword('');
          setConfirmPassword('');
          setErrorMsg(
            data.error ||
              'Tài khoản chủ sở hữu chưa được kích hoạt trên máy chủ này. Hãy thiết lập mật khẩu tại đây.'
          );
          return;
        }
        throw new Error(
          data.error ||
            (isRoblox
              ? 'Tên tài khoản Roblox hoặc mật khẩu không đúng.'
              : 'Gmail hoặc mật khẩu không đúng.')
        );
      }
      setRegisteredProof('');
      onSuccess(data);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Không thể đăng nhập.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="mx-auto flex min-h-[calc(100vh-110px)] w-full max-w-md flex-col justify-center px-3.5 py-6 sm:px-6 sm:py-10">
      {/* Brand Logo Showcase */}
      <div className="mb-5 sm:mb-6 flex flex-col items-center text-center">
        {!logoError ? (
          <img
            src="/assets/aistudio/BATTLE_ULTRA_SEA_dd84808b.png"
            alt="Logo BATTLE ULTRA SEA"
            referrerPolicy="no-referrer"
            onError={() => setLogoError(true)}
            className="h-24 w-auto object-contain drop-shadow-[0_12px_24px_rgba(6,182,212,0.28)] sm:h-36"
          />
        ) : (
          <div className="flex items-center gap-2 text-white">
            <Anchor className="h-8 w-8 text-amber-400" />
            <span className="font-display text-2xl font-extrabold tracking-tight">
              BATTLE ULTRA SEA
            </span>
          </div>
        )}

        {/* Nút Discord ở trang đăng nhập */}
        <div className="mt-3.5 flex justify-center">
          <DiscordButton
            discordUrl={discordUrl}
            canManage={canManageDiscord}
            onUpdateDiscordUrl={onUpdateDiscordUrl}
          />
        </div>
      </div>

      {onBack && (
        <div className="mb-3 flex justify-start">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-slate-600 bg-[#0d1e36] px-4 py-2 text-xs font-bold text-slate-100 transition-colors hover:border-amber-400/60 hover:text-amber-200 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <ArrowLeft className="h-4 w-4 shrink-0" />
            <span>Quay lại</span>
          </button>
        </div>
      )}

      {/* Single Active Panel: Either Gmail OR Roblox */}
      <section
        className={`rounded-2xl border bg-[#0d1e36]/95 p-4 sm:p-8 shadow-2xl backdrop-blur-md ${
          isRoblox ? 'border-cyan-400/45' : 'border-slate-700/70'
        }`}
      >
        {/* Panel Title + Switch Button */}
        <div className="mb-5 flex flex-wrap items-center justify-between gap-2.5 sm:gap-3 border-b border-slate-700/60 pb-4">
          <div className="flex min-w-0 items-center gap-2.5">
            {isRoblox ? (
              <Gamepad2 className="h-5 w-5 text-cyan-400 shrink-0" />
            ) : (
              <Mail className="h-5 w-5 text-amber-400 shrink-0" />
            )}
            <span className="font-display text-base font-bold text-white truncate">
              {isRoblox ? 'Đăng Nhập Roblox' : 'Tài Khoản Gmail'}
            </span>
          </div>

          {!isRoblox ? (
            <button
              type="button"
              onClick={() => switchProvider('roblox')}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-cyan-400/60 bg-cyan-500/15 px-3 py-1.5 text-xs font-bold text-cyan-200 transition-colors hover:bg-cyan-500/25 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Gamepad2 className="h-3.5 w-3.5 shrink-0" />
              <span>Đăng nhập Roblox</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => switchProvider('gmail')}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-slate-600 bg-[#071222] px-3 py-1.5 text-xs font-bold text-slate-200 transition-colors hover:border-amber-400/60 hover:text-amber-200 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <ArrowLeft className="h-3.5 w-3.5 shrink-0" />
              <span>Quay lại Gmail</span>
            </button>
          )}
        </div>

        {/* OTP Step UI (Shown right after Gmail Đăng Ký password confirmation) */}
        {!isRoblox && otpStep ? (
          <div>
            <div className="mb-4 flex items-center gap-2.5">
              <KeyRound className="h-5 w-5 text-amber-400 shrink-0" />
              <h1 className="font-display text-lg font-bold text-white">
                Nhập Mã OTP Xác Nhận
              </h1>
            </div>

            {otpEmailSent ? (
              <p className="mb-4 text-xs leading-relaxed text-slate-300">
                Mã OTP 6 số đã được gửi từ{' '}
                <strong className="font-mono text-amber-300 break-all">
                  battleultraseasupport@gmail.com
                </strong>{' '}
                tới Gmail{' '}
                <strong className="font-mono text-white break-all">{otpEmail}</strong>. Nhập mã bên dưới để
                hoàn tất đăng ký và quay lại đăng nhập.
              </p>
            ) : (
              <div className="mb-4 space-y-2.5">
                <p className="text-xs leading-relaxed text-slate-300">
                  Máy chủ chưa cấu hình SMTP gửi Gmail thực tế cho{' '}
                  <strong className="font-mono text-white break-all">{otpEmail}</strong>. Dùng mã OTP xác nhận bên dưới để hoàn tất đăng ký:
                </p>
                {otpMockCode && (
                  <div className="rounded-xl border border-amber-400/50 bg-amber-950/40 px-3.5 py-2.5 text-center font-mono text-xs text-amber-200">
                    Mã OTP xác nhận:{' '}
                    <strong className="text-base tracking-widest text-amber-300 select-all">
                      {otpMockCode}
                    </strong>
                  </div>
                )}
              </div>
            )}

            {errorMsg && (
              <div className="mb-4 rounded-xl border border-red-500/50 bg-red-950/50 px-3.5 py-2.5 text-xs text-red-200">
                {errorMsg}
              </div>
            )}

            <form onSubmit={handleVerifyOtp} className="space-y-4">
              <div>
                <label
                  htmlFor="gmail-otp-code"
                  className="mb-1.5 block text-xs font-semibold text-slate-200"
                >
                  Mã OTP (6 chữ số)
                </label>
                <input
                  ref={otpInputRef}
                  id="gmail-otp-code"
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  autoFocus
                  readOnly={loading}
                  value={otpCode}
                  onChange={handleOtpInputChange}
                  placeholder="000000"
                  className="w-full rounded-xl border border-amber-400/60 bg-[#071222] px-4 py-3 text-center font-mono text-xl sm:text-2xl font-bold tracking-[0.28em] sm:tracking-[0.45em] text-amber-300 placeholder-slate-600 focus:border-amber-400 focus:outline-none"
                />
                <p className="mt-2 text-center text-[11px] text-slate-400">
                  {loading
                    ? 'Đang tự động kiểm tra và kích hoạt tài khoản...'
                    : 'Nhập đủ 6 chữ số sẽ tự động kích hoạt ngay (nếu sai hãy xóa và nhập lại số khác).'}
                </p>
              </div>
            </form>

            <div className="mt-4 flex items-center justify-between gap-3 border-t border-slate-700/60 pt-3">
              <button
                type="button"
                disabled={loading}
                onClick={() => {
                  setOtpStep(false);
                  setOtpMockCode(null);
                  setErrorMsg(null);
                }}
                className="text-xs font-semibold text-slate-400 hover:text-white cursor-pointer disabled:opacity-50"
              >
                Quay lại
              </button>
              <button
                type="button"
                disabled={loading}
                onClick={() => void handleRequestOtp(true)}
                className="text-xs font-semibold text-cyan-300 hover:text-cyan-200 underline underline-offset-4 cursor-pointer disabled:opacity-50"
              >
                Gửi lại mã OTP 6 số
              </button>
            </div>
          </div>
        ) : (
          <>
            {/* Login / Register Tabs */}
            {mode !== 'claim-owner' ? (
              <div className="mb-5 grid grid-cols-2 gap-2 rounded-xl border border-slate-700/70 bg-[#071222] p-1">
                <button
                  type="button"
                  onClick={() => switchMode('login')}
                  className={`inline-flex min-h-[42px] items-center justify-center gap-2 rounded-lg px-3 py-2 text-xs font-bold transition-colors cursor-pointer ${
                    mode === 'login'
                      ? 'border border-amber-400/60 bg-amber-400/20 text-amber-200'
                      : 'border border-transparent text-slate-400 hover:text-white'
                  }`}
                >
                  <LogIn className="h-3.5 w-3.5 shrink-0" />
                  <span>Đăng Nhập</span>
                </button>
                <button
                  type="button"
                  onClick={() => switchMode('register')}
                  className={`inline-flex min-h-[42px] items-center justify-center gap-2 rounded-lg px-3 py-2 text-xs font-bold transition-colors cursor-pointer ${
                    mode === 'register'
                      ? 'border border-cyan-400/60 bg-cyan-400/20 text-cyan-200'
                      : 'border border-transparent text-slate-400 hover:text-white'
                  }`}
                >
                  <UserPlus className="h-3.5 w-3.5 shrink-0" />
                  <span>Đăng Ký</span>
                </button>
              </div>
            ) : (
              <div className="mb-4 flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2.5">
                  <ShieldCheck className="h-5 w-5 text-amber-400 shrink-0" />
                  <h1 className="font-display text-base font-bold text-white truncate">
                    Kích Hoạt Chủ Sở Hữu ({isRoblox ? 'Roblox' : 'Gmail'})
                  </h1>
                </div>
                <button
                  type="button"
                  onClick={() => switchMode('login')}
                  className="text-xs font-semibold text-slate-400 hover:text-white shrink-0 cursor-pointer"
                >
                  Đăng nhập
                </button>
              </div>
            )}

            {currentOwnerConfigured === false && mode !== 'claim-owner' && (
              <div className="mb-4 flex flex-col items-start sm:flex-row sm:items-center justify-between gap-2.5 rounded-xl border border-amber-400/50 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200">
                <span>
                  {isRoblox
                    ? 'Chủ sở hữu Roblox (hieuchoyyyyy) chưa được kích hoạt trên máy chủ này.'
                    : 'Chủ sở hữu chưa được kích hoạt trên máy chủ này.'}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    switchMode('claim-owner');
                    setIdentifier(
                      isRoblox ? 'hieuchoyyyyy' : 'battleultraseasupport@gmail.com'
                    );
                  }}
                  className="min-h-[38px] rounded-lg border border-amber-400/70 bg-amber-400/20 px-3 py-1.5 font-bold text-amber-100 hover:bg-amber-400/30 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Kích hoạt Owner
                </button>
              </div>
            )}

            {apiStatusError && apiStatusError !== errorMsg && (
              <div className="mb-4 flex flex-col items-start sm:flex-row sm:items-center justify-between gap-2.5 rounded-xl border border-amber-500/50 bg-amber-950/40 px-3.5 py-2.5 text-xs text-amber-200">
                <span>{apiStatusError}</span>
                <button
                  type="button"
                  onClick={() => void refreshAuthStatus()}
                  className="min-h-[38px] rounded-lg border border-amber-400/60 bg-amber-400/15 px-3 py-1.5 font-bold text-amber-100 hover:bg-amber-400/25 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Thử lại
                </button>
              </div>
            )}

            <p className="mb-4 text-xs leading-relaxed text-slate-400">
              {mode === 'claim-owner'
                ? isRoblox
                  ? 'Thiết lập mật khẩu lần đầu cho tài khoản Roblox chủ sở hữu (hieuchoyyyyy).'
                  : 'Thiết lập mật khẩu lần đầu cho Gmail chủ sở hữu (battleultraseasupport@gmail.com).'
                : mode === 'login'
                  ? isRoblox
                    ? 'Nhập tên tài khoản Roblox và mật khẩu để vào cổng thông tin.'
                    : 'Nhập Gmail và mật khẩu để truy cập cổng thông tin BATTLE ULTRA SEA.'
                  : isRoblox
                    ? 'Đăng ký tài khoản Roblox để xem thông báo và gửi hỗ trợ (tài khoản hieuchoyyyyy sẽ tự kích hoạt Owner).'
                    : 'Nhập Gmail và mật khẩu. Hệ thống sẽ gửi mã OTP 6 số từ battleultraseasupport@gmail.com để xác nhận.'}
            </p>

            {mode === 'register' && (
              registerBlocked && !isTypedOwnerIdentifier ? (
                <div className="mb-4 rounded-xl border border-red-500/60 bg-red-950/60 px-3.5 py-3 text-xs text-red-100 space-y-2">
                  <div className="flex items-start gap-2 font-bold text-red-200">
                    <ShieldCheck className="mt-0.5 h-4 w-4 text-red-400 shrink-0" />
                    <span>
                      Đã Chặn Tạo {isRoblox ? 'Roblox' : 'Gmail'} Thứ 2 (Trùng IP / Thiết Bị / Mạng)
                    </span>
                  </div>
                  <p className="leading-relaxed text-red-100/90">
                    {registerBlockedReason ||
                      `Thiết bị hoặc địa chỉ IP mạng này đã tạo 1 tài khoản ${isRoblox ? 'Roblox' : 'Gmail'} trước đó. Không thể đăng ký tài khoản ${isRoblox ? 'Roblox' : 'Gmail'} thứ 2.`}
                  </p>
                  <button
                    type="button"
                    onClick={() => switchMode('login')}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/60 bg-amber-400/15 px-3 py-1.5 text-[11px] font-bold text-amber-200 hover:bg-amber-400/25 cursor-pointer"
                  >
                    <LogIn className="h-3.5 w-3.5" />
                    <span>Chuyển sang Đăng Nhập</span>
                  </button>
                </div>
              ) : (
                <div className="mb-4 flex items-start gap-2 rounded-xl border border-cyan-500/35 bg-cyan-950/35 px-3.5 py-2.5 text-[11px] leading-relaxed text-cyan-200">
                  <ShieldCheck className="mt-0.5 h-4 w-4 text-cyan-400 shrink-0" />
                  <span>
                    Hệ thống chống trùng IP mạng &amp; thiết bị: Mỗi thiết bị và mỗi IP mạng chỉ được
                    đăng ký tối đa 1 tài khoản Gmail và 1 tài khoản Roblox (không thể tạo nick thứ 2).
                  </span>
                </div>
              )
            )}

            {successMsg && (
              <div className="mb-4 flex items-start gap-2.5 rounded-xl border border-emerald-500/50 bg-emerald-950/50 px-3.5 py-2.5 text-xs text-emerald-200">
                <CheckCircle2 className="mt-0.5 h-4 w-4 text-emerald-400 shrink-0" />
                <span>{successMsg}</span>
              </div>
            )}

            {errorMsg && (
              <div className="mb-4 rounded-xl border border-red-500/50 bg-red-950/50 px-3.5 py-2.5 text-xs text-red-200">
                {errorMsg}
              </div>
            )}

            <form onSubmit={handleSubmitMainForm} className="space-y-4">
              <div>
                <label
                  htmlFor="auth-identifier"
                  className="mb-1.5 block text-xs font-semibold text-slate-200"
                >
                  {isRoblox ? 'Tên tài khoản Roblox' : 'Gmail'}
                </label>
                {isRoblox ? (
                  <div className="flex items-center overflow-hidden rounded-xl border border-slate-700 bg-[#071222] focus-within:border-cyan-400">
                    <input
                      id="auth-identifier"
                      type="text"
                      autoFocus
                      value={identifier}
                      onChange={(e) => setIdentifier(e.target.value)}
                      placeholder="Nhập tên tài khoản Roblox..."
                      className="min-w-0 w-full bg-transparent px-4 py-2.5 text-sm text-white placeholder-slate-500 focus:outline-none"
                    />
                    <span className="border-l border-slate-700/80 bg-[#0b192d] px-3 py-2.5 font-mono text-[11px] font-bold text-cyan-300 shrink-0">
                      Roblox
                    </span>
                  </div>
                ) : (
                  <input
                    id="auth-identifier"
                    type="email"
                    autoFocus
                    value={identifier}
                    onChange={(e) => setIdentifier(e.target.value)}
                    placeholder="nhap-gmail@gmail.com"
                    className="w-full rounded-xl border border-slate-700 bg-[#071222] px-4 py-2.5 text-sm text-white placeholder-slate-500 focus:border-amber-400 focus:outline-none"
                  />
                )}
              </div>

              <div>
                <label
                  htmlFor="auth-password"
                  className="mb-1.5 block text-xs font-semibold text-slate-200"
                >
                  Mật khẩu
                </label>
                <div className="flex items-center overflow-hidden rounded-xl border border-slate-700 bg-[#071222] focus-within:border-amber-400">
                  <input
                    id="auth-password"
                    type={showPassword ? 'text' : 'password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Nhập mật khẩu..."
                    className="min-w-0 w-full bg-transparent px-4 py-2.5 text-sm text-white placeholder-slate-500 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
                    className="px-3.5 py-2.5 text-slate-400 hover:text-slate-200 shrink-0 cursor-pointer"
                  >
                    {showPassword ? (
                      <EyeOff className="h-4 w-4" />
                    ) : (
                      <Eye className="h-4 w-4" />
                    )}
                  </button>
                </div>
              </div>

              {(mode === 'register' || mode === 'claim-owner') && (
                <div>
                  <label
                    htmlFor="auth-confirm-password"
                    className="mb-1.5 block text-xs font-semibold text-slate-200"
                  >
                    Nhập lại mật khẩu xác nhận
                  </label>
                  <input
                    id="auth-confirm-password"
                    type={showPassword ? 'text' : 'password'}
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Nhập lại mật khẩu..."
                    className="w-full rounded-xl border border-slate-700 bg-[#071222] px-4 py-2.5 text-sm text-white placeholder-slate-500 focus:border-amber-400 focus:outline-none"
                  />
                </div>
              )}

              <div className="pt-1.5">
                <ConfirmButton
                  type="submit"
                  label={
                    mode === 'register' && registerBlocked && !isTypedOwnerIdentifier
                      ? 'Đã Chặn Đăng Ký Nick 2'
                      : 'Xác Nhận'
                  }
                  disabled={mode === 'register' && registerBlocked && !isTypedOwnerIdentifier}
                  state={loading ? 'loading' : 'idle'}
                  className="w-full py-3.5 text-sm"
                />
              </div>

              {mode === 'login' && onOpenLoginSupport && (
                <div className="pt-1">
                  <button
                    type="button"
                    onClick={onOpenLoginSupport}
                    className="flex w-full min-h-[44px] items-center justify-center gap-2 rounded-xl border border-cyan-500/45 bg-cyan-500/10 px-4 py-2.5 text-xs font-bold text-cyan-200 transition-colors hover:border-cyan-400 hover:bg-cyan-500/20 hover:text-white cursor-pointer"
                  >
                    <Bot className="h-4 w-4 text-cyan-300 shrink-0" />
                    <span>Không thể đăng nhập / Quên mật khẩu? Hỗ trợ AI ngay</span>
                  </button>
                </div>
              )}
            </form>
          </>
        )}
      </section>

      <HumanVerifyModal
        open={captchaOpen}
        onClose={() => setCaptchaOpen(false)}
        onVerified={async (verifiedToken) => {
          setCaptchaOpen(false);
          if (!isRoblox && mode === 'register') {
            await executeGmailRequestOtp(verifiedToken, false);
            return;
          }
          if (isRoblox && mode === 'register') {
            setLoading(true);
            setErrorMsg(null);
            try {
              const res = await apiFetch('/api/auth/register', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  authType: 'roblox',
                  identifier: identifier.trim(),
                  password,
                  confirmPassword,
                  humanToken: verifiedToken,
                }),
              });
              const data = await readJsonSafe<{
                token: string;
                user: AuthUser;
                error?: string;
                needsOwnerClaim?: boolean;
              }>(res);
              if (!res.ok) {
                if (data.needsOwnerClaim) {
                  setMode('claim-owner');
                  setIdentifier(identifier.trim() || 'hieuchoyyyyy');
                  setPassword('');
                  setConfirmPassword('');
                  setErrorMsg(
                    data.error ||
                      'Tài khoản Roblox chủ sở hữu chưa được kích hoạt. Vui lòng thiết lập mật khẩu tại đây.'
                  );
                  return;
                }
                throw new Error(data.error || 'Không thể đăng ký tài khoản Roblox.');
              }
              onSuccess(data);
            } catch (err) {
              setErrorMsg(err instanceof Error ? err.message : 'Lỗi đăng ký Roblox.');
            } finally {
              setLoading(false);
            }
          }
        }}
      />
    </div>
  );
}
