import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Ban,
  Bot,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  CreditCard,
  Eye,
  EyeOff,
  Loader2,
  LogIn,
  Mail,
  Plus,
  QrCode,
  RefreshCw,
  Send,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  Trash2,
  XCircle,
} from 'lucide-react';
import {
  BATTLE_CARD_DENOMINATIONS,
  BATTLE_CARD_TYPE_LABEL,
  BATTLE_CARD_WARNING,
  type AuthUser,
  type BattleUltraSeaCardRecord,
  type CardSupportDraft,
  type UserProfile,
} from '../types.ts';
import { apiFetch, readJsonSafe } from '../lib/http.ts';
import { LINH_THACH_ICON_URL } from '../lib/linhThach.ts';
import { parseCardQrPayload } from '../lib/battleCardArtwork.ts';
import { BattleCardArtwork } from './BattleCardArtwork.tsx';
import { QrCardScannerModal } from './QrCardScannerModal.tsx';

interface BattleUltraSeaCardsViewProps {
  currentUser: AuthUser | null;
  authToken?: string;
  isAdmin?: boolean;
  isOwner?: boolean;
  userProfile?: UserProfile;
  onRecoverToken?: () => Promise<string | null>;
  onRefreshAuth?: () => Promise<string | null>;
  onProfileUpdated?: (profile: UserProfile) => void;
  onRequireAuth?: () => void;
  onOpenDonate?: () => void;
  onOpenProfileCardManager?: () => void;
  onOpenCardSupport?: (draft: CardSupportDraft) => void;
  onBack: () => void;
}

const CARD_ADMIN_OWNER_IDS = new Set([
  'battleultraseasupport@gmail.com',
  'battleultraseasupport',
  'hieuchoyyyyy',
]);

function readFallbackAuthToken(): string {
  if (typeof window === 'undefined') return '';
  try {
    return (
      window.localStorage.getItem('bus_active_session_token_v1') ||
      window.sessionStorage.getItem('bus_active_session_token_v1') ||
      ''
    );
  } catch {
    return '';
  }
}

function readCardTabFromHash(): CardTab | null {
  if (typeof window === 'undefined') return null;
  const raw = window.location.hash || window.location.search || '';
  const qIdx = raw.indexOf('?');
  if (qIdx === -1) return null;
  const params = new URLSearchParams(raw.slice(qIdx + 1));
  const tab = (params.get('tab') || '').trim().toLowerCase();
  if (tab === 'buy' || tab === 'redeem' || tab === 'my' || tab === 'admin') {
    return tab;
  }
  return null;
}

type CardTab = 'buy' | 'redeem' | 'my' | 'admin';
type AdminFilter = 'all' | 'pending_payment' | 'issued' | 'redeemed' | 'closed';

function formatVnd(amount: number): string {
  return `${Number(amount || 0).toLocaleString('vi-VN')} VNĐ`;
}

function formatDateTime(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function sanitizeCodeInput(value: string, maxLen: number): string {
  return value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, maxLen);
}

function renderStatusBadge(status: BattleUltraSeaCardRecord['status']) {
  switch (status) {
    case 'pending_payment':
      return (
        <span className="inline-flex items-center gap-1 rounded-lg border border-amber-400/50 bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-bold text-amber-200 whitespace-nowrap">
          <Clock className="h-3.5 w-3.5 shrink-0" />
          Chờ thanh toán
        </span>
      );
    case 'issued':
      return (
        <span className="inline-flex items-center gap-1 rounded-lg border border-cyan-400/50 bg-cyan-500/15 px-2.5 py-0.5 text-[11px] font-bold text-cyan-200 whitespace-nowrap">
          <Sparkles className="h-3.5 w-3.5 shrink-0" />
          Chưa nạp
        </span>
      );
    case 'redeemed':
      return (
        <span className="inline-flex items-center gap-1 rounded-lg border border-emerald-400/50 bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-bold text-emerald-300 whitespace-nowrap">
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
          Đã nạp
        </span>
      );
    case 'cancelled':
      return (
        <span className="inline-flex items-center gap-1 rounded-lg border border-red-400/50 bg-red-500/15 px-2.5 py-0.5 text-[11px] font-bold text-red-300 whitespace-nowrap">
          <XCircle className="h-3.5 w-3.5 shrink-0" />
          Đã hủy
        </span>
      );
    case 'revoked':
      return (
        <span className="inline-flex items-center gap-1 rounded-lg border border-rose-400/50 bg-rose-500/15 px-2.5 py-0.5 text-[11px] font-bold text-rose-300 whitespace-nowrap">
          <Ban className="h-3.5 w-3.5 shrink-0" />
          Đã thu hồi
        </span>
      );
    default:
      return null;
  }
}

