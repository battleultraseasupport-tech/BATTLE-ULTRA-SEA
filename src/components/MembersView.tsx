import React, { useState, useEffect, useMemo } from 'react';
import {
  Users,
  Mail,
  Gamepad2,
  MoreHorizontal,
  Check,
  ArrowLeft,
  ShieldCheck,
  Loader2,
  Crown,
  Ban,
  UserCheck,
  Search,
  X,
  AlertTriangle,
  KeyRound,
  Eye,
  EyeOff,
  Copy,
  Link2,
  Lock,
  Unlock,
  ArrowRightLeft,
  ArrowDownLeft,
  ArrowUpRight,
  History,
  Clock,
} from 'lucide-react';
import type { AuthProviderType, AuthUser, UserRole, LinhThachTransaction } from '../types.ts';
import { apiFetch, readJsonSafe } from '../lib/http.ts';
import {
  formatLinhThachCompact,
  formatLinhThachFull,
  LINH_THACH_ICON_URL,
} from '../lib/linhThach.ts';
import { ConfirmButton, DeclineButton } from './TactileButtons.tsx';

function formatTxDate(isoString: string): string {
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

interface MembersViewProps {
  authToken: string;
  currentUser: AuthUser | null;
  canEditRoles?: boolean;
  canBanMembers?: boolean;
  canResetAccounts?: boolean;
  canManageBalance?: boolean;
  onRecoverToken?: () => Promise<string | null>;
  onBack: () => void;
}

export interface MemberRow {
  identifier: string;
  authType: AuthProviderType;
  role: UserRole;
  isOwner?: boolean;
  banned?: boolean;
  bannedAt?: string | null;
  bannedBy?: string | null;
  linhThachUnlocked?: boolean;
  linhThach?: number;
  linhThachExact?: string;
  linhThachInf?: boolean;
  createdAt: string;
}

type FilterCategory = 'all' | 'user' | 'tester' | 'manager' | 'admin' | 'owner' | 'ban';

function readFallbackStoredToken(): string {
  if (typeof window === 'undefined') return '';
  try {
    const localVal = window.localStorage.getItem('bus_active_session_token_v1');
    if (localVal && localVal.trim()) return localVal.trim();
  } catch {
    // Ignore storage read error
  }
  try {
    const sessionVal = window.sessionStorage.getItem('bus_active_session_token_v1');
    if (sessionVal && sessionVal.trim()) return sessionVal.trim();
  } catch {
    // Ignore storage read error
  }
  return '';
}

export function MembersView({
  authToken,
  currentUser,
  canEditRoles = false,
  canBanMembers = false,
  canResetAccounts = false,
  canManageBalance = false,
  onRecoverToken,
  onBack,
}: MembersViewProps) {
  const isCallerOwner =
    currentUser?.identifier?.toLowerCase() === 'battleultraseasupport@gmail.com' ||
    currentUser?.identifier?.toLowerCase() === 'battleultraseasupport' ||
    currentUser?.identifier?.toLowerCase() === 'hieuchoyyyyy';

  const isCallerAdmin = isCallerOwner || currentUser?.role === 'admin';

  // Tabs for Admin / Owner:
  // 'members' = Quản Lý Thành Viên
  // 'all-tx' = Tất Cả Giao Dịch
  // 'my-tx' = Lịch Sử Của Tôi
  const [adminTab, setAdminTab] = useState<'members' | 'all-tx' | 'my-tx'>('members');

  // Transactions state
  const [myTransactions, setMyTransactions] = useState<LinhThachTransaction[]>([]);
  const [allTransactions, setAllTransactions] = useState<LinhThachTransaction[]>([]);
  const [txSearch, setTxSearch] = useState('');
  const [myTxFilter, setMyTxFilter] = useState<'all' | 'in' | 'out'>('all');

  const [members, setMembers] = useState<MemberRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [feedbackMsg, setFeedbackMsg] = useState<string | null>(null);
  const [activeMenuKey, setActiveMenuKey] = useState<string | null>(null);

  // Filter & Search states
  const [selectedCategory, setSelectedCategory] = useState<FilterCategory>('all');
  const [searchQuery, setSearchQuery] = useState('');

  // Ban confirmation modal state
  const [banConfirmTarget, setBanConfirmTarget] = useState<{
    member: MemberRow;
    action: 'ban' | 'unban';
  } | null>(null);
  const [banBusy, setBanBusy] = useState(false);

  // Reset Account (Owner & Admin only) modal state
  const [resetModalOpen, setResetModalOpen] = useState(false);
  const [resetIdentifierInput, setResetIdentifierInput] = useState('');
  const [resetAuthTypeInput, setResetAuthTypeInput] = useState<'auto' | AuthProviderType>('auto');
  const [resetLookupTarget, setResetLookupTarget] = useState<{
    identifier: string;
    authType: AuthProviderType;
    role: UserRole;
    isOwner?: boolean;
    banned?: boolean;
  } | null>(null);
  const [resetNewPassword, setResetNewPassword] = useState('');
  const [resetConfirmPassword, setResetConfirmPassword] = useState('');
  const [showResetPassword, setShowResetPassword] = useState(false);
  const [resetActionMode, setResetActionMode] = useState<'link' | 'direct'>('link');
  const [resetRecipientEmail, setResetRecipientEmail] = useState('');
  const [generatedResetLink, setGeneratedResetLink] = useState<{
    resetUrl: string;
    recipientEmail: string;
    expiresAt: string;
    emailDispatched: boolean;
    emailNote?: string;
  } | null>(null);
  const [copiedResetLink, setCopiedResetLink] = useState(false);
  const [resetBusy, setResetBusy] = useState(false);
  const [resetErrorMsg, setResetErrorMsg] = useState<string | null>(null);

  // Check Login Info (Owner & Admin only) modal state
  const [checkModalOpen, setCheckModalOpen] = useState(false);
  const [checkIdentifierInput, setCheckIdentifierInput] = useState('');
  const [checkAuthTypeInput, setCheckAuthTypeInput] = useState<AuthProviderType>('gmail');
  const [checkResult, setCheckResult] = useState<{
    identifier: string;
    authType: AuthProviderType;
    role: UserRole;
    isOwner?: boolean;
    banned?: boolean;
    bannedAt?: string | null;
    createdAt?: string;
    passwordHash?: string;
  } | null>(null);
  const [checkBusy, setCheckBusy] = useState(false);
  const [checkErrorMsg, setCheckErrorMsg] = useState<string | null>(null);
  const [compareOpen, setCompareOpen] = useState(false);
  const [comparePassword, setComparePassword] = useState('');
  const [compareShowPassword, setCompareShowPassword] = useState(false);
  const [compareBusy, setCompareBusy] = useState(false);
  const [compareResult, setCompareResult] = useState<'matched' | 'mismatch' | null>(null);
  const [compareCandidateHash, setCompareCandidateHash] = useState<string | null>(null);
  const [compareErrorMsg, setCompareErrorMsg] = useState<string | null>(null);
  const [copiedHash, setCopiedHash] = useState(false);

  const memberApiFetch = async (path: string, init: RequestInit = {}): Promise<Response> => {
    const sendWithToken = (tokenValue: string) => {
      const headers = new Headers(init.headers);
      if (tokenValue) {
        headers.set('Authorization', `Bearer ${tokenValue}`);
      } else {
        headers.delete('Authorization');
      }
      return apiFetch(path, { ...init, headers });
    };

    const initialToken = authToken || readFallbackStoredToken();
    const firstRes = await sendWithToken(initialToken);
    if (firstRes.status !== 401 || !onRecoverToken) {
      return firstRes;
    }
    const recoveredToken = await onRecoverToken();
    if (!recoveredToken) {
      return firstRes;
    }
    return sendWithToken(recoveredToken);
  };

  useEffect(() => {
    if (!activeMenuKey) return;
    const handleOutsideClick = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest('[data-role-menu-root="true"]')) return;
      setActiveMenuKey(null);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setActiveMenuKey(null);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [activeMenuKey]);

  const openResetModal = () => {
    setResetModalOpen(true);
    setResetIdentifierInput('');
    setResetAuthTypeInput('auto');
    setResetLookupTarget(null);
    setResetNewPassword('');
    setResetConfirmPassword('');
    setShowResetPassword(false);
    setResetActionMode('link');
    setResetRecipientEmail('');
    setGeneratedResetLink(null);
    setCopiedResetLink(false);
    setResetErrorMsg(null);
  };

  const openCheckModal = () => {
    setCheckModalOpen(true);
    setCheckIdentifierInput('');
    setCheckAuthTypeInput('gmail');
    setCheckResult(null);
    setCheckErrorMsg(null);
    setCompareOpen(false);
    setComparePassword('');
    setCompareShowPassword(false);
    setCompareResult(null);
    setCompareCandidateHash(null);
    setCompareErrorMsg(null);
  };

  const handleCheckLoginInfo = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanId = checkIdentifierInput.trim().toLowerCase();
    if (!cleanId) {
      setCheckErrorMsg(
        checkAuthTypeInput === 'gmail'
          ? 'Vui lòng nhập Gmail cần kiểm tra.'
          : 'Vui lòng nhập tên đăng nhập Roblox cần kiểm tra.'
      );
      return;
    }
    setCheckBusy(true);
    setCheckErrorMsg(null);
    setCheckResult(null);
    setCompareOpen(false);
    setComparePassword('');
    setCompareResult(null);
    setCompareCandidateHash(null);
    setCompareErrorMsg(null);
    try {
      const res = await memberApiFetch('/api/admin/users/lookup', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          identifier: cleanId,
          authType: checkAuthTypeInput,
        }),
      });
      const data = await readJsonSafe<{
        ok?: boolean;
        user?: {
          identifier: string;
          authType: AuthProviderType;
          role: UserRole;
          isOwner?: boolean;
          banned?: boolean;
          bannedAt?: string | null;
          createdAt?: string;
          passwordHash?: string;
        };
        error?: string;
      }>(res);
      if (!res.ok || !data.user) {
        throw new Error(data.error || 'Không tìm thấy tài khoản trong hệ thống.');
      }
      setCheckResult(data.user);
    } catch (err) {
      setCheckErrorMsg(
        err instanceof Error ? err.message : 'Lỗi kiểm tra thông tin đăng nhập.'
      );
    } finally {
      setCheckBusy(false);
    }
  };

  const handleComparePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!checkResult || !isCallerOwner) return;
    if (!comparePassword) {
      setCompareErrorMsg('Vui lòng nhập mật khẩu cần kiểm tra.');
      return;
    }
    setCompareBusy(true);
    setCompareErrorMsg(null);
    setCompareResult(null);
    setCompareCandidateHash(null);
    try {
      const res = await memberApiFetch('/api/admin/users/verify-password', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          identifier: checkResult.identifier,
          authType: checkResult.authType,
          candidatePassword: comparePassword,
        }),
      });
      const data = await readJsonSafe<{
        ok?: boolean;
        matched?: boolean;
        candidateHash?: string;
        error?: string;
      }>(res);
      if (!res.ok || data.ok !== true || typeof data.matched !== 'boolean') {
        throw new Error(data.error || 'Không thể kiểm tra mật khẩu.');
      }
      setCompareResult(data.matched ? 'matched' : 'mismatch');
      setCompareCandidateHash(data.candidateHash || null);
    } catch (err) {
      setCompareErrorMsg(
        err instanceof Error ? err.message : 'Lỗi khi kiểm tra mật khẩu.'
      );
    } finally {
      setCompareBusy(false);
    }
  };

  const handleLookupResetAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanId = resetIdentifierInput.trim().toLowerCase();
    if (!cleanId) {
      setResetErrorMsg('Vui lòng nhập Gmail hoặc tên/ID tài khoản Roblox.');
      return;
    }
    setResetBusy(true);
    setResetErrorMsg(null);
    try {
      const res = await memberApiFetch('/api/admin/users/lookup', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          identifier: cleanId,
          authType: resetAuthTypeInput === 'auto' ? undefined : resetAuthTypeInput,
        }),
      });
      const data = await readJsonSafe<{
        ok?: boolean;
        user?: {
          identifier: string;
          authType: AuthProviderType;
          role: UserRole;
          isOwner?: boolean;
          banned?: boolean;
        };
        error?: string;
      }>(res);
      if (!res.ok || !data.user) {
        throw new Error(data.error || 'Không tìm thấy tài khoản.');
      }
      setResetLookupTarget(data.user);
      const defaultEmail = data.user.authType === 'gmail' ? data.user.identifier : '';
      setResetRecipientEmail(defaultEmail);
      setGeneratedResetLink(null);
      setCopiedResetLink(false);
      setResetNewPassword('');
      setResetConfirmPassword('');

      // Khi nhập đúng Gmail bị mất, tự động tạo & gửi thông báo đặt lại mật khẩu luôn
      if (data.user.authType === 'gmail' && !data.user.banned && defaultEmail) {
        try {
          const linkRes = await memberApiFetch('/api/admin/users/create-reset-link', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              identifier: data.user.identifier,
              authType: data.user.authType,
              recipientEmail: defaultEmail,
            }),
          });
          const linkData = await readJsonSafe<{
            ok?: boolean;
            resetUrl?: string;
            recipientEmail?: string;
            expiresAt?: string;
            emailDispatched?: boolean;
            emailNote?: string;
          }>(linkRes);
          if (linkRes.ok && linkData.resetUrl) {
            setGeneratedResetLink({
              resetUrl: linkData.resetUrl,
              recipientEmail: linkData.recipientEmail || defaultEmail,
              expiresAt: linkData.expiresAt || '',
              emailDispatched: Boolean(linkData.emailDispatched),
              emailNote: linkData.emailNote,
            });
          }
        } catch {
          // Cho phép thử gửi lại thủ công nếu tự động gửi bị gián đoạn
        }
      }
    } catch (err) {
      setResetErrorMsg(err instanceof Error ? err.message : 'Lỗi tìm kiếm tài khoản.');
    } finally {
      setResetBusy(false);
    }
  };

  const handleCreateResetLink = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetLookupTarget) return;
    const cleanRecipient = resetRecipientEmail.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanRecipient)) {
      setResetErrorMsg('Vui lòng nhập Gmail hợp lệ của người yêu cầu để gửi link.');
      return;
    }
    setResetBusy(true);
    setResetErrorMsg(null);
    setCopiedResetLink(false);
    try {
      const res = await memberApiFetch('/api/admin/users/create-reset-link', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          identifier: resetLookupTarget.identifier,
          authType: resetLookupTarget.authType,
          recipientEmail: cleanRecipient,
        }),
      });
      const data = await readJsonSafe<{
        ok?: boolean;
        resetUrl?: string;
        recipientEmail?: string;
        expiresAt?: string;
        emailDispatched?: boolean;
        emailNote?: string;
        error?: string;
      }>(res);
      if (!res.ok || !data.resetUrl) {
        throw new Error(data.error || 'Không thể tạo liên kết đặt lại mật khẩu.');
      }
      setGeneratedResetLink({
        resetUrl: data.resetUrl,
        recipientEmail: data.recipientEmail || cleanRecipient,
        expiresAt: data.expiresAt || '',
        emailDispatched: Boolean(data.emailDispatched),
        emailNote: data.emailNote,
      });
    } catch (err) {
      setResetErrorMsg(err instanceof Error ? err.message : 'Lỗi tạo liên kết đặt lại mật khẩu.');
    } finally {
      setResetBusy(false);
    }
  };

  const handleCopyResetLink = async () => {
    if (!generatedResetLink?.resetUrl) return;
    try {
      await navigator.clipboard.writeText(generatedResetLink.resetUrl);
      setCopiedResetLink(true);
      setTimeout(() => setCopiedResetLink(false), 2500);
    } catch {
      // Ignore clipboard failure if blocked
    }
  };

  const handleConfirmResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetLookupTarget) return;
    if (resetNewPassword.length < 6) {
      setResetErrorMsg('Mật khẩu mới phải có ít nhất 6 ký tự.');
      return;
    }
    if (resetNewPassword !== resetConfirmPassword) {
      setResetErrorMsg('Mật khẩu nhập lại xác nhận không khớp.');
      return;
    }
    setResetBusy(true);
    setResetErrorMsg(null);
    try {
      const res = await memberApiFetch('/api/admin/users/reset-password', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          identifier: resetLookupTarget.identifier,
          authType: resetLookupTarget.authType,
          newPassword: resetNewPassword,
          confirmPassword: resetConfirmPassword,
        }),
      });
      const data = await readJsonSafe<{ ok?: boolean; error?: string }>(res);
      if (!res.ok) {
        throw new Error(data.error || 'Không thể đặt lại mật khẩu.');
      }
      const targetId = resetLookupTarget.identifier;
      setResetModalOpen(false);
      setResetLookupTarget(null);
      setFeedbackMsg(`Đã đặt lại mật khẩu thành công cho tài khoản ${targetId}.`);
      setTimeout(() => setFeedbackMsg(null), 4000);
    } catch (err) {
      setResetErrorMsg(err instanceof Error ? err.message : 'Lỗi đặt lại mật khẩu.');
    } finally {
      setResetBusy(false);
    }
  };

  const fetchMembers = async (options?: { silent?: boolean }) => {
    if (!isCallerAdmin) return;
    if (!options?.silent) {
      setLoading(true);
    }
    setErrorMsg(null);
    try {
      const res = await memberApiFetch('/api/admin/users');
      const data = await readJsonSafe<MemberRow[] & { error?: string }>(res);
      if (!res.ok) {
        throw new Error((data as { error?: string }).error || 'Không thể tải danh sách thành viên.');
      }
      setMembers(Array.isArray(data) ? data : []);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Lỗi tải thành viên.');
    } finally {
      if (!options?.silent) {
        setLoading(false);
      }
    }
  };

  const fetchMyTransactions = async () => {
    try {
      const res = await memberApiFetch('/api/transactions/my');
      const data = await readJsonSafe<{ ok?: boolean; transactions?: LinhThachTransaction[]; error?: string }>(res);
      if (res.ok && Array.isArray(data.transactions)) {
        setMyTransactions(data.transactions);
      }
    } catch {
      // Ignore background tx load error
    }
  };

  const fetchAllTransactions = async () => {
    if (!isCallerAdmin) return;
    try {
      const res = await memberApiFetch('/api/transactions/all');
      const data = await readJsonSafe<{ ok?: boolean; transactions?: LinhThachTransaction[]; error?: string }>(res);
      if (res.ok && Array.isArray(data.transactions)) {
        setAllTransactions(data.transactions);
      }
    } catch {
      // Ignore background tx load error
    }
  };

  useEffect(() => {
    if (isCallerAdmin) {
      setLoading(true);
      void Promise.allSettled([
        fetchMembers({ silent: true }),
        fetchAllTransactions(),
        fetchMyTransactions(),
      ]).finally(() => {
        setLoading(false);
      });
    } else {
      setLoading(true);
      void fetchMyTransactions().finally(() => {
        setLoading(false);
      });
    }
  }, [authToken, isCallerAdmin]);

  const handleUpdateRole = async (authType: AuthProviderType, identifier: string, role: UserRole) => {
    setErrorMsg(null);
    setFeedbackMsg(null);
    try {
      const res = await memberApiFetch('/api/admin/users/role', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ authType, identifier, role }),
      });
      const data = await readJsonSafe<{
        ok?: boolean;
        user?: { identifier: string; authType: AuthProviderType; role: UserRole; isOwner?: boolean };
        error?: string;
      }>(res);
      if (!res.ok) {
        throw new Error(data.error || 'Không thể cập nhật vai trò thành viên.');
      }
      setActiveMenuKey(null);
      if (data.user) {
        setMembers((prev) =>
          prev.map((m) =>
            m.authType === data.user!.authType && m.identifier === data.user!.identifier
              ? { ...m, role: data.user!.role, isOwner: data.user!.isOwner ?? m.isOwner }
              : m
          )
        );
      }
      setFeedbackMsg(`Đã cập nhật vai trò cho ${identifier}.`);
      await fetchMembers({ silent: true });
      setTimeout(() => setFeedbackMsg(null), 3000);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Lỗi cập nhật vai trò.');
    }
  };

  const handleToggleLinhThachLock = async (
    authType: AuthProviderType,
    identifier: string,
    unlocked: boolean
  ) => {
    setErrorMsg(null);
    setFeedbackMsg(null);
    try {
      const res = await memberApiFetch('/api/admin/users/linh-thach-lock', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ authType, identifier, unlocked }),
      });
      const data = await readJsonSafe<{
        ok?: boolean;
        user?: {
          identifier: string;
          authType: AuthProviderType;
          linhThachUnlocked: boolean;
          linhThach?: number;
          linhThachExact?: string;
          linhThachInf?: boolean;
        };
        error?: string;
      }>(res);
      if (!res.ok) {
        throw new Error(data.error || 'Không thể cập nhật trạng thái số dư Linh Thạch.');
      }
      setActiveMenuKey(null);
      setMembers((prev) =>
        prev.map((m) =>
          m.authType === authType && m.identifier === identifier
            ? {
                ...m,
                linhThachUnlocked: unlocked,
                linhThach: data.user?.linhThach ?? m.linhThach,
                linhThachExact: data.user?.linhThachExact ?? m.linhThachExact,
                linhThachInf: data.user?.linhThachInf ?? m.linhThachInf,
              }
            : m
        )
      );
      setFeedbackMsg(
        unlocked
          ? `Đã mở số dư Linh Thạch cho ${identifier}.`
          : `Đã khoá số dư Linh Thạch của ${identifier}.`
      );
      await fetchMembers({ silent: true });
      setTimeout(() => setFeedbackMsg(null), 3000);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Lỗi cập nhật trạng thái số dư Linh Thạch.'
      );
    }
  };

  const handleExecuteBan = async () => {
    if (!banConfirmTarget) return;
    const { member, action } = banConfirmTarget;
    setBanBusy(true);
    setErrorMsg(null);
    try {
      const res = await memberApiFetch('/api/admin/users/ban', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          authType: member.authType,
          identifier: member.identifier,
          banned: action === 'ban',
        }),
      });
      const data = await readJsonSafe<{ error?: string }>(res);
      if (!res.ok) {
        throw new Error(data.error || 'Không thể thực hiện thao tác cấm/mở khóa.');
      }
      setBanConfirmTarget(null);
      setMembers((prev) =>
        prev.map((m) =>
          m.authType === member.authType && m.identifier === member.identifier
            ? { ...m, banned: action === 'ban' }
            : m
        )
      );
      setFeedbackMsg(
        action === 'ban'
          ? `Đã cấm (ban) thành viên ${member.identifier} và chuyển vào mục Ban.`
          : `Đã gỡ cấm (Unban) thành viên ${member.identifier}.`
      );
      await fetchMembers({ silent: true });
      setTimeout(() => setFeedbackMsg(null), 3000);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Lỗi thực hiện cấm tài khoản.');
    } finally {
      setBanBusy(false);
    }
  };

  const myNormId = currentUser?.identifier?.trim().toLowerCase() || '';
  const myAuthType = currentUser?.authType;

  // Filtered personal transactions (Nhận +, Chuyển -)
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
        const matchSender = tx.senderIdentifier.toLowerCase().includes(q);
        const matchRecipient = tx.recipientIdentifier.toLowerCase().includes(q);
        if (!matchSender && !matchRecipient) return false;
      }

      return true;
    });
  }, [myTransactions, myNormId, myAuthType, myTxFilter, txSearch]);

  // Personal transactions count
  const myTxCounts = useMemo(() => {
    let inCount = 0;
    let outCount = 0;
    for (const tx of myTransactions) {
      if (
        tx.recipientIdentifier.trim().toLowerCase() === myNormId &&
        tx.recipientAuthType === myAuthType
      ) {
        inCount++;
      } else if (
        tx.senderIdentifier.trim().toLowerCase() === myNormId &&
        tx.senderAuthType === myAuthType
      ) {
        outCount++;
      }
    }
    return {
      all: myTransactions.length,
      in: inCount,
      out: outCount,
    };
  }, [myTransactions, myNormId, myAuthType]);

  // All transactions across system (Owner & Admin: thấy ai chuyển ai)
  const allFilteredTransactions = useMemo(() => {
    return allTransactions.filter((tx) => {
      if (!txSearch.trim()) return true;
      const q = txSearch.trim().toLowerCase();
      return (
        tx.senderIdentifier.toLowerCase().includes(q) ||
        tx.recipientIdentifier.toLowerCase().includes(q)
      );
    });
  }, [allTransactions, txSearch]);

  // Category counts (banned accounts only count in Ban, excluded from Tất cả & Thành viên/other roles)
  const counts = useMemo(() => {
    const res = {
      all: 0,
      owner: 0,
      admin: 0,
      manager: 0,
      tester: 0,
      user: 0,
      ban: 0,
    };
    for (const m of members) {
      if (m.banned) {
        res.ban++;
        continue;
      }
      res.all++;
      if (m.isOwner) {
        res.owner++;
      } else if (m.role === 'admin') {
        res.admin++;
      } else if (m.role === 'manager') {
        res.manager++;
      } else if (m.role === 'tester') {
        res.tester++;
      } else {
        res.user++;
      }
    }
    return res;
  }, [members]);

  // Filtered members list (Thành viên -> Testor -> Quản lý -> Admin -> Owner; Ban shows only banned)
  const filteredMembers = useMemo(() => {
    const list = members.filter((m) => {
      if (selectedCategory === 'ban') {
        if (!m.banned) return false;
      } else {
        if (m.banned) return false;
        if (selectedCategory === 'owner' && !m.isOwner) return false;
        if (selectedCategory === 'admin' && (m.isOwner || m.role !== 'admin')) return false;
        if (selectedCategory === 'manager' && (m.isOwner || m.role !== 'manager')) return false;
        if (selectedCategory === 'tester' && (m.isOwner || m.role !== 'tester')) return false;
        if (selectedCategory === 'user' && (m.isOwner || m.role !== 'user')) return false;
      }

      // Search query
      if (searchQuery.trim()) {
        const q = searchQuery.trim().toLowerCase();
        return m.identifier.toLowerCase().includes(q);
      }
      return true;
    });

    const getRank = (m: MemberRow): number => {
      if (m.isOwner) return 5;
      if (m.role === 'admin') return 4;
      if (m.role === 'manager') return 3;
      if (m.role === 'tester') return 2;
      return 1; // user (Thành viên)
    };

    return list.sort((a, b) => {
      const rankDiff = getRank(a) - getRank(b);
      if (rankDiff !== 0) return rankDiff;
      return a.identifier.localeCompare(b.identifier);
    });
  }, [members, selectedCategory, searchQuery]);

  const roleLabels: Record<UserRole, string> = {
    admin: 'Quản trị viên',
    manager: 'Quản lý',
    tester: 'Testor',
    user: 'Thành viên',
  };

  const roleColors: Record<UserRole, string> = {
    admin: 'border-amber-400/60 bg-amber-400/20 text-amber-200',
    manager: 'border-cyan-400/60 bg-cyan-400/20 text-cyan-200',
    tester: 'border-purple-400/60 bg-purple-400/20 text-purple-200',
    user: 'border-slate-600 bg-slate-800 text-slate-300',
  };

  return (
    <div className="mx-auto w-full max-w-4xl px-3.5 pb-12 pt-4 sm:px-6 sm:pb-20 sm:pt-6">
      {/* Header with Back button */}
      <div className="mb-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3.5 sm:gap-4 border-b border-slate-800 pb-4 sm:mb-6 sm:pb-5">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onBack}
            className="hidden sm:inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-slate-700 bg-[#071222] px-3.5 py-2 text-xs font-semibold text-slate-300 hover:border-cyan-400 hover:text-white cursor-pointer transition-colors"
          >
            <ArrowLeft className="h-4 w-4" />
            <span>Quay lại</span>
          </button>
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-cyan-400/40 bg-cyan-500/15 text-cyan-300 shadow-lg">
              {isCallerAdmin ? (
                adminTab === 'all-tx' ? (
                  <ArrowRightLeft className="h-5 w-5 text-amber-300" />
                ) : adminTab === 'my-tx' ? (
                  <History className="h-5 w-5 text-emerald-300" />
                ) : (
                  <Users className="h-5 w-5" />
                )
              ) : (
                <History className="h-5 w-5 text-cyan-300" />
              )}
            </div>
            <div className="min-w-0">
              <h1 className="font-display text-lg sm:text-xl font-bold text-white truncate">
                {isCallerAdmin
                  ? adminTab === 'all-tx'
                    ? 'Tất Cả Giao Dịch Hệ Thống'
                    : adminTab === 'my-tx'
                    ? 'Lịch Sử Giao Dịch Của Tôi'
                    : 'Quản Lý Thành Viên Hệ Thống'
                  : 'Lịch Sử Chuyển Linh Thạch'}
              </h1>
              <p className="text-xs text-slate-400">
                {isCallerAdmin
                  ? adminTab === 'all-tx'
                    ? 'Xem toàn bộ lịch sử ai chuyển ai trong toàn hệ thống'
                    : adminTab === 'my-tx'
                    ? 'Theo dõi số dư Linh Thạch người khác chuyển cho bạn (+) và bạn chuyển đi (-)'
                    : canEditRoles
                    ? 'Phân loại, bổ nhiệm vai trò (Quyền Owner) và quản lý cấm thành viên'
                    : canBanMembers
                    ? 'Phân loại và quản lý quyền cấm thành viên (Chỉ sửa thông báo & code)'
                    : 'Xem danh sách các thành viên trong hệ thống (Chế độ chỉ xem)'
                  : 'Theo dõi số dư Linh Thạch người khác chuyển cho bạn (+) và bạn chuyển đi (-)'}
              </p>
            </div>
          </div>
        </div>

        {canResetAccounts && isCallerAdmin && adminTab === 'members' && (
          <div className="flex flex-wrap items-center gap-2.5 w-full sm:w-auto">
            <button
              type="button"
              onClick={openResetModal}
              className="inline-flex min-h-[44px] flex-1 sm:flex-initial items-center justify-center gap-2 rounded-xl border border-amber-400/70 bg-amber-400/15 px-4 py-2.5 text-xs font-bold text-amber-200 hover:bg-amber-400/25 cursor-pointer transition-colors whitespace-nowrap shrink-0 shadow-sm"
            >
              <KeyRound className="h-4 w-4 text-amber-300 shrink-0" />
              <span>Reset Tài Khoản</span>
            </button>
            <button
              type="button"
              onClick={openCheckModal}
              className="inline-flex min-h-[44px] flex-1 sm:flex-initial items-center justify-center gap-2 rounded-xl border border-cyan-400/70 bg-cyan-500/15 px-4 py-2.5 text-xs font-bold text-cyan-200 hover:bg-cyan-500/25 cursor-pointer transition-colors whitespace-nowrap shrink-0 shadow-sm"
            >
              <Search className="h-4 w-4 text-cyan-300 shrink-0" />
              <span>Check Thông Tin Đăng Nhập</span>
            </button>
          </div>
        )}
      </div>

      {/* 3 Main Tabs for Owner & Admin */}
      {isCallerAdmin && (
        <div className="mb-5 sm:mb-6 grid grid-cols-3 gap-2 rounded-2xl border border-slate-700/80 bg-[#071222] p-1.5 shadow-lg">
          <button
            type="button"
            onClick={() => {
              setAdminTab('members');
              setTxSearch('');
            }}
            className={`inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl px-2 sm:px-3 py-2 text-xs sm:text-sm font-bold transition-all cursor-pointer ${
              adminTab === 'members'
                ? 'bg-cyan-500/25 border border-cyan-400/80 text-cyan-200 shadow-md'
                : 'text-slate-400 hover:text-white border border-transparent hover:bg-slate-800/40'
            }`}
          >
            <Users className="h-4 w-4 shrink-0" />
            <span className="hidden sm:inline">Quản Lý Thành Viên</span>
            <span className="sm:hidden">Thành Viên</span>
            <span className="rounded-md bg-slate-800 px-1.5 py-0.5 text-[10px] font-mono text-slate-300">
              {counts.all}
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              setAdminTab('all-tx');
              setTxSearch('');
            }}
            className={`inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl px-2 sm:px-3 py-2 text-xs sm:text-sm font-bold transition-all cursor-pointer ${
              adminTab === 'all-tx'
                ? 'bg-amber-400/25 border border-amber-400/80 text-amber-200 shadow-md'
                : 'text-slate-400 hover:text-white border border-transparent hover:bg-slate-800/40'
            }`}
          >
            <ArrowRightLeft className="h-4 w-4 shrink-0" />
            <span className="hidden sm:inline">Tất Cả Giao Dịch</span>
            <span className="sm:hidden">Tất Cả GD</span>
            <span className="rounded-md bg-slate-800 px-1.5 py-0.5 text-[10px] font-mono text-amber-300">
              {allTransactions.length}
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              setAdminTab('my-tx');
              setTxSearch('');
            }}
            className={`inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl px-2 sm:px-3 py-2 text-xs sm:text-sm font-bold transition-all cursor-pointer ${
              adminTab === 'my-tx'
                ? 'bg-emerald-500/25 border border-emerald-400/80 text-emerald-200 shadow-md'
                : 'text-slate-400 hover:text-white border border-transparent hover:bg-slate-800/40'
            }`}
          >
            <History className="h-4 w-4 shrink-0" />
            <span className="hidden sm:inline">Lịch Sử Của Tôi</span>
            <span className="sm:hidden">Của Tôi</span>
            <span className="rounded-md bg-slate-800 px-1.5 py-0.5 text-[10px] font-mono text-emerald-300">
              {myTransactions.length}
            </span>
          </button>
        </div>
      )}

      {feedbackMsg && (
        <div className="mb-5 rounded-xl border border-emerald-500/50 bg-emerald-950/50 p-3.5 text-xs font-semibold text-emerald-200 flex items-center gap-2">
          <Check className="h-4 w-4 text-emerald-400 shrink-0" />
          <span>{feedbackMsg}</span>
        </div>
      )}

      {errorMsg && (
        <div className="mb-5 rounded-xl border border-red-500/50 bg-red-950/50 p-3.5 text-xs text-red-200 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <AlertTriangle className="h-4 w-4 text-red-400 shrink-0" />
            <span>{errorMsg}</span>
          </div>
          <button
            type="button"
            onClick={() => void fetchMembers()}
            className="min-h-[36px] rounded-lg border border-red-400/50 bg-red-500/20 px-3 py-1 text-[11px] font-bold text-red-100 hover:bg-red-500/35 shrink-0 cursor-pointer"
          >
            Thử lại
          </button>
        </div>
      )}

      {/* View: Quản Lý Thành Viên (Owner & Admin Tab 'members') */}
      {isCallerAdmin && adminTab === 'members' && (
        <>
          {/* Phân Loại Filter Tabs & Search Bar */}
          <div className="mb-5 sm:mb-6 space-y-3">
        {/* Filter categories: single-row horizontal scroll on phones, wrapped on desktop */}
        <div className="flex flex-nowrap items-center gap-2 overflow-x-auto pb-1 no-scrollbar sm:flex-wrap sm:overflow-visible sm:pb-0">
          <button
            type="button"
            onClick={() => setSelectedCategory('all')}
            className={`inline-flex min-h-[40px] shrink-0 whitespace-nowrap items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-bold transition-colors cursor-pointer ${
              selectedCategory === 'all'
                ? 'border-cyan-400 bg-cyan-500/20 text-cyan-200'
                : 'border-slate-700/80 bg-[#0d1e36] text-slate-400 hover:text-white'
            }`}
          >
            <span>Tất cả</span>
            <span className="rounded-md bg-slate-800 px-1.5 py-0.2 text-[10px] text-slate-300 font-mono">
              {counts.all}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setSelectedCategory('user')}
            className={`inline-flex min-h-[40px] shrink-0 whitespace-nowrap items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-bold transition-colors cursor-pointer ${
              selectedCategory === 'user'
                ? 'border-slate-400 bg-slate-500/20 text-slate-200'
                : 'border-slate-700/80 bg-[#0d1e36] text-slate-400 hover:text-white'
            }`}
          >
            <span>Thành viên</span>
            <span className="rounded-md bg-slate-800 px-1.5 py-0.2 text-[10px] text-slate-300 font-mono">
              {counts.user}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setSelectedCategory('tester')}
            className={`inline-flex min-h-[40px] shrink-0 whitespace-nowrap items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-bold transition-colors cursor-pointer ${
              selectedCategory === 'tester'
                ? 'border-purple-400 bg-purple-500/20 text-purple-200'
                : 'border-slate-700/80 bg-[#0d1e36] text-slate-400 hover:text-white'
            }`}
          >
            <span>Testor</span>
            <span className="rounded-md bg-slate-800 px-1.5 py-0.2 text-[10px] text-slate-300 font-mono">
              {counts.tester}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setSelectedCategory('manager')}
            className={`inline-flex min-h-[40px] shrink-0 whitespace-nowrap items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-bold transition-colors cursor-pointer ${
              selectedCategory === 'manager'
                ? 'border-cyan-400 bg-cyan-500/20 text-cyan-200'
                : 'border-slate-700/80 bg-[#0d1e36] text-slate-400 hover:text-white'
            }`}
          >
            <span>Quản lý</span>
            <span className="rounded-md bg-slate-800 px-1.5 py-0.2 text-[10px] text-slate-300 font-mono">
              {counts.manager}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setSelectedCategory('admin')}
            className={`inline-flex min-h-[40px] shrink-0 whitespace-nowrap items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-bold transition-colors cursor-pointer ${
              selectedCategory === 'admin'
                ? 'border-amber-400/80 bg-amber-500/20 text-amber-200'
                : 'border-slate-700/80 bg-[#0d1e36] text-slate-400 hover:text-white'
            }`}
          >
            <ShieldCheck className="h-3.5 w-3.5 text-amber-400" />
            <span>Admin</span>
            <span className="rounded-md bg-slate-800 px-1.5 py-0.2 text-[10px] text-slate-300 font-mono">
              {counts.admin}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setSelectedCategory('owner')}
            className={`inline-flex min-h-[40px] shrink-0 whitespace-nowrap items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-bold transition-colors cursor-pointer ${
              selectedCategory === 'owner'
                ? 'border-amber-400 bg-amber-400/20 text-amber-200'
                : 'border-slate-700/80 bg-[#0d1e36] text-slate-400 hover:text-white'
            }`}
          >
            <Crown className="h-3.5 w-3.5 text-amber-400" />
            <span>Owner</span>
            <span className="rounded-md bg-slate-800 px-1.5 py-0.2 text-[10px] text-amber-300 font-mono">
              {counts.owner}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setSelectedCategory('ban')}
            className={`inline-flex min-h-[40px] shrink-0 whitespace-nowrap items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-bold transition-colors cursor-pointer ${
              selectedCategory === 'ban'
                ? 'border-red-400 bg-red-500/20 text-red-200'
                : 'border-red-900/60 bg-red-950/30 text-red-400 hover:text-red-200'
            }`}
          >
            <Ban className="h-3.5 w-3.5 text-red-400" />
            <span>Ban</span>
            <span className="rounded-md bg-red-950 px-1.5 py-0.2 text-[10px] text-red-300 font-mono font-bold">
              {counts.ban}
            </span>
          </button>
        </div>

        {/* Search input */}
        <div className="relative">
          <Search className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Tìm kiếm theo Gmail hoặc Tên Roblox..."
            className="w-full rounded-xl border border-slate-700/80 bg-[#0d1e36] py-2.5 pl-10 pr-4 text-xs text-white placeholder-slate-400 focus:border-cyan-400 focus:outline-none"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Members List */}
      <div className="space-y-3">
        {loading ? (
          <div className="flex items-center justify-center py-20 text-slate-400 gap-2">
            <Loader2 className="h-6 w-6 animate-spin text-cyan-400" />
            <span className="text-sm">Đang tải danh sách thành viên...</span>
          </div>
        ) : filteredMembers.length === 0 ? (
          <div className="rounded-2xl border border-slate-700/60 bg-[#0d1e36] p-10 text-center text-sm text-slate-400">
            {searchQuery
              ? `Không tìm thấy thành viên nào khớp với "${searchQuery}".`
              : selectedCategory === 'ban'
              ? 'Không có tài khoản nào đang bị cấm trong mục Ban.'
              : 'Không có thành viên nào trong phân loại này.'}
          </div>
        ) : (
          filteredMembers.map((m) => {
            const rowKey = `${m.authType}:${m.identifier}`;
            const isMenuOpen = activeMenuKey === rowKey;

            // Check if current user can ban this specific target
            const isSelf = Boolean(
              currentUser &&
              m.authType === currentUser.authType &&
              m.identifier.toLowerCase() === currentUser.identifier.toLowerCase()
            );
            const isTargetOwner = Boolean(
              m.isOwner ||
              m.identifier.toLowerCase() === 'battleultraseasupport@gmail.com' ||
              m.identifier.toLowerCase() === 'battleultraseasupport' ||
              m.identifier.toLowerCase() === 'hieuchoyyyyy'
            );
            const isCallerManager = currentUser?.role === 'manager' && !isCallerOwner;
            const managerCannotBan = isCallerManager && (m.role === 'admin' || m.role === 'manager' || isTargetOwner);
            const canBanThisMember = canBanMembers && !isSelf && !isTargetOwner && !managerCannotBan;

            return (
              <div
                key={rowKey}
                className={`relative flex flex-col sm:flex-row sm:items-center justify-between gap-4 rounded-2xl border p-4 sm:p-5 shadow-lg transition-colors ${
                  isMenuOpen ? 'z-30' : ''
                } ${
                  m.banned
                    ? 'border-red-500/50 bg-red-950/20 hover:border-red-500/70'
                    : m.isOwner
                    ? 'border-amber-400/40 bg-[#0f213a] hover:border-amber-400/60'
                    : 'border-slate-700/80 bg-[#0d1e36] hover:border-slate-600'
                }`}
              >
                {/* Left info */}
                <div className="flex min-w-0 items-center gap-3.5">
                  <div
                    className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border ${
                      m.isOwner
                        ? 'border-amber-400/50 bg-amber-400/15'
                        : m.banned
                        ? 'border-red-500/50 bg-red-500/15'
                        : 'border-slate-700 bg-[#071222]'
                    }`}
                  >
                    {m.isOwner ? (
                      <Crown className="h-5 w-5 text-amber-400" />
                    ) : m.authType === 'gmail' ? (
                      <Mail className="h-5 w-5 text-amber-400" />
                    ) : (
                      <Gamepad2 className="h-5 w-5 text-cyan-400" />
                    )}
                  </div>

                  <div className="min-w-0">
                    <div className="truncate text-sm sm:text-base font-bold text-white flex items-center gap-2">
                      <span className={m.banned ? 'line-through text-slate-300' : ''}>
                        {m.identifier}
                      </span>
                      {m.isOwner && (
                        <span className="inline-flex items-center gap-1 rounded-md bg-amber-400/20 px-1.5 py-0.5 text-[10px] font-extrabold text-amber-300 border border-amber-400/40">
                          <Crown className="h-3 w-3 text-amber-400" />
                          <span>OWNER</span>
                        </span>
                      )}
                    </div>

                    <div className="text-xs text-slate-400 flex flex-wrap items-center gap-2 mt-0.5">
                      <span className="capitalize">{m.authType === 'gmail' ? 'Gmail' : 'Roblox'}</span>
                      <span>·</span>
                      <span>Tham gia: {new Date(m.createdAt).toLocaleDateString('vi-VN')}</span>
                      {canManageBalance && (
                        <>
                          <span>·</span>
                          {m.isOwner || m.linhThachUnlocked ? (
                            <span className="inline-flex items-center gap-1 font-semibold text-cyan-300">
                              <Unlock className="h-3 w-3 shrink-0" />
                              <span>{m.isOwner ? 'Luôn mở Linh Thạch' : 'Đã mở Linh Thạch'}</span>
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 font-semibold text-amber-300/90">
                              <Lock className="h-3 w-3 shrink-0" />
                              <span>Đang khoá Linh Thạch</span>
                            </span>
                          )}
                        </>
                      )}
                      {m.banned && (
                        <>
                          <span>·</span>
                          <span className="font-semibold text-red-400">Đã bị khóa</span>
                        </>
                      )}
                    </div>
                  </div>
                </div>

                {/* Right controls */}
                <div className="flex w-full sm:w-auto flex-wrap items-center justify-end gap-2 shrink-0">
                  {/* Category / Role Badge */}
                  {m.isOwner ? (
                    <span className="inline-flex items-center gap-1 rounded-xl border border-amber-400 bg-amber-400/20 px-3 py-1.5 text-xs font-extrabold text-amber-200">
                      <Crown className="h-3.5 w-3.5 text-amber-400" />
                      <span>Chủ sở hữu</span>
                    </span>
                  ) : (
                    <span
                      className={`rounded-xl border px-3 py-1.5 text-xs font-bold ${
                        roleColors[m.role] || roleColors.user
                      }`}
                    >
                      {roleLabels[m.role] || 'Thành viên'}
                    </span>
                  )}

                  {/* Banned Badge */}
                  {m.banned && (
                    <span className="inline-flex items-center gap-1 rounded-xl border border-red-500/80 bg-red-500/20 px-2.5 py-1 text-xs font-bold text-red-300">
                      <Ban className="h-3.5 w-3.5 text-red-400" />
                      <span>Ban</span>
                    </span>
                  )}

                  {/* Ban / Unban Button (Owner, Admin, Manager) */}
                  {canBanThisMember && (
                    <button
                      type="button"
                      onClick={() =>
                        setBanConfirmTarget({
                          member: m,
                          action: m.banned ? 'unban' : 'ban',
                        })
                      }
                      className={`inline-flex min-h-[40px] sm:min-h-0 items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-bold transition-colors cursor-pointer shadow-sm ${
                        m.banned
                          ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25'
                          : 'border-red-500/60 bg-red-500/15 text-red-300 hover:bg-red-500/25'
                      }`}
                      title={m.banned ? 'Unban tài khoản' : 'Cấm tài khoản này'}
                    >
                      {m.banned ? (
                        <>
                          <UserCheck className="h-3.5 w-3.5" />
                          <span>Unban</span>
                        </>
                      ) : (
                        <>
                          <Ban className="h-3.5 w-3.5" />
                          <span>Ban</span>
                        </>
                      )}
                    </button>
                  )}

                  {/* ... Menu Button (Owner: Role + Balance Lock/Unlock; Admin: Balance Lock/Unlock for others) */}
                  {!m.isOwner && !m.banned && (canEditRoles || (canManageBalance && !isSelf)) && (
                    <div className="relative" data-role-menu-root="true">
                      <button
                        type="button"
                        onClick={() => setActiveMenuKey((prev) => (prev === rowKey ? null : rowKey))}
                        className="inline-flex h-11 w-11 sm:h-9 sm:w-9 items-center justify-center rounded-xl border border-slate-700 bg-[#071222] text-slate-300 hover:border-cyan-400/60 hover:text-cyan-200 cursor-pointer shadow-sm transition-colors"
                        title={canEditRoles ? 'Quản lý vai trò & Linh Thạch' : 'Mở / Khoá số dư Linh Thạch'}
                      >
                        <MoreHorizontal className="h-4 w-4" />
                      </button>

                      {isMenuOpen && (
                        <div className="absolute right-0 mt-2 w-56 rounded-2xl border border-slate-700 bg-[#0b1628] py-2 shadow-2xl z-40">
                          {canEditRoles && (
                            <>
                              <div className="px-3 py-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-400 border-b border-slate-800">
                                Bổ nhiệm vai trò
                              </div>
                              {(['user', 'tester', 'manager', 'admin'] as UserRole[]).map((r) => (
                                <button
                                  key={r}
                                  type="button"
                                  onClick={() => void handleUpdateRole(m.authType, m.identifier, r)}
                                  className={`flex min-h-[40px] w-full items-center justify-between px-3.5 py-2 text-xs font-semibold text-left transition-colors hover:bg-cyan-500/25 cursor-pointer ${
                                    m.role === r ? 'text-cyan-300 font-bold bg-cyan-500/10' : 'text-slate-200'
                                  }`}
                                >
                                  <span>{roleLabels[r]}</span>
                                  {m.role === r && <Check className="h-3.5 w-3.5 text-cyan-300" />}
                                </button>
                              ))}
                            </>
                          )}

                          {canManageBalance && (canEditRoles || !isSelf) && (
                            <>
                              <div
                                className={`px-3 py-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-400 border-b border-slate-800 ${
                                  canEditRoles ? 'mt-1 border-t border-slate-800 pt-2' : ''
                                }`}
                              >
                                Số dư Linh Thạch
                              </div>
                              {m.linhThachUnlocked ? (
                                <button
                                  type="button"
                                  onClick={() =>
                                    void handleToggleLinhThachLock(m.authType, m.identifier, false)
                                  }
                                  className="flex min-h-[42px] w-full items-center gap-2 px-3.5 py-2 text-xs font-semibold text-left text-amber-300 transition-colors hover:bg-amber-500/20 cursor-pointer"
                                >
                                  <Lock className="h-3.5 w-3.5 shrink-0" />
                                  <span>Khoá số dư Linh Thạch</span>
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() =>
                                    void handleToggleLinhThachLock(m.authType, m.identifier, true)
                                  }
                                  className="flex min-h-[42px] w-full items-center gap-2 px-3.5 py-2 text-xs font-semibold text-left text-cyan-300 transition-colors hover:bg-cyan-500/20 cursor-pointer"
                                >
                                  <Unlock className="h-3.5 w-3.5 shrink-0" />
                                  <span>Mở số dư Linh Thạch</span>
                                </button>
                              )}
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>
    </>
  )}

  {/* View: Tất Cả Giao Dịch Hệ Thống (Owner & Admin Tab 'all-tx') */}
  {isCallerAdmin && adminTab === 'all-tx' && (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold text-slate-300">
            Tổng cộng:{' '}
            <span className="font-mono font-bold text-amber-300">
              {allTransactions.length}
            </span>{' '}
            giao dịch toàn hệ thống
          </span>
        </div>

        {/* Search Input */}
        <div className="relative flex-1 sm:max-w-xs">
          <Search className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={txSearch}
            onChange={(e) => setTxSearch(e.target.value)}
            placeholder="Tìm tài khoản gửi hoặc nhận..."
            className="w-full rounded-xl border border-slate-700/80 bg-[#0d1e36] py-2 pl-10 pr-8 text-xs text-white placeholder-slate-400 focus:border-cyan-400 focus:outline-none"
          />
          {txSearch && (
            <button
              type="button"
              onClick={() => setTxSearch('')}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      <div className="space-y-3">
        {loading ? (
          <div className="flex items-center justify-center py-20 text-slate-400 gap-2">
            <Loader2 className="h-6 w-6 animate-spin text-cyan-400" />
            <span className="text-sm">Đang tải lịch sử giao dịch hệ thống...</span>
          </div>
        ) : allFilteredTransactions.length === 0 ? (
          <div className="rounded-2xl border border-slate-700/60 bg-[#0d1e36] p-10 text-center text-sm text-slate-400">
            {txSearch
              ? `Không tìm thấy giao dịch nào khớp với "${txSearch}".`
              : 'Chưa có giao dịch Linh Thạch nào được ghi nhận trong hệ thống.'}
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
                className="relative flex flex-col sm:flex-row sm:items-center justify-between gap-3.5 rounded-2xl border border-slate-700/80 bg-[#0d1e36] p-4 sm:p-5 shadow-lg transition-colors hover:border-slate-600"
              >
                <div className="flex min-w-0 items-center gap-3.5">
                  <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-amber-400/40 bg-amber-500/15 text-amber-300">
                    <ArrowRightLeft className="h-5 w-5" />
                  </div>

                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2 text-xs sm:text-sm">
                      {/* Sender */}
                      <div className="flex items-center gap-1">
                        {tx.senderIdentifier === 'he-thong' ? (
                          <span className="text-amber-300 font-bold">Hệ Thống</span>
                        ) : (
                          <span className="text-cyan-200 font-mono font-bold">
                            {tx.senderIdentifier}
                          </span>
                        )}
                        <span className="text-[10px] text-slate-400">
                          ({tx.senderAuthType === 'gmail' ? 'Gmail' : 'Roblox'})
                        </span>
                      </div>

                      <span className="text-slate-500 font-bold">➔</span>

                      {/* Recipient */}
                      <div className="flex items-center gap-1">
                        <span className="text-emerald-300 font-mono font-bold">
                          {tx.recipientIdentifier}
                        </span>
                        <span className="text-[10px] text-slate-400">
                          ({tx.recipientAuthType === 'gmail' ? 'Gmail' : 'Roblox'})
                        </span>
                      </div>
                    </div>

                    <div className="mt-1 flex items-center gap-2 text-[11px] text-slate-400">
                      <Clock className="h-3.5 w-3.5 shrink-0 text-slate-500" />
                      <span className="tabular-nums">{formatTxDate(tx.createdAt)}</span>
                    </div>
                  </div>
                </div>

                {/* Amount */}
                <div className="flex sm:flex-col items-center sm:items-end justify-between sm:justify-center border-t sm:border-t-0 border-slate-800/80 pt-2 sm:pt-0 shrink-0">
                  <div
                    title={`${fullAmount} Linh Thạch`}
                    className="inline-flex items-center gap-1.5 font-mono text-base sm:text-lg font-black"
                  >
                    <span className="text-amber-400 drop-shadow-[0_0_8px_rgba(245,158,11,0.4)]">
                      {formattedAmount}
                    </span>
                    <img
                      src={LINH_THACH_ICON_URL}
                      alt="Linh Thạch"
                      className="h-5 w-5 object-contain shrink-0 drop-shadow-[0_0_6px_rgba(245,158,11,0.5)]"
                    />
                  </div>
                  <span className="text-[10px] text-slate-400 hidden sm:inline">Linh Thạch</span>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  )}

  {/* View: Lịch Sử Chuyển Linh Thạch Của Tôi (Regular Members & Admin/Owner Tab 'my-tx') */}
  {(!isCallerAdmin || adminTab === 'my-tx') && (
    <div className="space-y-4">
      {/* Filter Categories for Personal Transactions */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-2 overflow-x-auto pb-1 no-scrollbar sm:pb-0">
          <button
            type="button"
            onClick={() => setMyTxFilter('all')}
            className={`inline-flex min-h-[40px] shrink-0 whitespace-nowrap items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-bold transition-colors cursor-pointer ${
              myTxFilter === 'all'
                ? 'border-cyan-400 bg-cyan-500/20 text-cyan-200'
                : 'border-slate-700/80 bg-[#0d1e36] text-slate-400 hover:text-white'
            }`}
          >
            <span>Tất cả</span>
            <span className="rounded-md bg-slate-800 px-1.5 py-0.2 text-[10px] text-slate-300 font-mono">
              {myTxCounts.all}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setMyTxFilter('in')}
            className={`inline-flex min-h-[40px] shrink-0 whitespace-nowrap items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-bold transition-colors cursor-pointer ${
              myTxFilter === 'in'
                ? 'border-emerald-400 bg-emerald-500/20 text-emerald-200'
                : 'border-slate-700/80 bg-[#0d1e36] text-slate-400 hover:text-white'
            }`}
          >
            <ArrowDownLeft className="h-3.5 w-3.5 text-emerald-400" />
            <span>Được chuyển (+)</span>
            <span className="rounded-md bg-slate-800 px-1.5 py-0.2 text-[10px] text-emerald-300 font-mono">
              {myTxCounts.in}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setMyTxFilter('out')}
            className={`inline-flex min-h-[40px] shrink-0 whitespace-nowrap items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-bold transition-colors cursor-pointer ${
              myTxFilter === 'out'
                ? 'border-rose-400 bg-rose-500/20 text-rose-200'
                : 'border-slate-700/80 bg-[#0d1e36] text-slate-400 hover:text-white'
            }`}
          >
            <ArrowUpRight className="h-3.5 w-3.5 text-rose-400" />
            <span>Đã chuyển (-)</span>
            <span className="rounded-md bg-slate-800 px-1.5 py-0.2 text-[10px] text-rose-300 font-mono">
              {myTxCounts.out}
            </span>
          </button>
        </div>

        {/* Search Input */}
        <div className="relative flex-1 sm:max-w-xs">
          <Search className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={txSearch}
            onChange={(e) => setTxSearch(e.target.value)}
            placeholder="Tìm theo tên người gửi/nhận..."
            className="w-full rounded-xl border border-slate-700/80 bg-[#0d1e36] py-2 pl-10 pr-8 text-xs text-white placeholder-slate-400 focus:border-cyan-400 focus:outline-none"
          />
          {txSearch && (
            <button
              type="button"
              onClick={() => setTxSearch('')}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* List of Transactions */}
      <div className="space-y-3">
        {loading ? (
          <div className="flex items-center justify-center py-20 text-slate-400 gap-2">
            <Loader2 className="h-6 w-6 animate-spin text-cyan-400" />
            <span className="text-sm">Đang tải lịch sử giao dịch...</span>
          </div>
        ) : myFilteredTransactions.length === 0 ? (
          <div className="rounded-2xl border border-slate-700/60 bg-[#0d1e36] p-10 text-center text-sm text-slate-400">
            {txSearch
              ? `Không tìm thấy giao dịch nào khớp với "${txSearch}".`
              : myTxFilter === 'in'
              ? 'Bạn chưa nhận được Linh Thạch nào từ người khác.'
              : myTxFilter === 'out'
              ? 'Bạn chưa chuyển Linh Thạch nào cho người khác.'
              : 'Bạn chưa có lịch sử giao dịch chuyển hoặc nhận Linh Thạch nào.'}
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
                className={`relative flex flex-col sm:flex-row sm:items-center justify-between gap-3.5 rounded-2xl border p-4 sm:p-5 shadow-lg transition-colors ${
                  isIncoming
                    ? 'border-emerald-500/40 bg-[#0d222e] hover:border-emerald-500/60'
                    : 'border-rose-500/35 bg-[#1e131d] hover:border-rose-500/50'
                }`}
              >
                <div className="flex min-w-0 items-center gap-3.5">
                  <div
                    className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border ${
                      isIncoming
                        ? 'border-emerald-400/50 bg-emerald-500/20 text-emerald-300'
                        : 'border-rose-400/50 bg-rose-500/20 text-rose-300'
                    }`}
                  >
                    {isIncoming ? (
                      <ArrowDownLeft className="h-5 w-5" />
                    ) : (
                      <ArrowUpRight className="h-5 w-5" />
                    )}
                  </div>

                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-extrabold uppercase tracking-wide border ${
                          isIncoming
                            ? 'border-emerald-400/50 bg-emerald-500/20 text-emerald-200'
                            : 'border-rose-400/50 bg-rose-500/20 text-rose-200'
                        }`}
                      >
                        {isIncoming ? 'Nhận (+)' : 'Chuyển (-)'}
                      </span>
                      <span className="text-xs sm:text-sm font-bold text-white truncate">
                        {isIncoming ? (
                          tx.senderIdentifier === 'he-thong' ? (
                            <span className="text-amber-300 font-bold">Quà May Mắn (Hệ Thống)</span>
                          ) : (
                            <>
                              Từ:{' '}
                              <span className="text-cyan-200 font-mono font-bold">
                                {tx.senderIdentifier}
                              </span>{' '}
                              <span className="text-[11px] font-normal text-slate-400">
                                ({tx.senderAuthType === 'gmail' ? 'Gmail' : 'Roblox'})
                              </span>
                            </>
                          )
                        ) : (
                          <>
                            Đến:{' '}
                            <span className="text-cyan-200 font-mono font-bold">
                              {tx.recipientIdentifier}
                            </span>{' '}
                            <span className="text-[11px] font-normal text-slate-400">
                              ({tx.recipientAuthType === 'gmail' ? 'Gmail' : 'Roblox'})
                            </span>
                          </>
                        )}
                      </span>
                    </div>

                    <div className="mt-1 flex items-center gap-2 text-[11px] text-slate-400">
                      <Clock className="h-3.5 w-3.5 shrink-0 text-slate-500" />
                      <span className="tabular-nums">{formatTxDate(tx.createdAt)}</span>
                    </div>
                  </div>
                </div>

                {/* Amount with amber gold font and crystal icon */}
                <div className="flex sm:flex-col items-center sm:items-end justify-between sm:justify-center border-t sm:border-t-0 border-slate-800/80 pt-2 sm:pt-0 shrink-0">
                  <div
                    title={`${fullAmount} Linh Thạch`}
                    className="inline-flex items-center gap-1.5 font-mono text-base sm:text-lg font-black"
                  >
                    <span
                      className={`font-black ${
                        isIncoming ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      {isIncoming ? '+' : '-'}
                    </span>
                    <span className="text-amber-400 drop-shadow-[0_0_8px_rgba(245,158,11,0.4)]">
                      {formattedAmount}
                    </span>
                    <img
                      src={LINH_THACH_ICON_URL}
                      alt="Linh Thạch"
                      className="h-5 w-5 object-contain shrink-0 drop-shadow-[0_0_6px_rgba(245,158,11,0.5)]"
                    />
                  </div>
                  <span className="text-[10px] text-slate-400 hidden sm:inline">Linh Thạch</span>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  )}
      {banConfirmTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-3.5 sm:p-4 backdrop-blur-sm">
          <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-2xl border border-slate-700 bg-[#0b1628] p-4 sm:p-6 shadow-2xl">
            <div className="flex items-center gap-3">
              <div
                className={`flex h-11 w-11 items-center justify-center rounded-xl border ${
                  banConfirmTarget.action === 'ban'
                    ? 'border-red-500/60 bg-red-500/20 text-red-300'
                    : 'border-emerald-500/60 bg-emerald-500/20 text-emerald-300'
                }`}
              >
                {banConfirmTarget.action === 'ban' ? (
                  <Ban className="h-6 w-6" />
                ) : (
                  <UserCheck className="h-6 w-6" />
                )}
              </div>
              <div>
                <h3 className="font-display text-base font-bold text-white">
                  {banConfirmTarget.action === 'ban'
                    ? 'Xác Nhận Ban Thành Viên'
                    : 'Xác Nhận Unban Thành Viên'}
                </h3>
                <p className="text-xs text-slate-400">
                  Thao tác sẽ có hiệu lực ngay lập tức trên hệ thống
                </p>
              </div>
            </div>

            <div className="my-5 rounded-xl border border-slate-700/80 bg-[#071222] p-4 text-xs space-y-2">
              <div className="flex justify-between">
                <span className="text-slate-400">Tài khoản:</span>
                <span className="font-mono font-bold text-white">
                  {banConfirmTarget.member.identifier}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Loại:</span>
                <span className="capitalize text-slate-300">
                  {banConfirmTarget.member.authType === 'gmail' ? 'Gmail' : 'Roblox'}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Vai trò hiện tại:</span>
                <span className="font-semibold text-slate-200">
                  {roleLabels[banConfirmTarget.member.role] || 'Thành viên'}
                </span>
              </div>
              <div className="pt-2 border-t border-slate-800 text-slate-300">
                {banConfirmTarget.action === 'ban'
                  ? 'Khi bị cấm, tài khoản này sẽ bị chuyển vào mục Ban, ngắt kết nối và không thể đăng nhập hay đăng ký lại.'
                  : 'Sau khi Unban, tài khoản này sẽ được khôi phục về danh sách thành viên và có thể đăng nhập bình thường.'}
              </div>
            </div>

            <div className="flex items-center justify-end gap-3">
              <DeclineButton
                label="Hủy"
                onClick={() => setBanConfirmTarget(null)}
                className="px-4 py-2 text-xs"
              />
              <ConfirmButton
                label={banConfirmTarget.action === 'ban' ? 'Xác Nhận Ban' : 'Xác Nhận Unban'}
                state={banBusy ? 'loading' : 'idle'}
                onClick={handleExecuteBan}
                className={`px-5 py-2 text-xs ${
                  banConfirmTarget.action === 'ban'
                    ? '!bg-gradient-to-r !from-red-500 !to-red-600 !text-white !border-red-400'
                    : '!bg-gradient-to-r !from-emerald-500 !to-teal-600 !text-white !border-emerald-400'
                }`}
              />
            </div>
          </div>
        </div>
      )}

      {/* Reset Account Password Modal (Owner & Admin only) */}
      {canResetAccounts && resetModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-3.5 sm:p-4 backdrop-blur-sm">
          <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-2xl border border-amber-400/40 bg-[#0b1628] p-4 sm:p-6 shadow-2xl">
            <div className="mb-4 flex items-center justify-between gap-3 border-b border-slate-800 pb-4">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-amber-400/50 bg-amber-400/15 text-amber-300">
                  <KeyRound className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="font-display text-base font-bold text-white">
                    Reset Tài Khoản
                  </h3>
                  <p className="text-xs text-slate-400">
                    Đặt lại mật khẩu cho tài khoản Gmail hoặc Roblox
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setResetModalOpen(false)}
                className="rounded-lg p-1.5 text-slate-400 hover:text-white cursor-pointer"
                aria-label="Đóng"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {resetErrorMsg && (
              <div className="mb-4 rounded-xl border border-red-500/50 bg-red-950/50 px-3.5 py-2.5 text-xs text-red-200">
                {resetErrorMsg}
              </div>
            )}

            {!resetLookupTarget ? (
              <form onSubmit={handleLookupResetAccount} className="space-y-4">
                <div>
                  <label className="mb-1.5 block text-xs font-semibold text-slate-200">
                    Loại tài khoản
                  </label>
                  <div className="grid grid-cols-3 gap-2">
                    {[
                      { id: 'auto' as const, label: 'Tự nhận diện' },
                      { id: 'gmail' as const, label: 'Gmail' },
                      { id: 'roblox' as const, label: 'Roblox' },
                    ].map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setResetAuthTypeInput(opt.id)}
                        className={`rounded-xl border px-3 py-2 text-xs font-bold transition-colors cursor-pointer ${
                          resetAuthTypeInput === opt.id
                            ? 'border-amber-400 bg-amber-400/20 text-amber-200'
                            : 'border-slate-700 bg-[#071222] text-slate-400 hover:text-white'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="reset-account-identifier"
                    className="mb-1.5 block text-xs font-semibold text-slate-200"
                  >
                    Nhập Gmail hoặc ID / tên tài khoản Roblox
                  </label>
                  <input
                    id="reset-account-identifier"
                    type="text"
                    autoFocus
                    value={resetIdentifierInput}
                    onChange={(e) => setResetIdentifierInput(e.target.value)}
                    placeholder="VD: player@gmail.com hoặc ID/tên Roblox"
                    className="w-full rounded-xl border border-slate-700 bg-[#071222] px-4 py-2.5 text-sm text-white placeholder-slate-500 focus:border-amber-400 focus:outline-none"
                  />
                </div>

                <div className="flex items-center justify-end gap-3 pt-2">
                  <DeclineButton
                    label="Hủy"
                    onClick={() => setResetModalOpen(false)}
                    className="px-4 py-2 text-xs"
                  />
                  <ConfirmButton
                    type="submit"
                    label="Xác Nhận"
                    state={resetBusy ? 'loading' : 'idle'}
                    className="px-5 py-2 text-xs"
                  />
                </div>
              </form>
            ) : (
              <div className="space-y-4">
                <div className="rounded-xl border border-emerald-500/40 bg-emerald-950/25 p-3.5 text-xs space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-400">Tài khoản xác nhận:</span>
                    <span className="font-mono font-bold text-white truncate">
                      {resetLookupTarget.identifier}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-400">Loại / Vai trò:</span>
                    <span className="font-semibold text-emerald-300">
                      {resetLookupTarget.authType === 'gmail' ? 'Gmail' : 'Roblox'} ·{' '}
                      {resetLookupTarget.isOwner
                        ? 'Owner'
                        : roleLabels[resetLookupTarget.role] || 'Thành viên'}
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2 rounded-xl border border-slate-700/70 bg-[#071222] p-1">
                  <button
                    type="button"
                    onClick={() => {
                      setResetActionMode('link');
                      setResetErrorMsg(null);
                    }}
                    className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-2 text-xs font-bold transition-colors cursor-pointer ${
                      resetActionMode === 'link'
                        ? 'border border-amber-400/60 bg-amber-400/20 text-amber-200'
                        : 'border border-transparent text-slate-400 hover:text-white'
                    }`}
                  >
                    <Link2 className="h-3.5 w-3.5 shrink-0" />
                    <span>Gửi Thông Báo (2–3 ngày)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setResetActionMode('direct');
                      setResetErrorMsg(null);
                    }}
                    className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-2 text-xs font-bold transition-colors cursor-pointer ${
                      resetActionMode === 'direct'
                        ? 'border border-cyan-400/60 bg-cyan-500/20 text-cyan-200'
                        : 'border border-transparent text-slate-400 hover:text-white'
                    }`}
                  >
                    <KeyRound className="h-3.5 w-3.5 shrink-0" />
                    <span>Đặt lại trực tiếp</span>
                  </button>
                </div>

                {resetActionMode === 'link' ? (
                  <form onSubmit={handleCreateResetLink} className="space-y-4">
                    <div>
                      <label
                        htmlFor="reset-recipient-email"
                        className="mb-1.5 block text-xs font-semibold text-slate-200"
                      >
                        Gmail nhận thông báo đặt lại mật khẩu (tự gửi trong 2–3 ngày)
                      </label>
                      <input
                        id="reset-recipient-email"
                        type="email"
                        value={resetRecipientEmail}
                        onChange={(e) => setResetRecipientEmail(e.target.value)}
                        placeholder="Nhập Gmail của người yêu cầu hỗ trợ..."
                        className="w-full rounded-xl border border-slate-700 bg-[#071222] px-4 py-2.5 text-sm text-white placeholder-slate-500 focus:border-amber-400 focus:outline-none"
                      />
                    </div>

                    {generatedResetLink && (
                      <div className="rounded-xl border border-amber-400/45 bg-[#071222] p-3.5 text-xs space-y-2.5">
                        <div className="flex items-start gap-2 font-bold text-emerald-300">
                          <Check className="h-4 w-4 shrink-0 mt-0.5" />
                          <span>
                            {generatedResetLink.emailDispatched
                              ? `Đã tự động gửi thông báo tới ${generatedResetLink.recipientEmail} (thông báo đến trong 2–3 ngày)`
                              : `Đã tạo thông báo đặt lại mật khẩu cho ${generatedResetLink.recipientEmail} (gửi đến trong 2–3 ngày)`}
                          </span>
                        </div>

                        {generatedResetLink.emailNote && (
                          <p className="text-[11px] text-amber-200/90 leading-relaxed">
                            {generatedResetLink.emailNote}
                          </p>
                        )}

                        <div className="flex items-center gap-2">
                          <input
                            type="text"
                            readOnly
                            value={generatedResetLink.resetUrl}
                            onFocus={(e) => e.currentTarget.select()}
                            className="w-full rounded-lg border border-slate-700 bg-[#0b1628] px-2.5 py-1.5 font-mono text-[11px] text-cyan-200 focus:outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => void handleCopyResetLink()}
                            className="inline-flex items-center gap-1 rounded-lg border border-cyan-400/60 bg-cyan-500/15 px-2.5 py-1.5 text-[11px] font-bold text-cyan-200 hover:bg-cyan-500/25 cursor-pointer shrink-0"
                          >
                            {copiedResetLink ? (
                              <>
                                <Check className="h-3.5 w-3.5 text-emerald-400" />
                                <span>Đã chép</span>
                              </>
                            ) : (
                              <>
                                <Copy className="h-3.5 w-3.5" />
                                <span>Sao chép</span>
                              </>
                            )}
                          </button>
                        </div>

                        {generatedResetLink.expiresAt && (
                          <p className="text-[11px] text-amber-200/90">
                            Liên kết hết hạn sau 1 ngày (24 giờ):{' '}
                            <span className="text-white font-semibold">
                              {new Date(generatedResetLink.expiresAt).toLocaleString('vi-VN')}
                            </span>
                          </p>
                        )}

                        <p className="text-[11px] text-slate-400">
                          Khi người dùng nhấn vào liên kết trong thông báo, trang{' '}
                          <span className="text-slate-200 font-semibold">Đặt Lại Mật Khẩu</span>{' '}
                          sẽ mở ra để nhập mật khẩu mới.
                        </p>
                      </div>
                    )}

                    <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-between gap-3 pt-2">
                      <button
                        type="button"
                        disabled={resetBusy}
                        onClick={() => {
                          setResetLookupTarget(null);
                          setGeneratedResetLink(null);
                          setResetErrorMsg(null);
                        }}
                        className="min-h-[40px] text-xs font-semibold text-slate-400 hover:text-white cursor-pointer disabled:opacity-50"
                      >
                        Tìm tài khoản khác
                      </button>
                      <div className="grid grid-cols-2 sm:flex items-center gap-2.5">
                        <DeclineButton
                          label="Đóng"
                          onClick={() => setResetModalOpen(false)}
                          className="w-full sm:w-auto px-4 py-2 text-xs"
                        />
                        <ConfirmButton
                          type="submit"
                          label={generatedResetLink ? 'Gửi Lại' : 'Gửi Thông Báo'}
                          state={resetBusy ? 'loading' : 'idle'}
                          className="w-full sm:w-auto px-4 py-2 text-xs"
                        />
                      </div>
                    </div>
                  </form>
                ) : (
                  <form onSubmit={handleConfirmResetPassword} className="space-y-4">
                    <div>
                      <label
                        htmlFor="reset-new-password"
                        className="mb-1.5 block text-xs font-semibold text-slate-200"
                      >
                        Đặt lại mật khẩu mới
                      </label>
                      <div className="flex items-center overflow-hidden rounded-xl border border-slate-700 bg-[#071222] focus-within:border-amber-400">
                        <input
                          id="reset-new-password"
                          type={showResetPassword ? 'text' : 'password'}
                          autoFocus
                          value={resetNewPassword}
                          onChange={(e) => setResetNewPassword(e.target.value)}
                          placeholder="Nhập mật khẩu mới (tối thiểu 6 ký tự)..."
                          className="w-full bg-transparent px-4 py-2.5 text-sm text-white placeholder-slate-500 focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => setShowResetPassword((prev) => !prev)}
                          aria-label={showResetPassword ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
                          className="px-3.5 py-2.5 text-slate-400 hover:text-slate-200 cursor-pointer"
                        >
                          {showResetPassword ? (
                            <EyeOff className="h-4 w-4" />
                          ) : (
                            <Eye className="h-4 w-4" />
                          )}
                        </button>
                      </div>
                    </div>

                    <div>
                      <label
                        htmlFor="reset-confirm-password"
                        className="mb-1.5 block text-xs font-semibold text-slate-200"
                      >
                        Nhập lại mật khẩu xác nhận
                      </label>
                      <input
                        id="reset-confirm-password"
                        type={showResetPassword ? 'text' : 'password'}
                        value={resetConfirmPassword}
                        onChange={(e) => setResetConfirmPassword(e.target.value)}
                        placeholder="Nhập lại mật khẩu mới để xác nhận..."
                        className="w-full rounded-xl border border-slate-700 bg-[#071222] px-4 py-2.5 text-sm text-white placeholder-slate-500 focus:border-amber-400 focus:outline-none"
                      />
                    </div>

                    <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-between gap-3 pt-2">
                      <button
                        type="button"
                        disabled={resetBusy}
                        onClick={() => {
                          setResetLookupTarget(null);
                          setGeneratedResetLink(null);
                          setResetErrorMsg(null);
                        }}
                        className="min-h-[40px] text-xs font-semibold text-slate-400 hover:text-white cursor-pointer disabled:opacity-50"
                      >
                        Tìm tài khoản khác
                      </button>
                      <div className="grid grid-cols-2 sm:flex items-center gap-2.5">
                        <DeclineButton
                          label="Hủy"
                          onClick={() => setResetModalOpen(false)}
                          className="w-full sm:w-auto px-4 py-2 text-xs"
                        />
                        <ConfirmButton
                          type="submit"
                          label="Đặt lại mật khẩu"
                          state={resetBusy ? 'loading' : 'idle'}
                          className="w-full sm:w-auto px-5 py-2 text-xs"
                        />
                      </div>
                    </div>
                  </form>
                )}
              </div>
            )}
          </div>
        </div>
      )}
      {/* Check Login Info Modal (Owner & Admin only) */}
      {canResetAccounts && checkModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-3.5 sm:p-4 backdrop-blur-sm">
          <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-2xl border border-cyan-400/40 bg-[#0b1628] p-4 sm:p-6 shadow-2xl">
            <div className="mb-4 flex items-center justify-between gap-3 border-b border-slate-800 pb-4">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-cyan-400/50 bg-cyan-500/15 text-cyan-300">
                  <Search className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="font-display text-base font-bold text-white">
                    Check Thông Tin Đăng Nhập
                  </h3>
                  <p className="text-xs text-slate-400">
                    Tra cứu tài khoản Gmail hoặc Roblox trong hệ thống
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setCheckModalOpen(false)}
                className="rounded-lg p-1.5 text-slate-400 hover:text-white cursor-pointer"
                aria-label="Đóng"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {checkErrorMsg && (
              <div className="mb-4 rounded-xl border border-red-500/50 bg-red-950/50 px-3.5 py-2.5 text-xs text-red-200">
                {checkErrorMsg}
              </div>
            )}

            <form onSubmit={handleCheckLoginInfo} className="space-y-4">
              <div>
                <label className="mb-1.5 block text-xs font-semibold text-slate-200">
                  Chọn loại tài khoản
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setCheckAuthTypeInput('gmail');
                      setCheckResult(null);
                      setCheckErrorMsg(null);
                    }}
                    className={`inline-flex min-h-[40px] items-center justify-center gap-2 rounded-xl border px-3 py-2 text-xs font-bold transition-colors cursor-pointer ${
                      checkAuthTypeInput === 'gmail'
                        ? 'border-cyan-400 bg-cyan-500/20 text-cyan-200'
                        : 'border-slate-700 bg-[#071222] text-slate-400 hover:text-white'
                    }`}
                  >
                    <Mail className="h-4 w-4" />
                    <span>Gmail</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setCheckAuthTypeInput('roblox');
                      setCheckResult(null);
                      setCheckErrorMsg(null);
                    }}
                    className={`inline-flex min-h-[40px] items-center justify-center gap-2 rounded-xl border px-3 py-2 text-xs font-bold transition-colors cursor-pointer ${
                      checkAuthTypeInput === 'roblox'
                        ? 'border-cyan-400 bg-cyan-500/20 text-cyan-200'
                        : 'border-slate-700 bg-[#071222] text-slate-400 hover:text-white'
                    }`}
                  >
                    <Gamepad2 className="h-4 w-4" />
                    <span>Roblox</span>
                  </button>
                </div>
              </div>

              <div>
                <label
                  htmlFor="check-login-identifier"
                  className="mb-1.5 block text-xs font-semibold text-slate-200"
                >
                  {checkAuthTypeInput === 'gmail'
                    ? 'Nhập địa chỉ Gmail đăng nhập'
                    : 'Nhập tên đăng nhập Roblox'}
                </label>
                <input
                  id="check-login-identifier"
                  type="text"
                  autoFocus
                  value={checkIdentifierInput}
                  onChange={(e) => setCheckIdentifierInput(e.target.value)}
                  placeholder={
                    checkAuthTypeInput === 'gmail'
                      ? 'VD: player@gmail.com'
                      : 'VD: ten_tai_khoan_roblox'
                  }
                  className="w-full rounded-xl border border-slate-700 bg-[#071222] px-4 py-2.5 text-sm text-white placeholder-slate-500 focus:border-cyan-400 focus:outline-none"
                />
              </div>

              <div className="flex items-center justify-end gap-3">
                <DeclineButton
                  label="Đóng"
                  onClick={() => setCheckModalOpen(false)}
                  className="px-4 py-2 text-xs"
                />
                <ConfirmButton
                  type="submit"
                  label="Kiểm Tra"
                  state={checkBusy ? 'loading' : 'idle'}
                  className="px-5 py-2 text-xs"
                />
              </div>
            </form>

            {checkResult && (
              <div className="mt-5 space-y-3 rounded-xl border border-cyan-500/40 bg-[#071222] p-4 text-xs">
                <div className="flex items-center justify-between gap-2 border-b border-slate-800 pb-2">
                  <span className="font-bold text-cyan-300">Thông Tin Tài Khoản</span>
                  <span
                    className={`font-semibold ${
                      checkResult.banned ? 'text-rose-300' : 'text-emerald-300'
                    }`}
                  >
                    {checkResult.banned ? 'Đã bị cấm (Ban)' : 'Đang hoạt động'}
                  </span>
                </div>

                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-400">Tên đăng nhập:</span>
                  <span className="font-mono font-bold text-white break-all text-right">
                    {checkResult.identifier}
                  </span>
                </div>

                <div className="flex items-start justify-between gap-3">
                  <span className="text-slate-400 shrink-0">Mật khẩu:</span>
                  <div className="flex items-start gap-2 min-w-0 justify-end">
                    <span className="font-mono text-[11px] font-semibold text-cyan-300 break-all text-right">
                      {isCallerOwner && checkResult.passwordHash
                        ? checkResult.passwordHash
                        : 'Đã mã hóa 1 chiều (scrypt)'}
                    </span>
                    {isCallerOwner && checkResult.passwordHash && (
                      <button
                        type="button"
                        title="Sao chép mã băm"
                        onClick={() => {
                          void navigator.clipboard.writeText(checkResult.passwordHash || '');
                          setCopiedHash(true);
                          window.setTimeout(() => setCopiedHash(false), 2000);
                        }}
                        className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded border border-slate-700 bg-[#0b1628] text-slate-300 hover:border-cyan-400 hover:text-white cursor-pointer"
                      >
                        {copiedHash ? (
                          <Check className="h-3 w-3 text-emerald-400" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                      </button>
                    )}
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-400">Loại đăng nhập:</span>
                  <span className="font-semibold text-slate-200">
                    {checkResult.authType === 'gmail' ? 'Gmail' : 'Roblox'}
                  </span>
                </div>

                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-400">Vai trò:</span>
                  <span className="font-semibold text-amber-300">
                    {checkResult.isOwner
                      ? 'Chủ sở hữu (Owner)'
                      : roleLabels[checkResult.role] || 'Thành viên'}
                  </span>
                </div>

                {checkResult.createdAt && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-400">Ngày tạo:</span>
                    <span className="text-slate-200 tabular-nums">
                      {new Date(checkResult.createdAt).toLocaleString('vi-VN')}
                    </span>
                  </div>
                )}

                <div className="rounded-lg border border-slate-800 bg-[#0b1628] p-3 text-slate-300 leading-relaxed space-y-2">
                  <div className="text-[11px] text-slate-400">
                    Mật khẩu trên là chuỗi đã băm một chiều (<code>scrypt</code>), hệ thống không lưu và không giải mã mật khẩu gốc.
                  </div>

                  {isCallerOwner && (
                    <div className="pt-2 border-t border-slate-800/80 space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-semibold text-amber-300">
                          Quyền riêng Chủ sở hữu (Owner)
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setCompareOpen((prev) => !prev);
                            setCompareResult(null);
                            setCompareErrorMsg(null);
                          }}
                          className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-cyan-400/60 bg-cyan-500/15 px-3 py-1 text-xs font-bold text-cyan-200 hover:bg-cyan-500/25 cursor-pointer"
                        >
                          <ShieldCheck className="h-3.5 w-3.5" />
                          <span>{compareOpen ? 'Ẩn Đối Chiếu' : 'Đối Chiếu'}</span>
                        </button>
                      </div>

                      {compareOpen && (
                        <div className="space-y-3">
                          <form onSubmit={handleComparePassword} className="space-y-2.5">
                            <div className="relative">
                              <input
                                type={compareShowPassword ? 'text' : 'password'}
                                value={comparePassword}
                                onChange={(e) => {
                                  setComparePassword(e.target.value);
                                  setCompareResult(null);
                                  setCompareCandidateHash(null);
                                  setCompareErrorMsg(null);
                                }}
                                placeholder="Nhập mật khẩu hoặc dãy mã băm cần kiểm tra..."
                                className="w-full rounded-lg border border-slate-700 bg-[#071222] pl-3 pr-10 py-2 text-xs text-white placeholder-slate-500 focus:border-cyan-400 focus:outline-none"
                              />
                              <button
                                type="button"
                                onClick={() => setCompareShowPassword((prev) => !prev)}
                                aria-label={compareShowPassword ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
                                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer"
                              >
                                {compareShowPassword ? (
                                  <EyeOff className="h-4 w-4" />
                                ) : (
                                  <Eye className="h-4 w-4" />
                                )}
                              </button>
                            </div>

                            {compareErrorMsg && (
                              <div className="rounded-lg border border-red-500/50 bg-red-950/50 px-3 py-1.5 text-[11px] text-red-200">
                                {compareErrorMsg}
                              </div>
                            )}

                            <div className="flex justify-end">
                              <ConfirmButton
                                type="submit"
                                label="Đối chiếu ngay"
                                state={compareBusy ? 'loading' : 'idle'}
                                className="px-4 py-1.5 text-xs"
                              />
                            </div>
                          </form>

                          {compareResult && (
                            <div className="space-y-2.5">
                              <div
                                className={`rounded-lg border p-3 flex items-center justify-between gap-2 ${
                                  compareResult === 'matched'
                                    ? 'border-emerald-500/60 bg-emerald-950/35'
                                    : 'border-rose-500/60 bg-rose-950/35'
                                }`}
                              >
                                <span className="text-[11px] font-semibold text-slate-300">
                                  Kết quả đối chiếu:
                                </span>
                                <span
                                  className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-extrabold tracking-wide ${
                                    compareResult === 'matched'
                                      ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-400/40'
                                      : 'bg-rose-500/20 text-rose-300 border border-rose-400/40'
                                  }`}
                                >
                                  {compareResult === 'matched' ? (
                                    <>
                                      <Check className="h-3.5 w-3.5" />
                                      <span>Khớp mật khẩu</span>
                                    </>
                                  ) : (
                                    <>
                                      <X className="h-3.5 w-3.5" />
                                      <span>Không khớp mật khẩu</span>
                                    </>
                                  )}
                                </span>
                              </div>

                              {checkResult.passwordHash && (
                                <div className="rounded-lg border border-slate-800 bg-[#071222] p-3 space-y-2">
                                  <div className="text-[11px] font-bold text-slate-200 uppercase tracking-wide">
                                    Khớp mã băm:
                                  </div>
                                  <div>
                                    <div className="text-[10px] text-slate-400 mb-0.5">Mã băm hệ thống:</div>
                                    <div className="rounded border border-slate-800 bg-[#0b1628] px-2 py-1.5 font-mono text-[10px] text-amber-200 break-all select-all">
                                      {checkResult.passwordHash}
                                    </div>
                                  </div>
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
