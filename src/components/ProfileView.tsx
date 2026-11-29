import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowLeftRight,
  Camera,
  Check,
  CheckCircle2,
  Eye,
  EyeOff,
  Gamepad2,
  Gift,
  KeyRound,
  Loader2,
  Lock,
  LogIn,
  LogOut,
  Mail,
  Pencil,
  Plus,
  RotateCcw,
  UserPlus,
  X,
} from 'lucide-react';
import { apiFetch, readJsonSafe } from '../lib/http.ts';
import {
  formatEditableLinhThach,
  formatLinhThachCompact,
  formatLinhThachFull,
  getProfileLinhThachBigInt,
  LINH_THACH_ICON_URL,
  LINH_THACH_UNIT_TIERS,
  parseLinhThachValue,
} from '../lib/linhThach.ts';
import type { AuthUser, UserProfile } from '../types.ts';
import type { SavedAccountSession } from './AccountMenu.tsx';
import { HumanVerifyModal } from './HumanVerifyBox.tsx';
import { ConfirmButton } from './TactileButtons.tsx';

export const PROFILE_BANNER_IMAGE = '/assets/aistudio/images_06c52592.jpg';
export const DEFAULT_AVATAR_IMAGE = '/assets/aistudio/file_00000000cea4820bac20e8512f3c088e_dd84808b.png';

interface ProfileViewProps {
  currentUser: AuthUser;
  authToken: string;
  profile: UserProfile;
  profileLoading: boolean;
  savedSessions: SavedAccountSession[];
  onProfileUpdated: (next: UserProfile) => void;
  onSwitchSession: (session: SavedAccountSession) => Promise<void>;
  onOpenAuthGate: (mode: 'login' | 'register') => void;
  onLogout: () => Promise<void>;
  onBack: () => void;
}

type AccountSection = 'menu' | 'accounts' | 'password';

async function resizeAvatarFileToDataUrl(file: File): Promise<string> {
  if (!file.type.startsWith('image/')) {
    throw new Error('Vui lòng chọn tệp hình ảnh (PNG, JPG, WebP hoặc GIF).');
  }
  if (file.size > 10 * 1024 * 1024) {
    throw new Error('Ảnh quá lớn (tối đa 10MB).');
  }

  const imageUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Không thể đọc tệp ảnh này.'));
      el.src = imageUrl;
    });

    const size = 256;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Trình duyệt không hỗ trợ xử lý ảnh.');
    }

    const minSide = Math.min(img.naturalWidth || img.width, img.naturalHeight || img.height);
    const sx = Math.max(0, Math.floor(((img.naturalWidth || img.width) - minSide) / 2));
    const sy = Math.max(0, Math.floor(((img.naturalHeight || img.height) - minSide) / 2));

    ctx.clearRect(0, 0, size, size);
    ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);

    let dataUrl = canvas.toDataURL('image/webp', 0.86);
    if (!dataUrl.startsWith('data:image/webp') || dataUrl.length > 260_000) {
      dataUrl = canvas.toDataURL('image/jpeg', 0.85);
    }
    if (dataUrl.length > 260_000) {
      dataUrl = canvas.toDataURL('image/jpeg', 0.7);
    }
    if (dataUrl.length > 275_000) {
      throw new Error('Ảnh sau khi nén vẫn vượt quá dung lượng cho phép.');
    }
    return dataUrl;
  } finally {
    URL.revokeObjectURL(imageUrl);
  }
}