export function BattleUltraSeaCardsView({
  currentUser,
  authToken = '',
  isAdmin = false,
  isOwner = false,
  userProfile,
  onRecoverToken,
  onRefreshAuth,
  onProfileUpdated,
  onRequireAuth,
  onOpenDonate,
  onOpenProfileCardManager,
  onOpenCardSupport,
  onBack,
}: BattleUltraSeaCardsViewProps) {
  const canManageAdminCards = Boolean(
    isOwner ||
      currentUser?.isOwner ||
      CARD_ADMIN_OWNER_IDS.has(String(currentUser?.identifier || '').trim().toLowerCase())
  );
  const [activeTab, setActiveTab] = useState<CardTab>(() => {
    const requested = readCardTabFromHash();
    return requested || 'buy';
  });
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Buy state
  const [buyAmount, setBuyAmount] = useState<number>(50000);
  const [buyEmail, setBuyEmail] = useState<string>(
    currentUser?.authType === 'gmail' ? currentUser.identifier : ''
  );
  const [buySubmitting, setBuySubmitting] = useState(false);
  const [buyNotice, setBuyNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [purchasedCard, setPurchasedCard] = useState<BattleUltraSeaCardRecord | null>(null);
  const [pendingQrOrder, setPendingQrOrder] = useState<{
    order: BattleUltraSeaCardRecord;
    qrUrl: string;
  } | null>(null);
  const [qrImgError, setQrImgError] = useState(false);
  const [checkingPendingQr, setCheckingPendingQr] = useState(false);
  const buyReqSeqRef = useRef(0);
  const [bankInfo, setBankInfo] = useState<{
    bankCode: string;
    bankBin: string;
    bankLabel: string;
    accountNo: string;
    qrAccountNo?: string;
    accountName: string;
    configured: boolean;
  }>({
    bankCode: '970422',
    bankBin: '970422',
    bankLabel: 'MBBank',
    accountNo: '37083266778899',
    qrAccountNo: 'VQRQAOSEW9987',
    accountName: 'TRAN THAI TOAN',
    configured: true,
  });

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await apiFetch('/api/bank/info');
        const data = await readJsonSafe<{ ok?: boolean; bankInfo?: typeof bankInfo }>(res);
        if (active && res.ok && data.ok && data.bankInfo) {
          setBankInfo(data.bankInfo);
        }
      } catch {
        // Keep defaults
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  // Redeem state
  const [redeemAmount, setRedeemAmount] = useState<number>(50000);
  const [redeemSerial, setRedeemSerial] = useState('');
  const [redeemCode, setRedeemCode] = useState('');
  const [showRedeemCode, setShowRedeemCode] = useState(true);
  const [redeemSubmitting, setRedeemSubmitting] = useState(false);
  const [redeemNotice, setRedeemNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [detectedRedeemCard, setDetectedRedeemCard] = useState<{
    loading: boolean;
    found?: boolean;
    amount?: number;
    linhThachValue?: number;
    isTestCard?: boolean;
    orderCode?: string;
    status?: BattleUltraSeaCardRecord['status'];
    error?: string;
  } | null>(null);

  // My cards state
  const [myCards, setMyCards] = useState<BattleUltraSeaCardRecord[]>([]);
  const [loadingMyCards, setLoadingMyCards] = useState(false);
  const [myNotice, setMyNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [myConfirmDeleteId, setMyConfirmDeleteId] = useState<string | null>(null);
  const [myDeletingId, setMyDeletingId] = useState<string | null>(null);

  // Admin state
  const [adminCards, setAdminCards] = useState<BattleUltraSeaCardRecord[]>([]);
  const [loadingAdminCards, setLoadingAdminCards] = useState(false);
  const [adminSmtpReady, setAdminSmtpReady] = useState<boolean>(false);
  const [bankAutoStatus, setBankAutoStatus] = useState<{
    webhookConfigured: boolean;
    historyApiConfigured: boolean;
    autoConfigured: boolean;
  } | null>(null);
  const [adminWebhookUrl, setAdminWebhookUrl] = useState<string>('');
  const [adminFilter, setAdminFilter] = useState<AdminFilter>('all');
  const [adminBusyId, setAdminBusyId] = useState<string | null>(null);
  const [adminNotice, setAdminNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [issueAmount, setIssueAmount] = useState<number>(50000);
  const [issueEmail, setIssueEmail] = useState('');
  const [issueNote, setIssueNote] = useState('');
  const [issuing, setIssuing] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  useEffect(() => {
    if (currentUser?.authType === 'gmail' && !buyEmail) {
      setBuyEmail(currentUser.identifier);
    }
  }, [currentUser, buyEmail]);

  const copyText = async (key: string, value: string) => {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 2200);
    } catch {
      // Ignore clipboard restriction
    }
  };

  const hasCurrentUser = Boolean(currentUser?.identifier);
  const onRecoverTokenRef = useRef(onRecoverToken);
  onRecoverTokenRef.current = onRecoverToken;
  const onRefreshAuthRef = useRef(onRefreshAuth);
  onRefreshAuthRef.current = onRefreshAuth;

  const authFetch = useCallback(
    async (url: string, init: RequestInit = {}) => {
      const effectiveToken = authToken || readFallbackAuthToken();
      const send = (tokenValue: string) =>
        apiFetch(url, {
          ...init,
          headers: {
            ...(init.headers || {}),
            ...(tokenValue ? { Authorization: `Bearer ${tokenValue}` } : {}),
          },
        });
      let res = await send(effectiveToken);
      if ((res.status === 401 || res.status === 403) && onRecoverTokenRef.current) {
        const recovered = await onRecoverTokenRef.current();
        if (recovered && recovered !== effectiveToken) {
          res = await send(recovered);
        }
      }
      return res;
    },
    [authToken]
  );

  const fetchMyCards = useCallback(async () => {
    if (!hasCurrentUser) {
      setMyCards([]);
      return;
    }
    setLoadingMyCards(true);
    try {
      const res = await authFetch('/api/battle-cards/my');
      const data = await readJsonSafe<{
        ok?: boolean;
        cards?: BattleUltraSeaCardRecord[];
        bankAutoStatus?: {
          webhookConfigured: boolean;
          historyApiConfigured: boolean;
          autoConfigured: boolean;
        };
      }>(res);
      if (res.ok && Array.isArray(data.cards)) {
        setMyCards(data.cards);
        if (data.bankAutoStatus) {
          setBankAutoStatus(data.bankAutoStatus);
        }
      }
    } catch {
      // Ignore transient error
    } finally {
      setLoadingMyCards(false);
    }
  }, [hasCurrentUser, authFetch]);

  const fetchAdminCards = useCallback(async () => {
    if (!hasCurrentUser || !canManageAdminCards) {
      setAdminCards([]);
      return;
    }
    setLoadingAdminCards(true);
    try {
      const res = await authFetch('/api/admin/battle-cards');
      const data = await readJsonSafe<{
        ok?: boolean;
        cards?: BattleUltraSeaCardRecord[];
        smtpConfigured?: boolean;
        bankAutoStatus?: {
          webhookConfigured: boolean;
          historyApiConfigured: boolean;
          autoConfigured: boolean;
        };
        webhookUrl?: string;
        error?: string;
      }>(res);
      if (res.ok && Array.isArray(data.cards)) {
        setAdminCards(data.cards);
        setAdminSmtpReady(Boolean(data.smtpConfigured));
        if (data.bankAutoStatus) setBankAutoStatus(data.bankAutoStatus);
        if (data.webhookUrl) setAdminWebhookUrl(data.webhookUrl);
      } else if (!res.ok) {
        setAdminNotice({
          ok: false,
          text: data.error || `Không thể truy cập Quản Lý Thẻ (HTTP ${res.status}).`,
        });
      }
    } catch {
      setAdminNotice({
        ok: false,
        text: 'Lỗi kết nối máy chủ khi tải danh sách Quản Lý Thẻ.',
      });
    } finally {
      setLoadingAdminCards(false);
    }
  }, [hasCurrentUser, canManageAdminCards, authFetch]);

  useEffect(() => {
    if (hasCurrentUser && onRefreshAuthRef.current) {
      void onRefreshAuthRef.current();
    }
  }, [hasCurrentUser, currentUser?.identifier, currentUser?.authType]);

  const switchCardTab = useCallback((nextTab: CardTab) => {
    setActiveTab(nextTab);
    if (nextTab === 'admin') {
      setAdminNotice(null);
      if (onRefreshAuthRef.current) {
        void onRefreshAuthRef.current();
      }
    }
    if (typeof window !== 'undefined') {
      const currentHash = window.location.hash || '#/cards';
      const hasQrParams = /[?&](s|c)=/i.test(currentHash);
      if (!hasQrParams) {
        const targetHash = nextTab === 'buy' ? '#/cards' : `#/cards?tab=${nextTab}`;
        if (window.location.hash !== targetHash) {
          window.history.replaceState(null, '', targetHash);
        }
      }
    }
  }, []);

  useEffect(() => {
    void fetchMyCards();
  }, [fetchMyCards]);

  useEffect(() => {
    if (canManageAdminCards && activeTab === 'admin') {
      void fetchAdminCards();
    }
  }, [canManageAdminCards, activeTab, fetchAdminCards]);

  const checkPendingQrOrder = useCallback(
    async (forceBankCheck = false) => {
      if (!pendingQrOrder?.order?.id || !hasCurrentUser) return;
      if (forceBankCheck) setCheckingPendingQr(true);
      try {
        const res = await authFetch(
          forceBankCheck ? '/api/battle-cards/check-bank' : '/api/battle-cards/my',
          forceBankCheck ? { method: 'POST' } : undefined
        );
        const data = await readJsonSafe<{
          ok?: boolean;
          cards?: BattleUltraSeaCardRecord[];
          bankAutoStatus?: {
            webhookConfigured: boolean;
            historyApiConfigured: boolean;
            autoConfigured: boolean;
          };
        }>(res);
        if (!res.ok || !Array.isArray(data.cards)) return;
        setMyCards(data.cards);
        if (data.bankAutoStatus) {
          setBankAutoStatus(data.bankAutoStatus);
        }
        const matched = data.cards.find((c) => c.id === pendingQrOrder.order.id);
        if (!matched) {
          setPendingQrOrder(null);
          setBuyNotice({
            ok: false,
            text: `Đơn ${pendingQrOrder.order.orderCode} đã quá 12 giờ chưa thanh toán và đã được tự động xóa.`,
          });
          return;
        }
        if (matched.status === 'issued' || matched.status === 'redeemed') {
          setPendingQrOrder(null);
          setPurchasedCard(matched);
          setBuyNotice({
            ok: true,
            text: matched.emailSent
              ? `Thanh toán thành công! Thẻ ${matched.orderCode} đã được phát hành lập tức và gửi tới Gmail ${matched.recipientEmail}.`
              : `Thanh toán thành công! Thẻ ${matched.orderCode} đã được phát hành lập tức ngay bên dưới & trong mục Thẻ Đã Mua.`,
          });
          if (canManageAdminCards) void fetchAdminCards();
        } else if (matched.status === 'cancelled' || matched.status === 'revoked') {
          setPendingQrOrder(null);
          setBuyNotice({ ok: false, text: `Đơn ${matched.orderCode} đã bị hủy hoặc thu hồi.` });
        } else if (forceBankCheck) {
          const autoReady = data.bankAutoStatus?.autoConfigured ?? bankAutoStatus?.autoConfigured;
          setBuyNotice({
            ok: autoReady !== false,
            text:
              autoReady === false
                ? `Đơn ${matched.orderCode} chưa tự khớp được vì máy chủ chưa kết nối Webhook / API ngân hàng tự động (ApiPay, SePay, Casso hoặc BANK_HISTORY_API_URL). Chủ sở hữu cần gắn webhook /api/bank/webhook để tự phát hành lập tức khi tiền vào.`
                : `Đơn ${matched.orderCode} chưa thấy giao dịch ngân hàng khớp. Nếu bạn vừa chuyển khoản đúng STK & nội dung ${matched.orderCode}, vui lòng đợi vài giây để hệ thống tự phát hành lập tức.`,
          });
        }
      } catch {
        // Ignore transient network errors during poll
      } finally {
        if (forceBankCheck) setCheckingPendingQr(false);
      }
    },
    [pendingQrOrder, hasCurrentUser, authFetch, canManageAdminCards, fetchAdminCards, bankAutoStatus]
  );

  const handleDeleteMyPendingCard = useCallback(
    async (cardId: string) => {
      if (!currentUser || myDeletingId) return;
      setMyNotice(null);
      setMyDeletingId(cardId);
      try {
        const res = await authFetch(`/api/battle-cards/${encodeURIComponent(cardId)}`, {
          method: 'DELETE',
        });
        const data = await readJsonSafe<{
          ok?: boolean;
          deletedId?: string;
          orderCode?: string;
          message?: string;
          error?: string;
        }>(res);
        if (!res.ok || !data.ok) {
          setMyNotice({
            ok: false,
            text: data.error || 'Không thể xóa đơn thẻ chờ thanh toán.',
          });
          return;
        }
        setMyCards((prev) => prev.filter((c) => c.id !== cardId));
        setPendingQrOrder((prev) => (prev?.order?.id === cardId ? null : prev));
        setMyConfirmDeleteId(null);
        setMyNotice({
          ok: true,
          text: data.message || 'Đã xóa đơn thẻ chờ thanh toán.',
        });
        if (canManageAdminCards) void fetchAdminCards();
      } catch {
        setMyNotice({
          ok: false,
          text: 'Lỗi kết nối máy chủ khi xóa đơn thẻ chờ thanh toán.',
        });
      } finally {
        setMyDeletingId(null);
      }
    },
    [currentUser, myDeletingId, authFetch, canManageAdminCards, fetchAdminCards]
  );

  useEffect(() => {
    if (!pendingQrOrder?.order?.id || !hasCurrentUser) return;
    const timer = window.setInterval(() => {
      void checkPendingQrOrder(false);
    }, 3000);
    return () => window.clearInterval(timer);
  }, [pendingQrOrder?.order?.id, hasCurrentUser, checkPendingQrOrder]);

  // Auto-detect exact purchased denomination as soon as Serial (14) & Code (12) are entered
  useEffect(() => {
    const cleanSerial = sanitizeCodeInput(redeemSerial, 14);
    const cleanCode = sanitizeCodeInput(redeemCode, 12);
    if (!currentUser || cleanSerial.length !== 14 || cleanCode.length !== 12) {
      setDetectedRedeemCard(null);
      return;
    }
    let active = true;
    setDetectedRedeemCard({ loading: true });
    const timer = window.setTimeout(async () => {
      try {
        const res = await authFetch('/api/battle-cards/lookup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ serial: cleanSerial, code: cleanCode }),
        });
        const data = await readJsonSafe<{
          ok?: boolean;
          found?: boolean;
          card?: {
            amount: number;
            linhThachValue: number;
            isTestCard: boolean;
            orderCode: string;
            status: BattleUltraSeaCardRecord['status'];
          };
          error?: string;
        }>(res);
        if (!active) return;
        if (res.ok && data.found && data.card) {
          setDetectedRedeemCard({
            loading: false,
            found: true,
            amount: data.card.amount,
            linhThachValue: data.card.linhThachValue,
            isTestCard: data.card.isTestCard,
            orderCode: data.card.orderCode,
            status: data.card.status,
          });
          setRedeemAmount(data.card.amount);
        } else {
          setDetectedRedeemCard({
            loading: false,
            found: false,
            error: data.error || 'Không tìm thấy thẻ khớp với Số Seri và Mã Thẻ này.',
          });
        }
      } catch {
        if (active) setDetectedRedeemCard(null);
      }
    }, 180);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [currentUser, redeemSerial, redeemCode, authFetch]);

  // Auto-fill from URL hash query params (e.g. #/cards?s=...&c=... or #/cards?tab=admin)
  useEffect(() => {
    const syncFromHash = () => {
      const parsed = parseCardQrPayload(window.location.hash || window.location.search || '');
      if (parsed) {
        setRedeemSerial(parsed.serial);
        setRedeemCode(parsed.code);
        setActiveTab('redeem');
        return;
      }
      const requestedTab = readCardTabFromHash();
      if (requestedTab) {
        setActiveTab(requestedTab);
      }
    };
    syncFromHash();
    window.addEventListener('hashchange', syncFromHash);
    return () => window.removeEventListener('hashchange', syncFromHash);
  }, []);

  const createBattleCardQrOrder = useCallback(
    async (targetAmount: number) => {
      setBuyNotice(null);
      setPurchasedCard(null);
      setPendingQrOrder(null);
      setQrImgError(false);

      if (!currentUser) {
        setBuyNotice({
          ok: false,
          text: 'Bạn cần đăng nhập tài khoản để mua thẻ Battle Ultra Sea.',
        });
        return;
      }

      const cleanEmail = buyEmail.trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
        setBuyNotice({
          ok: false,
          text: 'Vui lòng nhập địa chỉ Gmail hợp lệ để nhận thông báo Mã thẻ và Số seri.',
        });
        return;
      }

      const seq = ++buyReqSeqRef.current;
      setBuySubmitting(true);
      try {
        const res = await authFetch('/api/battle-cards/purchase', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            amount: targetAmount,
            recipientEmail: cleanEmail,
            paymentMethod: 'qr',
          }),
        });
        const data = await readJsonSafe<{
          ok?: boolean;
          pending?: boolean;
          card?: BattleUltraSeaCardRecord;
          order?: BattleUltraSeaCardRecord;
          qrUrl?: string;
          bankInfo?: typeof bankInfo;
          bankAutoStatus?: {
            webhookConfigured: boolean;
            historyApiConfigured: boolean;
            autoConfigured: boolean;
          };
          profile?: UserProfile;
          message?: string;
          error?: string;
        }>(res);

        if (seq !== buyReqSeqRef.current) return;

        if (!res.ok || !data.ok) {
          setBuyNotice({ ok: false, text: data.error || 'Không thể hoàn tất mua thẻ.' });
          return;
        }

        if (data.bankInfo) {
          setBankInfo(data.bankInfo);
        }
        if (data.bankAutoStatus) {
          setBankAutoStatus(data.bankAutoStatus);
        }
        if (data.pending && data.order && data.qrUrl) {
          setQrImgError(false);
          setPendingQrOrder({ order: data.order, qrUrl: data.qrUrl });
          setBuyNotice({
            ok: true,
            text:
              data.message ||
              'Đã tạo đơn mua thẻ QR. Ngay khi chuyển khoản thành công, hệ thống tự động phát hành lập tức và gửi về Gmail.',
          });
        } else if (data.card) {
          setPurchasedCard(data.card);
          if (data.profile && onProfileUpdated) {
            onProfileUpdated(data.profile);
          }
          setBuyNotice({
            ok: true,
            text:
              data.message ||
              'Giao dịch thành công! Mã thẻ (12 ký tự) và Số seri (14 ký tự) đã sẵn sàng.',
          });
        }

        void fetchMyCards();
        if (canManageAdminCards) void fetchAdminCards();
      } catch {
        if (seq === buyReqSeqRef.current) {
          setBuyNotice({ ok: false, text: 'Lỗi kết nối máy chủ khi mua thẻ.' });
        }
      } finally {
        if (seq === buyReqSeqRef.current) {
          setBuySubmitting(false);
        }
      }
    },
    [currentUser, buyEmail, authFetch, onProfileUpdated, fetchMyCards, canManageAdminCards, fetchAdminCards]
  );

  const handleBuySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await createBattleCardQrOrder(buyAmount);
  };

  const executeRedeem = useCallback(
    async (rawSerial: string, rawCode: string, requestedAmount?: number) => {
      setRedeemNotice(null);

      if (!currentUser) {
        setRedeemNotice({
          ok: false,
          text: 'Bạn cần đăng nhập tài khoản để nạp thẻ Battle Ultra Sea.',
        });
        return;
      }

      const cleanSerial = sanitizeCodeInput(rawSerial, 14);
      const cleanCode = sanitizeCodeInput(rawCode, 12);

      if (cleanSerial.length !== 14) {
        setRedeemNotice({
          ok: false,
          text: `Số Seri phải gồm đúng 14 ký tự chữ và số (hiện có ${cleanSerial.length}/14).`,
        });
        return;
      }
      if (cleanCode.length !== 12) {
        setRedeemNotice({
          ok: false,
          text: `Mã Thẻ phải gồm đúng 12 ký tự chữ và số (hiện có ${cleanCode.length}/12).`,
        });
        return;
      }

      setRedeemSubmitting(true);
      try {
        const res = await authFetch('/api/donate/card', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            cardType: BATTLE_CARD_TYPE_LABEL,
            ...(requestedAmount !== undefined ? { amount: requestedAmount } : {}),
            serial: cleanSerial,
            pin: cleanCode,
          }),
        });
        const data = await readJsonSafe<{
          ok?: boolean;
          message?: string;
          profile?: UserProfile;
          error?: string;
        }>(res);
        if (res.ok && data.ok) {
          setRedeemNotice({
            ok: true,
            text: data.message || 'Nạp thẻ Battle Ultra Sea thành công!',
          });
          if (data.profile && onProfileUpdated) {
            onProfileUpdated(data.profile);
          }
          setRedeemSerial('');
          setRedeemCode('');
          setDetectedRedeemCard(null);
          void fetchMyCards();
          if (canManageAdminCards) void fetchAdminCards();
        } else {
          setRedeemNotice({
            ok: false,
            text: data.error || 'Nạp thẻ thất bại. Vui lòng kiểm tra lại.',
          });
        }
      } catch {
        setRedeemNotice({ ok: false, text: 'Lỗi kết nối máy chủ khi nạp thẻ.' });
      } finally {
        setRedeemSubmitting(false);
      }
    },
    [currentUser, authFetch, onProfileUpdated, fetchMyCards, canManageAdminCards, fetchAdminCards]
  );

  const handleRedeemSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await executeRedeem(redeemSerial, redeemCode, redeemAmount);
  };

  const prefillRedeemFromCard = (card: BattleUltraSeaCardRecord) => {
    setRedeemAmount(card.amount);
    setRedeemSerial(card.serial);
    setRedeemCode(card.code);
    setRedeemNotice(null);
    setActiveTab('redeem');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleAdminIssue = async (e: React.FormEvent) => {
    e.preventDefault();
    setAdminNotice(null);
    const cleanEmail = issueEmail.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setAdminNotice({ ok: false, text: 'Vui lòng nhập Gmail người nhận hợp lệ.' });
      return;
    }

    setIssuing(true);
    try {
      const res = await authFetch('/api/admin/battle-cards/issue', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          amount: issueAmount,
          recipientEmail: cleanEmail,
          note: issueNote.trim(),
        }),
      });
      const data = await readJsonSafe<{
        ok?: boolean;
        card?: BattleUltraSeaCardRecord;
        message?: string;
        error?: string;
      }>(res);
      if (!res.ok || !data.ok || !data.card) {
        setAdminNotice({ ok: false, text: data.error || 'Không thể phát hành thẻ.' });
        return;
      }
      setIssueNote('');
      setAdminNotice({ ok: true, text: data.message || 'Đã phát hành thẻ Battle Ultra Sea.' });
      void fetchAdminCards();
    } catch {
      setAdminNotice({ ok: false, text: 'Lỗi kết nối khi phát hành thẻ.' });
    } finally {
      setIssuing(false);
    }
  };

  const handleAdminAction = async (
    cardId: string,
    action: 'confirm-payment' | 'resend-email' | 'cancel' | 'delete'
  ) => {
    setAdminBusyId(cardId);
    setAdminNotice(null);
    try {
      const res = await authFetch(`/api/admin/battle-cards/${cardId}/${action}`, {
        method: action === 'delete' ? 'DELETE' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        ...(action === 'delete' ? {} : { body: JSON.stringify({}) }),
      });
      const data = await readJsonSafe<{ ok?: boolean; message?: string; error?: string }>(res);
      if (res.ok && data.ok) {
        setAdminNotice({ ok: true, text: data.message || 'Thao tác thành công.' });
        if (action === 'delete') {
          setConfirmDeleteId(null);
        }
      } else {
        setAdminNotice({
          ok: false,
          text: data.error || data.message || 'Không thể thực hiện thao tác.',
        });
      }
      void fetchAdminCards();
      void fetchMyCards();
    } catch {
      setAdminNotice({ ok: false, text: 'Lỗi kết nối máy chủ.' });
    } finally {
      setAdminBusyId(null);
    }
  };

  const filteredAdminCards = adminCards.filter((c) => {
    if (adminFilter === 'all') return true;
    if (adminFilter === 'closed') return c.status === 'cancelled' || c.status === 'revoked';
    return c.status === adminFilter;
  });

  const redeemRewardLinhThach = Math.floor((redeemAmount * 15) / 10000);
  const hasBalanceInfo = Boolean(currentUser && userProfile);
  const currentBalanceDisplay = userProfile?.linhThachInf
    ? 'Vô Hạn (∞)'
    : `${Number(userProfile?.linhThach || 0).toLocaleString('vi-VN')} Linh Thạch`;

  return (
    <div className="mx-auto w-full max-w-3xl px-3.5 pb-14 pt-4 sm:px-6 sm:pb-20 sm:pt-6">
      {/* Page Header */}
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-4">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-slate-700 bg-[#071222] px-3.5 py-2 text-xs font-semibold text-slate-300 transition-colors hover:border-cyan-400 hover:text-white cursor-pointer"
        >
          <ArrowLeft className="h-4 w-4" />
          <span>Quay lại</span>
        </button>

        <div className="flex flex-wrap items-center gap-2.5">
          {canManageAdminCards && activeTab !== 'admin' && (
            <button
              type="button"
              onClick={() => switchCardTab('admin')}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-emerald-400/70 bg-emerald-600/20 px-3 py-1.5 text-xs font-extrabold text-emerald-200 hover:bg-emerald-600/35 cursor-pointer"
            >
              <ShieldCheck className="h-4 w-4 shrink-0" />
              <span>Quản Lý Thẻ (Owner)</span>
            </button>
          )}
          <div className="flex items-center gap-2.5">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-cyan-400/50 bg-cyan-500/15 shadow-lg">
              <CreditCard className="h-5 w-5 text-cyan-300" />
            </div>
            <div>
              <h1 className="font-display text-lg sm:text-xl font-extrabold text-white tracking-tight">
                Thẻ Battle Ultra Sea
              </h1>
              <p className="text-xs text-slate-400">
                Loại thẻ duy nhất của hệ thống · 10.000đ – 500.000đ
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* Main Container */}
      <div className="rounded-2xl border border-cyan-500/35 bg-[#0d1e36]/95 p-4 sm:p-7 shadow-2xl backdrop-blur-md space-y-5">
        {/* Exclusive Card Showcase */}
        <div className="relative overflow-hidden rounded-2xl border border-amber-400/50 bg-gradient-to-br from-[#0a2342] via-[#0d1e36] to-[#1f1333] p-5 shadow-xl">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="space-y-2">
              <div className="text-[11px] font-bold uppercase tracking-[0.18em] text-cyan-300">
                Thẻ Game Độc Quyền Duy Nhất
              </div>
              <div className="font-display text-2xl sm:text-3xl font-black tracking-wide text-white">
                BATTLE ULTRA SEA
              </div>
              <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-200">
                <span>
                  <strong className="text-amber-300">Số Seri:</strong> 14 ký tự chữ &amp; số
                </span>
                <span>
                  <strong className="text-cyan-300">Mã Thẻ:</strong> 12 ký tự chữ &amp; số
                </span>
                <span>
                  <strong className="text-emerald-300">Mệnh giá:</strong> 10k → 500k
                </span>
              </div>
            </div>
            <div className="flex flex-col items-start sm:items-end gap-1.5 shrink-0">
              <div className="rounded-xl border border-slate-600/80 bg-[#071222]/80 px-3.5 py-2 text-right">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                  Quy đổi nạp game
                </div>
                <div className="font-mono text-sm font-black text-amber-300">
                  10.000đ = 15 Linh Thạch
                </div>
              </div>
              {onOpenDonate && (
                <button
                  type="button"
                  onClick={onOpenDonate}
                  className="text-[11px] font-semibold text-pink-300 hover:text-pink-200 underline underline-offset-2 cursor-pointer"
                >
                  Chuyển sang Cổng Nạp Linh Thạch
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Mandatory Exact Warning Banner */}
        <div className="rounded-xl border border-red-500/65 bg-red-500/15 p-3.5 sm:p-4 text-xs sm:text-sm leading-relaxed text-red-100">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="h-5 w-5 text-red-400 shrink-0 mt-0.5" />
            <p className="font-bold tracking-wide">{BATTLE_CARD_WARNING}</p>
          </div>
        </div>

        {/* Tab Bar */}
        <div
          className={`grid gap-1.5 rounded-xl border border-slate-800 bg-[#071222] p-1.5 ${
            canManageAdminCards ? 'grid-cols-2 sm:grid-cols-4' : 'grid-cols-3'
          }`}
        >
          <button
            type="button"
            onClick={() => switchCardTab('buy')}
            className={`flex items-center justify-center gap-1.5 rounded-lg py-2.5 px-2 text-xs sm:text-sm font-bold transition-all cursor-pointer ${
              activeTab === 'buy'
                ? 'bg-cyan-600 text-white shadow-lg shadow-cyan-600/25'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <ShoppingBag className="h-4 w-4 shrink-0" />
            <span>Mua Thẻ</span>
          </button>

          <button
            type="button"
            onClick={() => switchCardTab('redeem')}
            className={`flex items-center justify-center gap-1.5 rounded-lg py-2.5 px-2 text-xs sm:text-sm font-bold transition-all cursor-pointer ${
              activeTab === 'redeem'
                ? 'bg-pink-600 text-white shadow-lg shadow-pink-600/25'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <CreditCard className="h-4 w-4 shrink-0" />
            <span>Nạp Thẻ</span>
          </button>

          <button
            type="button"
            onClick={() => switchCardTab('my')}
            className={`flex items-center justify-center gap-1.5 rounded-lg py-2.5 px-2 text-xs sm:text-sm font-bold transition-all cursor-pointer ${
              activeTab === 'my'
                ? 'bg-amber-500 text-slate-950 shadow-lg shadow-amber-500/25'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Mail className="h-4 w-4 shrink-0" />
            <span>Thẻ Đã Mua{myCards.length > 0 ? ` (${myCards.length})` : ''}</span>
          </button>

          {canManageAdminCards && (
            <button
              type="button"
              onClick={() => switchCardTab('admin')}
              className={`flex items-center justify-center gap-1.5 rounded-lg py-2.5 px-2 text-xs sm:text-sm font-bold transition-all cursor-pointer ${
                activeTab === 'admin'
                  ? 'bg-emerald-600 text-white shadow-lg shadow-emerald-600/25'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <ShieldCheck className="h-4 w-4 shrink-0" />
              <span>Quản Lý Thẻ</span>
            </button>
          )}
        </div>

        {/* TAB 1: BUY CARD */}
        {activeTab === 'buy' && (
          <div className="space-y-5">
            {!currentUser && (
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-amber-400/50 bg-amber-500/10 p-4 text-xs sm:text-sm text-amber-100">
                <span>
                  Vui lòng đăng nhập để mua thẻ Battle Ultra Sea và nhận Mã thẻ + Số seri qua Gmail.
                </span>
                {onRequireAuth && (
                  <button
                    type="button"
                    onClick={onRequireAuth}
                    className="inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-xl bg-amber-400 px-4 py-2 text-xs font-extrabold text-slate-950 hover:bg-amber-300 cursor-pointer shrink-0"
                  >
                    <LogIn className="h-4 w-4" />
                    <span>Đăng nhập ngay</span>
                  </button>
                )}
              </div>
            )}

            <form
              onSubmit={handleBuySubmit}
              className="space-y-5 rounded-xl border border-cyan-500/30 bg-[#071222] p-4 sm:p-6"
            >
              {hasBalanceInfo && (
                <div className="flex items-center justify-between rounded-xl border border-slate-700 bg-[#0b1628] px-4 py-3 text-xs">
                  <span className="flex items-center gap-2 font-semibold text-slate-300">
                    <img
                      src={LINH_THACH_ICON_URL}
                      alt="Linh Thạch"
                      className="h-4 w-4 object-contain"
                    />
                    <span>Số dư Linh Thạch hiện tại (cộng thêm khi nạp thẻ):</span>
                  </span>
                  <span className="font-mono text-sm font-black text-amber-300">
                    {currentBalanceDisplay}
                  </span>
                </div>
              )}

              {/* Denomination Selector */}
              <div className="space-y-2">
                <label className="block text-xs font-bold text-slate-200">
                  1. Chọn mệnh giá thẻ Battle Ultra Sea (10k – 500k):
                </label>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                  {BATTLE_CARD_DENOMINATIONS.map((val) => {
                    const selected = buyAmount === val;
                    return (
                      <button
                        key={val}
                        type="button"
                        onClick={() => {
                          setBuyAmount(val);
                          if (pendingQrOrder && pendingQrOrder.order.amount !== val) {
                            const cleanEmail = buyEmail.trim().toLowerCase();
                            if (currentUser && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
                              void createBattleCardQrOrder(val);
                            } else {
                              setPendingQrOrder(null);
                            }
                          }
                        }}
                        className={`rounded-xl border p-3 text-center transition-all cursor-pointer ${
                          selected
                            ? 'border-cyan-400 bg-cyan-500/20 text-white shadow-lg shadow-cyan-500/15'
                            : 'border-slate-700 bg-[#0b1628] text-slate-300 hover:border-slate-500 hover:text-white'
                        }`}
                      >
                        <div className="font-mono text-sm sm:text-base font-black">
                          {val.toLocaleString('vi-VN')} đ
                        </div>
                        <div className="mt-0.5 text-[11px] text-amber-300 font-semibold">
                          {Math.floor((val * 15) / 10000)} Linh Thạch
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Recipient Gmail */}
              <div className="space-y-1.5">
                <label
                  htmlFor="bus-buy-email"
                  className="block text-xs font-bold text-slate-200"
                >
                  2. Gmail nhận thông báo Số Seri &amp; Mã Thẻ:
                </label>
                <div className="relative">
                  <Mail className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  <input
                    id="bus-buy-email"
                    type="email"
                    required
                    value={buyEmail}
                    onChange={(e) => setBuyEmail(e.target.value)}
                    placeholder="example@gmail.com"
                    className="w-full rounded-xl border border-slate-700 bg-[#0b1628] py-2.5 pl-10 pr-4 text-sm text-white placeholder-slate-500 focus:border-cyan-400 focus:outline-none"
                  />
                </div>
                <p className="text-[11px] text-slate-400">
                  Sau khi giao dịch hoàn tất, Gmail sẽ ghi rõ đâu là{' '}
                  <strong className="text-amber-300">SỐ SERI (14 ký tự)</strong> và đâu là{' '}
                  <strong className="text-cyan-300">MÃ THẺ (12 ký tự)</strong> kèm cảnh báo chỉ dùng cho game Battle Ultra Sea.
                </p>
              </div>

              {/* Payment Method (Real money only) */}
              <div className="space-y-2">
                <label className="block text-xs font-bold text-slate-200">
                  3. Phương thức thanh toán (Tiền thật VNĐ):
                </label>
                <div className="flex items-start gap-3 rounded-xl border border-pink-400/70 bg-pink-500/10 p-3.5 text-left text-white">
                  <QrCode className="h-5 w-5 text-pink-300 shrink-0 mt-0.5" />
                  <div className="space-y-0.5">
                    <div className="text-xs sm:text-sm font-bold">
                      Chuyển Khoản / VietQR {bankInfo.bankLabel} ({formatVnd(buyAmount)})
                    </div>
                    <div className="text-[11px] text-slate-300">
                      Thanh toán bằng tiền thật đúng số tiền <strong>{formatVnd(buyAmount)}</strong>. Ngay khi chuyển khoản thành công, hệ thống tự động phát hành lập tức ảnh thẻ Battle Ultra Sea (Số Seri, Mã Thẻ &amp; mã QR) về Gmail ở trên (không cần duyệt thủ công).
                    </div>
                  </div>
                </div>
              </div>

              {buyNotice && (
                <div
                  className={`rounded-xl border p-3.5 text-xs font-medium leading-relaxed ${
                    buyNotice.ok
                      ? 'border-emerald-500/50 bg-emerald-500/10 text-emerald-200'
                      : 'border-red-500/50 bg-red-500/10 text-red-200'
                  }`}
                >
                  {buyNotice.text}
                </div>
              )}

              <button
                type="submit"
                disabled={buySubmitting || !currentUser}
                className="flex w-full min-h-[48px] items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-cyan-600 to-blue-600 px-6 py-3 text-sm font-extrabold text-white shadow-lg transition-all hover:from-cyan-500 hover:to-blue-500 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {buySubmitting ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>Đang tạo đơn thanh toán...</span>
                  </>
                ) : (
                  <>
                    <QrCode className="h-4 w-4" />
                    <span>Tạo Đơn Mua Thẻ {buyAmount.toLocaleString('vi-VN')}đ (Chuyển Khoản / VietQR)</span>
                  </>
                )}
              </button>
            </form>

            {/* Instant Purchase Result (shows issued serial & code immediately without duplicate card PNG) */}
            {purchasedCard && (
              <div className="rounded-2xl border-2 border-emerald-400/60 bg-[#071a2b] p-5 space-y-3 shadow-xl">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-emerald-300 font-extrabold text-sm sm:text-base">
                    <CheckCircle2 className="h-5 w-5 shrink-0" />
                    <span>Giao Dịch Mua Thẻ Thành Công!</span>
                  </div>
                  <span className="font-mono text-xs text-slate-300">
                    Đơn: {purchasedCard.orderCode} · {formatVnd(purchasedCard.amount)}
                  </span>
                </div>

                {purchasedCard.serial && purchasedCard.code && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div className="rounded-xl border border-amber-400/40 bg-[#0b1628] px-3 py-2 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-[10px] font-bold text-amber-300 uppercase">Số Seri (14 ký tự)</div>
                        <div className="font-mono text-xs sm:text-sm font-extrabold text-white tracking-wider truncate">
                          {purchasedCard.serial}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void copyText(`bought-s-${purchasedCard.id}`, purchasedCard.serial)}
                        className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-slate-700 bg-[#071222] text-amber-300 hover:border-amber-400 cursor-pointer"
                        title="Sao chép Số Seri"
                      >
                        {copiedKey === `bought-s-${purchasedCard.id}` ? (
                          <Check className="h-3.5 w-3.5 text-emerald-400" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </div>
                    <div className="rounded-xl border border-cyan-400/40 bg-[#0b1628] px-3 py-2 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-[10px] font-bold text-cyan-300 uppercase">Mã Thẻ (12 ký tự)</div>
                        <div className="font-mono text-xs sm:text-sm font-extrabold text-white tracking-wider truncate">
                          {purchasedCard.code}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void copyText(`bought-c-${purchasedCard.id}`, purchasedCard.code)}
                        className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-slate-700 bg-[#071222] text-cyan-300 hover:border-cyan-400 cursor-pointer"
                        title="Sao chép Mã Thẻ"
                      >
                        {copiedKey === `bought-c-${purchasedCard.id}` ? (
                          <Check className="h-3.5 w-3.5 text-emerald-400" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </div>
                  </div>
                )}

                <p className="text-xs text-slate-200 leading-relaxed">
                  {purchasedCard.emailSent ? (
                    <>
                      Ảnh thẻ Battle Ultra Sea (gồm Số Seri, Mã Thẻ &amp; mã QR) đã được gửi lập tức tới Gmail{' '}
                      <strong className="text-white">{purchasedCard.recipientEmail}</strong> và lưu trong mục{' '}
                      <strong className="text-cyan-300">Thẻ Đã Mua</strong>.
                    </>
                  ) : (
                    <>
                      Thẻ Battle Ultra Sea của bạn đã được phát hành lập tức &amp; lưu an toàn trong mục{' '}
                      <strong className="text-cyan-300">Thẻ Đã Mua</strong> (Gmail nhận:{' '}
                      <strong className="text-white">{purchasedCard.recipientEmail}</strong>).
                    </>
                  )}
                </p>

                <div className="flex flex-wrap items-center justify-end gap-2.5 pt-1">
                  <button
                    type="button"
                    onClick={() => setActiveTab('my')}
                    className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-cyan-400/60 bg-cyan-500/15 px-4 py-2 text-xs font-bold text-cyan-200 hover:bg-cyan-500/25 cursor-pointer"
                  >
                    <Eye className="h-4 w-4" />
                    <span>Xem Thẻ Đã Mua</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => prefillRedeemFromCard(purchasedCard)}
                    className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-pink-600 px-4 py-2 text-xs font-bold text-white hover:bg-pink-500 cursor-pointer"
                  >
                    <CreditCard className="h-4 w-4" />
                    <span>Nạp ngay vào tài khoản</span>
                  </button>
                </div>
              </div>
            )}

            {/* Pending QR Order Result */}
            {pendingQrOrder && (
              <div className="rounded-2xl border border-pink-400/60 bg-[#071222] p-5 space-y-4 text-center">
                <div className="space-y-1">
                  <div className="text-sm sm:text-base font-extrabold text-pink-200">
                    Quét Mã QR Thanh Toán Đơn {pendingQrOrder.order.orderCode}
                  </div>
                  <p className="text-xs text-slate-300">
                    Số tiền: <strong className="text-amber-300">{formatVnd(pendingQrOrder.order.amount)}</strong>{' '}
                    · Nội dung chuyển khoản:{' '}
                    <strong className="font-mono text-white">{pendingQrOrder.order.orderCode}</strong>
                  </p>
                </div>

                <div className="mx-auto flex w-56 items-center justify-center overflow-hidden rounded-2xl border-2 border-pink-400/50 bg-white p-2.5">
                  {!qrImgError ? (
                    <img
                      src={pendingQrOrder.qrUrl}
                      alt="VietQR thanh toán thẻ Battle Ultra Sea"
                      referrerPolicy="no-referrer"
                      onError={() => setQrImgError(true)}
                      className="h-auto w-full object-contain rounded-xl"
                    />
                  ) : (
                    <img
                      src="/assets/aistudio/giaodich_857c3049.png"
                      alt="VietQR MBBank thanh toán thẻ Battle Ultra Sea"
                      className="h-auto w-full object-contain rounded-xl"
                    />
                  )}
                </div>

                <div className="space-y-1.5 text-xs font-bold text-slate-300">
                  <div>
                    {bankInfo.bankLabel} · STK:{' '}
                    <span className="font-mono text-amber-300 select-all">{bankInfo.accountNo}</span>
                    {bankInfo.accountName ? (
                      <span className="text-slate-400"> · {bankInfo.accountName}</span>
                    ) : null}
                  </div>
                  <div>
                    Nội dung chuyển khoản:{' '}
                    <span className="font-mono text-pink-300 tracking-wider select-all">
                      {pendingQrOrder.order.orderCode}
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-center gap-2.5">
                  <button
                    type="button"
                    disabled={checkingPendingQr}
                    onClick={() => void checkPendingQrOrder(true)}
                    className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-emerald-400/70 bg-emerald-500/20 px-4 text-xs font-bold text-emerald-200 hover:bg-emerald-500/30 cursor-pointer disabled:opacity-50"
                  >
                    {checkingPendingQr ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <RefreshCw className="h-3.5 w-3.5" />
                    )}
                    <span>{checkingPendingQr ? 'Đang kiểm tra...' : 'Tôi đã chuyển · Kiểm tra ngay'}</span>
                  </button>
                </div>

                <p className="text-[11px] text-slate-400">
                  Hệ thống tự động kiểm tra giao dịch ngân hàng mỗi 3 giây (đơn chưa thanh toán sẽ <strong>tự động xóa sau 12 giờ</strong>). Nhập đúng STK{' '}
                  <strong className="font-mono text-amber-300">{bankInfo.accountNo}</strong> và nội dung{' '}
                  <strong className="font-mono text-white">{pendingQrOrder.order.orderCode}</strong> (hoặc quét mã QR ở trên) — ngay khi chuyển khoản xong, thẻ Battle Ultra Sea sẽ được <strong>gửi lập tức</strong> về Gmail{' '}
                  <strong className="text-slate-200">{pendingQrOrder.order.recipientEmail}</strong> không cần duyệt thủ công.
                </p>
              </div>
            )}
          </div>
        )}

        {/* TAB 2: REDEEM CARD */}
        {activeTab === 'redeem' && (
          <form
            onSubmit={handleRedeemSubmit}
            className="space-y-5 rounded-xl border border-pink-500/30 bg-[#071222] p-4 sm:p-6"
          >
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <div className="space-y-1">
                <h2 className="text-sm sm:text-base font-extrabold text-white">
                  Nạp Thẻ Battle Ultra Sea Vào Tài Khoản
                </h2>
                <p className="text-xs text-slate-400">
                  Nhập Số Seri (14) + Mã Thẻ (12) hoặc bấm Quét QR trên ảnh thẻ để tự nhận diện mệnh giá &amp; tự nạp ngay.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setScannerOpen(true)}
                className="inline-flex min-h-[38px] shrink-0 items-center gap-1.5 rounded-xl border border-cyan-400/70 bg-cyan-500/20 px-3.5 py-2 text-xs font-extrabold text-cyan-200 hover:bg-cyan-500/30 cursor-pointer"
              >
                <QrCode className="h-4 w-4" />
                <span>Quét QR &amp; Tự Nạp</span>
              </button>
            </div>

            {!currentUser && (
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-amber-400/50 bg-amber-500/10 p-3.5 text-xs text-amber-100">
                <span>Vui lòng đăng nhập để nạp thẻ và nhận Linh Thạch.</span>
                {onRequireAuth && (
                  <button
                    type="button"
                    onClick={onRequireAuth}
                    className="inline-flex min-h-[36px] items-center justify-center gap-1.5 rounded-lg bg-amber-400 px-3.5 py-1.5 text-xs font-extrabold text-slate-950 hover:bg-amber-300 cursor-pointer shrink-0"
                  >
                    <LogIn className="h-3.5 w-3.5" />
                    <span>Đăng nhập</span>
                  </button>
                )}
              </div>
            )}

            <div className="space-y-2">
              <label className="block text-xs font-bold text-slate-200">
                Mệnh giá thẻ (hệ thống tự nhận diện đúng số tiền mua khi nhập đủ Seri &amp; Mã thẻ):
              </label>
              <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
                {BATTLE_CARD_DENOMINATIONS.map((val) => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => setRedeemAmount(val)}
                    className={`rounded-xl border px-2 py-2.5 text-xs font-bold transition-colors cursor-pointer ${
                      redeemAmount === val
                        ? 'border-pink-400 bg-pink-500/20 text-pink-100'
                        : 'border-slate-700 bg-[#0b1628] text-slate-300 hover:text-white'
                    }`}
                  >
                    {val.toLocaleString('vi-VN')} đ
                  </button>
                ))}
              </div>
              <div className="text-right text-[11px] text-slate-400">
                {detectedRedeemCard?.found ? 'Nhận theo thẻ đã mua: ' : 'Dự kiến nhận: '}
                <strong className="font-mono text-emerald-300">
                  +{detectedRedeemCard?.found ? detectedRedeemCard.linhThachValue ?? 0 : redeemRewardLinhThach} Linh Thạch
                </strong>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <label htmlFor="bus-redeem-serial" className="font-bold text-amber-300">
                    Số Seri (14 ký tự):
                  </label>
                  <span
                    className={`font-mono text-[11px] font-bold ${
                      redeemSerial.length === 14 ? 'text-emerald-300' : 'text-slate-400'
                    }`}
                  >
                    {redeemSerial.length}/14
                  </span>
                </div>
                <input
                  id="bus-redeem-serial"
                  type="text"
                  maxLength={14}
                  value={redeemSerial}
                  onChange={(e) => setRedeemSerial(sanitizeCodeInput(e.target.value, 14))}
                  placeholder="VD: AB12CD34EF56GH"
                  className="w-full rounded-xl border border-slate-700 bg-[#0b1628] px-4 py-2.5 font-mono text-sm tracking-wider text-white uppercase placeholder-slate-500 focus:border-amber-400 focus:outline-none"
                />
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <label htmlFor="bus-redeem-code" className="font-bold text-cyan-300">
                    Mã Thẻ (12 ký tự):
                  </label>
                  <span
                    className={`font-mono text-[11px] font-bold ${
                      redeemCode.length === 12 ? 'text-emerald-300' : 'text-slate-400'
                    }`}
                  >
                    {redeemCode.length}/12
                  </span>
                </div>
                <div className="relative">
                  <input
                    id="bus-redeem-code"
                    type={showRedeemCode ? 'text' : 'password'}
                    maxLength={12}
                    value={redeemCode}
                    onChange={(e) => setRedeemCode(sanitizeCodeInput(e.target.value, 12))}
                    placeholder="VD: X9K2M4P7Q1R8"
                    className="w-full rounded-xl border border-slate-700 bg-[#0b1628] py-2.5 pl-4 pr-10 font-mono text-sm tracking-wider text-white uppercase placeholder-slate-500 focus:border-cyan-400 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowRedeemCode((prev) => !prev)}
                    aria-label={showRedeemCode ? 'Ẩn mã thẻ' : 'Hiện mã thẻ'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-white cursor-pointer"
                  >
                    {showRedeemCode ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>
            </div>

            {detectedRedeemCard && (
              <div
                className={`rounded-xl border px-3.5 py-2.5 text-xs flex flex-wrap items-center justify-between gap-2 ${
                  detectedRedeemCard.loading
                    ? 'border-cyan-500/40 bg-cyan-950/25 text-cyan-200'
                    : detectedRedeemCard.found && detectedRedeemCard.status === 'issued'
                    ? 'border-emerald-400/60 bg-emerald-950/35 text-emerald-200'
                    : detectedRedeemCard.found
                    ? 'border-amber-400/60 bg-amber-950/35 text-amber-200'
                    : 'border-red-500/50 bg-red-950/30 text-red-200'
                }`}
              >
                {detectedRedeemCard.loading ? (
                  <span className="inline-flex items-center gap-2">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>Đang tự động nhận diện số tiền mua của thẻ...</span>
                  </span>
                ) : detectedRedeemCard.found ? (
                  <>
                    <span className="inline-flex items-center gap-1.5 font-bold">
                      {detectedRedeemCard.status === 'issued' ? (
                        <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
                      ) : (
                        <AlertTriangle className="h-4 w-4 text-amber-400 shrink-0" />
                      )}
                      <span>
                        Tự nhận diện: {detectedRedeemCard.isTestCard ? '0 VNĐ (Thẻ Test Owner)' : formatVnd(detectedRedeemCard.amount || 0)}
                        {detectedRedeemCard.isTestCard ? ' (+0 Linh Thạch)' : ` (+${detectedRedeemCard.linhThachValue || 0} Linh Thạch)`}
                      </span>
                    </span>
                    <span className="font-mono text-[11px] opacity-90">
                      {detectedRedeemCard.orderCode} ·{' '}
                      {detectedRedeemCard.status === 'issued'
                        ? 'Sẵn sàng nạp'
                        : detectedRedeemCard.status === 'redeemed'
                        ? 'Đã nạp trước đó'
                        : detectedRedeemCard.status === 'pending_payment'
                        ? 'Chờ thanh toán'
                        : 'Đã hủy / thu hồi'}
                    </span>
                  </>
                ) : (
                  <span className="inline-flex items-center gap-1.5">
                    <XCircle className="h-4 w-4 text-red-400 shrink-0" />
                    <span>{detectedRedeemCard.error}</span>
                  </span>
                )}
              </div>
            )}

            {redeemNotice && (
              <div
                className={`rounded-xl border p-3.5 text-xs font-medium space-y-2.5 ${
                  redeemNotice.ok
                    ? 'border-emerald-500/50 bg-emerald-500/10 text-emerald-200'
                    : 'border-red-500/50 bg-red-500/10 text-red-200'
                }`}
              >
                <p>{redeemNotice.text}</p>
                {!redeemNotice.ok && onOpenCardSupport && (
                  <button
                    type="button"
                    onClick={() =>
                      onOpenCardSupport({
                        amount: redeemAmount,
                        serial: redeemSerial,
                        code: redeemCode,
                        issueCategory: 'Nạp báo lỗi / không nhận',
                        description: `Nạp thẻ báo lỗi: ${redeemNotice.text}`,
                      })
                    }
                    className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-cyan-400/70 bg-cyan-500/20 px-3 py-1.5 text-[11px] font-bold text-cyan-200 hover:bg-cyan-500/30 cursor-pointer"
                  >
                    <Bot className="h-3.5 w-3.5" />
                    <span>Báo lỗi &amp; kiểm tra thẻ bằng AI</span>
                  </button>
                )}
              </div>
            )}

            <button
              type="submit"
              disabled={redeemSubmitting || !currentUser}
              className="flex w-full min-h-[46px] items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-pink-600 to-purple-600 px-6 py-3 text-sm font-extrabold text-white shadow-lg transition-all hover:from-pink-500 hover:to-purple-500 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {redeemSubmitting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Đang xác thực thẻ Battle Ultra Sea...</span>
                </>
              ) : (
                <>
                  <CreditCard className="h-4 w-4" />
                  <span>Nạp Thẻ Battle Ultra Sea (+{redeemRewardLinhThach} Linh Thạch)</span>
                </>
              )}
            </button>
          </form>
        )}

        {/* TAB 3: MY PURCHASED CARDS */}
        {activeTab === 'my' && (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-extrabold text-white">
                Danh sách thẻ Battle Ultra Sea đã mua ({myCards.length})
              </h2>
              <button
                type="button"
                onClick={() => void fetchMyCards()}
                disabled={loadingMyCards}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#071222] px-3 py-1.5 text-xs font-semibold text-cyan-300 hover:border-cyan-400 cursor-pointer"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loadingMyCards ? 'animate-spin' : ''}`} />
                <span>Làm mới</span>
              </button>
            </div>

            {myNotice && (
              <div
                className={`rounded-xl border p-3 text-xs font-medium ${
                  myNotice.ok
                    ? 'border-emerald-500/50 bg-emerald-500/10 text-emerald-200'
                    : 'border-red-500/50 bg-red-500/10 text-red-200'
                }`}
              >
                {myNotice.text}
              </div>
            )}

            {!currentUser ? (
              <div className="rounded-xl border border-slate-800 bg-[#071222] p-6 text-center text-xs text-slate-400 space-y-3">
                <p>Vui lòng đăng nhập để xem lịch sử thẻ Battle Ultra Sea đã mua.</p>
                {onRequireAuth && (
                  <button
                    type="button"
                    onClick={onRequireAuth}
                    className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-amber-400 px-4 py-2 text-xs font-bold text-slate-950 cursor-pointer"
                  >
                    <LogIn className="h-4 w-4" />
                    <span>Đăng nhập</span>
                  </button>
                )}
              </div>
            ) : loadingMyCards ? (
              <div className="flex items-center justify-center gap-2 py-8 text-xs text-slate-400">
                <Loader2 className="h-4 w-4 animate-spin text-cyan-400" />
                <span>Đang tải danh sách thẻ...</span>
              </div>
            ) : myCards.length === 0 ? (
              <div className="rounded-xl border border-slate-800 bg-[#071222] p-6 text-center text-xs text-slate-400 space-y-3">
                <p>Bạn chưa mua thẻ Battle Ultra Sea nào.</p>
                <button
                  type="button"
                  onClick={() => setActiveTab('buy')}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-cyan-600 px-4 py-2 text-xs font-bold text-white hover:bg-cyan-500 cursor-pointer"
                >
                  <ShoppingBag className="h-4 w-4" />
                  <span>Mua thẻ đầu tiên</span>
                </button>
              </div>
            ) : (
              <div className="space-y-3">
                {myCards.map((card) => (
                  <div
                    key={card.id}
                    className="rounded-xl border border-slate-700/80 bg-[#071222] p-4 space-y-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-xs font-bold text-cyan-300">
                          {card.orderCode}
                        </span>
                        <span className="text-sm font-black text-white">
                          {card.isTestCard || card.amount === 0 ? '0 VNĐ' : formatVnd(card.amount)}
                        </span>
                        {(card.isTestCard || card.paymentMethod === 'owner_test') && (
                          <span className="rounded border border-amber-400/60 bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-bold text-amber-200">
                            TEST 0đ
                          </span>
                        )}
                        <span className="text-[11px] text-slate-400">
                          ({card.linhThachValue} Linh Thạch)
                        </span>
                      </div>
                      {renderStatusBadge(card.status)}
                    </div>

                    {card.serial && card.code ? (
                      <div className="space-y-3">
                        <BattleCardArtwork
                          serial={card.serial}
                          code={card.code}
                          amount={card.amount}
                          orderCode={card.orderCode}
                          isTestCard={card.isTestCard || card.paymentMethod === 'owner_test'}
                          compact
                        />
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <div className="rounded-lg border border-amber-400/40 bg-[#0b1628] px-3 py-2 flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className="text-[10px] font-bold uppercase text-amber-300">
                              Số Seri (14 ký tự)
                            </div>
                            <div className="font-mono text-xs sm:text-sm font-bold text-white tracking-wider break-all">
                              {card.serial}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => void copyText(`s-${card.id}`, card.serial)}
                            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-slate-700 bg-[#071222] text-amber-300 hover:border-amber-400 cursor-pointer"
                            title="Sao chép Số Seri"
                          >
                            {copiedKey === `s-${card.id}` ? (
                              <Check className="h-3.5 w-3.5 text-emerald-400" />
                            ) : (
                              <Copy className="h-3.5 w-3.5" />
                            )}
                          </button>
                        </div>

                        <div className="rounded-lg border border-cyan-400/40 bg-[#0b1628] px-3 py-2 flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className="text-[10px] font-bold uppercase text-cyan-300">
                              Mã Thẻ (12 ký tự)
                            </div>
                            <div className="font-mono text-xs sm:text-sm font-bold text-white tracking-wider break-all">
                              {card.code}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => void copyText(`c-${card.id}`, card.code)}
                            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-slate-700 bg-[#071222] text-cyan-300 hover:border-cyan-400 cursor-pointer"
                            title="Sao chép Mã Thẻ"
                          >
                            {copiedKey === `c-${card.id}` ? (
                              <Check className="h-3.5 w-3.5 text-emerald-400" />
                            ) : (
                              <Copy className="h-3.5 w-3.5" />
                            )}
                          </button>
                        </div>
                      </div>
                      </div>
                    ) : (
                      <div className="rounded-lg border border-amber-400/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                        Đơn đang chờ hệ thống ngân hàng ghi nhận chuyển khoản VietQR. Ngay khi nhận tiền, Mã thẻ &amp; Số seri sẽ tự động phát hành lập tức và gửi về Gmail{' '}
                        <strong>{card.recipientEmail}</strong> (không duyệt thủ công).
                      </div>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
                      <div className="space-x-2">
                        <span>Gmail: {card.recipientEmail}</span>
                        <span>·</span>
                        <span>{formatDateTime(card.createdAt)}</span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {onOpenCardSupport && (
                          <button
                            type="button"
                            onClick={() =>
                              onOpenCardSupport({
                                amount: card.amount,
                                serial: card.serial,
                                code: card.code,
                                orderCode: card.orderCode,
                                issueCategory:
                                  card.status === 'redeemed'
                                    ? 'Đã nạp nhưng chưa cộng Linh Thạch'
                                    : card.status === 'pending_payment'
                                    ? 'Đơn mua QR chưa nhận thẻ sau khi chuyển khoản'
                                    : 'Nạp báo lỗi / không nhận',
                                description:
                                  card.status === 'redeemed'
                                    ? `Kiểm tra giúp tôi thẻ ${card.orderCode} báo đã nạp.`
                                    : card.status === 'pending_payment'
                                    ? `Kiểm tra giúp tôi đơn mua thẻ QR ${card.orderCode}.`
                                    : `Hỗ trợ kiểm tra thẻ ${card.orderCode}.`,
                              })
                            }
                            className="inline-flex items-center gap-1 rounded-lg border border-cyan-400/50 bg-cyan-500/15 px-2.5 py-1 text-[11px] font-bold text-cyan-200 hover:bg-cyan-500/25 cursor-pointer"
                          >
                            <Bot className="h-3.5 w-3.5" />
                            <span>Hỗ trợ AI</span>
                          </button>
                        )}
                        {card.status === 'issued' && (
                          <button
                            type="button"
                            onClick={() => prefillRedeemFromCard(card)}
                            className="inline-flex items-center gap-1 rounded-lg border border-pink-400/60 bg-pink-500/20 px-2.5 py-1 text-[11px] font-bold text-pink-200 hover:bg-pink-500/30 cursor-pointer"
                          >
                            <CreditCard className="h-3.5 w-3.5" />
                            <span>Nạp ngay</span>
                          </button>
                        )}
                        {card.status === 'pending_payment' &&
                          (myConfirmDeleteId === card.id ? (
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                disabled={myDeletingId === card.id}
                                onClick={() => void handleDeleteMyPendingCard(card.id)}
                                className="inline-flex items-center gap-1 rounded-lg bg-red-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-red-500 cursor-pointer disabled:opacity-50"
                              >
                                {myDeletingId === card.id ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <Trash2 className="h-3.5 w-3.5" />
                                )}
                                <span>Xác nhận xóa</span>
                              </button>
                              <button
                                type="button"
                                disabled={myDeletingId === card.id}
                                onClick={() => setMyConfirmDeleteId(null)}
                                className="inline-flex items-center rounded-lg border border-slate-600 bg-slate-800 px-2 py-1 text-[11px] font-semibold text-slate-200 hover:bg-slate-700 cursor-pointer disabled:opacity-50"
                              >
                                Hủy
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              disabled={myDeletingId === card.id}
                              onClick={() => setMyConfirmDeleteId(card.id)}
                              className="inline-flex items-center gap-1 rounded-lg border border-red-400/60 bg-red-500/15 px-2.5 py-1 text-[11px] font-bold text-red-200 hover:bg-red-500/25 cursor-pointer disabled:opacity-50"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              <span>Xóa thẻ</span>
                            </button>
                          ))}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* TAB 4: OWNER-ONLY CARD MANAGEMENT */}
        {activeTab === 'admin' && !canManageAdminCards && (
          <div className="rounded-xl border border-red-500/50 bg-red-500/10 p-5 text-xs sm:text-sm text-red-100 space-y-3">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="h-5 w-5 text-red-300 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="font-bold">
                  {!currentUser
                    ? 'Khu vực Quản Lý Thẻ chỉ dành riêng cho Chủ sở hữu (Owner). Vui lòng đăng nhập tài khoản Owner để truy cập.'
                    : 'Quyền truy cập Quản Lý Thẻ trong mục Mua Thẻ đã được khóa đối với Admin và các tài khoản khác.'}
                </p>
                {currentUser && (
                  <p className="text-xs text-red-200/85">
                    Chỉ Chủ sở hữu (Owner) mới được phép xem, phát hành, xác nhận và quản lý thẻ Battle Ultra Sea tại đây.
                  </p>
                )}
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              {!currentUser && onRequireAuth && (
                <button
                  type="button"
                  onClick={onRequireAuth}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-amber-400 px-4 py-2 text-xs font-extrabold text-slate-950 hover:bg-amber-300 cursor-pointer"
                >
                  <LogIn className="h-4 w-4" />
                  <span>Đăng nhập ngay</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => switchCardTab('buy')}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-slate-600 bg-[#071222] px-4 py-2 text-xs font-bold text-slate-200 hover:border-cyan-400 cursor-pointer"
              >
                <span>Quay lại Mua Thẻ</span>
              </button>
            </div>
          </div>
        )}

        {activeTab === 'admin' && canManageAdminCards && (
          <div className="space-y-5">
            {onOpenProfileCardManager && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-pink-500/35 bg-pink-500/10 px-3.5 py-2.5 text-xs">
                <span className="text-pink-100 font-medium">
                  Quản lý &amp; kích hoạt thẻ đã nạp, thẻ lỗi hoặc chế độ duyệt tự động ở Hồ Sơ:
                </span>
                <button
                  type="button"
                  onClick={onOpenProfileCardManager}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-pink-400/60 bg-pink-600/25 px-3 py-1.5 text-[11px] font-bold text-pink-100 hover:bg-pink-600/40 cursor-pointer shrink-0"
                >
                  <CreditCard className="h-3.5 w-3.5" />
                  <span>Mở Quản Lý Thẻ (Hồ Sơ)</span>
                </button>
              </div>
            )}

            {bankAutoStatus && (
              <div
                className={`rounded-xl border px-3.5 py-2.5 text-xs space-y-1.5 ${
                  bankAutoStatus.autoConfigured
                    ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-100'
                    : 'border-amber-500/50 bg-amber-500/10 text-amber-100'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold">
                    {bankAutoStatus.autoConfigured
                      ? 'Gửi thẻ tự động lập tức khi nhận tiền: Đang bật'
                      : 'Gửi thẻ tự động khi thanh toán: Chưa kết nối Webhook / API ngân hàng'}
                  </span>
                  {adminWebhookUrl && (
                    <button
                      type="button"
                      onClick={() => void copyText('admin-bank-webhook', adminWebhookUrl)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-600 bg-[#071222] px-2.5 py-1 text-[11px] font-semibold text-cyan-200 hover:border-cyan-400 cursor-pointer"
                    >
                      {copiedKey === 'admin-bank-webhook' ? (
                        <Check className="h-3 w-3 text-emerald-400" />
                      ) : (
                        <Copy className="h-3 w-3" />
                      )}
                      <span>Copy Webhook URL</span>
                    </button>
                  )}
                </div>
                {!bankAutoStatus.autoConfigured && (
                  <p className="text-[11px] text-amber-200/90 leading-relaxed">
                    Để thẻ tự động phát hành &amp; gửi Gmail lập tức ngay khi người mua chuyển khoản (không duyệt thủ công), hãy gắn{' '}
                    <span className="font-mono text-white">{adminWebhookUrl || '/api/bank/webhook'}</span> trên ApiPay / SePay / Casso cùng biến{' '}
                    <span className="font-mono text-white">APIPAY_WEBHOOK_SECRET</span> hoặc{' '}
                    <span className="font-mono text-white">BANK_WEBHOOK_SECRET</span> (hoặc cấu hình{' '}
                    <span className="font-mono text-white">BANK_HISTORY_API_URL</span>).
                  </p>
                )}
              </div>
            )}

            {adminNotice && (
              <div
                className={`rounded-xl border p-3 text-xs font-medium ${
                  adminNotice.ok
                    ? 'border-emerald-500/50 bg-emerald-500/10 text-emerald-200'
                    : 'border-red-500/50 bg-red-500/10 text-red-200'
                }`}
              >
                {adminNotice.text}
              </div>
            )}

            {/* Manual Issue Card Form */}
            <form
              onSubmit={handleAdminIssue}
              className="rounded-xl border border-emerald-500/35 bg-[#071222] p-4 sm:p-5 space-y-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-extrabold text-emerald-300 flex items-center gap-2">
                  <Plus className="h-4 w-4" />
                  <span>Phát Hành Thẻ Battle Ultra Sea Mới</span>
                </h2>
                <span className="text-[11px] font-semibold text-slate-400">
                  Gmail SMTP: {adminSmtpReady ? 'Đã kết nối' : 'Chưa cấu hình (lưu nội bộ)'}
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="space-y-1">
                  <label className="block text-[11px] font-bold text-slate-300">Mệnh giá:</label>
                  <select
                    value={issueAmount}
                    onChange={(e) => setIssueAmount(Number(e.target.value))}
                    className="w-full rounded-xl border border-slate-700 bg-[#0b1628] px-3 py-2.5 text-xs font-bold text-white focus:border-emerald-400 focus:outline-none"
                  >
                    {BATTLE_CARD_DENOMINATIONS.map((val) => (
                      <option key={val} value={val}>
                        {formatVnd(val)} ({Math.floor((val * 15) / 10000)} Linh Thạch)
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1 sm:col-span-2">
                  <label className="block text-[11px] font-bold text-slate-300">
                    Gmail người nhận thông báo thẻ:
                  </label>
                  <input
                    type="email"
                    required
                    value={issueEmail}
                    onChange={(e) => setIssueEmail(e.target.value)}
                    placeholder="khachhang@gmail.com"
                    className="w-full rounded-xl border border-slate-700 bg-[#0b1628] px-3.5 py-2.5 text-xs text-white placeholder-slate-500 focus:border-emerald-400 focus:outline-none"
                  />
                </div>
              </div>

              <div className="flex flex-col sm:flex-row gap-2.5">
                <input
                  type="text"
                  value={issueNote}
                  onChange={(e) => setIssueNote(e.target.value)}
                  placeholder="Ghi chú nội bộ (tùy chọn)..."
                  className="flex-1 rounded-xl border border-slate-700 bg-[#0b1628] px-3.5 py-2 text-xs text-white placeholder-slate-500 focus:border-emerald-400 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={issuing}
                  className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-5 py-2 text-xs font-bold text-white hover:bg-emerald-500 cursor-pointer disabled:opacity-50 shrink-0"
                >
                  {issuing ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Send className="h-4 w-4" />
                  )}
                  <span>{issuing ? 'Đang tạo...' : 'Tạo Thẻ & Gửi Gmail'}</span>
                </button>
              </div>
            </form>

            {/* Filter & Refresh */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap gap-1.5">
                {[
                  { id: 'all', label: `Tất cả (${adminCards.length})` },
                  {
                    id: 'pending_payment',
                    label: `Chờ thanh toán (${adminCards.filter((c) => c.status === 'pending_payment').length})`,
                  },
                  {
                    id: 'issued',
                    label: `Chưa nạp (${adminCards.filter((c) => c.status === 'issued').length})`,
                  },
                  {
                    id: 'redeemed',
                    label: `Đã nạp (${adminCards.filter((c) => c.status === 'redeemed').length})`,
                  },
                  { id: 'closed', label: 'Hủy / Thu hồi' },
                ].map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setAdminFilter(f.id as AdminFilter)}
                    className={`rounded-lg border px-2.5 py-1 text-[11px] font-bold cursor-pointer ${
                      adminFilter === f.id
                        ? 'border-cyan-400 bg-cyan-500/20 text-cyan-200'
                        : 'border-slate-700 bg-[#071222] text-slate-400 hover:text-white'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => void fetchAdminCards()}
                disabled={loadingAdminCards}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-[#071222] px-2.5 py-1 text-[11px] font-semibold text-cyan-300 hover:border-cyan-400 cursor-pointer"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loadingAdminCards ? 'animate-spin' : ''}`} />
                <span>Tải lại</span>
              </button>
            </div>

            {loadingAdminCards ? (
              <div className="flex items-center justify-center gap-2 py-8 text-xs text-slate-400">
                <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
                <span>Đang tải danh sách quản lý...</span>
              </div>
            ) : filteredAdminCards.length === 0 ? (
              <div className="rounded-xl border border-slate-800 bg-[#071222] p-6 text-center text-xs text-slate-400">
                Chưa có giao dịch hoặc thẻ nào trong mục này.
              </div>
            ) : (
              <div className="space-y-3 max-h-[540px] overflow-y-auto pr-1">
                {filteredAdminCards.map((card) => {
                  const busy = adminBusyId === card.id;
                  return (
                    <div
                      key={card.id}
                      className="rounded-xl border border-slate-700/80 bg-[#071222] p-3.5 text-xs space-y-2.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono font-bold text-cyan-300">
                            {card.orderCode}
                          </span>
                          <span className="font-black text-white">
                            {card.isTestCard || card.amount === 0 ? '0 VNĐ' : formatVnd(card.amount)}
                          </span>
                          {(card.isTestCard || card.paymentMethod === 'owner_test') && (
                            <span className="rounded border border-amber-400/60 bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-bold text-amber-200">
                              TEST 0đ
                            </span>
                          )}
                          <span className="text-[11px] text-slate-400">
                            {card.paymentMethod === 'owner_test'
                              ? 'Test Owner'
                              : card.paymentMethod === 'qr'
                              ? 'QR'
                              : card.paymentMethod === 'linh_thach'
                              ? 'Linh Thạch'
                              : 'Phát hành'}
                          </span>
                        </div>
                        {renderStatusBadge(card.status)}
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-[11px] text-slate-300">
                        <div>
                          Người mua: <strong className="text-white">{card.buyerIdentifier}</strong>
                        </div>
                        <div>
                          Gmail: <strong className="text-white">{card.recipientEmail}</strong>
                        </div>
                      </div>

                      {card.serial && card.code && (
                        <div className="rounded-lg border border-slate-800 bg-[#0b1628] px-3 py-2 font-mono text-[11px] flex flex-wrap gap-x-4 gap-y-1">
                          <span>
                            <span className="text-amber-300 font-bold">Seri (14):</span>{' '}
                            <span className="text-white">{card.serial}</span>
                          </span>
                          <span>
                            <span className="text-cyan-300 font-bold">Mã (12):</span>{' '}
                            <span className="text-white">{card.code}</span>
                          </span>
                        </div>
                      )}

                      {card.redeemedBy && (
                        <div className="text-[11px] text-emerald-300">
                          Đã nạp bởi <strong>{card.redeemedBy}</strong> lúc{' '}
                          {formatDateTime(card.redeemedAt)}
                        </div>
                      )}

                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                        <span className="text-[11px] text-slate-500">
                          {formatDateTime(card.createdAt)} ·{' '}
                          {card.emailSent ? 'Đã gửi Gmail' : 'Chưa gửi Gmail'}
                        </span>

                        <div className="flex flex-wrap gap-1.5">
                          {card.status === 'pending_payment' && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleAdminAction(card.id, 'confirm-payment')}
                              className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-emerald-500 cursor-pointer disabled:opacity-50"
                            >
                              <Check className="h-3.5 w-3.5" />
                              <span>Phát hành dự phòng</span>
                            </button>
                          )}

                          {card.serial && card.code && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleAdminAction(card.id, 'resend-email')}
                              className="inline-flex items-center gap-1 rounded-lg border border-cyan-400/60 bg-cyan-500/15 px-2.5 py-1 text-[11px] font-bold text-cyan-200 hover:bg-cyan-500/25 cursor-pointer disabled:opacity-50"
                            >
                              <Mail className="h-3.5 w-3.5" />
                              <span>Gửi lại Mail</span>
                            </button>
                          )}

                          {(card.status === 'pending_payment' || card.status === 'issued') && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleAdminAction(card.id, 'cancel')}
                              className="inline-flex items-center gap-1 rounded-lg border border-amber-400/60 bg-amber-500/15 px-2.5 py-1 text-[11px] font-bold text-amber-200 hover:bg-amber-500/25 cursor-pointer disabled:opacity-50"
                            >
                              <XCircle className="h-3.5 w-3.5" />
                              <span>{card.status === 'pending_payment' ? 'Hủy đơn' : 'Thu hồi'}</span>
                            </button>
                          )}

                          {confirmDeleteId === card.id ? (
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void handleAdminAction(card.id, 'delete')}
                                className="inline-flex items-center gap-1 rounded-lg bg-red-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-red-500 cursor-pointer disabled:opacity-50"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                                <span>Xác nhận xóa</span>
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => setConfirmDeleteId(null)}
                                className="inline-flex items-center rounded-lg border border-slate-600 bg-slate-800 px-2 py-1 text-[11px] font-semibold text-slate-200 hover:bg-slate-700 cursor-pointer disabled:opacity-50"
                              >
                                Hủy
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => setConfirmDeleteId(card.id)}
                              className="inline-flex items-center gap-1 rounded-lg border border-red-400/60 bg-red-500/15 px-2.5 py-1 text-[11px] font-bold text-red-200 hover:bg-red-500/25 cursor-pointer disabled:opacity-50"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              <span>Xóa thẻ</span>
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      <QrCardScannerModal
        open={scannerOpen}
        onClose={() => setScannerOpen(false)}
        onDecoded={({ serial, code, autoRedeem }) => {
          setRedeemSerial(serial);
          setRedeemCode(code);
          setActiveTab('redeem');
          if (autoRedeem && currentUser) {
            void executeRedeem(serial, code);
          }
        }}
      />
    </div>
  );
}
