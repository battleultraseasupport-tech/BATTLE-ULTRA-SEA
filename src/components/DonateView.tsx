import React, { useState, useEffect, useCallback } from 'react';
import { ArrowLeft, Bot, Check, Clock, Copy, CreditCard, Eye, EyeOff, Loader2, QrCode, RefreshCw, ShieldCheck, ShoppingBag, Wallet, AlertTriangle, CheckCircle2, XCircle, Wrench } from 'lucide-react';
import {
  BATTLE_CARD_DENOMINATIONS,
  BATTLE_CARD_TYPE_LABEL,
  BATTLE_CARD_WARNING,
  type AuthUser,
  type CardRechargeRecord,
  type CardSupportDraft,
  type QrMaintenanceConfig,
} from '../types.ts';
import { apiFetch, readJsonSafe } from '../lib/http.ts';
import { LINH_THACH_ICON_URL } from '../lib/linhThach.ts';
import { QrCardScannerModal } from './QrCardScannerModal.tsx';
import { ConfirmButton } from './TactileButtons.tsx';

interface DonateViewProps {
  currentUser: AuthUser | null;
  authToken?: string;
  isAdmin?: boolean;
  isOwner?: boolean;
  initialQrMaintenance?: QrMaintenanceConfig;
  onQrMaintenanceUpdated?: (next: QrMaintenanceConfig) => void;
  onRecoverToken?: () => Promise<string | null>;
  onOpenCardStore?: () => void;
  onOpenCardSupport?: (draft: CardSupportDraft) => void;
  onBack: () => void;
  onProfileUpdated?: (profile: any) => void;
}

const DEFAULT_QR_MAINTENANCE_MSG =
  'Hệ thống nạp Chuyển Khoản / Mã QR đang bảo trì tạm thời. Vui lòng dùng Nạp Thẻ Cào hoặc quay lại sau.';

