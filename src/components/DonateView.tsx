import React, { useState, useEffect, useCallback } from 'react';
import { ArrowLeft, Check, Clock, Copy, CreditCard, Loader2, QrCode, RefreshCw, ShieldCheck, Wallet, AlertTriangle, CheckCircle2, XCircle, Wrench } from 'lucide-react';
import type { AuthUser, CardRechargeRecord, QrMaintenanceConfig } from '../types.ts';
import { apiFetch, readJsonSafe } from '../lib/http.ts';
import { LINH_THACH_ICON_URL } from '../lib/linhThach.ts';
import { ConfirmButton } from './TactileButtons.tsx';

interface DonateViewProps {
  currentUser: AuthUser | null;
  authToken?: string;
  isAdmin?: boolean;
  initialQrMaintenance?: QrMaintenanceConfig;
  onQrMaintenanceUpdated?: (next: QrMaintenanceConfig) => void;
  onRecoverToken?: () => Promise<string | null>;
  onBack: () => void;
  onProfileUpdated?: (profile: any) => void;
}

const DEFAULT_QR_MAINTENANCE_MSG =
  'Hệ thống nạp Chuyển Khoản / Mã QR đang bảo trì tạm thời. Vui lòng dùng Nạp Thẻ Cào hoặc quay lại sau.';