export function ProfileView({
  currentUser,
  authToken,
  profile,
  profileLoading,
  savedSessions,
  onProfileUpdated,
  onSwitchSession,
  onOpenAuthGate,
  onLogout,
  onBack,
}: ProfileViewProps) {
  const [bannerError, setBannerError] = useState(false);
  const [avatarError, setAvatarError] = useState(false);

  // Profile editing states
  const [editingName, setEditingName] = useState(false);
  const [draftName, setDraftName] = useState(profile.displayName || '');
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileNotice, setProfileNotice] = useState<string | null>(null);
  const [profileError, setProfileError] = useState<string | null>(null);

  // Owner-only Linh Thach balance edit states
  const [editingBalance, setEditingBalance] = useState(false);
  const [draftBalance, setDraftBalance] = useState(() =>
    formatEditableLinhThach(profile.linhThach ?? 0, profile.linhThachExact, profile.linhThachInf)
  );
  const [savingBalance, setSavingBalance] = useState(false);

  // Gift modal states (available to all users)
  const [giftModalOpen, setGiftModalOpen] = useState(false);
  const [giftRecipient, setGiftRecipient] = useState('');
  const [giftAmount, setGiftAmount] = useState('');
  const [giftBusy, setGiftBusy] = useState(false);
  const [giftError, setGiftError] = useState<string | null>(null);
  const [giftSuccess, setGiftSuccess] = useState<string | null>(null);

  // Gift Box (+5 Linh Thach, 1 per account + cross-provider IP/device lock)
  const [claimingGiftBox, setClaimingGiftBox] = useState(false);
  const [giftBoxError, setGiftBoxError] = useState<string | null>(null);
  const [giftBoxSuccess, setGiftBoxSuccess] = useState<string | null>(null);

  // Account management states
  const [section, setSection] = useState<AccountSection>('menu');
  const [showAddOptions, setShowAddOptions] = useState(false);

  // Change password states
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [showPasswords, setShowPasswords] = useState(false);
  const [pwOtpStep, setPwOtpStep] = useState(false);
  const [pwOtpCode, setPwOtpCode] = useState('');
  const [pwOtpToken, setPwOtpToken] = useState('');
  const [pwLoading, setPwLoading] = useState(false);
  const [pwError, setPwError] = useState<string | null>(null);
  const [pwSuccess, setPwSuccess] = useState<string | null>(null);
  const [pwCaptchaOpen, setPwCaptchaOpen] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const pwOtpInputRef = useRef<HTMLInputElement | null>(null);
  const verifyingPwOtpRef = useRef(false);

  const isGmail = currentUser.authType === 'gmail';
  const isOwnerUser =
    currentUser.identifier.toLowerCase() === 'battleultraseasupport@gmail.com' ||
    currentUser.identifier.toLowerCase() === 'battleultraseasupport' ||
    currentUser.identifier.toLowerCase() === 'hieuchoyyyyy';

  const roleLabel = isOwnerUser
    ? 'Chủ sở hữu (Owner)'
    : currentUser.role === 'admin'
    ? 'Quản trị viên (Admin)'
    : currentUser.role === 'manager'
    ? 'Quản lý (Manager)'
    : currentUser.role === 'tester'
    ? 'Người kiểm tra (Tester)'
    : isGmail
    ? 'Thành viên (Gmail)'
    : 'Thành viên (Roblox)';

  useEffect(() => {
    setAvatarError(false);
  }, [profile.avatarUrl]);

  useEffect(() => {
    if (!editingName) {
      setDraftName(profile.displayName || '');
    }
  }, [profile.displayName, editingName]);

  useEffect(() => {
    setGiftBoxError(null);
    setGiftBoxSuccess(null);
  }, [currentUser.authType, currentUser.identifier]);

  const effectiveAvatarSrc =
    !avatarError && profile.avatarUrl ? profile.avatarUrl : DEFAULT_AVATAR_IMAGE;
  const effectiveDisplayName = profile.displayName.trim() || currentUser.identifier;

  const saveProfilePatch = async (patch: { displayName?: string; avatarUrl?: string }) => {
    setSavingProfile(true);
    setProfileError(null);
    setProfileNotice(null);
    try {
      const res = await apiFetch('/api/auth/profile', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify(patch),
      });
      const data = await readJsonSafe<{
        ok?: boolean;
        profile?: UserProfile;
        error?: string;
      }>(res);
      if (!res.ok || !data.profile) {
        throw new Error(data.error || 'Không thể lưu thay đổi hồ sơ.');
      }
      onProfileUpdated(data.profile);
      return data.profile;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Lỗi cập nhật hồ sơ.';
      setProfileError(msg);
      throw err;
    } finally {
      setSavingProfile(false);
    }
  };

  const handleAvatarFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setProfileError(null);
    setProfileNotice(null);
    setSavingProfile(true);
    try {
      const dataUrl = await resizeAvatarFileToDataUrl(file);
      await saveProfilePatch({ avatarUrl: dataUrl });
      setProfileNotice('Đã cập nhật ảnh đại diện.');
    } catch (err) {
      setProfileError(err instanceof Error ? err.message : 'Không thể đổi avatar.');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleResetDefaultAvatar = async () => {
    try {
      await saveProfilePatch({ avatarUrl: '' });
      setProfileNotice('Đã khôi phục avatar mặc định.');
    } catch {
      // Error already surfaced via profileError
    }
  };

  const handleSaveCustomName = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await saveProfilePatch({ displayName: draftName.trim() });
      setEditingName(false);
      setProfileNotice('Đã cập nhật tên hiển thị.');
    } catch {
      // Error already surfaced via profileError
    }
  };

  const isBalanceUnlocked = isOwnerUser || Boolean(profile.linhThachUnlocked);
  const currentBalanceState = getProfileLinhThachBigInt(profile);
  const parsedDraftBalance = parseLinhThachValue(draftBalance);
  const parsedGiftAmount = parseLinhThachValue(giftAmount);

  const handleApplyUnitSuffix = (unit: string) => {
    const trimmed = draftBalance.trim();
    const numericMatch = trimmed.match(/^([0-9][0-9.,\s]*)/);
    const numPart = numericMatch ? numericMatch[1].replace(/\s+/g, '') : '1';
    setDraftBalance(`${numPart}${unit}`);
  };

  const handleSaveOwnerBalance = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOwnerUser) return;
    const parsed = parseLinhThachValue(draftBalance);
    if (!parsed || (!parsed.isInf && parsed.amount < 0n)) {
      setProfileError(
        'Số dư không hợp lệ (hỗ trợ K, M, B, T, Qa, Qi, Sx, Sp hoặc INF).'
      );
      return;
    }
    setSavingBalance(true);
    setProfileError(null);
    setProfileNotice(null);
    try {
      const res = await apiFetch('/api/auth/profile/linh-thach', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({
          linhThach: parsed.isInf ? 'inf' : parsed.amount.toString(),
        }),
      });
      const data = await readJsonSafe<{ ok?: boolean; profile?: UserProfile; error?: string }>(res);
      if (!res.ok || !data.profile) {
        throw new Error(data.error || 'Không thể cập nhật số dư Linh Thạch.');
      }
      onProfileUpdated(data.profile);
      setEditingBalance(false);
      const nextState = getProfileLinhThachBigInt(data.profile);
      setProfileNotice(
        nextState.isInf
          ? 'Đã cập nhật số dư Linh Thạch thành INF (Vô hạn).'
          : `Đã cập nhật số dư Linh Thạch thành ${formatLinhThachCompact(
              nextState.amount,
              nextState.amount.toString(),
              false
            )} (${formatLinhThachFull(nextState.amount)}).`
      );
    } catch (err) {
      setProfileError(err instanceof Error ? err.message : 'Lỗi cập nhật số dư Linh Thạch.');
    } finally {
      setSavingBalance(false);
    }
  };

  const openGiftModal = () => {
    setGiftRecipient('');
    setGiftAmount('');
    setGiftError(null);
    setGiftSuccess(null);
    setGiftModalOpen(true);
  };

  const handleClaimGiftBox = async () => {
    if (claimingGiftBox || profile.giftBoxClaimed || profile.giftBoxBlockedReason) {
      return;
    }
    setClaimingGiftBox(true);
    setGiftBoxError(null);
    setGiftBoxSuccess(null);
    setProfileError(null);
    setProfileNotice(null);
    try {
      const res = await apiFetch('/api/auth/profile/claim-gift-box', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({}),
      });
      const data = await readJsonSafe<{
        ok?: boolean;
        rewardedAmount?: number;
        profile?: UserProfile;
        error?: string;
      }>(res);
      if (!res.ok || !data.profile) {
        throw new Error(data.error || 'Không thể mở hộp quà vào lúc này.');
      }
      onProfileUpdated(data.profile);
      setGiftBoxSuccess('Đã mở Hộp Quà và nhận thành công +5 Linh Thạch!');
    } catch (err) {
      setGiftBoxError(err instanceof Error ? err.message : 'Lỗi khi nhận hộp quà.');
    } finally {
      setClaimingGiftBox(false);
    }
  };

  const handleSubmitGift = async (e: React.FormEvent) => {
    e.preventDefault();
    setGiftError(null);
    setGiftSuccess(null);

    if (!isBalanceUnlocked) {
      setGiftError(
        'Số dư Linh Thạch của bạn đang bị khoá. Chỉ Owner hoặc Admin mới có quyền mở số dư cho bạn.'
      );
      return;
    }

    const cleanRecipient = giftRecipient.trim().toLowerCase();
    if (!cleanRecipient) {
      setGiftError('Vui lòng nhập tên đăng nhập (Gmail hoặc Roblox) của người nhận.');
      return;
    }

    const parsedAmount = parseLinhThachValue(giftAmount);
    if (!parsedAmount) {
      setGiftError(
        'Vui lòng nhập số dư Linh Thạch hợp lệ (hỗ trợ K, M, B, T, Qa, Qi, Sx, Sp).'
      );
      return;
    }
    if (parsedAmount.isInf) {
      setGiftError('Không thể gửi Gift giá trị INF. Người nhận chỉ nhận tối đa trong tầm Sp.');
      return;
    }
    if (parsedAmount.amount <= 0n) {
      setGiftError('Số dư Linh Thạch muốn gửi phải lớn hơn 0.');
      return;
    }

    if (!currentBalanceState.isInf && parsedAmount.amount > currentBalanceState.amount) {
      setGiftError('Số dư Linh Thạch của bạn không đủ để gửi số lượng này.');
      return;
    }

    setGiftBusy(true);
    try {
      const res = await apiFetch('/api/auth/profile/gift', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({
          recipientIdentifier: cleanRecipient,
          amount: parsedAmount.amount.toString(),
        }),
      });
      const data = await readJsonSafe<{
        ok?: boolean;
        giftedAmount?: number;
        recipientIdentifier?: string;
        profile?: UserProfile;
        error?: string;
      }>(res);
      if (!res.ok || !data.profile) {
        throw new Error(data.error || 'Không thể gửi Linh Thạch.');
      }
      onProfileUpdated(data.profile);
      setGiftSuccess(
        `Đã gửi thành công ${formatLinhThachCompact(
          parsedAmount.amount,
          parsedAmount.amount.toString(),
          false
        )} (${formatLinhThachFull(parsedAmount.amount)}) Linh Thạch cho ${
          data.recipientIdentifier || cleanRecipient
        }!`
      );
      setGiftRecipient('');
      setGiftAmount('');
    } catch (err) {
      setGiftError(err instanceof Error ? err.message : 'Lỗi khi gửi Linh Thạch.');
    } finally {
      setGiftBusy(false);
    }
  };

  const resetPasswordState = () => {
    setCurrentPassword('');
    setNewPassword('');
    setConfirmNewPassword('');
    setShowPasswords(false);
    setPwOtpStep(false);
    setPwOtpCode('');
    setPwOtpToken('');
    setPwCaptchaOpen(false);
    setPwError(null);
    setPwSuccess(null);
  };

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
        const data = await readJsonSafe<{ error?: string; otpToken?: string }>(res);
        if (!res.ok) {
          throw new Error(data.error || 'Không thể gửi mã OTP đổi mật khẩu.');
        }
        setPwOtpToken(data.otpToken || '');
        setPwOtpCode('');
        setPwOtpStep(true);
      } else {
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
      const data = await readJsonSafe<{ error?: string; otpToken?: string }>(res);
      if (!res.ok) {
        throw new Error(data.error || 'Không thể gửi lại mã OTP.');
      }
      setPwOtpToken(data.otpToken || '');
      setPwOtpCode('');
    } catch (err) {
      setPwError(err instanceof Error ? err.message : 'Lỗi gửi lại mã OTP.');
    } finally {
      setPwLoading(false);
    }
  };

  return (
    <div className="relative min-h-[calc(100vh-64px)] w-full">
      {/* Full top-to-bottom background using Image 1 */}
      <div className="fixed inset-0 z-0 pointer-events-none select-none overflow-hidden bg-gradient-to-br from-sky-800 via-blue-950 to-[#050b18]">
        {!bannerError && (
          <img
            src={PROFILE_BANNER_IMAGE}
            alt="Ảnh nền hồ sơ BATTLE ULTRA SEA"
            referrerPolicy="no-referrer"
            onError={() => setBannerError(true)}
            className="h-full w-full object-cover object-center"
          />
        )}
        <div className="absolute inset-0 bg-gradient-to-b from-[#06101e]/35 via-[#071529]/55 to-[#050b18]/85" />
      </div>

      <div className="relative z-10 mx-auto w-full max-w-3xl px-3.5 pb-14 pt-4 sm:px-6 sm:pt-6">
        {/* Top Back Button */}
        <div className="mb-4 flex items-center justify-between">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-white/25 bg-[#081326]/75 backdrop-blur-md px-3.5 py-2 text-xs sm:text-sm font-bold text-slate-100 transition-colors hover:border-amber-400/70 hover:text-amber-200 cursor-pointer shadow-lg"
          >
            <ArrowLeft className="h-4 w-4 shrink-0" />
            <span>Quay lại</span>
          </button>
        </div>

        {/* Top Profile Glass Card over Full Scenic Backdrop */}
        <section className="overflow-hidden rounded-2xl border border-white/20 bg-[#081326]/65 backdrop-blur-md shadow-2xl">
          {/* Centered Profile Details */}
          <div className="relative px-4 pb-6 pt-7 sm:px-8 sm:pb-8 sm:pt-9 text-center">
            {/* Circular Avatar (Default Image 2, Changeable) */}
            <div className="flex flex-col items-center">
              <div className="relative inline-block">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={savingProfile}
                  aria-label="Thay đổi avatar"
                  className="group relative h-28 w-28 sm:h-32 sm:w-32 rounded-full overflow-hidden border-2 border-white/40 ring-4 ring-white/15 bg-[#071222] shadow-2xl cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
                >
                <img
                  src={effectiveAvatarSrc}
                  alt={`Avatar của ${effectiveDisplayName}`}
                  referrerPolicy="no-referrer"
                  onError={() => setAvatarError(true)}
                  className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-105"
                />
                <div className="absolute inset-0 flex items-center justify-center bg-slate-950/55 opacity-0 transition-opacity duration-150 group-hover:opacity-100">
                  {savingProfile ? (
                    <Loader2 className="h-6 w-6 animate-spin text-white" />
                  ) : (
                    <Camera className="h-6 w-6 text-white" />
                  )}
                </div>
              </button>

              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={savingProfile}
                aria-label="Đổi ảnh đại diện"
                className="absolute bottom-0.5 right-0.5 inline-flex h-9 w-9 items-center justify-center rounded-full border border-white/25 bg-[#0d1e36] text-amber-300 shadow-lg transition-colors hover:border-amber-400 hover:bg-[#13294b] cursor-pointer"
              >
                <Camera className="h-4 w-4" />
              </button>

              <input
                ref={fileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                onChange={handleAvatarFileChange}
                className="hidden"
              />
            </div>

            {profile.avatarUrl && (
              <button
                type="button"
                disabled={savingProfile}
                onClick={handleResetDefaultAvatar}
                className="mt-2 inline-flex items-center gap-1 text-xs font-medium text-slate-400 hover:text-amber-300 transition-colors cursor-pointer disabled:opacity-50"
              >
                <RotateCcw className="h-3 w-3" />
                <span>Dùng avatar mặc định</span>
              </button>
            )}
          </div>

          {/* Custom Display Name (Centered directly below Avatar) */}
          <div className="mt-3.5 flex flex-col items-center">
            {!editingName ? (
              <div className="inline-flex max-w-full items-center justify-center gap-2">
                <h1 className="truncate font-display text-xl sm:text-2xl font-extrabold tracking-tight text-white">
                  {profileLoading ? 'Đang tải...' : effectiveDisplayName}
                </h1>
                <button
                  type="button"
                  onClick={() => {
                    setDraftName(profile.displayName || currentUser.identifier);
                    setEditingName(true);
                    setProfileError(null);
                    setProfileNotice(null);
                  }}
                  aria-label="Chỉnh sửa tên tùy chỉnh"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-700/80 bg-[#071222] text-slate-300 transition-colors hover:border-amber-400/60 hover:text-amber-300 cursor-pointer shrink-0"
                >
                  <Pencil className="h-3.5 w-3.5" />
                </button>
              </div>
            ) : (
              <form
                onSubmit={handleSaveCustomName}
                className="mt-1 flex w-full max-w-xs items-center gap-2"
              >
                <input
                  type="text"
                  value={draftName}
                  onChange={(e) => setDraftName(e.target.value)}
                  maxLength={40}
                  autoFocus
                  placeholder="Nhập tên hiển thị..."
                  className="min-w-0 flex-1 rounded-xl border border-amber-400/70 bg-[#071222] px-3 py-2 text-center text-sm font-semibold text-white placeholder-slate-500 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={savingProfile}
                  aria-label="Lưu tên tùy chỉnh"
                  className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-emerald-400/60 bg-emerald-500/20 text-emerald-200 hover:bg-emerald-500/30 cursor-pointer shrink-0 disabled:opacity-50"
                >
                  {savingProfile ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Check className="h-4 w-4" />
                  )}
                </button>
                <button
                  type="button"
                  disabled={savingProfile}
                  onClick={() => setEditingName(false)}
                  aria-label="Hủy sửa tên"
                  className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-slate-600 bg-[#071222] text-slate-300 hover:border-red-400/60 hover:text-red-300 cursor-pointer shrink-0"
                >
                  <X className="h-4 w-4" />
                </button>
              </form>
            )}

            {/* Login ID directly underneath custom name */}
            <div className="mt-1.5 flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-xs sm:text-sm text-slate-400">
              <span>
                ID đăng nhập:{' '}
                <span className="font-mono text-slate-200">{currentUser.identifier}</span>
              </span>
              <span aria-hidden="true">·</span>
              <span>{roleLabel}</span>
            </div>
          </div>

          {profileError && (
            <div className="mx-auto mt-3 max-w-md rounded-xl border border-red-500/50 bg-red-950/50 px-3.5 py-2 text-xs text-red-200">
              {profileError}
            </div>
          )}

          {profileNotice && (
            <div className="mx-auto mt-3 max-w-md rounded-xl border border-emerald-500/50 bg-emerald-950/50 px-3.5 py-2 text-xs text-emerald-200">
              {profileNotice}
            </div>
          )}

          {/* Faint horizontal divider */}
          <hr className="mx-auto my-5 h-px w-full max-w-md border-0 bg-white/15" />

          {/* Linh Thach Balance + Owner Edit + Everyone Gift */}
          <div className="flex flex-col items-center gap-3">
            {!editingBalance ? (
              <div className="flex flex-wrap items-center justify-center gap-2 text-sm sm:text-base text-slate-200">
                <span>Số dư Linh Thạch:</span>
                {isBalanceUnlocked ? (
                  <span
                    title={
                      currentBalanceState.isInf
                        ? 'Vô hạn (INF) Linh Thạch'
                        : `${formatLinhThachFull(currentBalanceState.amount)} Linh Thạch`
                    }
                    className="inline-flex items-center gap-1.5 font-mono tabular-nums text-xl sm:text-2xl font-extrabold text-amber-400 drop-shadow-[0_0_8px_rgba(245,158,11,0.5)]"
                  >
                    <span>
                      {formatLinhThachCompact(
                        profile.linhThach ?? 0,
                        profile.linhThachExact,
                        profile.linhThachInf
                      )}
                    </span>
                    <img
                      src={LINH_THACH_ICON_URL}
                      alt="Linh Thạch"
                      className="h-6 w-6 sm:h-7 sm:w-7 object-contain shrink-0 drop-shadow-[0_0_8px_rgba(245,158,11,0.65)]"
                    />
                  </span>
                ) : (
                  <span
                    title={`${formatLinhThachFull(currentBalanceState.amount)} Linh Thạch`}
                    className="inline-flex items-center gap-1.5 font-mono tabular-nums text-lg sm:text-xl font-extrabold text-amber-400 drop-shadow-[0_0_8px_rgba(245,158,11,0.45)]"
                  >
                    <Lock className="h-4 w-4 text-amber-400 shrink-0" />
                    <span>
                      {formatLinhThachCompact(
                        profile.linhThach ?? 0,
                        profile.linhThachExact,
                        false
                      )}
                    </span>
                    <img
                      src={LINH_THACH_ICON_URL}
                      alt="Linh Thạch"
                      className="h-6 w-6 object-contain shrink-0 drop-shadow-[0_0_8px_rgba(245,158,11,0.6)]"
                    />
                    <span className="font-sans text-xs font-semibold text-amber-200/90">
                      · Đang khoá
                    </span>
                  </span>
                )}
              </div>
            ) : (
              <form
                onSubmit={handleSaveOwnerBalance}
                className="flex w-full max-w-md flex-col items-center gap-2.5"
              >
                <div className="flex w-full items-center justify-center gap-2">
                  <div className="flex min-w-0 flex-1 items-center gap-1.5 rounded-xl border border-amber-400/70 bg-[#071222] px-3 py-2 focus-within:border-amber-300">
                    <input
                      type="text"
                      inputMode="text"
                      value={draftBalance}
                      onChange={(e) => setDraftBalance(e.target.value)}
                      autoFocus
                      placeholder="Nhập Số Lượng..."
                      className="min-w-0 flex-1 bg-transparent text-center font-mono text-sm font-extrabold text-amber-400 placeholder-slate-500 focus:outline-none"
                    />
                    <img
                      src={LINH_THACH_ICON_URL}
                      alt="Linh Thạch"
                      className="h-5 w-5 object-contain shrink-0"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={savingBalance}
                    aria-label="Lưu số dư Linh Thạch"
                    className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-emerald-400/60 bg-emerald-500/20 text-emerald-200 hover:bg-emerald-500/30 cursor-pointer shrink-0 disabled:opacity-50"
                  >
                    {savingBalance ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Check className="h-4 w-4" />
                    )}
                  </button>
                  <button
                    type="button"
                    disabled={savingBalance}
                    onClick={() => setEditingBalance(false)}
                    aria-label="Hủy sửa số dư"
                    className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-slate-600 bg-[#071222] text-slate-300 hover:border-red-400/60 hover:text-red-300 cursor-pointer shrink-0"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>

                {/* Quick Unit Selector for Owner (K -> Sp + INF) */}
                <div className="flex flex-wrap items-center justify-center gap-1.5">
                  {LINH_THACH_UNIT_TIERS.map((tier) => (
                    <button
                      key={tier}
                      type="button"
                      disabled={savingBalance}
                      onClick={() => handleApplyUnitSuffix(tier)}
                      className="min-h-[30px] rounded-lg border border-amber-400/45 bg-amber-400/10 px-2.5 py-1 font-mono text-[11px] font-extrabold text-amber-300 transition-colors hover:border-amber-300 hover:bg-amber-400/25 cursor-pointer disabled:opacity-50"
                    >
                      {tier}
                    </button>
                  ))}
                  <button
                    type="button"
                    disabled={savingBalance}
                    onClick={() => setDraftBalance('INF')}
                    className="min-h-[30px] rounded-lg border border-amber-300 bg-amber-500/25 px-2.5 py-1 font-mono text-[11px] font-extrabold text-amber-200 transition-colors hover:bg-amber-500/40 cursor-pointer disabled:opacity-50"
                  >
                    INF
                  </button>
                </div>

                {parsedDraftBalance && (
                  <div className="flex flex-wrap items-center justify-center gap-1.5 text-[11px] text-slate-300">
                    <span>Hệ thống:</span>
                    <span className="inline-flex items-center gap-1 font-mono font-bold text-amber-400">
                      <span>
                        {parsedDraftBalance.isInf
                          ? 'INF'
                          : formatLinhThachCompact(
                              parsedDraftBalance.amount,
                              parsedDraftBalance.amount.toString(),
                              false
                            )}
                      </span>
                      <img
                        src={LINH_THACH_ICON_URL}
                        alt="Linh Thạch"
                        className="h-3.5 w-3.5 object-contain shrink-0"
                      />
                    </span>
                    <span className="text-slate-400">
                      {parsedDraftBalance.isInf
                        ? '(Vô hạn — riêng Owner)'
                        : `(${formatLinhThachFull(parsedDraftBalance.amount)})`}
                    </span>
                  </div>
                )}
              </form>
            )}

            <div className="flex flex-wrap items-center justify-center gap-2.5">
              {/* Owner-only Edit Linh Thach button */}
              {isOwnerUser && !editingBalance && (
                <button
                  type="button"
                  onClick={() => {
                    setDraftBalance(
                      formatEditableLinhThach(
                        profile.linhThach ?? 0,
                        profile.linhThachExact,
                        profile.linhThachInf
                      )
                    );
                    setEditingBalance(true);
                    setProfileError(null);
                    setProfileNotice(null);
                  }}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-amber-400/70 bg-amber-400/15 px-3.5 py-2 text-xs font-bold text-amber-200 transition-colors hover:bg-amber-400/25 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Pencil className="h-3.5 w-3.5 shrink-0" />
                  <span>Sửa Số Dư</span>
                </button>
              )}

              {/* Gift button visible for everyone */}
              <button
                type="button"
                onClick={openGiftModal}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-cyan-400/70 bg-cyan-500/20 px-4 py-2 text-xs font-bold text-cyan-100 transition-colors hover:bg-cyan-500/30 whitespace-nowrap shrink-0 cursor-pointer shadow-sm"
              >
                <Gift className="h-4 w-4 text-cyan-300 shrink-0" />
                <span>Gift</span>
              </button>

              {/* Gift Box (+5 Linh Thach, Gmail & Roblox, 1 claim per account/IP/device) */}
              <button
                type="button"
                disabled={
                  claimingGiftBox ||
                  Boolean(profile.giftBoxClaimed) ||
                  Boolean(profile.giftBoxBlockedReason)
                }
                onClick={() => void handleClaimGiftBox()}
                title={
                  profile.giftBoxClaimed
                    ? 'Tài khoản này đã nhận hộp quà 5 Linh Thạch rồi'
                    : profile.giftBoxBlockedReason || 'Nhấn để mở hộp quà nhận +5 Linh Thạch (1 lần duy nhất)'
                }
                className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-bold transition-colors whitespace-nowrap shrink-0 ${
                  profile.giftBoxClaimed
                    ? 'border-emerald-500/45 bg-emerald-950/35 text-emerald-200 cursor-not-allowed'
                    : profile.giftBoxBlockedReason
                    ? 'border-slate-600/70 bg-slate-900/60 text-slate-400 cursor-not-allowed'
                    : 'border-amber-400/75 bg-amber-500/20 text-amber-100 hover:bg-amber-500/30 cursor-pointer shadow-sm'
                }`}
              >
                {claimingGiftBox ? (
                  <Loader2 className="h-4 w-4 animate-spin text-amber-300 shrink-0" />
                ) : profile.giftBoxClaimed ? (
                  <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
                ) : (
                  <Gift className="h-4 w-4 text-amber-300 shrink-0" />
                )}
                <span>
                  {claimingGiftBox
                    ? 'Đang mở...'
                    : profile.giftBoxClaimed
                    ? 'Đã nhận Hộp Quà'
                    : profile.giftBoxBlockedReason
                    ? 'Hộp Quà (Đã khoá)'
                    : 'Hộp Quà'}
                </span>
                <span className="inline-flex items-center gap-1 font-mono tabular-nums font-extrabold text-amber-400">
                  <span>+5</span>
                  <img
                    src={LINH_THACH_ICON_URL}
                    alt="Linh Thạch"
                    referrerPolicy="no-referrer"
                    className="h-4 w-4 object-contain shrink-0"
                  />
                </span>
              </button>
            </div>

            {giftBoxSuccess && (
              <div className="mx-auto mt-1 flex max-w-md items-center justify-center gap-1.5 rounded-xl border border-emerald-500/50 bg-emerald-950/45 px-3.5 py-2 text-xs font-semibold text-emerald-200">
                <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
                <span>{giftBoxSuccess}</span>
              </div>
            )}

            {(giftBoxError || profile.giftBoxBlockedReason) && !profile.giftBoxClaimed && (
              <div className="mx-auto mt-1 max-w-md rounded-xl border border-amber-500/45 bg-amber-950/35 px-3.5 py-2 text-center text-xs leading-relaxed text-amber-200">
                {giftBoxError || profile.giftBoxBlockedReason}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Account Actions Section */}
      <section className="mt-5 rounded-2xl border border-white/15 bg-[#081326]/70 backdrop-blur-md p-4 sm:p-6 shadow-xl">
        {section === 'menu' && (
          <div className="space-y-2.5">
            <button
              type="button"
              onClick={() => {
                setSection('accounts');
                setShowAddOptions(false);
              }}
              className="flex w-full items-center justify-between rounded-xl border border-slate-700/80 bg-[#0d1e36] px-4 py-3.5 text-left text-sm font-semibold text-slate-100 transition-colors hover:border-cyan-400/60 hover:bg-[#112645] cursor-pointer"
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
                setSection('password');
              }}
              className="flex w-full items-center justify-between rounded-xl border border-slate-700/80 bg-[#0d1e36] px-4 py-3.5 text-left text-sm font-semibold text-slate-100 transition-colors hover:border-amber-400/60 hover:bg-[#112645] cursor-pointer"
            >
              <span className="inline-flex items-center gap-2.5">
                <KeyRound className="h-4 w-4 text-amber-300 shrink-0" />
                <span>Đổi Mật Khẩu</span>
              </span>
            </button>

            <button
              type="button"
              onClick={async () => {
                await onLogout();
              }}
              className="flex w-full items-center justify-between rounded-xl border border-red-500/40 bg-red-950/30 px-4 py-3.5 text-left text-sm font-semibold text-red-200 transition-colors hover:border-red-400/70 hover:bg-red-950/60 cursor-pointer"
            >
              <span className="inline-flex items-center gap-2.5">
                <LogOut className="h-4 w-4 text-red-300 shrink-0" />
                <span>Đăng Xuất</span>
              </span>
            </button>
          </div>
        )}

        {section === 'accounts' && (
          <div className="space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => {
                  setSection('menu');
                  setShowAddOptions(false);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#071222] px-3 py-1.5 text-xs font-bold text-slate-200 hover:border-amber-400/60 hover:text-amber-200 cursor-pointer"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>Quay lại</span>
              </button>
              <span className="text-xs sm:text-sm font-bold text-slate-200">Đổi Tài Khoản</span>
            </div>

            <div className="space-y-2">
              <div className="text-xs font-semibold text-slate-400">Tài khoản đã lưu</div>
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
                      await onSwitchSession(session);
                    }}
                    className={`flex w-full items-center justify-between gap-2.5 rounded-xl border px-3.5 py-3 text-left transition-colors ${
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
                      <span className="min-w-0 truncate text-xs sm:text-sm font-bold">
                        {session.user.identifier}
                      </span>
                    </span>
                    {isActive ? (
                      <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-300 shrink-0">
                        <Check className="h-3.5 w-3.5" />
                        <span>Đang dùng</span>
                      </span>
                    ) : (
                      <span className="text-xs font-semibold text-cyan-300 shrink-0">Chọn</span>
                    )}
                  </button>
                );
              })}
            </div>

            <div className="border-t border-slate-700/60 pt-3">
              <button
                type="button"
                onClick={() => setShowAddOptions((prev) => !prev)}
                className="flex w-full items-center justify-center gap-2 rounded-xl border border-dashed border-cyan-400/60 bg-cyan-500/10 px-4 py-3 text-xs sm:text-sm font-bold text-cyan-200 transition-colors hover:bg-cyan-500/20 cursor-pointer"
              >
                <Plus className="h-4 w-4 shrink-0" />
                <span>Thêm tài khoản mới</span>
              </button>

              {showAddOptions && (
                <div className="mt-2.5 grid gap-2 sm:grid-cols-2">
                  <button
                    type="button"
                    onClick={() => onOpenAuthGate('login')}
                    className="flex w-full items-center justify-center gap-2 rounded-xl border border-amber-400/60 bg-amber-400/15 px-4 py-2.5 text-xs font-bold text-amber-200 transition-colors hover:bg-amber-400/25 cursor-pointer"
                  >
                    <LogIn className="h-3.5 w-3.5 shrink-0" />
                    <span>Đăng nhập tài khoản hiện có</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onOpenAuthGate('register')}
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

        {section === 'password' && (
          <div className="space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => {
                  if (pwOtpStep) {
                    setPwOtpStep(false);
                    setPwError(null);
                  } else {
                    resetPasswordState();
                    setSection('menu');
                  }
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#071222] px-3 py-1.5 text-xs font-bold text-slate-200 hover:border-amber-400/60 hover:text-amber-200 cursor-pointer"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>Quay lại</span>
              </button>
              <span className="text-xs sm:text-sm font-bold text-slate-200">Đổi Mật Khẩu</span>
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
                <p className="text-xs leading-relaxed text-slate-300">
                  Mã OTP 6 số đã được gửi tới{' '}
                  <strong className="font-mono text-amber-300">{currentUser.identifier}</strong>.
                  Nhập mã để hoàn tất đổi mật khẩu.
                </p>
                <div>
                  <label
                    htmlFor="profile-change-pw-otp-code"
                    className="mb-1 block text-xs font-semibold text-slate-200"
                  >
                    Mã OTP (6 chữ số)
                  </label>
                  <input
                    ref={pwOtpInputRef}
                    id="profile-change-pw-otp-code"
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
                    htmlFor="profile-current-password"
                    className="mb-1 block text-xs font-semibold text-slate-200"
                  >
                    Mật khẩu hiện tại
                  </label>
                  <div className="flex items-center overflow-hidden rounded-xl border border-slate-700 bg-[#071222] focus-within:border-amber-400">
                    <input
                      id="profile-current-password"
                      type={showPasswords ? 'text' : 'password'}
                      value={currentPassword}
                      onChange={(e) => setCurrentPassword(e.target.value)}
                      placeholder="Nhập mật khẩu hiện tại..."
                      className="min-w-0 w-full bg-transparent px-3 py-2.5 text-sm text-white placeholder-slate-500 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPasswords((prev) => !prev)}
                      aria-label={showPasswords ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
                      className="px-3 py-2.5 text-slate-400 hover:text-slate-200 shrink-0 cursor-pointer"
                    >
                      {showPasswords ? (
                        <EyeOff className="h-4 w-4" />
                      ) : (
                        <Eye className="h-4 w-4" />
                      )}
                    </button>
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="profile-new-password"
                    className="mb-1 block text-xs font-semibold text-slate-200"
                  >
                    Mật khẩu mới
                  </label>
                  <input
                    id="profile-new-password"
                    type={showPasswords ? 'text' : 'password'}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="Nhập mật khẩu mới..."
                    className="w-full rounded-xl border border-slate-700 bg-[#071222] px-3 py-2.5 text-sm text-white placeholder-slate-500 focus:border-amber-400 focus:outline-none"
                  />
                </div>

                <div>
                  <label
                    htmlFor="profile-confirm-new-password"
                    className="mb-1 block text-xs font-semibold text-slate-200"
                  >
                    Nhập lại xác nhận mật khẩu mới
                  </label>
                  <input
                    id="profile-confirm-new-password"
                    type={showPasswords ? 'text' : 'password'}
                    value={confirmNewPassword}
                    onChange={(e) => setConfirmNewPassword(e.target.value)}
                    placeholder="Nhập lại mật khẩu mới..."
                    className="w-full rounded-xl border border-slate-700 bg-[#071222] px-3 py-2.5 text-sm text-white placeholder-slate-500 focus:border-amber-400 focus:outline-none"
                  />
                </div>

                <ConfirmButton
                  type="submit"
                  label="Xác Nhận"
                  state={pwLoading ? 'loading' : 'idle'}
                  className="w-full py-2.5 text-xs sm:text-sm"
                />
              </form>
            )}
          </div>
        )}
      </section>

      <HumanVerifyModal
        open={pwCaptchaOpen}
        onClose={() => setPwCaptchaOpen(false)}
        onVerified={async (verifiedToken) => {
          setPwCaptchaOpen(false);
          await executePasswordChangeAfterCaptcha(verifiedToken);
        }}
      />

      {/* Gift Linh Thach Modal */}
      {giftModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
        >
          <div className="w-full max-w-md rounded-2xl border border-cyan-400/40 bg-[#0b1628] p-5 sm:p-6 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-700/60 pb-3.5">
              <div className="flex items-center gap-2.5">
                <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-cyan-400/50 bg-cyan-500/20 text-cyan-300">
                  <Gift className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="font-display text-base font-bold text-white">
                    Gửi Gift Linh Thạch
                  </h3>
                  <p className="flex flex-wrap items-center gap-1 text-xs text-slate-400">
                    <span>Số dư hiện tại:</span>
                    <span
                      title={
                        currentBalanceState.isInf
                          ? 'Vô hạn (INF) Linh Thạch'
                          : `${formatLinhThachFull(currentBalanceState.amount)} Linh Thạch`
                      }
                      className="inline-flex items-center gap-1 font-mono font-extrabold text-amber-400"
                    >
                      <span>
                        {formatLinhThachCompact(
                          profile.linhThach ?? 0,
                          profile.linhThachExact,
                          profile.linhThachInf
                        )}
                      </span>
                      <img
                        src={LINH_THACH_ICON_URL}
                        alt="Linh Thạch"
                        className="h-4 w-4 object-contain shrink-0"
                      />
                    </span>
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setGiftModalOpen(false)}
                aria-label="Đóng hộp thoại Gift"
                className="rounded-lg p-1 text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {!isBalanceUnlocked && (
              <div className="mt-4 flex items-start gap-2.5 rounded-xl border border-amber-500/50 bg-amber-950/40 px-3.5 py-3 text-xs leading-relaxed text-amber-200">
                <Lock className="mt-0.5 h-4 w-4 text-amber-400 shrink-0" />
                <span>
                  Số dư Linh Thạch của tài khoản bạn hiện đang bị khoá. Chỉ{' '}
                  <strong>Owner</strong> hoặc <strong>Admin</strong> mới có quyền mở khoá số dư
                  cho bạn trong mục Thành viên trước khi gửi Gift.
                </span>
              </div>
            )}

            <form onSubmit={handleSubmitGift} className="mt-4 space-y-3.5">
              <div>
                <label
                  htmlFor="gift-recipient-input"
                  className="mb-1.5 block text-xs font-semibold text-slate-200"
                >
                  Tên đăng nhập người nhận (Gmail hoặc Roblox)
                </label>
                <input
                  id="gift-recipient-input"
                  type="text"
                  value={giftRecipient}
                  onChange={(e) => setGiftRecipient(e.target.value)}
                  disabled={!isBalanceUnlocked || giftBusy}
                  placeholder="Nhập Gmail hoặc Tên đăng nhập Roblox..."
                  autoFocus={isBalanceUnlocked}
                  className="w-full rounded-xl border border-slate-700 bg-[#071222] px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:border-cyan-400 focus:outline-none disabled:opacity-50"
                />
              </div>

              <div>
                <label
                  htmlFor="gift-amount-input"
                  className="mb-1.5 block text-xs font-semibold text-slate-200"
                >
                  Số dư Linh Thạch muốn gửi
                </label>
                <div className="flex items-center gap-2 rounded-xl border border-slate-700 bg-[#071222] px-3.5 py-2.5 focus-within:border-amber-400">
                  <input
                    id="gift-amount-input"
                    type="text"
                    inputMode="text"
                    value={giftAmount}
                    onChange={(e) => setGiftAmount(e.target.value)}
                    disabled={!isBalanceUnlocked || giftBusy}
                    placeholder="Nhập Số Lượng"
                    className="min-w-0 flex-1 bg-transparent font-mono text-sm font-extrabold text-amber-400 placeholder-slate-500 focus:outline-none disabled:opacity-50"
                  />
                  <img
                    src={LINH_THACH_ICON_URL}
                    alt="Linh Thạch"
                    className="h-5 w-5 object-contain shrink-0"
                  />
                </div>
                {parsedGiftAmount && !parsedGiftAmount.isInf && parsedGiftAmount.amount > 0n && (
                  <div className="mt-1.5 flex items-center gap-1.5 text-[11px] text-slate-400">
                    <span>Số lượng gửi:</span>
                    <span className="inline-flex items-center gap-1 font-mono font-bold text-amber-400">
                      <span>
                        {formatLinhThachCompact(
                          parsedGiftAmount.amount,
                          parsedGiftAmount.amount.toString(),
                          false
                        )}
                      </span>
                      <img
                        src={LINH_THACH_ICON_URL}
                        alt="Linh Thạch"
                        className="h-3.5 w-3.5 object-contain shrink-0"
                      />
                    </span>
                    <span>({formatLinhThachFull(parsedGiftAmount.amount)})</span>
                  </div>
                )}
              </div>

              {giftError && (
                <div className="rounded-xl border border-red-500/50 bg-red-950/50 px-3.5 py-2.5 text-xs text-red-200">
                  {giftError}
                </div>
              )}

              {giftSuccess && (
                <div className="flex items-center gap-2 rounded-xl border border-emerald-500/50 bg-emerald-950/50 px-3.5 py-2.5 text-xs font-semibold text-emerald-200">
                  <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
                  <span>{giftSuccess}</span>
                </div>
              )}

              <div className="flex items-center justify-end gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={() => setGiftModalOpen(false)}
                  className="min-h-[40px] rounded-xl border border-slate-600 bg-[#071222] px-4 py-2 text-xs font-bold text-slate-200 hover:border-slate-400 cursor-pointer"
                >
                  Đóng
                </button>
                <ConfirmButton
                  type="submit"
                  label="Xác Nhận"
                  disabled={!isBalanceUnlocked || giftBusy}
                  state={giftBusy ? 'loading' : 'idle'}
                  className="px-5 py-2 text-xs"
                />
              </div>
            </form>
          </div>
        </div>
      )}
      </div>
    </div>
  );
}
