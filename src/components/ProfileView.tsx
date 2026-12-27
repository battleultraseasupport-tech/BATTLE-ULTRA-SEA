import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowLeft,
  ArrowLeftRight,
  ArrowUpRight,
  Camera,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  CreditCard,
  Eye,
  EyeOff,
  Gamepad2,
  Gift,
  History,
  KeyRound,
  Loader2,
  Lock,
  LogIn,
  LogOut,
  Mail,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  UserPlus,
  Users,
  X,
  XCircle,
  Trash2,
  ShieldCheck,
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
import { RobloxXuTienWithdrawPanel } from './RobloxXuTienWithdrawPanel.tsx';
import type {
  AuthUser,
  CardRechargeRecord,
  LinhThachTransaction,
  UserProfile,
  VerificationRecord,
} from '../types.ts';
import type { SavedAccountSession } from './AccountMenu.tsx';
import { HumanVerifyModal } from './HumanVerifyBox.tsx';
import { ConfirmButton } from './TactileButtons.tsx';
import { TICH_XANH_BADGE_URL, VerifiedBadge } from './VerifiedBadge.tsx';

function formatProfileTxDate(isoString: string): string {
  try {
    const d = new Date(isoString);
    if (isNaN(d.getTime())) return isoString;
    return d.toLocaleString('vi-VN', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    });
  } catch {
    return isoString;
  }
}

export const PROFILE_BANNER_IMAGE = '/assets/aistudio/images_06c52592.jpg';
export const DEFAULT_AVATAR_IMAGE = '/assets/aistudio/file_00000000cea4820bac20e8512f3c088e_dd84808b.png';

interface ProfileViewProps {
  currentUser: AuthUser;
  authToken: string;
  profile: UserProfile;
  profileLoading: boolean;
  savedSessions: SavedAccountSession[];
  onProfileUpdated: (next: UserProfile, options?: { avatarCleared?: boolean }) => void;
  onSwitchSession: (session: SavedAccountSession) => Promise<void>;
  onOpenAuthGate: (mode: 'login' | 'register') => void;
  onOpenMembers?: () => void;
  onOpenBattleCardAdmin?: () => void;
  onOpenCardStore?: () => void;
  onOpenDonateQr?: () => void;
  onRecoverToken?: () => Promise<string | null>;
  onLogout: () => Promise<void>;
  onBack: () => void;
}