export function DonateView({
  currentUser,
  authToken = '',
  isAdmin = false,
  isOwner = false,
  initialQrMaintenance,
  onQrMaintenanceUpdated,
  onRecoverToken,
  onOpenCardStore,
  onOpenCardSupport,
  onBack,
  onProfileUpdated,
}: DonateViewProps) {
  const [activeTab, setActiveTab] = useState<'card' | 'qr'>('card');
  const [copiedPhone, setCopiedPhone] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const [donateCode, setDonateCode] = useState('482910');
  const [donateAmount, setDonateAmount] = useState('50000');
  const [qrError, setQrError] = useState(false);

  // Server-backed Auto QR Donate Order states
  const [qrOrder, setQrOrder] = useState<{
    id: string;
    orderCode: string;
    amount: number;
    linhThachAmount: number;
    status: 'pending_payment' | 'credited' | 'cancelled';
    qrUrl: string;
    creditedAt?: string | null;
  } | null>(null);
  const [qrOrderCreating, setQrOrderCreating] = useState(false);
  const [qrOrderChecking, setQrOrderChecking] = useState(false);
  const [qrOrderNotice, setQrOrderNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [bankInfo, setBankInfo] = useState<{
    bankCode: string;
    bankBin: string;
    bankLabel: string;
    accountNo: string;
    accountName: string;
    configured: boolean;
  }>({
    bankCode: '970422',
    bankBin: '970422',
    bankLabel: 'MBBank',
    accountNo: 'VQRQAOSEW9987',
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

  // Exclusive Battle Ultra Sea card recharge states
  const [cardAmount, setCardAmount] = useState('50000');
  const [cardSerial, setCardSerial] = useState('');
  const [cardPin, setCardPin] = useState('');
  const [showCardPin, setShowCardPin] = useState(true);
  const [cardSubmitting, setCardSubmitting] = useState(false);
  const [cardMsg, setCardMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [detectedCard, setDetectedCard] = useState<{
    loading: boolean;
    found?: boolean;
    amount?: number;
    linhThachValue?: number;
    isTestCard?: boolean;
    orderCode?: string;
    status?: string;
    error?: string;
  } | null>(null);
  const [myCards, setMyCards] = useState<CardRechargeRecord[]>([]);
  const [loadingMyCards, setLoadingMyCards] = useState(false);

  // QR Maintenance states
  const [qrMaintenance, setQrMaintenance] = useState<QrMaintenanceConfig>({
    enabled: Boolean(initialQrMaintenance?.enabled),
    message: initialQrMaintenance?.message || DEFAULT_QR_MAINTENANCE_MSG,
    updatedAt: initialQrMaintenance?.updatedAt,
  });
  const [qrMaintDraftMsg, setQrMaintDraftMsg] = useState(
    initialQrMaintenance?.message || DEFAULT_QR_MAINTENANCE_MSG
  );
  const [qrMaintSaving, setQrMaintSaving] = useState(false);
  const [qrMaintError, setQrMaintError] = useState<string | null>(null);

  const canManageQrMaintenance = Boolean(
    isAdmin ||
      currentUser?.role === 'admin' ||
      ['battleultraseasupport@gmail.com', 'battleultraseasupport', 'hieuchoyyyyy'].includes(
        String(currentUser?.identifier || '').trim().toLowerCase()
      )
  );

  const generateNewCode = useCallback(() => {
    const generated = String(Math.floor(100000 + Math.random() * 900000));
    setDonateCode(generated);
  }, []);

  useEffect(() => {
    generateNewCode();
  }, [generateNewCode]);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await apiFetch('/api/donate/qr-maintenance');
        const data = await readJsonSafe<QrMaintenanceConfig>(res);
        if (active && res.ok && typeof data.enabled === 'boolean') {
          setQrMaintenance({
            enabled: data.enabled,
            message: data.message || DEFAULT_QR_MAINTENANCE_MSG,
            updatedAt: data.updatedAt,
          });
          setQrMaintDraftMsg(data.message || DEFAULT_QR_MAINTENANCE_MSG);
        }
      } catch {
        // Ignore
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const fetchMyCards = useCallback(async () => {
    if (!currentUser) {
      setMyCards([]);
      return;
    }
    setLoadingMyCards(true);
    try {
      const sendReq = (tokenValue: string) =>
        apiFetch('/api/donate/cards/my', {
          headers: tokenValue ? { Authorization: `Bearer ${tokenValue}` } : {},
        });
      let res = await sendReq(authToken);
      if (res.status === 401 && onRecoverToken) {
        const recovered = await onRecoverToken();
        if (recovered) {
          res = await sendReq(recovered);
        }
      }
      const data = await readJsonSafe<{ ok?: boolean; cards?: CardRechargeRecord[] }>(res);
      if (res.ok && Array.isArray(data.cards)) {
        setMyCards(data.cards);
      }
    } catch {
      // Ignore
    } finally {
      setLoadingMyCards(false);
    }
  }, [currentUser, authToken, onRecoverToken]);

  useEffect(() => {
    void fetchMyCards();
  }, [fetchMyCards]);

  // Auto-detect exact purchased denomination as soon as Serial (14) & Code (12) are entered
  useEffect(() => {
    const cleanSerial = cardSerial.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 14);
    const cleanPin = cardPin.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
    if (!currentUser || cleanSerial.length !== 14 || cleanPin.length !== 12) {
      setDetectedCard(null);
      return;
    }
    let active = true;
    setDetectedCard({ loading: true });
    const timer = window.setTimeout(async () => {
      try {
        const sendLookup = (tokenValue: string) =>
          apiFetch('/api/battle-cards/lookup', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(tokenValue ? { Authorization: `Bearer ${tokenValue}` } : {}),
            },
            body: JSON.stringify({ serial: cleanSerial, pin: cleanPin }),
          });
        let res = await sendLookup(authToken);
        if (res.status === 401 && onRecoverToken) {
          const recovered = await onRecoverToken();
          if (recovered) res = await sendLookup(recovered);
        }
        const data = await readJsonSafe<{
          ok?: boolean;
          found?: boolean;
          card?: {
            amount: number;
            linhThachValue: number;
            isTestCard: boolean;
            orderCode: string;
            status: string;
          };
          error?: string;
        }>(res);
        if (!active) return;
        if (res.ok && data.found && data.card) {
          setDetectedCard({
            loading: false,
            found: true,
            amount: data.card.amount,
            linhThachValue: data.card.linhThachValue,
            isTestCard: data.card.isTestCard,
            orderCode: data.card.orderCode,
            status: data.card.status,
          });
          setCardAmount(String(data.card.amount));
        } else {
          setDetectedCard({
            loading: false,
            found: false,
            error: data.error || 'Không tìm thấy thẻ khớp với Số Seri và Mã Thẻ này.',
          });
        }
      } catch {
        if (active) setDetectedCard(null);
      }
    }, 180);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [currentUser, cardSerial, cardPin, authToken, onRecoverToken]);

  const handleCopyPhone = async () => {
    try {
      await navigator.clipboard.writeText(bankInfo.accountNo);
      setCopiedPhone(true);
      setTimeout(() => setCopiedPhone(false), 2500);
    } catch {
      // Ignore
    }
  };

  const transferContent = qrOrder ? qrOrder.orderCode : `NAP${donateCode}`;
  const parsedAmount = qrOrder ? qrOrder.amount : Number(donateAmount) || 50000;
  const parsedCardAmount = cardAmount === '0' ? 0 : Number(cardAmount) || 50000;
  const linhThachEarned = qrOrder ? qrOrder.linhThachAmount : Math.floor(parsedAmount / 1000);
  const cardLinhThachEarned = Math.floor(parsedCardAmount / 1000);

  // VietQR dynamic QR code URL embedding real money amount & addInfo
  const dynamicVietQrUrl =
    qrOrder?.qrUrl ||
    `https://img.vietqr.io/image/${encodeURIComponent(bankInfo.bankBin)}-${encodeURIComponent(
      bankInfo.accountNo
    )}-compact2.png?amount=${parsedAmount}&addInfo=${encodeURIComponent(
      transferContent
    )}&accountName=${encodeURIComponent(bankInfo.accountName)}`;

  const handleCopyCode = async () => {
    try {
      await navigator.clipboard.writeText(transferContent);
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 2500);
    } catch {
      // Ignore
    }
  };

  const handleCreateQrDonateOrder = async (customAmount?: number) => {
    setQrOrderNotice(null);
    setQrError(false);
    if (!currentUser) {
      setQrOrderNotice({
        ok: false,
        text: 'Vui lòng đăng nhập tài khoản trước khi tạo mã QR để hệ thống tự động cộng Linh Thạch đúng tài khoản.',
      });
      return;
    }
    const targetAmount = Math.floor(customAmount ?? (Number(donateAmount) || 0));
    if (!Number.isFinite(targetAmount) || targetAmount < 1000) {
      setQrOrderNotice({ ok: false, text: 'Số tiền nạp tối thiểu là 1.000 VNĐ.' });
      return;
    }
    setQrOrderCreating(true);
    try {
      const sendReq = (tokenValue: string) =>
        apiFetch('/api/donate/qr-order', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(tokenValue ? { Authorization: `Bearer ${tokenValue}` } : {}),
          },
          body: JSON.stringify({ amount: targetAmount }),
        });
      let res = await sendReq(authToken);
      if (res.status === 401 && onRecoverToken) {
        const recovered = await onRecoverToken();
        if (recovered) res = await sendReq(recovered);
      }
      const data = await readJsonSafe<{ ok?: boolean; order?: any; bankInfo?: typeof bankInfo; error?: string }>(res);
      if (!res.ok || !data.ok || !data.order) {
        setQrOrderNotice({ ok: false, text: data.error || 'Không thể tạo đơn nạp QR.' });
        return;
      }
      if (data.bankInfo) setBankInfo(data.bankInfo);
      setQrOrder(data.order);
      setQrOrderNotice({
        ok: true,
        text: `Đã tạo mã đơn nạp tự động ${data.order.orderCode} (${Number(data.order.amount).toLocaleString('vi-VN')} VNĐ = +${data.order.linhThachAmount} Linh Thạch).`,
      });
    } catch {
      setQrOrderNotice({ ok: false, text: 'Lỗi kết nối máy chủ khi tạo đơn nạp QR.' });
    } finally {
      setQrOrderCreating(false);
    }
  };

  const handleCheckQrDonateOrder = useCallback(
    async (manual = false) => {
      if (!currentUser || !qrOrder?.id) return;
      if (manual) setQrOrderChecking(true);
      try {
        const sendReq = (tokenValue: string) =>
          apiFetch(`/api/donate/qr-orders/${encodeURIComponent(qrOrder.id)}/check`, {
            method: 'POST',
            headers: tokenValue ? { Authorization: `Bearer ${tokenValue}` } : {},
          });
        let res = await sendReq(authToken);
        if (res.status === 401 && onRecoverToken) {
          const recovered = await onRecoverToken();
          if (recovered) res = await sendReq(recovered);
        }
        const data = await readJsonSafe<{
          ok?: boolean;
          order?: any;
          credited?: boolean;
          profile?: any;
          error?: string;
        }>(res);
        if (!res.ok || !data.ok || !data.order) return;
        setQrOrder(data.order);
        if (data.credited || data.order.status === 'credited') {
          if (data.profile && onProfileUpdated) {
            onProfileUpdated(data.profile);
          }
          setQrOrderNotice({
            ok: true,
            text: `Nạp QR thành công! Đã cộng +${data.order.linhThachAmount} Linh Thạch vào tài khoản của bạn.`,
          });
        } else if (manual) {
          setQrOrderNotice({
            ok: true,
            text: `Đơn ${data.order.orderCode} vẫn đang chờ giao dịch ngân hàng. Nếu vừa chuyển xong, vui lòng đợi vài giây rồi kiểm tra lại.`,
          });
        }
      } catch {
        // Ignore transient poll errors
      } finally {
        if (manual) setQrOrderChecking(false);
      }
    },
    [currentUser, qrOrder?.id, authToken, onRecoverToken, onProfileUpdated]
  );

  // Restore latest pending QR order when switching to QR tab
  useEffect(() => {
    if (!currentUser || activeTab !== 'qr' || qrOrder) return;
    let active = true;
    (async () => {
      try {
        const sendReq = (tokenValue: string) =>
          apiFetch('/api/donate/qr-orders/my', {
            headers: tokenValue ? { Authorization: `Bearer ${tokenValue}` } : {},
          });
        let res = await sendReq(authToken);
        if (res.status === 401 && onRecoverToken) {
          const recovered = await onRecoverToken();
          if (recovered) res = await sendReq(recovered);
        }
        const data = await readJsonSafe<{ ok?: boolean; orders?: any[]; bankInfo?: typeof bankInfo }>(res);
        if (!active || !res.ok || !Array.isArray(data.orders)) return;
        if (data.bankInfo) setBankInfo(data.bankInfo);
        const pending = data.orders.find((o) => o?.status === 'pending_payment');
        if (pending) {
          setQrOrder(pending);
          setDonateAmount(String(pending.amount));
        }
      } catch {
        // Ignore
      }
    })();
    return () => {
      active = false;
    };
  }, [currentUser, activeTab, qrOrder, authToken, onRecoverToken]);

  // Poll every 5s while QR donate order is waiting for payment
  useEffect(() => {
    if (!currentUser || activeTab !== 'qr' || qrOrder?.status !== 'pending_payment') return;
    const timer = window.setInterval(() => {
      void handleCheckQrDonateOrder(false);
    }, 5000);
    return () => window.clearInterval(timer);
  }, [currentUser, activeTab, qrOrder?.status, handleCheckQrDonateOrder]);

  const handleToggleQrMaintenance = async () => {
    if (!canManageQrMaintenance || qrMaintSaving) return;
    setQrMaintSaving(true);
    setQrMaintError(null);
    const nextEnabled = !qrMaintenance.enabled;
    const nextMessage = qrMaintDraftMsg.trim() || DEFAULT_QR_MAINTENANCE_MSG;
    try {
      const sendReq = (tokenValue: string) =>
        apiFetch('/api/donate/qr-maintenance', {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            ...(tokenValue ? { Authorization: `Bearer ${tokenValue}` } : {}),
          },
          body: JSON.stringify({
            enabled: nextEnabled,
            message: nextMessage,
          }),
        });

      let res = await sendReq(authToken);
      if (res.status === 401 && onRecoverToken) {
        const recovered = await onRecoverToken();
        if (recovered) {
          res = await sendReq(recovered);
        }
      }
      const data = await readJsonSafe<{ ok?: boolean; qrMaintenance?: QrMaintenanceConfig; error?: string }>(res);
      if (!res.ok || !data.ok || !data.qrMaintenance) {
        throw new Error(data.error || 'Không thể cập nhật trạng thái bảo trì nạp mã QR.');
      }
      setQrMaintenance(data.qrMaintenance);
      if (onQrMaintenanceUpdated) {
        onQrMaintenanceUpdated(data.qrMaintenance);
      }
    } catch (err) {
      setQrMaintError(err instanceof Error ? err.message : 'Lỗi kết nối khi cập nhật bảo trì.');
    } finally {
      setQrMaintSaving(false);
    }
  };

  const executeCardRedeem = useCallback(
    async (rawSerial: string, rawPin: string, requestedAmount?: number) => {
      setCardMsg(null);
      if (!currentUser) {
        setCardMsg({
          ok: false,
          text: 'Bạn cần đăng nhập để nạp thẻ Battle Ultra Sea và cộng Linh Thạch vào tài khoản.',
        });
        return;
      }
      const cleanSerial = rawSerial.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 14);
      const cleanPin = rawPin.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
      if (cleanSerial.length !== 14) {
        setCardMsg({
          ok: false,
          text: `Số Seri thẻ Battle Ultra Sea phải gồm đúng 14 ký tự chữ và số (hiện có ${cleanSerial.length}/14).`,
        });
        return;
      }
      if (cleanPin.length !== 12) {
        setCardMsg({
          ok: false,
          text: `Mã Thẻ Battle Ultra Sea phải gồm đúng 12 ký tự chữ và số (hiện có ${cleanPin.length}/12).`,
        });
        return;
      }

      setCardSubmitting(true);
      try {
        const sendCardWithToken = (tokenValue: string) =>
          apiFetch('/api/donate/card', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(tokenValue ? { Authorization: `Bearer ${tokenValue}` } : {}),
            },
            body: JSON.stringify({
              cardType: BATTLE_CARD_TYPE_LABEL,
              ...(requestedAmount !== undefined ? { amount: requestedAmount } : {}),
              serial: cleanSerial,
              pin: cleanPin,
            }),
          });

        let res = await sendCardWithToken(authToken);
        if (res.status === 401 && onRecoverToken) {
          const recovered = await onRecoverToken();
          if (recovered) {
            res = await sendCardWithToken(recovered);
          }
        }
        const data = await readJsonSafe<{
          ok?: boolean;
          pending?: boolean;
          message?: string;
          profile?: any;
          error?: string;
        }>(res);
        if (res.ok && data.ok) {
          setCardMsg({
            ok: true,
            text: data.message || 'Đã nạp thẻ Battle Ultra Sea thành công!',
          });
          if (data.profile && onProfileUpdated) {
            onProfileUpdated(data.profile);
          }
          setCardSerial('');
          setCardPin('');
          setDetectedCard(null);
          void fetchMyCards();
        } else {
          setCardMsg({ ok: false, text: data.error || 'Gửi thẻ thất bại. Vui lòng thử lại.' });
        }
      } catch {
        setCardMsg({ ok: false, text: 'Lỗi kết nối máy chủ khi gửi thẻ.' });
      } finally {
        setCardSubmitting(false);
      }
    },
    [currentUser, authToken, onRecoverToken, onProfileUpdated, fetchMyCards]
  );

  const handleCardSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await executeCardRedeem(cardSerial, cardPin, parsedCardAmount);
  };

  return (
    <div className="mx-auto w-full max-w-2xl px-3.5 pb-12 pt-4 sm:px-6 sm:pb-20 sm:pt-6">
      {/* Header */}
      <div className="mb-5 flex items-center justify-between gap-3.5 border-b border-slate-800 pb-4 sm:mb-6 sm:pb-5">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-slate-700 bg-[#071222] px-3.5 py-2 text-xs font-semibold text-slate-300 hover:border-cyan-400 hover:text-white cursor-pointer transition-colors"
        >
          <ArrowLeft className="h-4 w-4" />
          <span>Quay lại</span>
        </button>
        <div className="flex items-center gap-2.5">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-amber-400/45 bg-amber-500/15 shadow-lg">
            <img
              src={LINH_THACH_ICON_URL}
              alt="Linh Thạch"
              className="h-6 w-6 object-contain drop-shadow-[0_0_8px_rgba(245,158,11,0.6)]"
            />
          </div>
          <div>
            <h1 className="font-display text-lg sm:text-xl font-bold text-white">
              Cổng Nạp Linh Thạch
            </h1>
            <p className="text-xs text-slate-400">1 linh thạch tương đương 1k VNĐ</p>
          </div>
        </div>
      </div>

      {/* Main Container */}
      <div className="rounded-2xl border border-pink-500/40 bg-[#0d1e36]/95 p-5 sm:p-8 shadow-2xl backdrop-blur-md space-y-6">
        {/* Rate Banner */}
        <div className="rounded-xl border border-amber-400/60 bg-gradient-to-r from-amber-500/20 via-amber-500/10 to-transparent p-4 text-center sm:text-left flex flex-col sm:flex-row items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-500/20 text-amber-300 border border-amber-400/40">
              <Wallet className="h-5 w-5" />
            </div>
            <div>
              <p className="text-xs text-amber-200/80 font-semibold uppercase tracking-wider">Tỷ giá quy đổi</p>
              <p className="text-base sm:text-lg font-black text-amber-300">1 Linh Thạch = 1.000 VNĐ</p>
            </div>
          </div>
          <div className="text-xs text-slate-300 bg-[#071222]/80 px-3 py-1.5 rounded-lg border border-slate-700">
            Nhận ngay <strong className="text-pink-300 font-mono">+{activeTab === 'card' ? cardLinhThachEarned : linhThachEarned}</strong> Linh Thạch khi nạp
          </div>
        </div>

        {/* Tab Switcher */}
        <div className="grid grid-cols-2 gap-2 rounded-xl bg-[#071222] p-1.5 border border-slate-800">
          <button
            type="button"
            onClick={() => setActiveTab('card')}
            className={`flex items-center justify-center gap-2 rounded-lg py-2.5 text-xs sm:text-sm font-bold transition-all cursor-pointer ${
              activeTab === 'card'
                ? 'bg-pink-600 text-white shadow-lg shadow-pink-600/30'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <CreditCard className="h-4 w-4 shrink-0" />
            <span>Nạp Thẻ Battle Ultra Sea</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('qr')}
            className={`flex items-center justify-center gap-2 rounded-lg py-2.5 text-xs sm:text-sm font-bold transition-all cursor-pointer ${
              activeTab === 'qr'
                ? 'bg-pink-600 text-white shadow-lg shadow-pink-600/30'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <QrCode className="h-4 w-4 shrink-0" />
            <span>Chuyển Khoản / VietQR {bankInfo.bankLabel}</span>
          </button>
        </div>

        {/* TAB 1: EXCLUSIVE BATTLE ULTRA SEA CARD RECHARGE */}
        {activeTab === 'card' ? (
          <form onSubmit={handleCardSubmit} className="space-y-5 rounded-xl border border-pink-500/30 bg-[#071222] p-4 sm:p-6">
            {/* Mandatory Warning Banner */}
            <div className="rounded-xl border border-red-500/65 bg-red-500/15 p-4 text-xs sm:text-sm leading-relaxed text-red-100">
              <div className="flex items-start gap-2">
                <AlertTriangle className="h-4 w-4 text-red-400 shrink-0 mt-0.5" />
                <p className="font-bold">{BATTLE_CARD_WARNING}</p>
              </div>
            </div>

            {/* Locked Single Card Type Badge + Store Link */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-cyan-400/50 bg-gradient-to-r from-cyan-500/15 via-[#0b1628] to-pink-500/10 p-4">
              <div className="space-y-1">
                <div className="text-[11px] font-bold uppercase tracking-wider text-cyan-300">
                  Loại thẻ duy nhất được hỗ trợ
                </div>
                <div className="text-base sm:text-lg font-black text-white">
                  BATTLE ULTRA SEA
                </div>
                <div className="text-[11px] text-slate-300">
                  Số Seri: <strong className="text-amber-300">14 ký tự chữ &amp; số</strong> · Mã Thẻ:{' '}
                  <strong className="text-cyan-300">12 ký tự chữ &amp; số</strong> · 10k – 500k
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setScannerOpen(true)}
                  className="inline-flex min-h-[40px] shrink-0 items-center justify-center gap-1.5 rounded-xl border border-amber-400/70 bg-amber-500/20 px-4 py-2 text-xs font-bold text-amber-200 hover:bg-amber-500/30 cursor-pointer transition-colors"
                >
                  <QrCode className="h-4 w-4" />
                  <span>Quét QR &amp; Tự Nạp</span>
                </button>
                {onOpenCardStore && (
                  <button
                    type="button"
                    onClick={onOpenCardStore}
                    className="inline-flex min-h-[40px] shrink-0 items-center justify-center gap-1.5 rounded-xl border border-cyan-400/70 bg-cyan-600 px-4 py-2 text-xs font-bold text-white hover:bg-cyan-500 cursor-pointer transition-colors"
                  >
                    <ShoppingBag className="h-4 w-4" />
                    <span>Mua Thẻ Battle Ultra Sea</span>
                  </button>
                )}
              </div>
            </div>

            {/* Denomination Selector */}
            <div className="space-y-2">
              <label className="block text-xs font-semibold text-slate-200">
                Mệnh giá thẻ (hệ thống tự nhận diện đúng số tiền mua khi nhập đủ Seri &amp; Mã thẻ):
              </label>
              <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
                {BATTLE_CARD_DENOMINATIONS.map((num) => {
                  const val = String(num);
                  return (
                    <button
                      key={val}
                      type="button"
                      onClick={() => setCardAmount(val)}
                      className={`rounded-xl border px-2 py-2 text-xs font-bold transition-colors cursor-pointer ${
                        cardAmount === val
                          ? 'border-pink-400 bg-pink-500/20 text-pink-200'
                          : 'border-slate-700 bg-[#0b1628] text-slate-300 hover:text-white'
                      }`}
                    >
                      {num.toLocaleString('vi-VN')} đ
                    </button>
                  );
                })}
              </div>
              <div className="text-[11px] text-slate-400 text-right">
                {detectedCard?.found ? 'Nhận theo thẻ đã mua: ' : 'Quy đổi dự kiến: '}
                <strong className="text-emerald-300 font-mono">
                  +{detectedCard?.found ? detectedCard.linhThachValue ?? 0 : cardLinhThachEarned} Linh Thạch
                </strong>
              </div>
            </div>

            {/* Serial (14 chars) & Code (12 chars) Inputs */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <label className="font-semibold text-amber-300">
                    Số Seri (14 ký tự chữ &amp; số):
                  </label>
                  <span className={`font-mono text-[11px] font-bold ${cardSerial.length === 14 ? 'text-emerald-300' : 'text-slate-400'}`}>
                    {cardSerial.length}/14
                  </span>
                </div>
                <input
                  type="text"
                  maxLength={14}
                  value={cardSerial}
                  onChange={(e) => setCardSerial(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 14))}
                  placeholder="Nhập 14 ký tự Số Seri..."
                  className="w-full rounded-xl border border-slate-700 bg-[#0b1628] px-4 py-2.5 font-mono text-sm tracking-wider uppercase text-white placeholder-slate-500 focus:border-amber-400 focus:outline-none"
                />
              </div>
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <label className="font-semibold text-cyan-300">
                    Mã Thẻ (12 ký tự chữ &amp; số):
                  </label>
                  <span className={`font-mono text-[11px] font-bold ${cardPin.length === 12 ? 'text-emerald-300' : 'text-slate-400'}`}>
                    {cardPin.length}/12
                  </span>
                </div>
                <div className="relative">
                  <input
                    type={showCardPin ? 'text' : 'password'}
                    maxLength={12}
                    value={cardPin}
                    onChange={(e) => setCardPin(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12))}
                    placeholder="Nhập 12 ký tự Mã Thẻ..."
                    className="w-full rounded-xl border border-slate-700 bg-[#0b1628] py-2.5 pl-4 pr-10 font-mono text-sm tracking-wider uppercase text-white placeholder-slate-500 focus:border-cyan-400 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowCardPin((prev) => !prev)}
                    aria-label={showCardPin ? 'Ẩn mã thẻ' : 'Hiện mã thẻ'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-white cursor-pointer"
                  >
                    {showCardPin ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>
            </div>

            {detectedCard && (
              <div
                className={`rounded-xl border px-3.5 py-2.5 text-xs flex flex-wrap items-center justify-between gap-2 ${
                  detectedCard.loading
                    ? 'border-cyan-500/40 bg-cyan-950/25 text-cyan-200'
                    : detectedCard.found && detectedCard.status === 'issued'
                    ? 'border-emerald-400/60 bg-emerald-950/35 text-emerald-200'
                    : detectedCard.found
                    ? 'border-amber-400/60 bg-amber-950/35 text-amber-200'
                    : 'border-red-500/50 bg-red-950/30 text-red-200'
                }`}
              >
                {detectedCard.loading ? (
                  <span className="inline-flex items-center gap-2">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>Đang tự động nhận diện số tiền mua của thẻ...</span>
                  </span>
                ) : detectedCard.found ? (
                  <>
                    <span className="inline-flex items-center gap-1.5 font-bold">
                      {detectedCard.status === 'issued' ? (
                        <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
                      ) : (
                        <AlertTriangle className="h-4 w-4 text-amber-400 shrink-0" />
                      )}
                      <span>
                        Tự nhận diện:{' '}
                        {detectedCard.isTestCard
                          ? '0 VNĐ (Thẻ Test Owner)'
                          : `${Number(detectedCard.amount || 0).toLocaleString('vi-VN')} VNĐ`}
                        {detectedCard.isTestCard
                          ? ' (+0 Linh Thạch)'
                          : ` (+${detectedCard.linhThachValue || 0} Linh Thạch)`}
                      </span>
                    </span>
                    <span className="font-mono text-[11px] opacity-90">
                      {detectedCard.orderCode} ·{' '}
                      {detectedCard.status === 'issued'
                        ? 'Sẵn sàng nạp'
                        : detectedCard.status === 'redeemed'
                        ? 'Đã nạp trước đó'
                        : detectedCard.status === 'pending_payment'
                        ? 'Chờ thanh toán'
                        : 'Đã hủy / thu hồi'}
                    </span>
                  </>
                ) : (
                  <span className="inline-flex items-center gap-1.5">
                    <XCircle className="h-4 w-4 text-red-400 shrink-0" />
                    <span>{detectedCard.error}</span>
                  </span>
                )}
              </div>
            )}

            {cardMsg && (
              <div className={`p-3.5 rounded-xl text-xs font-medium border space-y-2.5 ${cardMsg.ok ? 'border-emerald-500/50 bg-emerald-500/10 text-emerald-200' : 'border-red-500/50 bg-red-500/10 text-red-200'}`}>
                <p>{cardMsg.text}</p>
                {!cardMsg.ok && onOpenCardSupport && (
                  <button
                    type="button"
                    onClick={() =>
                      onOpenCardSupport({
                        amount: parsedCardAmount,
                        serial: cardSerial,
                        code: cardPin,
                        issueCategory: 'Nạp báo lỗi / không nhận',
                        description: `Nạp thẻ báo lỗi: ${cardMsg.text}`,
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

            <div className="pt-2">
              <button
                type="submit"
                disabled={cardSubmitting}
                className="w-full min-h-[46px] rounded-xl bg-gradient-to-r from-pink-600 to-purple-600 px-6 py-3 text-sm font-bold text-white shadow-lg hover:from-pink-500 hover:to-purple-500 cursor-pointer transition-all disabled:opacity-50"
              >
                {cardSubmitting ? 'Đang xác thực & nạp thẻ...' : `Nạp Thẻ Battle Ultra Sea (+${cardLinhThachEarned} Linh Thạch)`}
              </button>
              <p className="mt-2 text-center text-[11px] text-slate-400">
                Hệ thống xác thực trực tiếp thẻ Battle Ultra Sea chính hãng và cộng ngay Linh Thạch vào tài khoản.
              </p>
            </div>

            {currentUser && (
              <div className="mt-4 border-t border-slate-800 pt-4 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-200">
                    Lịch sử nạp thẻ ({myCards.length})
                  </span>
                  <button
                    type="button"
                    onClick={() => void fetchMyCards()}
                    className="text-[11px] font-semibold text-cyan-300 hover:text-cyan-200 underline cursor-pointer"
                  >
                    Làm mới
                  </button>
                </div>

                {loadingMyCards ? (
                  <div className="py-4 text-center text-xs text-slate-400">Đang tải danh sách thẻ...</div>
                ) : myCards.length === 0 ? (
                  <div className="rounded-xl border border-slate-800 bg-[#0b1628] p-3 text-center text-xs text-slate-400">
                    Bạn chưa nạp thẻ Battle Ultra Sea nào.
                  </div>
                ) : (
                  <div className="space-y-2 max-h-56 overflow-y-auto pr-0.5">
                    {myCards.map((c) => {
                      const shownAmount = c.actualAmount || c.declaredAmount;
                      return (
                        <div
                          key={c.id}
                          className="rounded-xl border border-slate-700/80 bg-[#0b1628] p-3 text-xs space-y-1"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2 font-bold">
                              <span className="rounded bg-slate-800 px-2 py-0.5 text-[11px] text-amber-300">
                                {c.cardType}
                              </span>
                              <span className="font-mono text-white">
                                {shownAmount.toLocaleString('vi-VN')} VNĐ
                              </span>
                              <span className="text-slate-400 font-normal">
                                (+{c.linhThachAmount} Linh Thạch)
                              </span>
                            </div>

                            {c.status === 'approved' ? (
                              <span className="inline-flex items-center gap-1 rounded-lg border border-emerald-400/50 bg-emerald-500/15 px-2 py-0.5 text-[11px] font-bold text-emerald-300">
                                <CheckCircle2 className="h-3.5 w-3.5" />
                                <span>Hợp lệ · Đã cộng</span>
                              </span>
                            ) : c.status === 'rejected' ? (
                              <span className="inline-flex items-center gap-1 rounded-lg border border-red-400/50 bg-red-500/15 px-2 py-0.5 text-[11px] font-bold text-red-300">
                                <XCircle className="h-3.5 w-3.5" />
                                <span>Không dùng được</span>
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 rounded-lg border border-amber-400/50 bg-amber-500/15 px-2 py-0.5 text-[11px] font-bold text-amber-200">
                                <Clock className="h-3.5 w-3.5" />
                                <span>Chờ xác thực</span>
                              </span>
                            )}
                          </div>

                          <div className="text-[11px] text-slate-400 font-mono">
                            Seri: {c.serial} · PIN: {c.pin}
                          </div>

                          {c.status === 'approved' && c.verifiedNote && (
                            <div className="text-[11px] font-semibold text-emerald-300">
                              {c.verifiedNote}
                            </div>
                          )}
                          {c.status === 'rejected' && c.rejectReason && (
                            <div className="text-[11px] text-red-300">
                              Lý do: {c.rejectReason}
                            </div>
                          )}
                          {onOpenCardSupport && (
                            <div className="flex justify-end pt-1">
                              <button
                                type="button"
                                onClick={() =>
                                  onOpenCardSupport({
                                    amount: shownAmount,
                                    serial: c.serial,
                                    code: c.pin,
                                    issueCategory:
                                      c.status === 'approved'
                                        ? 'Đã nạp nhưng chưa cộng Linh Thạch'
                                        : 'Nạp báo lỗi / không nhận',
                                    description:
                                      c.status === 'approved'
                                        ? `Kiểm tra giúp tôi thẻ đã nạp ${c.serial} (${shownAmount.toLocaleString('vi-VN')} VNĐ).`
                                        : `Hỗ trợ kiểm tra thẻ lỗi ${c.serial}: ${c.rejectReason || 'Nạp không thành công'}.`,
                                  })
                                }
                                className="inline-flex items-center gap-1 rounded-lg border border-cyan-400/50 bg-cyan-500/15 px-2.5 py-1 text-[11px] font-bold text-cyan-200 hover:bg-cyan-500/25 cursor-pointer"
                              >
                                <Bot className="h-3.5 w-3.5" />
                                <span>Hỗ trợ AI</span>
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </form>
        ) : (
          /* TAB 2: QR BANK / ZALO PAY TRANSFER */
          <div className="space-y-6">
            {canManageQrMaintenance && (
              <div
                className={`rounded-xl border p-4 space-y-3 ${
                  qrMaintenance.enabled
                    ? 'border-amber-400/60 bg-amber-500/15'
                    : 'border-slate-700/80 bg-[#071222]'
                }`}
              >
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                  <div className="flex items-center gap-2 text-xs font-bold">
                    <Wrench
                      className={`h-4 w-4 shrink-0 ${
                        qrMaintenance.enabled ? 'text-amber-300' : 'text-cyan-300'
                      }`}
                    />
                    <span className={qrMaintenance.enabled ? 'text-amber-200' : 'text-slate-200'}>
                      {qrMaintenance.enabled
                        ? 'Bảo Trì Nạp Mã QR: ĐANG BẬT'
                        : 'Nạp Mã QR: Đang Hoạt Động'}
                    </span>
                  </div>
                  <button
                    type="button"
                    disabled={qrMaintSaving}
                    onClick={() => void handleToggleQrMaintenance()}
                    className={`inline-flex min-h-[38px] shrink-0 items-center justify-center gap-1.5 rounded-xl border px-3.5 py-1.5 text-xs font-bold transition-colors cursor-pointer disabled:opacity-50 ${
                      qrMaintenance.enabled
                        ? 'border-emerald-400/70 bg-emerald-500/20 text-emerald-100 hover:bg-emerald-500/30'
                        : 'border-amber-400/70 bg-amber-500/20 text-amber-100 hover:bg-amber-500/30'
                    }`}
                  >
                    {qrMaintSaving ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Wrench className="h-3.5 w-3.5" />
                    )}
                    <span>
                      {qrMaintSaving
                        ? 'Đang lưu...'
                        : qrMaintenance.enabled
                        ? 'Tắt Bảo Trì · Mở Lại QR'
                        : 'Bật Bảo Trì Nạp QR'}
                    </span>
                  </button>
                </div>

                <input
                  type="text"
                  value={qrMaintDraftMsg}
                  onChange={(e) => setQrMaintDraftMsg(e.target.value)}
                  placeholder="Nội dung thông báo khi bảo trì nạp mã QR..."
                  className="w-full rounded-xl border border-slate-700 bg-[#0b1628] px-3 py-2 text-xs text-white placeholder-slate-500 focus:border-amber-400 focus:outline-none"
                />

                {qrMaintError && (
                  <p className="text-xs text-red-300 font-medium">{qrMaintError}</p>
                )}
              </div>
            )}

            {qrMaintenance.enabled ? (
              <div className="rounded-2xl border border-amber-400/60 bg-amber-500/10 p-6 sm:p-8 text-center space-y-4">
                <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl border border-amber-400/50 bg-amber-500/20 text-amber-300">
                  <Wrench className="h-7 w-7" />
                </div>
                <div className="space-y-1.5">
                  <h2 className="text-base sm:text-lg font-extrabold text-amber-200">
                    Đang Bảo Trì Nạp Chuyển Khoản / Mã QR
                  </h2>
                  <p className="text-xs sm:text-sm text-slate-200 leading-relaxed max-w-md mx-auto">
                    {qrMaintenance.message || DEFAULT_QR_MAINTENANCE_MSG}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setActiveTab('card')}
                  className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-xl border border-pink-400/70 bg-pink-600/80 px-5 py-2 text-xs sm:text-sm font-bold text-white hover:bg-pink-500 cursor-pointer transition-colors"
                >
                  <CreditCard className="h-4 w-4" />
                  <span>Chuyển sang Nạp Thẻ Battle Ultra Sea</span>
                </button>
              </div>
            ) : (
              <>
            {/* Instruction Message */}
            <div className="rounded-xl border border-amber-400/50 bg-amber-500/10 p-4 text-xs sm:text-sm leading-relaxed text-amber-200">
              <p className="font-semibold text-white mb-1.5 flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-amber-400 shrink-0" />
                <span>Hướng dẫn nạp Linh Thạch QR tự động:</span>
              </p>
              Chọn số tiền bạn muốn nạp rồi bấm <strong className="text-white">Tạo Mã QR Nạp Tự Động</strong>. Hệ thống sẽ cấp mã đơn riêng <strong className="font-mono text-amber-300">{transferContent}</strong> để tự động cộng Linh Thạch ngay sau khi ngân hàng nhận tiền.
            </div>

            {/* Amount Selector */}
            <div className="rounded-xl border border-pink-500/30 bg-[#071222] p-4 space-y-3">
              <label htmlFor="donate-amount-select" className="block text-xs font-semibold text-slate-200">
                Chọn hoặc nhập số tiền nạp (VNĐ):
              </label>
              <div className="grid grid-cols-3 sm:grid-cols-5 gap-2">
                {['20000', '50000', '100000', '200000', '500000', '1000000'].map((val) => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => {
                      setDonateAmount(val);
                      if (qrOrder && qrOrder.amount !== Number(val)) {
                        setQrOrder(null);
                      }
                    }}
                    className={`rounded-xl border px-3 py-2 text-xs font-bold transition-colors cursor-pointer ${
                      donateAmount === val
                        ? 'border-pink-400 bg-pink-500/20 text-pink-200'
                        : 'border-slate-700 bg-[#0b1628] text-slate-300 hover:text-white'
                    }`}
                  >
                    {Number(val).toLocaleString('vi-VN')} đ
                  </button>
                ))}
              </div>
              <input
                id="donate-amount-select"
                type="number"
                min="1000"
                step="1000"
                value={donateAmount}
                onChange={(e) => {
                  setDonateAmount(e.target.value);
                  if (qrOrder && qrOrder.amount !== (Number(e.target.value) || 0)) {
                    setQrOrder(null);
                  }
                }}
                placeholder="Hoặc nhập số tiền tùy chỉnh..."
                className="w-full rounded-xl border border-slate-700 bg-[#0b1628] px-4 py-2.5 font-mono text-sm text-white placeholder-slate-500 focus:border-pink-400 focus:outline-none"
              />

              <button
                type="button"
                disabled={qrOrderCreating || !currentUser}
                onClick={() => void handleCreateQrDonateOrder()}
                className="flex w-full min-h-[44px] items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-pink-600 to-purple-600 px-5 py-2.5 text-xs sm:text-sm font-extrabold text-white shadow-lg hover:from-pink-500 hover:to-purple-500 cursor-pointer disabled:opacity-50"
              >
                {qrOrderCreating ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>Đang tạo mã QR nạp tự động...</span>
                  </>
                ) : (
                  <>
                    <QrCode className="h-4 w-4" />
                    <span>
                      {qrOrder?.status === 'pending_payment'
                        ? `Tạo Mã Đơn QR Mới (${(Number(donateAmount) || 50000).toLocaleString('vi-VN')}đ)`
                        : `Tạo Mã QR Nạp ${(Number(donateAmount) || 50000).toLocaleString('vi-VN')}đ (+${Math.floor((Number(donateAmount) || 50000) / 1000)} Linh Thạch)`}
                    </span>
                  </>
                )}
              </button>

              {qrOrderNotice && (
                <div
                  className={`rounded-xl border p-3 text-xs font-medium ${
                    qrOrderNotice.ok
                      ? 'border-emerald-500/50 bg-emerald-500/10 text-emerald-200'
                      : 'border-red-500/50 bg-red-500/10 text-red-200'
                  }`}
                >
                  {qrOrderNotice.text}
                </div>
              )}
            </div>

            {/* Dynamic QR Code Container */}
            {qrOrder ? (
              <div className="flex flex-col items-center justify-center rounded-2xl border border-slate-700/80 bg-[#071222] p-5 sm:p-6 text-center shadow-inner space-y-3">
                <div
                  className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1 text-xs font-bold ${
                    qrOrder.status === 'credited'
                      ? 'border-emerald-400/60 bg-emerald-500/20 text-emerald-200'
                      : 'border-amber-400/60 bg-amber-500/15 text-amber-200'
                  }`}
                >
                  {qrOrder.status === 'credited' ? (
                    <>
                      <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                      <span>Đã nhận tiền · Cộng +{qrOrder.linhThachAmount} Linh Thạch thành công!</span>
                    </>
                  ) : (
                    <>
                      <Clock className="h-4 w-4 text-amber-300" />
                      <span>Đơn {qrOrder.orderCode} đang chờ chuyển khoản (tự kiểm tra mỗi 5 giây)</span>
                    </>
                  )}
                </div>

                <div className="relative flex items-center justify-center w-52 sm:w-64 overflow-hidden rounded-2xl border-2 border-pink-400/50 bg-white p-3 shadow-[0_0_30px_rgba(236,72,153,0.22)]">
                  {!qrError ? (
                    <img
                      src={dynamicVietQrUrl}
                      alt="Mã QR VietQR Chuyển Khoản"
                      referrerPolicy="no-referrer"
                      onError={() => setQrError(true)}
                      className="h-auto w-full object-contain rounded-xl"
                    />
                  ) : (
                    <img
                      src="/assets/aistudio/giaodich_857c3049.png"
                      alt="Mã QR VietQR MBBank"
                      className="h-auto w-full object-contain rounded-xl"
                    />
                  )}
                </div>

                <div className="text-xs font-bold text-emerald-300 flex items-center gap-1">
                  <span>Số tiền thanh toán:</span>
                  <span className="font-mono text-sm font-black text-white">{parsedAmount.toLocaleString('vi-VN')} VNĐ</span>
                  <span className="text-slate-400">(= {linhThachEarned} Linh Thạch)</span>
                </div>

                <div className="text-xs font-bold text-slate-300">
                  {bankInfo.bankLabel} · STK:{' '}
                  <span className="text-amber-300 font-mono">{bankInfo.accountNo}</span>
                  {bankInfo.accountName ? (
                    <span className="text-slate-400"> · {bankInfo.accountName}</span>
                  ) : null}
                </div>

                <div className="flex flex-wrap items-center justify-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => void handleCopyPhone()}
                    className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-amber-400/60 bg-amber-400/15 px-3 py-1 text-xs font-bold text-amber-200 hover:bg-amber-400/25 cursor-pointer shrink-0"
                  >
                    {copiedPhone ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-emerald-400" />
                        <span>Đã chép STK</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" />
                        <span>STK: {bankInfo.accountNo}</span>
                      </>
                    )}
                  </button>

                  {qrOrder.status === 'pending_payment' && (
                    <button
                      type="button"
                      disabled={qrOrderChecking}
                      onClick={() => void handleCheckQrDonateOrder(true)}
                      className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-emerald-400/70 bg-emerald-500/20 px-3.5 py-1 text-xs font-bold text-emerald-200 hover:bg-emerald-500/30 cursor-pointer disabled:opacity-50"
                    >
                      {qrOrderChecking ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <RefreshCw className="h-3.5 w-3.5" />
                      )}
                      <span>{qrOrderChecking ? 'Đang kiểm tra...' : 'Tôi đã chuyển · Kiểm tra ngay'}</span>
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div className="rounded-2xl border border-slate-700/80 bg-[#071222] p-5 text-center space-y-2">
                <QrCode className="mx-auto h-10 w-10 text-pink-400/80" />
                <p className="text-xs text-slate-300">
                  {currentUser
                    ? 'Bấm nút "Tạo Mã QR Nạp..." ở trên để lấy mã QR kèm mã đơn tự động gắn với tài khoản của bạn.'
                    : 'Vui lòng đăng nhập tài khoản trước để tạo mã QR nạp Linh Thạch tự động.'}
                </p>
              </div>
            )}

            {/* Unique Order Code Box */}
            {qrOrder && (
              <div className="rounded-xl border border-cyan-400/40 bg-[#071222] p-4 text-xs space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-300 font-semibold flex items-center gap-1.5 min-w-0">
                    <Wallet className="h-4 w-4 text-cyan-400 shrink-0" />
                    <span className="truncate">Nội dung chuyển khoản bắt buộc (AddInfo):</span>
                  </span>
                  <button
                    type="button"
                    disabled={qrOrderCreating}
                    onClick={() => void handleCreateQrDonateOrder()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-400/60 bg-cyan-500/15 px-3 py-1.5 text-xs font-bold text-cyan-200 hover:bg-cyan-500/25 cursor-pointer shrink-0 transition-colors disabled:opacity-50"
                  >
                    <RefreshCw className="h-3.5 w-3.5 shrink-0" />
                    <span>Tạo đơn mới</span>
                  </button>
                </div>

                <div className="flex flex-col sm:flex-row items-center justify-between gap-3 rounded-xl border border-slate-700 bg-[#0b1628] p-3.5">
                  <span className="font-mono text-xl sm:text-2xl font-black text-pink-300 tracking-[0.2em]">
                    {transferContent}
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleCopyCode()}
                    className="inline-flex min-h-[40px] w-full sm:w-auto items-center justify-center gap-1.5 rounded-xl border border-pink-400/70 bg-pink-500/20 px-4 py-2 text-xs font-bold text-pink-200 hover:bg-pink-500/30 cursor-pointer shrink-0 shadow-sm"
                  >
                    {copiedCode ? (
                      <>
                        <Check className="h-4 w-4 text-emerald-400" />
                        <span>Đã sao chép nội dung</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-4 w-4" />
                        <span>Sao chép nội dung chuyển khoản</span>
                      </>
                    )}
                  </button>
                </div>

                <p className="text-[11px] text-slate-400 leading-relaxed">
                  * Khi bạn quét mã QR trên bằng ứng dụng ngân hàng hoặc ví điện tử, số tiền <strong className="text-emerald-300">{parsedAmount.toLocaleString('vi-VN')} VNĐ</strong> và nội dung <strong className="text-slate-200 font-mono">{transferContent}</strong> sẽ được điền sẵn để tự động cộng Linh Thạch.
                </p>
              </div>
            )}
              </>
            )}
          </div>
        )}

        <div className="pt-2 flex justify-center">
          <ConfirmButton
            label="Quay lại Cổng Thông Tin"
            onClick={onBack}
            className="w-full sm:w-auto px-8 py-3 text-sm"
          />
        </div>
      </div>

      <QrCardScannerModal
        open={scannerOpen}
        onClose={() => setScannerOpen(false)}
        onDecoded={({ serial, code, autoRedeem }) => {
          setCardSerial(serial);
          setCardPin(code);
          setActiveTab('card');
          if (autoRedeem && currentUser) {
            void executeCardRedeem(serial, code);
          }
        }}
      />
    </div>
  );
}