export function DonateView({
  currentUser,
  authToken = '',
  isAdmin = false,
  initialQrMaintenance,
  onQrMaintenanceUpdated,
  onRecoverToken,
  onBack,
  onProfileUpdated,
}: DonateViewProps) {
  const [activeTab, setActiveTab] = useState<'card' | 'qr'>('card');
  const [copiedPhone, setCopiedPhone] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const [donateCode, setDonateCode] = useState('482910');
  const [donateAmount, setDonateAmount] = useState('50000');
  const [qrError, setQrError] = useState(false);

  // Card recharge states
  const [cardType, setCardType] = useState<'viettel' | 'zing' | 'garena'>('viettel');
  const [cardAmount, setCardAmount] = useState('50000');
  const [cardSerial, setCardSerial] = useState('');
  const [cardPin, setCardPin] = useState('');
  const [cardSubmitting, setCardSubmitting] = useState(false);
  const [cardMsg, setCardMsg] = useState<{ ok: boolean; text: string } | null>(null);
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

  const handleCopyPhone = async () => {
    try {
      await navigator.clipboard.writeText('0374396155');
      setCopiedPhone(true);
      setTimeout(() => setCopiedPhone(false), 2500);
    } catch {
      // Ignore
    }
  };

  const transferContent = `Donate-${donateCode}`;
  const parsedAmount = Number(donateAmount) || 50000;
  const parsedCardAmount = Number(cardAmount) || 50000;
  const linhThachEarned = Math.floor(parsedAmount / 1000);
  const cardLinhThachEarned = Math.floor(parsedCardAmount / 1000);

  // VietQR dynamic QR code URL embedding real money amount & addInfo
  const dynamicVietQrUrl = `https://img.vietqr.io/image/mbbank-0374396155-compact2.png?amount=${parsedAmount}&addInfo=${encodeURIComponent(transferContent)}&accountName=ZaloPay`;

  const handleCopyCode = async () => {
    try {
      await navigator.clipboard.writeText(transferContent);
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 2500);
    } catch {
      // Ignore
    }
  };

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

  const handleCardSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setCardMsg(null);
    if (!currentUser) {
      setCardMsg({ ok: false, text: 'Bạn cần đăng nhập để nạp thẻ và cộng Linh Thạch vào tài khoản.' });
      return;
    }
    if (!cardSerial.trim() || !cardPin.trim()) {
      setCardMsg({ ok: false, text: 'Vui lòng nhập đầy đủ Số seri và Mã thẻ cào.' });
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
            cardType,
            amount: parsedCardAmount,
            serial: cardSerial.trim(),
            pin: cardPin.trim(),
          }),
        });

      let res = await sendCardWithToken(authToken);
      if (res.status === 401 && onRecoverToken) {
        const recovered = await onRecoverToken();
        if (recovered) {
          res = await sendCardWithToken(recovered);
        }
      }
      const data = await readJsonSafe<{ ok?: boolean; pending?: boolean; message?: string; profile?: any; error?: string }>(res);
      if (res.ok && data.ok) {
        setCardMsg({
          ok: true,
          text:
            data.message ||
            `Đã gửi thẻ ${cardType.toUpperCase()} thành công! Thẻ đang chờ Owner xác thực có dùng được không trước khi cộng +${cardLinhThachEarned} Linh Thạch.`,
        });
        if (data.profile && onProfileUpdated) {
          onProfileUpdated(data.profile);
        }
        setCardSerial('');
        setCardPin('');
        void fetchMyCards();
      } else {
        setCardMsg({ ok: false, text: data.error || 'Gửi thẻ thất bại. Vui lòng thử lại.' });
      }
    } catch {
      setCardMsg({ ok: false, text: 'Lỗi kết nối máy chủ khi gửi thẻ.' });
    } finally {
      setCardSubmitting(false);
    }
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
            Nhận ngay <strong className="text-pink-300 font-mono">+{linhThachEarned}</strong> Linh Thạch khi nạp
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
            <CreditCard className="h-4 w-4" />
            <span>Nạp Thẻ Cào (Zing, Garena, Viettel)</span>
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
            <QrCode className="h-4 w-4" />
            <span>Chuyển Khoản / QR Zalo Pay</span>
          </button>
        </div>

        {/* TAB 1: CARD RECHARGE */}
        {activeTab === 'card' ? (
          <form onSubmit={handleCardSubmit} className="space-y-5 rounded-xl border border-pink-500/30 bg-[#071222] p-4 sm:p-6">
            {/* Warning Note as requested */}
            <div className="rounded-xl border border-red-500/60 bg-red-500/15 p-4 text-xs sm:text-sm leading-relaxed text-red-200">
              <p className="font-bold text-white mb-1 flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 text-red-400 shrink-0" />
                <span>Lưu ý quan trọng:</span>
              </p>
              Vui lòng kiểm tra mệnh giá và thẻ nạp, nếu nạp sai bạn mất tiền không hoàn trả.
            </div>

            {/* Card Type Selection */}
            <div className="space-y-2">
              <label className="block text-xs font-semibold text-slate-200">
                Chọn loại thẻ cào:
              </label>
              <div className="grid grid-cols-3 gap-2 sm:gap-3">
                {[
                  { id: 'viettel', label: 'Viettel', color: 'from-red-600/30 to-orange-600/20 border-red-500/50 text-red-200' },
                  { id: 'zing', label: 'Zing', color: 'from-blue-600/30 to-cyan-600/20 border-blue-500/50 text-blue-200' },
                  { id: 'garena', label: 'Garena', color: 'from-amber-600/30 to-yellow-600/20 border-amber-500/50 text-amber-200' },
                ].map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setCardType(item.id as any)}
                    className={`rounded-xl border p-3 text-center transition-all cursor-pointer font-bold text-xs sm:text-sm ${
                      cardType === item.id
                        ? 'border-pink-400 bg-pink-500/25 text-white shadow-lg shadow-pink-500/20'
                        : 'border-slate-700 bg-[#0b1628] text-slate-300 hover:text-white'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Denomination Selector */}
            <div className="space-y-2">
              <label htmlFor="card-amount-select" className="block text-xs font-semibold text-slate-200">
                Chọn mệnh giá thẻ:
              </label>
              <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
                {['10000', '20000', '50000', '100000', '200000', '500000'].map((val) => (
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
                    {Number(val).toLocaleString('vi-VN')} đ
                  </button>
                ))}
              </div>
              <div className="text-[11px] text-slate-400 text-right">
                Quy đổi: <strong className="text-emerald-300 font-mono">+{cardLinhThachEarned} Linh Thạch</strong>
              </div>
            </div>

            {/* Serial & PIN Inputs */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-slate-200">
                  Số Seri Thẻ:
                </label>
                <input
                  type="text"
                  value={cardSerial}
                  onChange={(e) => setCardSerial(e.target.value)}
                  placeholder="Nhập số seri trên thẻ..."
                  className="w-full rounded-xl border border-slate-700 bg-[#0b1628] px-4 py-2.5 font-mono text-sm text-white placeholder-slate-500 focus:border-pink-400 focus:outline-none"
                />
              </div>
              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-slate-200">
                  Mã Thẻ (PIN):
                </label>
                <input
                  type="password"
                  value={cardPin}
                  onChange={(e) => setCardPin(e.target.value)}
                  placeholder="Nhập mã thẻ cào..."
                  className="w-full rounded-xl border border-slate-700 bg-[#0b1628] px-4 py-2.5 font-mono text-sm text-white placeholder-slate-500 focus:border-pink-400 focus:outline-none"
                />
              </div>
            </div>

            {cardMsg && (
              <div className={`p-3.5 rounded-xl text-xs font-medium border ${cardMsg.ok ? 'border-emerald-500/50 bg-emerald-500/10 text-emerald-200' : 'border-red-500/50 bg-red-500/10 text-red-200'}`}>
                {cardMsg.text}
              </div>
            )}

            <div className="pt-2">
              <button
                type="submit"
                disabled={cardSubmitting}
                className="w-full min-h-[46px] rounded-xl bg-gradient-to-r from-pink-600 to-purple-600 px-6 py-3 text-sm font-bold text-white shadow-lg hover:from-pink-500 hover:to-purple-500 cursor-pointer transition-all disabled:opacity-50"
              >
                {cardSubmitting ? 'Đang xác thực & nạp thẻ...' : `Nạp Thẻ ${cardType.toUpperCase()} (+${cardLinhThachEarned} Linh Thạch)`}
              </button>
              <p className="mt-2 text-center text-[11px] text-slate-400">
                Hệ thống tự động kiểm tra chuẩn thẻ {cardType.toUpperCase()} và cộng ngay Linh Thạch vào tài khoản khi thẻ hợp lệ (không cần chờ).
              </p>
            </div>

            {currentUser && (
              <div className="mt-4 border-t border-slate-800 pt-4 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-200">
                    Thẻ bạn đã gửi ({myCards.length})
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
                    Bạn chưa gửi thẻ cào nào.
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
                  <span>Chuyển sang Nạp Thẻ Cào</span>
                </button>
              </div>
            ) : (
              <>
            {/* Instruction Message */}
            <div className="rounded-xl border border-amber-400/50 bg-amber-500/10 p-4 text-xs sm:text-sm leading-relaxed text-amber-200">
              <p className="font-semibold text-white mb-1.5 flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-amber-400 shrink-0" />
                <span>Hướng dẫn chuyển khoản QR:</span>
              </p>
              Chọn số tiền bạn muốn nạp bên dưới, mã QR động sẽ tự động cập nhật số tiền và nội dung <strong className="font-mono text-amber-300">&quot;{transferContent}&quot;</strong>. Khi bạn dùng Zalo Pay hoặc App ngân hàng quét mã, ứng dụng sẽ tự động điền sẵn số tiền để nhận số Linh Thạch tương ứng.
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
                    onClick={() => setDonateAmount(val)}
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
                onChange={(e) => setDonateAmount(e.target.value)}
                placeholder="Hoặc nhập số tiền tùy chỉnh..."
                className="w-full rounded-xl border border-slate-700 bg-[#0b1628] px-4 py-2.5 font-mono text-sm text-white placeholder-slate-500 focus:border-pink-400 focus:outline-none"
              />
            </div>

            {/* Dynamic QR Code Container */}
            <div className="flex flex-col items-center justify-center rounded-2xl border border-slate-700/80 bg-[#071222] p-5 sm:p-6 text-center shadow-inner">
              <div className="relative mb-3 flex items-center justify-center w-52 sm:w-64 overflow-hidden rounded-2xl border-2 border-pink-400/50 bg-white p-3 shadow-[0_0_30px_rgba(236,72,153,0.22)]">
                {!qrError ? (
                  <img
                    src={dynamicVietQrUrl}
                    alt="Mã QR VietQR Chuyển Khoản"
                    referrerPolicy="no-referrer"
                    onError={() => setQrError(true)}
                    className="h-auto w-full object-contain rounded-xl"
                  />
                ) : (
                  <div className="flex flex-col items-center justify-center p-6 text-slate-800">
                    <QrCode className="h-16 w-16 text-pink-500 mb-2" />
                    <span className="text-xs font-bold">Mã QR Zalo Pay / SĐT: 0374396155</span>
                  </div>
                )}
              </div>

              <div className="text-xs font-bold text-emerald-300 mb-1 flex items-center gap-1">
                <span>Số tiền thanh toán:</span>
                <span className="font-mono text-sm font-black text-white">{parsedAmount.toLocaleString('vi-VN')} VNĐ</span>
                <span className="text-slate-400">(= {linhThachEarned} Linh Thạch)</span>
              </div>

              <div className="text-xs font-bold text-slate-300 mb-1">
                Ngân hàng / Zalo Pay SĐT: <span className="text-amber-300 font-mono">0374396155</span>
              </div>

              {/* Phone / Account Number */}
              <div className="mt-2 flex flex-wrap items-center justify-center gap-3 rounded-xl border border-slate-700 bg-[#0b1628] px-4 py-3">
                <span className="text-xs text-slate-400">SĐT Zalo Pay:</span>
                <span className="font-mono text-base sm:text-lg font-extrabold text-amber-300 tracking-wider">
                  0374396155
                </span>
                <button
                  type="button"
                  onClick={() => void handleCopyPhone()}
                  className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-amber-400/60 bg-amber-400/15 px-3 py-1 text-xs font-bold text-amber-200 hover:bg-amber-400/25 cursor-pointer shrink-0"
                >
                  {copiedPhone ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-emerald-400" />
                      <span>Đã chép</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" />
                      <span>Sao chép SĐT</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            {/* Unique 6-digit Code for User */}
            <div className="rounded-xl border border-cyan-400/40 bg-[#071222] p-4 text-xs space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-300 font-semibold flex items-center gap-1.5 min-w-0">
                  <Wallet className="h-4 w-4 text-cyan-400 shrink-0" />
                  <span className="truncate">Nội dung chuyển khoản nhúng sẵn (AddInfo):</span>
                </span>
                <button
                  type="button"
                  onClick={generateNewCode}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-400/60 bg-cyan-500/15 px-3 py-1.5 text-xs font-bold text-cyan-200 hover:bg-cyan-500/25 cursor-pointer shrink-0 transition-colors"
                  title="Tạo mã 6 số mới"
                >
                  <RefreshCw className="h-3.5 w-3.5 shrink-0" />
                  <span>Tạo mã mới</span>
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
                * Khi bạn quét mã QR trên bằng Zalo Pay hoặc ứng dụng ngân hàng, số tiền <strong className="text-emerald-300">{parsedAmount.toLocaleString('vi-VN')} VNĐ</strong> và nội dung <strong className="text-slate-200 font-mono">{transferContent}</strong> sẽ được tự động điền sẵn.
              </p>
            </div>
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
    </div>
  );
}