type AccountSection =
  | 'menu'
  | 'withdraw-roblox'
  | 'transactions'
  | 'manage-transactions'
  | 'manage-cards'
  | 'accounts'
  | 'password';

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
  onOpenMembers,
  onOpenBattleCardAdmin,
  onOpenCardStore,
  onOpenDonateQr,
  onRecoverToken,
  onLogout,
  onBack,
}: ProfileViewProps) {
  const [bannerError, setBannerError] = useState(false);
  const [avatarError, setAvatarError] = useState(false);
  const [withdrawLocked, setWithdrawLocked] = useState(false);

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

  // Account management states
  const [section, setSection] = useState<AccountSection>('menu');
  const [showAddOptions, setShowAddOptions] = useState(false);

  // Transactions states (personal for all users, all-tx management for owner & admin)
  const [myTransactions, setMyTransactions] = useState<LinhThachTransaction[]>([]);
  const [allTransactions, setAllTransactions] = useState<LinhThachTransaction[]>([]);
  const [txLoading, setTxLoading] = useState(false);
  const [myTxFilter, setMyTxFilter] = useState<'all' | 'in' | 'out'>('all');
  const [txSearch, setTxSearch] = useState('');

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

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const pwOtpInputRef = useRef<HTMLInputElement | null>(null);
  const verifyingPwOtpRef = useRef(false);

  // Delete account states
  const [deleteStep, setDeleteStep] = useState<'idle' | 'warn1' | 'warn2' | 'captcha' | 'otp'>('idle');
  const [deleteOtp, setDeleteOtp] = useState('');
  const [deleteMockOtp, setDeleteMockOtp] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleteLoading, setDeleteLoading] = useState(false);

  // Owner verification (Tích Xanh) states
  const [verifyModalOpen, setVerifyModalOpen] = useState(false);
  const [verifyTargetInput, setVerifyTargetInput] = useState('');
  const [verifyBusyMode, setVerifyBusyMode] = useState<'instant' | '30_days' | null>(null);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const [verifySuccess, setVerifySuccess] = useState<string | null>(null);
  const [verificationRecords, setVerificationRecords] = useState<VerificationRecord[]>([]);
  const [verifyListLoading, setVerifyListLoading] = useState(false);

  // Owner Card Management (Quản Lý Thẻ) states
  const [ownerCards, setOwnerCards] = useState<CardRechargeRecord[]>([]);
  const [cardsLoading, setCardsLoading] = useState(false);
  const [cardFilter, setCardFilter] = useState<'pending' | 'approved' | 'rejected' | 'all'>('all');
  const [cardSearch, setCardSearch] = useState('');
  const [cardActionBusyId, setCardActionBusyId] = useState<string | null>(null);
  const [cardActionError, setCardActionError] = useState<string | null>(null);
  const [cardActionSuccess, setCardActionSuccess] = useState<string | null>(null);
  const [revealedCardPins, setRevealedCardPins] = useState<Record<string, boolean>>({});
  const [copiedCardField, setCopiedCardField] = useState<string | null>(null);
  const [cardActualAmounts, setCardActualAmounts] = useState<Record<string, string>>({});
  const [cardRejectReasons, setCardRejectReasons] = useState<Record<string, string>>({});
  const [cardGatewayConfigured, setCardGatewayConfigured] = useState(false);
  const [smtpConfigured, setSmtpConfigured] = useState(false);
  const [cardAutoApproveValid, setCardAutoApproveValid] = useState(true);
  const [cardSettingsSaving, setCardSettingsSaving] = useState(false);

  async function handleRequestDeleteOtp() {
    setDeleteLoading(true);
    setDeleteError(null);
    try {
      const res = await profileApiFetch('/api/auth/delete-account/request-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Không thể gửi OTP xóa tài khoản.');
      }
      if (data.mockOtp) {
        setDeleteMockOtp(data.mockOtp);
      }
      setDeleteStep('otp');
    } catch (err: any) {
      setDeleteError(err.message || 'Lỗi kết nối.');
      setDeleteStep('captcha');
    } finally {
      setDeleteLoading(false);
    }
  }

  async function handleVerifyDeleteAccount() {
    if (!deleteOtp || deleteOtp.length < 6) {
      setDeleteError('Vui lòng nhập mã OTP 6 chữ số.');
      return;
    }
    setDeleteLoading(true);
    setDeleteError(null);
    try {
      const res = await profileApiFetch('/api/auth/delete-account/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ otp: deleteOtp }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Mã OTP không chính xác.');
      }
      await onLogout();
    } catch (err: any) {
      setDeleteError(err.message || 'Xác thực OTP thất bại.');
    } finally {
      setDeleteLoading(false);
    }
  }

  async function loadOwnerVerifications() {
    setVerifyListLoading(true);
    try {
      const res = await profileApiFetch('/api/owner/verifications');
      const data = await readJsonSafe<{ ok?: boolean; records?: VerificationRecord[] }>(res);
      if (res.ok && Array.isArray(data.records)) {
        setVerificationRecords(data.records);
      }
    } catch {
      // Ignore load error
    } finally {
      setVerifyListLoading(false);
    }
  }

  async function handleSubmitOwnerVerify(mode: 'instant' | '30_days', overrideIdentifier?: string) {
    const cleanTarget = (overrideIdentifier ?? verifyTargetInput).trim();
    if (!cleanTarget) {
      setVerifyError('Vui lòng nhập tên đăng nhập cần xác minh.');
      return;
    }
    setVerifyBusyMode(mode);
    setVerifyError(null);
    setVerifySuccess(null);
    try {
      const res = await profileApiFetch('/api/owner/verifications', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: cleanTarget, mode }),
      });
      const data = await readJsonSafe<{
        ok?: boolean;
        message?: string;
        emailDispatched?: boolean;
        emailNote?: string;
        record?: VerificationRecord;
        error?: string;
      }>(res);
      if (!res.ok) {
        throw new Error(data.error || 'Không thể thực hiện xác minh.');
      }
      setVerifySuccess(
        data.message ||
          (mode === 'instant'
            ? `Đã xác minh Tích Xanh liền cho ${cleanTarget}.`
            : `Đã hẹn lịch 30 ngày cấp Tích Xanh cho ${cleanTarget}.`)
      );
      if (!overrideIdentifier) {
        setVerifyTargetInput('');
      }
      await loadOwnerVerifications();
      if (cleanTarget.toLowerCase() === currentUser.identifier.toLowerCase() && mode === 'instant') {
        onProfileUpdated({
          ...profile,
          verified: true,
          verifiedAt: new Date().toISOString(),
        });
      }
    } catch (err) {
      setVerifyError(err instanceof Error ? err.message : 'Lỗi xác minh tài khoản.');
    } finally {
      setVerifyBusyMode(null);
    }
  }

  async function handleRevokeVerification(recordKey: string) {
    setVerifyError(null);
    setVerifySuccess(null);
    try {
      const res = await profileApiFetch(`/api/owner/verifications/${encodeURIComponent(recordKey)}`, {
        method: 'DELETE',
      });
      const data = await readJsonSafe<{ ok?: boolean; error?: string }>(res);
      if (!res.ok) {
        throw new Error(data.error || 'Không thể hủy xác minh.');
      }
      await loadOwnerVerifications();
      if (recordKey.toLowerCase() === `${currentUser.authType}:${currentUser.identifier}`.toLowerCase()) {
        onProfileUpdated({
          ...profile,
          verified: false,
          verifiedAt: null,
        });
      }
      setVerifySuccess('Đã hủy trạng thái xác minh cho tài khoản.');
    } catch (err) {
      setVerifyError(err instanceof Error ? err.message : 'Lỗi hủy xác minh.');
    }
  }

  const isGmail = currentUser.authType === 'gmail';
  const normalizedUserRole = String(currentUser.role || '').trim().toLowerCase();
  const isOwnerUser =
    Boolean(currentUser.isOwner) ||
    currentUser.identifier.toLowerCase() === 'battleultraseasupport@gmail.com' ||
    currentUser.identifier.toLowerCase() === 'battleultraseasupport' ||
    currentUser.identifier.toLowerCase() === 'hieuchoyyyyy';
  const isAdminUser = isOwnerUser || normalizedUserRole === 'admin';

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

  const profileApiFetch = async (path: string, init: RequestInit = {}): Promise<Response> => {
    const fallbackToken =
      typeof window !== 'undefined'
        ? window.localStorage.getItem('bus_active_session_token_v1') ||
          window.sessionStorage.getItem('bus_active_session_token_v1') ||
          ''
        : '';
    const effectiveToken = authToken || fallbackToken;
    const sendWithToken = (tokenValue: string) => {
      const headers = new Headers(init.headers);
      if (tokenValue) {
        headers.set('Authorization', `Bearer ${tokenValue}`);
      } else {
        headers.delete('Authorization');
      }
      return apiFetch(path, { ...init, headers });
    };
    const firstRes = await sendWithToken(effectiveToken);
    if ((firstRes.status !== 401 && firstRes.status !== 403) || !onRecoverToken) {
      return firstRes;
    }
    const recoveredToken = await onRecoverToken();
    if (!recoveredToken) {
      return firstRes;
    }
    return sendWithToken(recoveredToken);
  };

  const fetchMyTransactions = async () => {
    try {
      const res = await profileApiFetch('/api/transactions/my');
      const data = await readJsonSafe<{ ok?: boolean; transactions?: LinhThachTransaction[] }>(res);
      if (res.ok && Array.isArray(data.transactions)) {
        setMyTransactions(data.transactions);
      }
    } catch {
      // Ignore error
    }
  };

  const fetchAllTransactions = async () => {
    if (!isAdminUser) return;
    try {
      const res = await profileApiFetch('/api/transactions/all');
      const data = await readJsonSafe<{ ok?: boolean; transactions?: LinhThachTransaction[] }>(res);
      if (res.ok && Array.isArray(data.transactions)) {
        setAllTransactions(data.transactions);
      }
    } catch {
      // Ignore error
    }
  };

  const refreshTransactions = async () => {
    setTxLoading(true);
    try {
      if (isAdminUser) {
        await Promise.allSettled([fetchMyTransactions(), fetchAllTransactions()]);
      } else {
        await fetchMyTransactions();
      }
    } finally {
      setTxLoading(false);
    }
  };

  const loadOwnerCards = async () => {
    if (!isOwnerUser) return;
    setCardsLoading(true);
    try {
      const res = await profileApiFetch('/api/owner/cards');
      const data = await readJsonSafe<{
        ok?: boolean;
        cards?: CardRechargeRecord[];
        gatewayConfigured?: boolean;
        smtpConfigured?: boolean;
        autoApproveValid?: boolean;
        error?: string;
      }>(res);
      if (res.ok && Array.isArray(data.cards)) {
        setOwnerCards(data.cards);
        setCardGatewayConfigured(Boolean(data.gatewayConfigured));
        setSmtpConfigured(Boolean(data.smtpConfigured));
        setCardAutoApproveValid(data.autoApproveValid !== false);
      } else if (!res.ok) {
        setCardActionError(data.error || 'Không thể tải danh sách thẻ nạp.');
      }
    } catch {
      setCardActionError('Lỗi kết nối máy chủ khi tải danh sách thẻ.');
    } finally {
      setCardsLoading(false);
    }
  };

  useEffect(() => {
    void refreshTransactions();
    if (isOwnerUser) {
      void loadOwnerCards();
    }
    if (!isAdminUser) {
      let active = true;
      (async () => {
        try {
          const res = await profileApiFetch('/api/roblox/withdrawals/my');
          const data = await readJsonSafe<{
            ok?: boolean;
            eligibility?: { unlocked?: boolean };
          }>(res);
          if (active && res.ok && data.ok && data.eligibility) {
            setWithdrawLocked(!data.eligibility.unlocked);
          }
        } catch {
          // Ignore
        }
      })();
      return () => {
        active = false;
      };
    } else {
      setWithdrawLocked(false);
    }
  }, [authToken, currentUser.identifier, currentUser.authType, isAdminUser, isOwnerUser]);

  useEffect(() => {
    const syncSectionFromHash = () => {
      const rawHash = window.location.hash || '';
      const qIdx = rawHash.indexOf('?');
      if (qIdx === -1) return;
      const params = new URLSearchParams(rawHash.slice(qIdx + 1));
      const requested = (params.get('section') || '').trim().toLowerCase();
      const requestedTab = (params.get('tab') || '').trim().toLowerCase();
      if (requested === 'manage-cards' && isOwnerUser) {
        setCardFilter('all');
        setSection('manage-cards');
        void loadOwnerCards();
      } else if (requested === 'withdraw-roblox' || requestedTab === 'withdraw') {
        setSection('withdraw-roblox');
      }
    };
    syncSectionFromHash();
    window.addEventListener('hashchange', syncSectionFromHash);
    return () => window.removeEventListener('hashchange', syncSectionFromHash);
  }, [isOwnerUser]);

  const handleVerifyCheckCard = async (cardId: string) => {
    if (!isOwnerUser) return;
    setCardActionBusyId(cardId);
    setCardActionError(null);
    setCardActionSuccess(null);
    try {
      const res = await profileApiFetch(`/api/owner/cards/${encodeURIComponent(cardId)}/verify-check`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      const data = await readJsonSafe<{ ok?: boolean; card?: CardRechargeRecord; error?: string }>(res);
      if (!res.ok || !data.card) {
        throw new Error(data.error || 'Không thể kiểm tra thẻ.');
      }
      setOwnerCards((prev) => prev.map((c) => (c.id === cardId ? data.card! : c)));
      setCardActionSuccess(`Đã kiểm tra định dạng & trùng lặp cho thẻ ${data.card.cardType}: ${data.card.validationCheck.detail}`);
    } catch (err) {
      setCardActionError(err instanceof Error ? err.message : 'Lỗi kiểm tra thẻ.');
    } finally {
      setCardActionBusyId(null);
    }
  };

  const handleApproveCard = async (card: CardRechargeRecord) => {
    if (!isOwnerUser) return;
    setCardActionBusyId(card.id);
    setCardActionError(null);
    setCardActionSuccess(null);
    try {
      const selectedAmount = Number(cardActualAmounts[card.id] || card.declaredAmount) || card.declaredAmount;
      const res = await profileApiFetch(`/api/owner/cards/${encodeURIComponent(card.id)}/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ actualAmount: selectedAmount }),
      });
      const data = await readJsonSafe<{
        ok?: boolean;
        message?: string;
        card?: CardRechargeRecord;
        selfProfile?: UserProfile;
        error?: string;
      }>(res);
      if (!res.ok || !data.ok || !data.card) {
        throw new Error(data.error || 'Không thể duyệt cộng Linh Thạch.');
      }
      setOwnerCards((prev) => prev.map((c) => (c.id === card.id ? data.card! : c)));
      setCardActionSuccess(data.message || 'Đã xác thực thẻ dùng được và cộng Linh Thạch thành công!');
      if (data.selfProfile) {
        onProfileUpdated(data.selfProfile);
      }
      void refreshTransactions();
    } catch (err) {
      setCardActionError(err instanceof Error ? err.message : 'Lỗi khi duyệt thẻ.');
    } finally {
      setCardActionBusyId(null);
    }
  };

  const handleRejectCard = async (card: CardRechargeRecord) => {
    if (!isOwnerUser) return;
    setCardActionBusyId(card.id);
    setCardActionError(null);
    setCardActionSuccess(null);
    try {
      const reason =
        (cardRejectReasons[card.id] || '').trim() ||
        'Thẻ không dùng được / sai mệnh giá / mã thẻ đã sử dụng.';
      const res = await profileApiFetch(`/api/owner/cards/${encodeURIComponent(card.id)}/reject`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason }),
      });
      const data = await readJsonSafe<{
        ok?: boolean;
        message?: string;
        card?: CardRechargeRecord;
        error?: string;
      }>(res);
      if (!res.ok || !data.ok || !data.card) {
        throw new Error(data.error || 'Không thể từ chối thẻ.');
      }
      setOwnerCards((prev) => prev.map((c) => (c.id === card.id ? data.card! : c)));
      setCardActionSuccess(data.message || 'Đã đánh dấu thẻ không dùng được và không cộng Linh Thạch.');
    } catch (err) {
      setCardActionError(err instanceof Error ? err.message : 'Lỗi khi từ chối thẻ.');
    } finally {
      setCardActionBusyId(null);
    }
  };

  const handleToggleCardAutoApprove = async () => {
    if (!isOwnerUser || cardSettingsSaving) return;
    const nextValue = !cardAutoApproveValid;
    setCardSettingsSaving(true);
    setCardActionError(null);
    setCardActionSuccess(null);
    try {
      const res = await profileApiFetch('/api/owner/cards/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ autoApproveValid: nextValue }),
      });
      const data = await readJsonSafe<{ ok?: boolean; autoApproveValid?: boolean; error?: string }>(res);
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'Không thể cập nhật chế độ duyệt thẻ.');
      }
      const updated = Boolean(data.autoApproveValid);
      setCardAutoApproveValid(updated);
      setCardActionSuccess(
        updated
          ? 'Đã bật Tự Động Kiểm Tra & Duyệt Tự Cộng: hệ thống tự duyệt, tự cộng Linh Thạch ngay và gửi vào Lịch Sử Giao Dịch.'
          : 'Đã chuyển sang chế độ Chờ Owner Duyệt Thủ Công trước khi cộng Linh Thạch.'
      );
      if (updated) {
        void loadOwnerCards();
        void refreshTransactions();
      }
    } catch (err) {
      setCardActionError(err instanceof Error ? err.message : 'Lỗi cập nhật chế độ duyệt thẻ.');
    } finally {
      setCardSettingsSaving(false);
    }
  };

  const handleRevokeCard = async (card: CardRechargeRecord) => {
    if (!isOwnerUser) return;
    setCardActionBusyId(card.id);
    setCardActionError(null);
    setCardActionSuccess(null);
    try {
      const reason =
        (cardRejectReasons[card.id] || '').trim() ||
        'Thẻ giả / đã sử dụng / không hợp lệ sau khi Owner hậu kiểm.';
      const res = await profileApiFetch(`/api/owner/cards/${encodeURIComponent(card.id)}/revoke`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason }),
      });
      const data = await readJsonSafe<{
        ok?: boolean;
        message?: string;
        card?: CardRechargeRecord;
        selfProfile?: UserProfile;
        error?: string;
      }>(res);
      if (!res.ok || !data.ok || !data.card) {
        throw new Error(data.error || 'Không thể thu hồi thẻ lỗi.');
      }
      setOwnerCards((prev) => prev.map((c) => (c.id === card.id ? data.card! : c)));
      setCardActionSuccess(data.message || 'Đã thu hồi Linh Thạch từ thẻ lỗi.');
      if (data.selfProfile) {
        onProfileUpdated(data.selfProfile);
      }
      void refreshTransactions();
    } catch (err) {
      setCardActionError(err instanceof Error ? err.message : 'Lỗi khi thu hồi thẻ.');
    } finally {
      setCardActionBusyId(null);
    }
  };

  const handleCopyCardText = async (fieldId: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedCardField(fieldId);
      setTimeout(() => setCopiedCardField((prev) => (prev === fieldId ? null : prev)), 2000);
    } catch {
      // Ignore clipboard failure
    }
  };

  const pendingCardsCount = useMemo(
    () => ownerCards.filter((c) => c.status === 'pending').length,
    [ownerCards]
  );

  const filteredOwnerCards = useMemo(() => {
    return ownerCards.filter((c) => {
      if (cardFilter !== 'all' && c.status !== cardFilter) return false;
      if (cardSearch.trim()) {
        const q = cardSearch.trim().toLowerCase();
        return (
          c.userIdentifier.toLowerCase().includes(q) ||
          (c.userDisplayName || '').toLowerCase().includes(q) ||
          c.cardType.toLowerCase().includes(q) ||
          c.serial.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [ownerCards, cardFilter, cardSearch]);

  const myNormId = currentUser.identifier.trim().toLowerCase();
  const myAuthType = currentUser.authType;

  const myFilteredTransactions = useMemo(() => {
    return myTransactions.filter((tx) => {
      const isIncoming =
        tx.recipientIdentifier.trim().toLowerCase() === myNormId &&
        tx.recipientAuthType === myAuthType;
      const isOutgoing =
        tx.senderIdentifier.trim().toLowerCase() === myNormId &&
        tx.senderAuthType === myAuthType;

      if (myTxFilter === 'in' && !isIncoming) return false;
      if (myTxFilter === 'out' && !isOutgoing) return false;

      if (txSearch.trim()) {
        const q = txSearch.trim().toLowerCase();
        const isSys =
          tx.senderIdentifier === 'he-thong' ||
          tx.senderIdentifier === 'Hệ Thống' ||
          tx.senderAuthType === 'system';
        return (
          tx.senderIdentifier.toLowerCase().includes(q) ||
          (isSys && 'hệ thống'.includes(q)) ||
          tx.recipientIdentifier.toLowerCase().includes(q) ||
          (tx.note ? tx.note.toLowerCase().includes(q) : false)
        );
      }
      return true;
    });
  }, [myTransactions, myNormId, myAuthType, myTxFilter, txSearch]);

  const allFilteredTransactions = useMemo(() => {
    return allTransactions.filter((tx) => {
      if (!txSearch.trim()) return true;
      const q = txSearch.trim().toLowerCase();
      const isSys =
        tx.senderIdentifier === 'he-thong' ||
        tx.senderIdentifier === 'Hệ Thống' ||
        tx.senderAuthType === 'system';
      return (
        tx.senderIdentifier.toLowerCase().includes(q) ||
        (isSys && 'hệ thống'.includes(q)) ||
        tx.recipientIdentifier.toLowerCase().includes(q) ||
        (tx.note ? tx.note.toLowerCase().includes(q) : false)
      );
    });
  }, [allTransactions, txSearch]);

  useEffect(() => {
    setAvatarError(false);
  }, [profile.avatarUrl]);

  useEffect(() => {
    if (!editingName) {
      setDraftName(profile.displayName || '');
    }
  }, [profile.displayName, editingName]);

  useEffect(() => {
    setAvatarError(false);
  }, [profile.avatarUrl]);

  const effectiveAvatarSrc =
    !avatarError && profile.avatarUrl ? profile.avatarUrl : DEFAULT_AVATAR_IMAGE;
  const effectiveDisplayName = profile.displayName.trim() || 'Chưa đặt tên hiển thị';

  const saveProfilePatch = async (patch: { displayName?: string; avatarUrl?: string }) => {
    setSavingProfile(true);
    setProfileError(null);
    setProfileNotice(null);
    try {
      const res = await profileApiFetch('/api/auth/profile', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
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
      onProfileUpdated(data.profile, { avatarCleared: patch.avatarUrl === '' });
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
    const nextName = draftName.trim();
    if (!nextName) {
      setProfileError('Tên hiển thị không được để trống.');
      return;
    }
    try {
      await saveProfilePatch({ displayName: nextName });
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
      const res = await profileApiFetch('/api/auth/profile/linh-thach', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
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

  const handleSubmitGift = async (e: React.FormEvent) => {
    e.preventDefault();
    setGiftError(null);
    setGiftSuccess(null);

    if (!isBalanceUnlocked) {
      setGiftError(
        'Số dư Linh Thạch của bạn đang bị khoá. Mở khóa xin vui lòng liên hệ support owner, admin trong discord.'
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
      const res = await profileApiFetch('/api/auth/profile/gift', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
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
      void refreshTransactions();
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
                  key={effectiveAvatarSrc}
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
                <h1
                  className={`truncate font-display text-xl sm:text-2xl font-extrabold tracking-tight ${
                    profile.displayName.trim() ? 'text-white' : 'text-slate-300 italic'
                  }`}
                >
                  {profileLoading ? 'Đang tải...' : effectiveDisplayName}
                </h1>
                {profile.verified && <VerifiedBadge size="md" />}
                <button
                  type="button"
                  onClick={() => {
                    setDraftName(profile.displayName || '');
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
                  <div className="flex flex-col items-center gap-1.5">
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
                    <div className="rounded-xl border border-amber-500/40 bg-amber-950/35 px-3 py-1.5 text-xs font-medium text-amber-200">
                      Mở khóa xin vui lòng liên hệ support owner, admin trong discord
                    </div>
                  </div>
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

              {/* Chuyển Linh Thạch button visible for everyone */}
              <button
                type="button"
                onClick={openGiftModal}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-cyan-400/70 bg-cyan-500/20 px-4 py-2 text-xs font-bold text-cyan-100 transition-colors hover:bg-cyan-500/30 whitespace-nowrap shrink-0 cursor-pointer shadow-sm"
              >
                <ArrowLeftRight className="h-4 w-4 text-cyan-300 shrink-0" />
                <span>Chuyển Linh Thạch</span>
              </button>

              {/* Rút Xu Tiên trực tiếp về Roblox button visible for everyone */}
              <button
                type="button"
                onClick={() => setSection((prev) => (prev === 'withdraw-roblox' ? 'menu' : 'withdraw-roblox'))}
                className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border px-4 py-2 text-xs font-bold transition-colors whitespace-nowrap shrink-0 cursor-pointer shadow-sm ${
                  section === 'withdraw-roblox'
                    ? 'border-emerald-300 bg-emerald-600 text-white shadow-emerald-600/30'
                    : withdrawLocked && !isAdminUser
                    ? 'border-amber-400/60 bg-amber-500/15 text-amber-100 hover:bg-amber-500/25'
                    : 'border-emerald-400/70 bg-emerald-500/20 text-emerald-100 hover:bg-emerald-500/30'
                }`}
              >
                {withdrawLocked && !isAdminUser ? (
                  <Lock className="h-4 w-4 shrink-0 text-amber-300" />
                ) : (
                  <Gamepad2 className={`h-4 w-4 shrink-0 ${section === 'withdraw-roblox' ? 'text-white' : 'text-emerald-300'}`} />
                )}
                <span>{withdrawLocked && !isAdminUser ? 'Rút Xu Tiên (Đã khóa)' : 'Rút Xu Tiên (Roblox)'}</span>
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* Account Actions Section */}
      <section className="mt-5 rounded-2xl border border-white/15 bg-[#081326]/70 backdrop-blur-md p-4 sm:p-6 shadow-xl">
        {section === 'menu' && (
          <div className="space-y-2.5">
            {/* Lịch Sử Giao Dịch cho tất cả mọi người */}
            <button
              type="button"
              onClick={() => {
                setTxSearch('');
                setMyTxFilter('all');
                setSection('transactions');
                void refreshTransactions();
              }}
              className="flex w-full items-center justify-between rounded-xl border border-slate-700/80 bg-[#0d1e36] px-4 py-3.5 text-left text-sm font-semibold text-slate-100 transition-colors hover:border-emerald-400/60 hover:bg-[#112645] cursor-pointer"
            >
              <span className="inline-flex items-center gap-2.5">
                <History className="h-4 w-4 text-emerald-300 shrink-0" />
                <span>Lịch Sử Giao Dịch</span>
              </span>
              <span className="rounded-md bg-slate-800 px-2 py-0.5 text-xs font-mono text-emerald-300">
                {myTransactions.length}
              </span>
            </button>

            {/* Quản Lý Giao Dịch & Thành Viên: Chỉ hiển thị cho Owner và Admin */}
            {isAdminUser && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setTxSearch('');
                    setSection('manage-transactions');
                    void refreshTransactions();
                  }}
                  className="flex w-full items-center justify-between rounded-xl border border-amber-400/35 bg-[#0d1e36] px-4 py-3.5 text-left text-sm font-semibold text-amber-100 transition-colors hover:border-amber-400/70 hover:bg-[#112645] cursor-pointer"
                >
                  <span className="inline-flex items-center gap-2.5">
                    <ArrowLeftRight className="h-4 w-4 text-amber-300 shrink-0" />
                    <span>Quản Lý Giao Dịch (Tất Cả)</span>
                  </span>
                  <span className="rounded-md bg-slate-800 px-2 py-0.5 text-xs font-mono text-amber-300">
                    {allTransactions.length}
                  </span>
                </button>

                {onOpenMembers && (
                  <button
                    type="button"
                    onClick={onOpenMembers}
                    className="flex w-full items-center justify-between rounded-xl border border-cyan-400/35 bg-[#0d1e36] px-4 py-3.5 text-left text-sm font-semibold text-cyan-100 transition-colors hover:border-cyan-400/70 hover:bg-[#112645] cursor-pointer"
                  >
                    <span className="inline-flex items-center gap-2.5">
                      <Users className="h-4 w-4 text-cyan-300 shrink-0" />
                      <span>Quản Lý Thành Viên</span>
                    </span>
                  </button>
                )}

                {onOpenBattleCardAdmin && (
                  <button
                    type="button"
                    onClick={onOpenBattleCardAdmin}
                    className="flex w-full items-center justify-between rounded-xl border border-emerald-400/50 bg-emerald-500/15 px-4 py-3.5 text-left text-sm font-semibold text-emerald-100 transition-colors hover:border-emerald-300 hover:bg-emerald-500/25 cursor-pointer"
                  >
                    <span className="inline-flex items-center gap-2.5">
                      <CreditCard className="h-4 w-4 text-emerald-300 shrink-0" />
                      <span>Quản Lý Thẻ (Mua &amp; Phát Hành)</span>
                    </span>
                    <span className="rounded-md bg-slate-800 px-2 py-0.5 text-[11px] font-bold text-emerald-300">
                      Mở ngay
                    </span>
                  </button>
                )}

                {/* Nút Quản Lý Thẻ & Xác Minh Tích Xanh: Chỉ hiển thị cho mỗi Owner */}
                {isOwnerUser && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setCardActionError(null);
                        setCardActionSuccess(null);
                        setCardFilter('all');
                        setCardSearch('');
                        setSection('manage-cards');
                        void loadOwnerCards();
                      }}
                      className="flex w-full items-center justify-between rounded-xl border border-pink-400/50 bg-pink-500/15 px-4 py-3.5 text-left text-sm font-semibold text-pink-100 transition-colors hover:border-pink-300 hover:bg-pink-500/25 cursor-pointer"
                    >
                      <span className="inline-flex items-center gap-2.5">
                        <CreditCard className="h-4 w-4 text-pink-300 shrink-0" />
                        <span>Quản Lý Thẻ (Đã Nạp &amp; Lỗi)</span>
                      </span>
                      <span className="rounded-md bg-slate-800 px-2 py-0.5 text-xs font-mono text-pink-200">
                        {pendingCardsCount > 0 ? `${pendingCardsCount} chờ duyệt` : ownerCards.length}
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setVerifyTargetInput('');
                        setVerifyError(null);
                        setVerifySuccess(null);
                        setVerifyModalOpen(true);
                        void loadOwnerVerifications();
                      }}
                      className="flex w-full items-center justify-between rounded-xl border border-sky-400/50 bg-sky-500/15 px-4 py-3.5 text-left text-sm font-semibold text-sky-100 transition-colors hover:border-sky-300 hover:bg-sky-500/25 cursor-pointer"
                    >
                      <span className="inline-flex items-center gap-2.5">
                        <ShieldCheck className="h-4 w-4 text-sky-300 shrink-0" />
                        <span>Xác Minh</span>
                      </span>
                      <img
                        src={TICH_XANH_BADGE_URL}
                        alt="Tích Xanh"
                        className="h-6 w-6 object-contain shrink-0"
                      />
                    </button>
                  </>
                )}
              </>
            )}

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

            <button
              type="button"
              onClick={() => {
                setDeleteError(null);
                setDeleteStep('warn1');
              }}
              className="flex w-full items-center justify-between rounded-xl border border-red-600/60 bg-red-950/50 px-4 py-3.5 text-left text-sm font-semibold text-red-300 transition-colors hover:border-red-400 hover:bg-red-900/60 cursor-pointer"
            >
              <span className="inline-flex items-center gap-2.5">
                <Trash2 className="h-4 w-4 text-red-400 shrink-0" />
                <span>Xóa Tài Khoản</span>
              </span>
            </button>
          </div>
        )}

        {/* Section: Rút Xu Tiên trực tiếp vào game Roblox */}
        {section === 'withdraw-roblox' && (
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setSection('menu')}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#071222] px-3 py-1.5 text-xs font-bold text-slate-200 hover:border-emerald-400/60 hover:text-emerald-200 cursor-pointer"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>Quay lại</span>
              </button>
              <span className="inline-flex items-center gap-1.5 text-xs font-bold text-emerald-300">
                <Gamepad2 className="h-4 w-4 shrink-0" />
                <span>Rút Xu Tiên (Roblox)</span>
              </span>
            </div>

            <RobloxXuTienWithdrawPanel
              currentUser={currentUser}
              authToken={authToken}
              userProfile={profile}
              canManageApiKey={isAdminUser}
              onOpenCardStore={onOpenCardStore}
              onOpenDonateQr={onOpenDonateQr}
              onEligibilityChange={(elig) => setWithdrawLocked(!isAdminUser && !elig.unlocked)}
              onRecoverToken={onRecoverToken}
              onProfileUpdated={(nextProfile) => {
                if (nextProfile) onProfileUpdated(nextProfile);
              }}
            />
          </div>
        )}

        {/* Section: Lịch Sử Giao Dịch Cá Nhân (+ nhận, - chuyển) cho tất cả mọi người */}
        {section === 'transactions' && (
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setSection('menu')}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#071222] px-3 py-1.5 text-xs font-bold text-slate-200 hover:border-emerald-400/60 hover:text-emerald-200 cursor-pointer"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>Quay lại</span>
              </button>
              <span className="text-xs sm:text-sm font-bold text-white">
                Lịch Sử Giao Dịch Của Bạn
              </span>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div className="flex items-center gap-1.5 overflow-x-auto pb-1 no-scrollbar sm:pb-0">
                <button
                  type="button"
                  onClick={() => setMyTxFilter('all')}
                  className={`inline-flex min-h-[36px] shrink-0 whitespace-nowrap items-center gap-1.5 rounded-xl border px-2.5 py-1 text-xs font-bold transition-colors cursor-pointer ${
                    myTxFilter === 'all'
                      ? 'border-cyan-400 bg-cyan-500/20 text-cyan-200'
                      : 'border-slate-700/80 bg-[#0d1e36] text-slate-400 hover:text-white'
                  }`}
                >
                  <span>Tất cả</span>
                  <span className="rounded bg-slate-800 px-1.5 py-0.2 text-[10px] font-mono">
                    {myTransactions.length}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setMyTxFilter('in')}
                  className={`inline-flex min-h-[36px] shrink-0 whitespace-nowrap items-center gap-1.5 rounded-xl border px-2.5 py-1 text-xs font-bold transition-colors cursor-pointer ${
                    myTxFilter === 'in'
                      ? 'border-emerald-400 bg-emerald-500/20 text-emerald-200'
                      : 'border-slate-700/80 bg-[#0d1e36] text-slate-400 hover:text-white'
                  }`}
                >
                  <ArrowUpRight className="h-3.5 w-3.5 text-emerald-400" />
                  <span>Nhận (+)</span>
                </button>
                <button
                  type="button"
                  onClick={() => setMyTxFilter('out')}
                  className={`inline-flex min-h-[36px] shrink-0 whitespace-nowrap items-center gap-1.5 rounded-xl border px-2.5 py-1 text-xs font-bold transition-colors cursor-pointer ${
                    myTxFilter === 'out'
                      ? 'border-rose-400 bg-rose-500/20 text-rose-200'
                      : 'border-slate-700/80 bg-[#0d1e36] text-slate-400 hover:text-white'
                  }`}
                >
                  <ArrowDownLeft className="h-3.5 w-3.5 text-rose-400" />
                  <span>Chuyển (-)</span>
                </button>
              </div>

              <div className="relative flex-1 sm:max-w-[210px]">
                <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={txSearch}
                  onChange={(e) => setTxSearch(e.target.value)}
                  placeholder="Tìm tài khoản..."
                  className="w-full rounded-xl border border-slate-700/80 bg-[#071222] py-1.5 pl-8 pr-7 text-xs text-white placeholder-slate-500 focus:border-cyan-400 focus:outline-none"
                />
                {txSearch && (
                  <button
                    type="button"
                    onClick={() => setTxSearch('')}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>

            <div className="space-y-2.5 max-h-[420px] overflow-y-auto pr-0.5">
              {txLoading ? (
                <div className="flex items-center justify-center py-12 text-slate-400 gap-2">
                  <Loader2 className="h-5 w-5 animate-spin text-cyan-400" />
                  <span className="text-xs">Đang tải lịch sử giao dịch...</span>
                </div>
              ) : myFilteredTransactions.length === 0 ? (
                <div className="rounded-xl border border-slate-700/60 bg-[#071222] p-8 text-center text-xs text-slate-400">
                  {txSearch
                    ? `Không tìm thấy giao dịch nào khớp với "${txSearch}".`
                    : 'Bạn chưa có lịch sử giao dịch Linh Thạch nào.'}
                </div>
              ) : (
                myFilteredTransactions.map((tx) => {
                  const isIncoming =
                    tx.recipientIdentifier.trim().toLowerCase() === myNormId &&
                    tx.recipientAuthType === myAuthType;
                  const formattedAmount = formatLinhThachCompact(tx.amount, tx.amountExact);
                  const fullAmount = formatLinhThachFull(
                    BigInt(tx.amountExact || (typeof tx.amount === 'number' ? tx.amount : 0))
                  );

                  return (
                    <div
                      key={tx.id}
                      className={`flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 rounded-xl border p-3.5 ${
                        isIncoming
                          ? 'border-emerald-500/40 bg-[#0b2029]'
                          : 'border-rose-500/35 bg-[#1c111b]'
                      }`}
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <div
                          className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border ${
                            isIncoming
                              ? 'border-emerald-400/50 bg-emerald-500/20 text-emerald-300'
                              : 'border-rose-400/50 bg-rose-500/20 text-rose-300'
                          }`}
                        >
                          {isIncoming ? (
                            <ArrowUpRight className="h-4 w-4" />
                          ) : (
                            <ArrowDownLeft className="h-4 w-4" />
                          )}
                        </div>
                        <div className="min-w-0">
                          <div className="text-xs font-bold text-white truncate">
                            {isIncoming ? (
                              tx.type === 'card_recharge' || tx.cardType ? (
                                <>
                                  Từ:{' '}
                                  <span className="text-amber-300">Hệ Thống</span>
                                </>
                              ) : tx.senderIdentifier === 'he-thong' ||
                                tx.senderIdentifier === 'Hệ Thống' ||
                                tx.senderAuthType === 'system' ? (
                                <span className="text-amber-300">Hệ Thống</span>
                              ) : (
                                <>
                                  Từ:{' '}
                                  <span className="font-mono text-cyan-200">
                                    {tx.senderIdentifier}
                                  </span>{' '}
                                  <span className="font-normal text-slate-400">
                                    ({tx.senderAuthType === 'gmail' ? 'Gmail' : 'Roblox'})
                                  </span>
                                </>
                              )
                            ) : tx.recipientAuthType === 'system' || tx.recipientIdentifier === 'Hệ Thống' ? (
                              <>
                                Đến: <span className="text-amber-300">Hệ Thống</span>
                              </>
                            ) : (
                              <>
                                Đến:{' '}
                                <span className="font-mono text-cyan-200">
                                  {tx.recipientIdentifier}
                                </span>{' '}
                                <span className="font-normal text-slate-400">
                                  ({tx.recipientAuthType === 'gmail' ? 'Gmail' : 'Roblox'})
                                </span>
                              </>
                            )}
                          </div>
                          {(tx.note || tx.type === 'card_recharge' || tx.cardType) && (
                            <div className="mt-0.5 text-[11px] font-semibold text-emerald-300 break-words">
                              {tx.note ||
                                `Đã Nạp ${tx.cardType} ${(tx.cardAmount || tx.amount * 1000).toLocaleString('vi-VN')} VNĐ Đã Cộng Vào Tài Khoản ${tx.amount} Linh Thạch`}
                            </div>
                          )}
                          <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-slate-400">
                            <Clock className="h-3 w-3 shrink-0 text-slate-500" />
                            <span className="tabular-nums">{formatProfileTxDate(tx.createdAt)}</span>
                          </div>
                        </div>
                      </div>

                      <div
                        title={`${fullAmount} Linh Thạch`}
                        className="inline-flex items-center justify-end gap-1 font-mono text-sm sm:text-base font-extrabold shrink-0"
                      >
                        <span className={isIncoming ? 'text-emerald-400' : 'text-rose-400'}>
                          {isIncoming ? '+' : '-'}
                        </span>
                        <span className="text-amber-400">{formattedAmount}</span>
                        <img
                          src={LINH_THACH_ICON_URL}
                          alt="Linh Thạch"
                          className="h-4 w-4 object-contain shrink-0"
                        />
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}

        {/* Section: Quản Lý Giao Dịch Toàn Hệ Thống (Chỉ Owner & Admin) */}
        {isAdminUser && section === 'manage-transactions' && (
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setSection('menu')}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#071222] px-3 py-1.5 text-xs font-bold text-slate-200 hover:border-amber-400/60 hover:text-amber-200 cursor-pointer"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>Quay lại</span>
              </button>
              <span className="text-xs sm:text-sm font-bold text-amber-200">
                Quản Lý Giao Dịch (Ai Chuyển Ai)
              </span>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <span className="text-xs font-semibold text-slate-300">
                Tổng cộng:{' '}
                <span className="font-mono font-bold text-amber-300">
                  {allTransactions.length}
                </span>{' '}
                giao dịch
              </span>
              <div className="relative flex-1 sm:max-w-xs">
                <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={txSearch}
                  onChange={(e) => setTxSearch(e.target.value)}
                  placeholder="Tìm người gửi hoặc người nhận..."
                  className="w-full rounded-xl border border-slate-700/80 bg-[#071222] py-1.5 pl-8 pr-7 text-xs text-white placeholder-slate-500 focus:border-amber-400 focus:outline-none"
                />
                {txSearch && (
                  <button
                    type="button"
                    onClick={() => setTxSearch('')}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>

            <div className="space-y-2.5 max-h-[420px] overflow-y-auto pr-0.5">
              {txLoading ? (
                <div className="flex items-center justify-center py-12 text-slate-400 gap-2">
                  <Loader2 className="h-5 w-5 animate-spin text-amber-400" />
                  <span className="text-xs">Đang tải toàn bộ giao dịch...</span>
                </div>
              ) : allFilteredTransactions.length === 0 ? (
                <div className="rounded-xl border border-slate-700/60 bg-[#071222] p-8 text-center text-xs text-slate-400">
                  {txSearch
                    ? `Không tìm thấy giao dịch nào khớp với "${txSearch}".`
                    : 'Chưa có giao dịch Linh Thạch nào trong hệ thống.'}
                </div>
              ) : (
                allFilteredTransactions.map((tx) => {
                  const formattedAmount = formatLinhThachCompact(tx.amount, tx.amountExact);
                  const fullAmount = formatLinhThachFull(
                    BigInt(tx.amountExact || (typeof tx.amount === 'number' ? tx.amount : 0))
                  );

                  return (
                    <div
                      key={tx.id}
                      className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 rounded-xl border border-slate-700/80 bg-[#0d1e36] p-3.5"
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5 text-xs">
                          {tx.senderIdentifier === 'he-thong' ||
                          tx.senderIdentifier === 'Hệ Thống' ||
                          tx.senderAuthType === 'system' ? (
                            <span className="font-bold text-amber-300">Hệ Thống</span>
                          ) : (
                            <>
                              <span className="font-mono font-bold text-cyan-200">
                                {tx.senderIdentifier}
                              </span>
                              <span className="text-[10px] text-slate-400">
                                ({tx.senderAuthType === 'gmail' ? 'Gmail' : 'Roblox'})
                              </span>
                            </>
                          )}
                          <span className="font-bold text-slate-500">➔</span>
                          {tx.recipientAuthType === 'system' || tx.recipientIdentifier === 'Hệ Thống' ? (
                            <span className="font-bold text-amber-300">Hệ Thống</span>
                          ) : (
                            <>
                              <span className="font-mono font-bold text-emerald-300">
                                {tx.recipientIdentifier}
                              </span>
                              <span className="text-[10px] text-slate-400">
                                ({tx.recipientAuthType === 'gmail' ? 'Gmail' : 'Roblox'})
                              </span>
                            </>
                          )}
                        </div>
                        {(tx.note || tx.type === 'card_recharge' || tx.cardType) && (
                          <div className="mt-1 text-[11px] font-semibold text-emerald-300 break-words">
                            {tx.note ||
                              `Đã Nạp ${tx.cardType} ${(tx.cardAmount || tx.amount * 1000).toLocaleString('vi-VN')} VNĐ Đã Cộng Vào Tài Khoản ${tx.amount} Linh Thạch`}
                          </div>
                        )}
                        <div className="mt-1 flex items-center gap-1.5 text-[11px] text-slate-400">
                          <Clock className="h-3 w-3 shrink-0 text-slate-500" />
                          <span className="tabular-nums">{formatProfileTxDate(tx.createdAt)}</span>
                        </div>
                      </div>

                      <div
                        title={`${fullAmount} Linh Thạch`}
                        className="inline-flex items-center justify-end gap-1 font-mono text-sm sm:text-base font-extrabold shrink-0"
                      >
                        <span className="text-amber-400">{formattedAmount}</span>
                        <img
                          src={LINH_THACH_ICON_URL}
                          alt="Linh Thạch"
                          className="h-4 w-4 object-contain shrink-0"
                        />
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}

        {/* Section: Quản Lý & Xác Thực Thẻ Cào (Chỉ dành riêng cho Owner) */}
        {isOwnerUser && section === 'manage-cards' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setSection('menu')}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#071222] px-3 py-1.5 text-xs font-bold text-slate-200 hover:border-pink-400/60 hover:text-pink-200 cursor-pointer"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>Quay lại</span>
              </button>
              <div className="flex flex-wrap items-center gap-2">
                {onOpenBattleCardAdmin && (
                  <button
                    type="button"
                    onClick={onOpenBattleCardAdmin}
                    className="inline-flex items-center gap-1 rounded-lg border border-emerald-400/60 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-bold text-emerald-200 hover:bg-emerald-500/25 cursor-pointer"
                  >
                    <CreditCard className="h-3.5 w-3.5" />
                    <span>Quản Lý Mua Thẻ</span>
                  </button>
                )}
                <span className="text-xs sm:text-sm font-bold text-pink-200">
                  Quản Lý &amp; Xác Thực Thẻ (Owner)
                </span>
                <button
                  type="button"
                  onClick={() => void loadOwnerCards()}
                  className="text-[11px] font-semibold text-cyan-300 hover:text-cyan-200 underline cursor-pointer"
                >
                  Làm mới
                </button>
              </div>
            </div>

            <div
              className={`rounded-xl border p-3.5 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                cardAutoApproveValid
                  ? 'border-emerald-500/45 bg-emerald-500/10 text-emerald-100'
                  : 'border-amber-400/45 bg-amber-500/10 text-amber-100'
              }`}
            >
              <div className="space-y-1">
                <div className="flex items-center gap-1.5 font-bold text-xs sm:text-sm">
                  {cardAutoApproveValid ? (
                    <>
                      <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
                      <span>Tự Động Xác Thực &amp; Cộng Linh Thạch Ngay (Đang Bật)</span>
                    </>
                  ) : (
                    <>
                      <Clock className="h-4 w-4 text-amber-300 shrink-0" />
                      <span>Chế Độ Chờ Owner Duyệt Thủ Công (Đang Bật)</span>
                    </>
                  )}
                </div>
                <p className="text-[11px] opacity-90 leading-relaxed">
                  {cardAutoApproveValid
                    ? 'Hệ thống tự động kiểm tra, tự duyệt và tự cộng Linh Thạch ngay lập tức khi có người nạp, đồng thời gửi ngay vào Lịch Sử Giao Dịch & Quản Lý Giao Dịch (không phải đợi duyệt). Owner vẫn có thể hậu kiểm và bấm Thu Hồi LT nếu thẻ lỗi.'
                    : 'Tất cả thẻ nạp đều dừng ở mục Chờ Xác Thực để Owner kiểm tra trước khi cộng Linh Thạch.'}
                </p>
              </div>
              <button
                type="button"
                disabled={cardSettingsSaving}
                onClick={() => void handleToggleCardAutoApprove()}
                className={`inline-flex min-h-[38px] shrink-0 items-center justify-center rounded-xl border px-3.5 py-2 text-xs font-bold transition-colors cursor-pointer disabled:opacity-50 ${
                  cardAutoApproveValid
                    ? 'border-amber-400/60 bg-amber-500/20 text-amber-100 hover:bg-amber-500/30'
                    : 'border-emerald-400/60 bg-emerald-500/20 text-emerald-100 hover:bg-emerald-500/30'
                }`}
              >
                {cardSettingsSaving
                  ? 'Đang lưu...'
                  : cardAutoApproveValid
                  ? 'Đổi sang Chờ Duyệt Thủ Công'
                  : 'Bật Tự Động Cộng Ngay'}
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px]">
              <div
                className={`flex items-start gap-2 rounded-xl border px-3 py-2 ${
                  cardGatewayConfigured || cardAutoApproveValid
                    ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
                    : 'border-cyan-500/35 bg-cyan-950/30 text-cyan-100'
                }`}
              >
                {cardGatewayConfigured || cardAutoApproveValid ? (
                  <ShieldCheck className="h-4 w-4 text-emerald-400 shrink-0 mt-0.5" />
                ) : (
                  <Clock className="h-4 w-4 text-cyan-300 shrink-0 mt-0.5" />
                )}
                <div>
                  <p className="font-bold">
                    {cardGatewayConfigured
                      ? 'Cổng Gạch Thẻ 24/7: Đã kết nối'
                      : cardAutoApproveValid
                      ? 'Xử Lý Khi Owner Off: Tự Cộng Ngay'
                      : 'Xử Lý Khi Owner Off: Lưu Hàng Chờ'}
                  </p>
                  <p className="text-[10px] opacity-85 mt-0.5 leading-snug">
                    {cardGatewayConfigured
                      ? 'Thẻ được nhà mạng xác thực và cộng Linh Thạch tự động 24/7.'
                      : cardAutoApproveValid
                      ? 'Hệ thống kiểm tra định dạng thẻ chuẩn & cộng Linh Thạch ngay (0 giây chờ).'
                      : 'Thẻ nạp lúc bạn offline được lưu an toàn tại tab Chờ Xác Thực.'}
                  </p>
                </div>
              </div>

              <div
                className={`flex items-start gap-2 rounded-xl border px-3 py-2 ${
                  smtpConfigured
                    ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
                    : 'border-slate-700 bg-[#071222]/80 text-slate-300'
                }`}
              >
                <Mail
                  className={`h-4 w-4 shrink-0 mt-0.5 ${
                    smtpConfigured ? 'text-emerald-400' : 'text-slate-400'
                  }`}
                />
                <div>
                  <p className="font-bold">
                    {smtpConfigured
                      ? 'Thông báo Gmail khi có thẻ mới: Đang bật'
                      : 'Thông báo Gmail khi có thẻ mới: Chưa bật SMTP'}
                  </p>
                  <p className="text-[10px] opacity-85 mt-0.5 leading-snug">
                    {smtpConfigured
                      ? 'Mỗi khi có người nạp thẻ mới, hệ thống gửi email báo ngay về Gmail Owner.'
                      : 'Lịch sử thẻ vẫn lưu đầy đủ trong Quản Lý Thẻ để Owner hậu kiểm.'}
                  </p>
                </div>
              </div>
            </div>

            {cardActionError && (
              <div className="rounded-xl border border-red-500/50 bg-red-950/50 px-3.5 py-2.5 text-xs text-red-200">
                {cardActionError}
              </div>
            )}

            {cardActionSuccess && (
              <div className="flex items-start gap-2 rounded-xl border border-emerald-500/50 bg-emerald-950/50 px-3.5 py-2.5 text-xs font-semibold text-emerald-200">
                <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0 mt-0.5" />
                <span>{cardActionSuccess}</span>
              </div>
            )}

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div className="flex items-center gap-1.5 overflow-x-auto pb-1 no-scrollbar sm:pb-0">
                {[
                  { id: 'pending', label: 'Chờ Xác Thực', count: ownerCards.filter((c) => c.status === 'pending').length },
                  { id: 'approved', label: 'Đã Cộng LT', count: ownerCards.filter((c) => c.status === 'approved').length },
                  { id: 'rejected', label: 'Thẻ Lỗi', count: ownerCards.filter((c) => c.status === 'rejected').length },
                  { id: 'all', label: 'Tất Cả', count: ownerCards.length },
                ].map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setCardFilter(tab.id as any)}
                    className={`inline-flex min-h-[36px] shrink-0 whitespace-nowrap items-center gap-1.5 rounded-xl border px-2.5 py-1 text-xs font-bold transition-colors cursor-pointer ${
                      cardFilter === tab.id
                        ? 'border-pink-400 bg-pink-500/20 text-pink-200'
                        : 'border-slate-700/80 bg-[#0d1e36] text-slate-400 hover:text-white'
                    }`}
                  >
                    <span>{tab.label}</span>
                    <span className="rounded bg-slate-800 px-1.5 py-0.2 text-[10px] font-mono">
                      {tab.count}
                    </span>
                  </button>
                ))}
              </div>

              <div className="relative flex-1 sm:max-w-[210px]">
                <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={cardSearch}
                  onChange={(e) => setCardSearch(e.target.value)}
                  placeholder="Tìm tài khoản, seri..."
                  className="w-full rounded-xl border border-slate-700/80 bg-[#071222] py-1.5 pl-8 pr-7 text-xs text-white placeholder-slate-500 focus:border-pink-400 focus:outline-none"
                />
                {cardSearch && (
                  <button
                    type="button"
                    onClick={() => setCardSearch('')}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>

            <div className="space-y-3 max-h-[520px] overflow-y-auto pr-0.5">
              {cardsLoading ? (
                <div className="flex items-center justify-center py-12 text-slate-400 gap-2">
                  <Loader2 className="h-5 w-5 animate-spin text-pink-400" />
                  <span className="text-xs">Đang tải danh sách thẻ cào...</span>
                </div>
              ) : filteredOwnerCards.length === 0 ? (
                <div className="rounded-xl border border-slate-700/60 bg-[#071222] p-8 text-center text-xs text-slate-400">
                  Không có thẻ nào trong mục này.
                </div>
              ) : (
                filteredOwnerCards.map((card) => {
                  const isBusy = cardActionBusyId === card.id;
                  const pinVisible = Boolean(revealedCardPins[card.id]);
                  const selectedAmount = Number(cardActualAmounts[card.id] || card.declaredAmount) || card.declaredAmount;
                  const expectedLinhThach = Math.floor((selectedAmount * 15) / 10000);
                  const assessment = card.validationCheck?.usableAssessment;

                  return (
                    <div
                      key={card.id}
                      className={`rounded-xl border p-4 space-y-3 ${
                        card.status === 'approved'
                          ? 'border-emerald-500/40 bg-[#091e24]'
                          : card.status === 'rejected'
                          ? 'border-red-500/40 bg-[#1c1018]'
                          : 'border-pink-500/45 bg-[#0d1e36]'
                      }`}
                    >
                      {/* Top row: user + card info + status */}
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2 text-xs">
                            <span className="rounded-md bg-pink-500/20 border border-pink-400/40 px-2 py-0.5 font-bold text-pink-200">
                              {card.cardType}
                            </span>
                            <span className="font-mono font-extrabold text-amber-300 text-sm">
                              {(card.actualAmount || card.declaredAmount).toLocaleString('vi-VN')} VNĐ
                            </span>
                            <span className="text-emerald-300 font-bold">
                              (+{card.linhThachAmount} Linh Thạch)
                            </span>
                          </div>
                          <div className="mt-1 text-xs text-slate-300">
                            Người nạp:{' '}
                            <span className="font-bold text-white">{card.userDisplayName || card.userIdentifier}</span>{' '}
                            <span className="font-mono text-cyan-300">({card.userIdentifier}</span>
                            <span className="text-slate-400">
                              {' '}
                              · {card.userAuthType === 'gmail' ? 'Gmail' : 'Roblox'})
                            </span>
                          </div>
                          <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-slate-400">
                            <Clock className="h-3 w-3 shrink-0" />
                            <span className="tabular-nums">{formatProfileTxDate(card.createdAt)}</span>
                          </div>
                        </div>

                        {card.status === 'approved' ? (
                          <span className="inline-flex items-center gap-1 rounded-lg border border-emerald-400/50 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-bold text-emerald-300 shrink-0">
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            <span>Đã Nạp · Đã Cộng</span>
                          </span>
                        ) : card.status === 'rejected' ? (
                          <span className="inline-flex items-center gap-1 rounded-lg border border-red-400/50 bg-red-500/15 px-2.5 py-1 text-[11px] font-bold text-red-300 shrink-0">
                            <XCircle className="h-3.5 w-3.5" />
                            <span>Thẻ Lỗi</span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded-lg border border-amber-400/50 bg-amber-500/15 px-2.5 py-1 text-[11px] font-bold text-amber-200 shrink-0">
                            <Clock className="h-3.5 w-3.5" />
                            <span>Chờ Xác Thực</span>
                          </span>
                        )}
                      </div>

                      {/* Serial & PIN inspection box */}
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 rounded-xl border border-slate-700/80 bg-[#071222] p-3 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <span className="text-[10px] uppercase tracking-wider text-slate-400 block">
                              Số Seri
                            </span>
                            <span className="font-mono font-bold text-white break-all">
                              {card.serial || 'Không có'}
                            </span>
                          </div>
                          <button
                            type="button"
                            disabled={!card.serial}
                            onClick={() => void handleCopyCardText(`serial-${card.id}`, card.serial)}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-[#0b1628] px-2 py-1 text-[11px] font-semibold text-cyan-200 hover:border-cyan-400 cursor-pointer shrink-0 disabled:opacity-40"
                          >
                            {copiedCardField === `serial-${card.id}` ? (
                              <>
                                <Check className="h-3 w-3 text-emerald-400" />
                                <span>Đã chép</span>
                              </>
                            ) : (
                              <>
                                <Copy className="h-3 w-3" />
                                <span>Chép</span>
                              </>
                            )}
                          </button>
                        </div>

                        <div className="flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <span className="text-[10px] uppercase tracking-wider text-slate-400 block">
                              Mã Thẻ (PIN)
                            </span>
                            <span className="font-mono font-bold text-amber-200 break-all">
                              {card.pin
                                ? pinVisible
                                  ? card.pin
                                  : '•'.repeat(Math.max(8, card.pin.length))
                                : 'Không có'}
                            </span>
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              disabled={!card.pin}
                              onClick={() =>
                                setRevealedCardPins((prev) => ({
                                  ...prev,
                                  [card.id]: !prev[card.id],
                                }))
                              }
                              aria-label={pinVisible ? 'Ẩn mã thẻ' : 'Hiện mã thẻ'}
                              className="inline-flex items-center justify-center rounded-lg border border-slate-700 bg-[#0b1628] p-1.5 text-slate-300 hover:text-white cursor-pointer disabled:opacity-40"
                            >
                              {pinVisible ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                            </button>
                            <button
                              type="button"
                              disabled={!card.pin}
                              onClick={() => void handleCopyCardText(`pin-${card.id}`, card.pin)}
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-[#0b1628] px-2 py-1 text-[11px] font-semibold text-amber-200 hover:border-amber-400 cursor-pointer disabled:opacity-40"
                            >
                              {copiedCardField === `pin-${card.id}` ? (
                                <>
                                  <Check className="h-3 w-3 text-emerald-400" />
                                  <span>Đã chép</span>
                                </>
                              ) : (
                                <>
                                  <Copy className="h-3 w-3" />
                                  <span>Chép</span>
                                </>
                              )}
                            </button>
                          </div>
                        </div>
                      </div>

                      {/* System Usability Check Result */}
                      <div
                        className={`flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-xl border px-3 py-2.5 text-xs ${
                          assessment === 'valid_format'
                            ? 'border-emerald-500/40 bg-emerald-950/30 text-emerald-200'
                            : assessment === 'duplicate' || assessment === 'invalid'
                            ? 'border-red-500/40 bg-red-950/30 text-red-200'
                            : 'border-amber-500/40 bg-amber-950/30 text-amber-200'
                        }`}
                      >
                        <div className="flex items-start gap-2 min-w-0">
                          {assessment === 'valid_format' ? (
                            <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0 mt-0.5" />
                          ) : (
                            <AlertTriangle className="h-4 w-4 text-amber-400 shrink-0 mt-0.5" />
                          )}
                          <div className="min-w-0">
                            <div className="font-bold">
                              Kiểm tra hệ thống:{' '}
                              {assessment === 'valid_format'
                                ? 'Chuẩn định dạng · Có thể xác thực'
                                : assessment === 'duplicate'
                                ? 'Cảnh báo trùng thẻ'
                                : assessment === 'invalid'
                                ? 'Dãy số bất thường / không hợp lệ'
                                : 'Cần kiểm tra kỹ định dạng'}
                            </div>
                            <div className="text-[11px] opacity-90">{card.validationCheck?.detail}</div>
                          </div>
                        </div>

                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleVerifyCheckCard(card.id)}
                          className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-cyan-400/60 bg-cyan-500/15 px-3 py-1.5 text-[11px] font-bold text-cyan-200 hover:bg-cyan-500/25 cursor-pointer shrink-0 disabled:opacity-50"
                        >
                          {isBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShieldCheck className="h-3.5 w-3.5" />}
                          <span>Kiểm Tra Thẻ</span>
                        </button>
                      </div>

                      {/* Owner Approval / Rejection Controls */}
                      {card.status !== 'approved' && (
                        <div className="space-y-2.5 border-t border-slate-700/60 pt-3">
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                            <div>
                              <label className="block text-[11px] font-semibold text-slate-300 mb-1">
                                Xác nhận mệnh giá thực tế:
                              </label>
                              <select
                                value={String(selectedAmount)}
                                onChange={(e) =>
                                  setCardActualAmounts((prev) => ({
                                    ...prev,
                                    [card.id]: e.target.value,
                                  }))
                                }
                                className="w-full rounded-xl border border-slate-700 bg-[#071222] px-3 py-2 text-xs text-white focus:border-emerald-400 focus:outline-none"
                              >
                                {[10000, 20000, 50000, 100000, 200000, 500000].map((amt) => (
                                  <option key={amt} value={String(amt)}>
                                    {amt.toLocaleString('vi-VN')} VNĐ (+{Math.floor((amt * 15) / 10000)} Linh Thạch)
                                  </option>
                                ))}
                              </select>
                            </div>
                            <div>
                              <label className="block text-[11px] font-semibold text-slate-300 mb-1">
                                Lý do nếu thẻ lỗi (tùy chọn):
                              </label>
                              <input
                                type="text"
                                value={cardRejectReasons[card.id] || ''}
                                onChange={(e) =>
                                  setCardRejectReasons((prev) => ({
                                    ...prev,
                                    [card.id]: e.target.value,
                                  }))
                                }
                                placeholder="VD: Thẻ đã sử dụng / sai mệnh giá..."
                                className="w-full rounded-xl border border-slate-700 bg-[#071222] px-3 py-2 text-xs text-white placeholder-slate-500 focus:border-red-400 focus:outline-none"
                              />
                            </div>
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleApproveCard(card)}
                              className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl border border-emerald-400/70 bg-emerald-500/20 px-4 py-2 text-xs font-bold text-emerald-100 hover:bg-emerald-500/30 cursor-pointer disabled:opacity-50"
                            >
                              {isBusy ? (
                                <Loader2 className="h-4 w-4 animate-spin" />
                              ) : (
                                <CheckCircle2 className="h-4 w-4 text-emerald-300" />
                              )}
                              <span>Dùng Được · Cộng +{expectedLinhThach} Linh Thạch</span>
                            </button>

                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleRejectCard(card)}
                              className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl border border-red-400/60 bg-red-500/15 px-4 py-2 text-xs font-bold text-red-200 hover:bg-red-500/25 cursor-pointer disabled:opacity-50"
                            >
                              <XCircle className="h-4 w-4 text-red-400" />
                              <span>Không Dùng Được · Từ Chối</span>
                            </button>
                          </div>
                        </div>
                      )}

                      {card.status === 'approved' && (
                        <div className="space-y-2 border-t border-slate-700/60 pt-2.5">
                          {card.verifiedNote && (
                            <div className="rounded-lg border border-emerald-500/30 bg-emerald-950/30 px-3 py-2 text-[11px] font-semibold text-emerald-300">
                              {card.verifiedNote} (Xử lý: {card.processedBy || 'Hệ Thống Tự Động'})
                            </div>
                          )}
                          <div className="flex flex-col sm:flex-row gap-2">
                            <input
                              type="text"
                              value={cardRejectReasons[card.id] || ''}
                              onChange={(e) =>
                                setCardRejectReasons((prev) => ({
                                  ...prev,
                                  [card.id]: e.target.value,
                                }))
                              }
                              placeholder="Lý do nếu phát hiện thẻ giả / đã dùng..."
                              className="flex-1 rounded-xl border border-slate-700 bg-[#071222] px-3 py-1.5 text-xs text-white placeholder-slate-500 focus:border-red-400 focus:outline-none"
                            />
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleRevokeCard(card)}
                              className="inline-flex min-h-[34px] shrink-0 items-center justify-center gap-1.5 rounded-xl border border-red-400/60 bg-red-500/15 px-3 py-1.5 text-[11px] font-bold text-red-200 hover:bg-red-500/25 cursor-pointer disabled:opacity-50"
                            >
                              {isBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <XCircle className="h-3.5 w-3.5 text-red-400" />}
                              <span>Thẻ Lỗi · Thu Hồi {card.linhThachAmount} LT</span>
                            </button>
                          </div>
                        </div>
                      )}

                      {card.status === 'rejected' && card.rejectReason && (
                        <div className="rounded-lg border border-red-500/30 bg-red-950/30 px-3 py-2 text-[11px] text-red-300">
                          Lý do từ chối: {card.rejectReason}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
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
                    Chuyển Linh Thạch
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
                aria-label="Đóng hộp thoại Chuyển Linh Thạch"
                className="rounded-lg p-1 text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {!isBalanceUnlocked && (
              <div className="mt-4 flex items-start gap-2.5 rounded-xl border border-amber-500/50 bg-amber-950/40 px-3.5 py-3 text-xs leading-relaxed text-amber-200">
                <Lock className="mt-0.5 h-4 w-4 text-amber-400 shrink-0" />
                <span>
                  Số dư Linh Thạch của tài khoản bạn hiện đang bị khoá. Mở khóa xin vui lòng liên
                  hệ support owner, admin trong discord.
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

      {/* Delete Account Modals */}
      {deleteStep === 'warn1' && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl border border-red-500/50 bg-[#0b1628] p-6 shadow-2xl space-y-4">
            <h3 className="font-display text-base font-bold text-red-200">Cảnh Báo Xóa Tài Khoản</h3>
            <p className="text-sm text-slate-300 font-semibold">Bạn Có Chắc Xóa Tài Khoản Mình Không?</p>
            <p className="text-xs text-slate-400">Tất cả dữ liệu, số dư và lịch sử giao dịch sẽ bị xóa vĩnh viễn và không thể khôi phục.</p>
            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setDeleteStep('idle')}
                className="rounded-xl border border-slate-600 bg-[#071222] px-4 py-2 text-xs font-bold text-slate-200 hover:border-slate-400 cursor-pointer"
              >
                Hủy
              </button>
              <button
                type="button"
                onClick={() => setDeleteStep('warn2')}
                className="rounded-xl border border-red-500 bg-red-600 px-4 py-2 text-xs font-bold text-white hover:bg-red-500 cursor-pointer"
              >
                Tiếp tục
              </button>
            </div>
          </div>
        </div>
      )}

      {deleteStep === 'warn2' && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl border border-red-500/50 bg-[#0b1628] p-6 shadow-2xl space-y-4">
            <h3 className="font-display text-base font-bold text-red-200">Xác Nhận Cuối Cùng</h3>
            <p className="text-sm text-red-300 font-bold">Xác Nhận Để Xóa Tài Khoản</p>
            <p className="text-xs text-slate-400">Hành động này sẽ xóa vĩnh viễn tài khoản của bạn. Bạn sẽ cần xác thực Captcha và OTP ở bước tiếp theo.</p>
            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setDeleteStep('idle')}
                className="rounded-xl border border-slate-600 bg-[#071222] px-4 py-2 text-xs font-bold text-slate-200 hover:border-slate-400 cursor-pointer"
              >
                Hủy
              </button>
              <button
                type="button"
                onClick={() => setDeleteStep('captcha')}
                className="rounded-xl border border-red-500 bg-red-600 px-4 py-2 text-xs font-bold text-white hover:bg-red-500 cursor-pointer"
              >
                Xác Nhận Để Xóa Tài Khoản
              </button>
            </div>
          </div>
        </div>
      )}

      <HumanVerifyModal
        open={deleteStep === 'captcha'}
        onClose={() => setDeleteStep('idle')}
        onVerified={async () => {
          await handleRequestDeleteOtp();
        }}
      />

      {deleteStep === 'otp' && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl border border-red-500/50 bg-[#0b1628] p-6 shadow-2xl space-y-4">
            <h3 className="font-display text-base font-bold text-red-200">Xác Minh OTP Xóa Tài Khoản</h3>
            <p className="text-xs text-slate-300">Vui lòng nhập mã OTP 6 chữ số đã được gửi đến hệ thống để hoàn tất xóa tài khoản.</p>
            {deleteMockOtp && (
              <div className="rounded-lg border border-amber-500/40 bg-amber-950/30 p-2 text-xs text-amber-200 font-mono">
                Mã OTP thử nghiệm (Demo): <strong>{deleteMockOtp}</strong>
              </div>
            )}
            <div>
              <input
                type="text"
                maxLength={6}
                value={deleteOtp}
                onChange={(e) => setDeleteOtp(e.target.value)}
                placeholder="Nhập 6 số OTP..."
                className="w-full rounded-xl border border-slate-700 bg-[#071222] px-3.5 py-3 font-mono text-center text-lg text-white tracking-widest placeholder-slate-500 focus:border-red-400 focus:outline-none"
              />
            </div>
            {deleteError && (
              <div className="rounded-xl border border-red-500/50 bg-red-950/50 px-3.5 py-2.5 text-xs text-red-200">
                {deleteError}
              </div>
            )}
            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setDeleteStep('idle')}
                className="rounded-xl border border-slate-600 bg-[#071222] px-4 py-2 text-xs font-bold text-slate-200 hover:border-slate-400 cursor-pointer"
              >
                Hủy
              </button>
              <button
                type="button"
                onClick={handleVerifyDeleteAccount}
                disabled={deleteLoading}
                className="inline-flex items-center gap-2 rounded-xl border border-red-500 bg-red-600 px-5 py-2 text-xs font-bold text-white hover:bg-red-500 cursor-pointer disabled:opacity-50"
              >
                {deleteLoading && <Loader2 className="h-4 w-4 animate-spin" />}
                <span>Xác Nhận Xóa Vĩnh Viễn</span>
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Owner Verification (Tích Xanh) Modal */}
      {isOwnerUser && verifyModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
        >
          <div className="w-full max-w-lg rounded-2xl border border-sky-400/45 bg-[#0b1628] p-5 sm:p-6 shadow-2xl space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-700/60 pb-3.5">
              <div className="flex items-center gap-3">
                <img
                  src={TICH_XANH_BADGE_URL}
                  alt="Huy Hiệu Tích Xanh Battle Ultra Sea"
                  className="h-10 w-10 object-contain shrink-0 drop-shadow-[0_0_8px_rgba(56,189,248,0.65)]"
                />
                <div>
                  <h3 className="font-display text-base font-bold text-white">
                    Xác Minh Huy Hiệu Tích Xanh
                  </h3>
                  <p className="text-xs text-slate-400">
                    Chỉ dành riêng cho Owner cấp huy hiệu Tích Xanh Battle Ultra Sea
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setVerifyModalOpen(false)}
                aria-label="Đóng hộp thoại Xác Minh"
                className="rounded-lg p-1 text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label
                  htmlFor="owner-verify-username-input"
                  className="mb-1.5 block text-xs font-semibold text-slate-200"
                >
                  Tên đăng nhập tài khoản cần xác minh
                </label>
                <input
                  id="owner-verify-username-input"
                  type="text"
                  value={verifyTargetInput}
                  onChange={(e) => {
                    setVerifyTargetInput(e.target.value);
                    setVerifyError(null);
                  }}
                  placeholder="Nhập tên đăng nhập (Gmail hoặc Roblox)..."
                  className="w-full rounded-xl border border-slate-700 bg-[#071222] px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:border-sky-400 focus:outline-none"
                />
              </div>

              {/* Hai nút: bên trái Xác Minh Liền, bên phải 30 Ngày */}
              <div className="grid grid-cols-2 gap-3 pt-1">
                <button
                  type="button"
                  disabled={verifyBusyMode !== null || !verifyTargetInput.trim()}
                  onClick={() => void handleSubmitOwnerVerify('instant')}
                  className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-emerald-400/70 bg-emerald-500/20 px-4 py-2.5 text-xs sm:text-sm font-bold text-emerald-100 transition-colors hover:bg-emerald-500/30 cursor-pointer disabled:opacity-50"
                >
                  {verifyBusyMode === 'instant' ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <ShieldCheck className="h-4 w-4 text-emerald-300 shrink-0" />
                  )}
                  <span>Xác Minh Liền</span>
                </button>

                <button
                  type="button"
                  disabled={verifyBusyMode !== null || !verifyTargetInput.trim()}
                  onClick={() => void handleSubmitOwnerVerify('30_days')}
                  className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-sky-400/70 bg-sky-500/20 px-4 py-2.5 text-xs sm:text-sm font-bold text-sky-100 transition-colors hover:bg-sky-500/30 cursor-pointer disabled:opacity-50"
                >
                  {verifyBusyMode === '30_days' ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Clock className="h-4 w-4 text-sky-300 shrink-0" />
                  )}
                  <span>30 Ngày</span>
                </button>
              </div>

              {verifyError && (
                <div className="rounded-xl border border-red-500/50 bg-red-950/50 px-3.5 py-2.5 text-xs text-red-200">
                  {verifyError}
                </div>
              )}

              {verifySuccess && (
                <div className="flex items-start gap-2 rounded-xl border border-emerald-500/50 bg-emerald-950/50 px-3.5 py-2.5 text-xs font-semibold text-emerald-200">
                  <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0 mt-0.5" />
                  <span>{verifySuccess}</span>
                </div>
              )}
            </div>

            {/* Danh sách đang chờ 30 ngày & đã xác minh */}
            <div className="border-t border-slate-700/60 pt-3.5 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-300">
                  Danh sách xác minh ({verificationRecords.length})
                </span>
                <button
                  type="button"
                  onClick={() => void loadOwnerVerifications()}
                  className="text-[11px] font-semibold text-sky-300 hover:text-sky-200 cursor-pointer"
                >
                  Làm mới
                </button>
              </div>

              {verifyListLoading ? (
                <div className="flex items-center justify-center py-6 text-xs text-slate-400 gap-2">
                  <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
                  <span>Đang tải...</span>
                </div>
              ) : verificationRecords.length === 0 ? (
                <div className="rounded-xl border border-slate-700/60 bg-[#071222] p-4 text-center text-xs text-slate-400">
                  Chưa có tài khoản nào được xác minh hoặc chờ 30 ngày.
                </div>
              ) : (
                <div className="space-y-2 max-h-52 overflow-y-auto pr-1">
                  {verificationRecords.map((rec) => {
                    const grantMs = Date.parse(rec.grantAt);
                    const remainingMs = Math.max(0, grantMs - Date.now());
                    const remainingDays = Math.ceil(remainingMs / (24 * 60 * 60 * 1000));

                    return (
                      <div
                        key={rec.key}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-700/70 bg-[#071222] px-3 py-2.5 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="font-mono font-bold text-white truncate">
                              {rec.identifier}
                            </span>
                            {rec.status === 'verified' && <VerifiedBadge size="sm" />}
                          </div>
                          <div className="text-[11px] text-slate-400 mt-0.5">
                            {rec.status === 'verified'
                              ? `Đã cấp Tích Xanh · ${rec.emailSent ? 'Đã gửi Gmail' : 'Chưa gửi Gmail / Roblox'}`
                              : `Chờ 30 Ngày (còn ~${remainingDays} ngày)`}
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          {rec.status === 'pending' && (
                            <button
                              type="button"
                              onClick={() => void handleSubmitOwnerVerify('instant', rec.identifier)}
                              className="rounded-lg border border-emerald-400/60 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-bold text-emerald-200 hover:bg-emerald-500/25 cursor-pointer"
                            >
                              Xác Minh Liền
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => void handleRevokeVerification(rec.key)}
                            className="rounded-lg border border-red-500/50 bg-red-950/40 px-2.5 py-1 text-[11px] font-bold text-red-200 hover:bg-red-900/60 cursor-pointer"
                          >
                            Gỡ
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
      </div>
    </div>
  );
}
