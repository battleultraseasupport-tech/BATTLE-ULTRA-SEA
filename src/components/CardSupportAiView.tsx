import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Bot,
  CheckCircle2,
  CreditCard,
  Info,
  Loader2,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldCheck,
  Sparkles,
  Ticket,
  XCircle,
} from 'lucide-react';
import {
  BATTLE_CARD_DENOMINATIONS,
  BATTLE_CARD_WARNING,
  type CardSupportInspection,
  type CardSupportTicketRecord,
} from '../types.ts';
import { apiFetch, readJsonSafe } from '../lib/http.ts';
import { SupportChatRatingBar } from './SupportChatRatingBar.tsx';

interface CardSupportAiViewProps {
  displayName: string;
  robloxId: string;
  senderEmail: string;
  initialSerial: string;
  initialCode: string;
  initialOrderCode: string;
  initialAmount: number;
  initialIssueCategory: string;
  initialDescription: string;
  authToken?: string;
  onBack: () => void;
  onRefreshState: () => Promise<void>;
  onReturnToAnnouncement?: () => void;
}

interface CardChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
}

function formatVnd(amount?: number | null): string {
  if (amount === undefined || amount === null || amount < 0) return '—';
  if (amount === 0) return '0 VNĐ (Test Owner)';
  return `${amount.toLocaleString('vi-VN')} VNĐ`;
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

function getSeverityClasses(severity?: CardSupportInspection['severity']) {
  switch (severity) {
    case 'success':
      return {
        box: 'border-emerald-400/60 bg-emerald-950/35',
        title: 'text-emerald-300',
        icon: <CheckCircle2 className="h-5 w-5 text-emerald-400 shrink-0" />,
      };
    case 'warning':
      return {
        box: 'border-amber-400/60 bg-amber-950/35',
        title: 'text-amber-300',
        icon: <AlertTriangle className="h-5 w-5 text-amber-400 shrink-0" />,
      };
    case 'error':
      return {
        box: 'border-red-400/60 bg-red-950/35',
        title: 'text-red-300',
        icon: <XCircle className="h-5 w-5 text-red-400 shrink-0" />,
      };
    default:
      return {
        box: 'border-cyan-400/50 bg-cyan-950/30',
        title: 'text-cyan-300',
        icon: <Info className="h-5 w-5 text-cyan-400 shrink-0" />,
      };
  }
}

export function CardSupportAiView({
  displayName,
  robloxId,
  senderEmail,
  initialSerial,
  initialCode,
  initialOrderCode,
  initialAmount,
  initialIssueCategory,
  initialDescription,
  authToken = '',
  onBack,
  onRefreshState,
  onReturnToAnnouncement,
}: CardSupportAiViewProps) {
  const [serial, setSerial] = useState(initialSerial);
  const [code, setCode] = useState(initialCode);
  const [orderCode, setOrderCode] = useState(initialOrderCode);
  const [declaredAmount, setDeclaredAmount] = useState(initialAmount);
  const [inspection, setInspection] = useState<CardSupportInspection | null>(null);
  const [checking, setChecking] = useState(true);
  const [aiError, setAiError] = useState<string | null>(null);

  const [messages, setMessages] = useState<CardChatMessage[]>([
    {
      id: 'user-init',
      role: 'user',
      text: initialDescription,
    },
  ]);
  const [chatInput, setChatInput] = useState('');
  const [chatSending, setChatSending] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);

  const [otpToken, setOtpToken] = useState('');
  const [otpEmailSent, setOtpEmailSent] = useState(true);
  const [otpMockCode, setOtpMockCode] = useState<string | null>(null);
  const [otpSending, setOtpSending] = useState(false);
  const [contactEmail, setContactEmail] = useState(senderEmail);

  const [ticketSubmitting, setTicketSubmitting] = useState(false);
  const [issuedTicket, setIssuedTicket] = useState<{
    ticketCode: string;
    emailDispatched: boolean;
    smtpConfigured: boolean;
    ratingToken: string;
    verifiedGmail: string;
  } | null>(null);
  const [ticketError, setTicketError] = useState<string | null>(null);

  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const hasRunInitialRef = useRef(false);

  const runInitialCheck = useCallback(
    async (opts?: {
      serial?: string;
      code?: string;
      orderCode?: string;
      declaredAmount?: number;
      appendUserMessage?: boolean;
    }) => {
      const targetSerial = opts?.serial ?? serial;
      const targetCode = opts?.code ?? code;
      const targetOrder = opts?.orderCode ?? orderCode;
      const targetAmount = opts?.declaredAmount ?? declaredAmount;

      setChecking(true);
      setAiError(null);
      if (opts?.appendUserMessage) {
        setMessages((prev) => [
          ...prev,
          {
            id: `user-recheck-${Date.now()}`,
            role: 'user',
            text: `Kiểm tra lại thẻ: Seri=${targetSerial || '—'} · Mã=${targetCode ? `${targetCode.slice(0, 2)}****${targetCode.slice(-2)}` : '—'} · Đơn=${targetOrder || '—'} · Mệnh giá=${formatVnd(targetAmount)}`,
          },
        ]);
      }

      try {
        const res = await apiFetch('/api/support/ai-card-check', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
          },
          body: JSON.stringify({
            serial: targetSerial,
            code: targetCode,
            orderCode: targetOrder,
            declaredAmount: targetAmount,
            issueCategory: initialIssueCategory,
            description: initialDescription,
            senderEmail,
            displayName,
            robloxId,
          }),
        });
        const data = await readJsonSafe<{
          ok?: boolean;
          inspection?: CardSupportInspection;
          aiReply?: string | null;
          aiError?: string | null;
          error?: string;
        }>(res);
        if (!res.ok || !data.inspection) {
          throw new Error(data.error || 'Không thể kiểm tra thẻ trên hệ thống.');
        }
        setInspection(data.inspection);
        if (data.aiError) {
          setAiError(data.aiError);
        }
        if (data.aiReply) {
          setMessages((prev) => [
            ...prev,
            {
              id: `ai-check-${Date.now()}`,
              role: 'assistant',
              text: data.aiReply!,
            },
          ]);
        }
      } catch (err) {
        setAiError(err instanceof Error ? err.message : 'Lỗi kết nối máy chủ khi kiểm tra thẻ.');
      } finally {
        setChecking(false);
      }
    },
    [authToken, code, declaredAmount, initialDescription, initialIssueCategory, orderCode, senderEmail, serial]
  );

  useEffect(() => {
    if (hasRunInitialRef.current) return;
    hasRunInitialRef.current = true;
    void runInitialCheck();
  }, [runInitialCheck]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [messages, checking, chatSending]);

  const handleResetCardChat = () => {
    setMessages([{ id: `user-init-${Date.now()}`, role: 'user', text: initialDescription }]);
    setChatInput('');
    setChatError(null);
    setTicketError(null);
    setOtpToken('');
    setOtpMockCode(null);
    setOtpEmailSent(true);
    setIssuedTicket(null);
    void runInitialCheck();
  };

  const handleSendChat = async () => {
    const text = chatInput.trim();
    if (!text || chatSending || issuedTicket) return;
    const nextUserMsg: CardChatMessage = {
      id: `user-${Date.now()}`,
      role: 'user',
      text,
    };
    const historySnapshot = messages;
    setMessages((prev) => [...prev, nextUserMsg]);
    setChatInput('');
    setChatSending(true);
    setChatError(null);
    setAiError(null);

    try {
      const res = await apiFetch('/api/support/ai-card-chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
        },
        body: JSON.stringify({
          history: historySnapshot.map((m) => ({ role: m.role, text: m.text })),
          message: text,
          serial,
          code,
          orderCode,
          declaredAmount,
          issueCategory: initialIssueCategory,
          senderEmail: contactEmail,
          displayName,
          robloxId,
          description: initialDescription,
          otpToken,
          ticketLocked: Boolean(issuedTicket),
        }),
      });
      const data = await readJsonSafe<{
        ok?: boolean;
        verified?: boolean;
        chatLocked?: boolean;
        ticketCode?: string;
        emailDispatched?: boolean;
        smtpConfigured?: boolean;
        ratingToken?: string;
        otpDispatched?: boolean;
        otpToken?: string;
        emailSent?: boolean;
        mockOtp?: string;
        inspection?: CardSupportInspection;
        extracted?: { serial?: string; code?: string; orderCode?: string; amount?: number; email?: string };
        aiReply?: string | null;
        aiError?: string | null;
        error?: string;
      }>(res);
      if (!res.ok) {
        throw new Error(data.error || 'Trợ Lý AI không phản hồi được.');
      }
      if (data.extracted?.serial) setSerial(data.extracted.serial);
      if (data.extracted?.code) setCode(data.extracted.code);
      if (data.extracted?.orderCode) setOrderCode(data.extracted.orderCode);
      if (data.extracted?.amount) setDeclaredAmount(data.extracted.amount);
      if (data.extracted?.email) setContactEmail(data.extracted.email);
      if (data.inspection) {
        setInspection(data.inspection);
      }
      if (data.aiError) {
        setAiError(data.aiError);
      }
      if (data.otpDispatched && data.otpToken) {
        setOtpToken(data.otpToken);
        setOtpEmailSent(data.emailSent !== false);
        setOtpMockCode(data.emailSent === false && data.mockOtp ? data.mockOtp : null);
      }
      if (data.aiReply) {
        setMessages((prev) => [
          ...prev,
          {
            id: `ai-${Date.now()}`,
            role: 'assistant',
            text: data.aiReply!,
          },
        ]);
      }
      if (data.verified && data.ticketCode) {
        setOtpToken('');
        setOtpMockCode(null);
        setIssuedTicket({
          ticketCode: data.ticketCode,
          emailDispatched: Boolean(data.emailDispatched),
          smtpConfigured: data.smtpConfigured !== false,
          ratingToken: data.ratingToken || '',
          verifiedGmail: contactEmail,
        });
        await onRefreshState();
      }
    } catch (err) {
      setChatError(err instanceof Error ? err.message : 'Lỗi kết nối Trợ Lý AI.');
    } finally {
      setChatSending(false);
    }
  };

  const handleRequestCardOtp = async () => {
    if (otpSending || ticketSubmitting || issuedTicket) return;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail.trim())) {
      setTicketError('Vui lòng cung cấp Gmail hợp lệ để nhận mã OTP xác thực trước khi gửi phiếu.');
      return;
    }
    setOtpSending(true);
    setTicketError(null);
    try {
      const res = await apiFetch('/api/support/card-ai-request-otp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
        },
        body: JSON.stringify({
          senderEmail: contactEmail.trim(),
          serial,
          code,
          orderCode,
          declaredAmount,
          issueCategory: initialIssueCategory,
        }),
      });
      const data = await readJsonSafe<{
        ok?: boolean;
        otpToken?: string;
        emailSent?: boolean;
        mockOtp?: string;
        error?: string;
      }>(res);
      if (!res.ok || !data.otpToken) {
        throw new Error(data.error || 'Không thể gửi mã OTP xác thực.');
      }
      setOtpToken(data.otpToken);
      setOtpEmailSent(data.emailSent !== false);
      setOtpMockCode(data.emailSent === false && data.mockOtp ? data.mockOtp : null);
      setMessages((prev) => [
        ...prev,
        {
          id: `ai-card-otp-${Date.now()}`,
          role: 'assistant',
          text:
            data.emailSent !== false
              ? `Mình vừa gửi mã OTP 6 chữ số tới Gmail ${contactEmail.trim()}. Bạn hãy nhập 6 chữ số đó trực tiếp vào khung chat bên dưới để mình xác thực và gửi phiếu hỗ trợ đến Gmail nhé!`
              : `Máy chủ chưa bật SMTP gửi thư ngoài — bạn hãy nhập mã OTP thử nghiệm hiển thị bên dưới vào khung chat để xác thực và hoàn tất gửi phiếu hỗ trợ nhé!`,
        },
      ]);
    } catch (err) {
      setTicketError(err instanceof Error ? err.message : 'Lỗi gửi mã OTP xác thực.');
    } finally {
      setOtpSending(false);
    }
  };

  const handleSubmitCardTicket = async () => {
    await handleRequestCardOtp();
  };

  const sev = getSeverityClasses(inspection?.severity);

  return (
    <div className="mx-auto w-full max-w-4xl px-3.5 pb-16 pt-4 sm:px-6 sm:pb-20 sm:pt-6 space-y-5">
      {/* Navigation Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-slate-700 bg-[#071222] px-4 py-2 text-xs font-bold text-slate-300 hover:border-cyan-400 hover:text-white transition-colors cursor-pointer"
        >
          <ArrowLeft className="h-4 w-4 text-cyan-400" />
          <span>Quay lại biểu mẫu hỗ trợ</span>
        </button>

        <div className="inline-flex items-center gap-2 rounded-xl border border-cyan-400/40 bg-cyan-500/10 px-3 py-1.5 text-xs font-bold text-cyan-300">
          <Sparkles className="h-3.5 w-3.5 text-cyan-400" />
          <span>AI Kiểm Tra Thẻ Battle Ultra Sea</span>
        </div>
      </div>

      {/* Header */}
      <div className="text-center space-y-1">
        <h1 className="font-display text-xl sm:text-2xl font-extrabold text-white">
          Phiếu Hỗ Trợ Lỗi Nạp Thẻ · Kiểm Tra AI Trực Tiếp
        </h1>
        <p className="text-xs text-slate-400">
          Đối chiếu trực tiếp thẻ <strong className="text-cyan-300">Battle Ultra Sea</strong> trên máy chủ và hỏi đáp từng bước theo quy trình hỗ trợ chuẩn
        </p>
      </div>

      {/* Authoritative System Inspection Card */}
      <div className={`rounded-2xl border p-4 sm:p-5 space-y-4 ${sev.box}`}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            {checking ? (
              <Loader2 className="h-5 w-5 animate-spin text-cyan-300 shrink-0 mt-0.5" />
            ) : (
              sev.icon
            )}
            <div>
              <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                Kết quả đối chiếu thực tế từ hệ thống
              </div>
              <div className={`text-base sm:text-lg font-extrabold ${checking ? 'text-cyan-200' : sev.title}`}>
                {checking ? 'Đang kiểm tra thẻ trên cơ sở dữ liệu...' : inspection?.statusLabel || 'Chưa có kết quả'}
              </div>
            </div>
          </div>

          {inspection?.orderCode && (
            <span className="rounded-lg border border-slate-600/80 bg-[#071222]/80 px-2.5 py-1 font-mono text-xs font-bold text-cyan-200">
              {inspection.orderCode}
            </span>
          )}
        </div>

        {inspection && (
          <>
            <p className="text-xs sm:text-sm leading-relaxed text-slate-100">
              {inspection.summary}
            </p>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 text-xs">
              <div className="rounded-xl border border-slate-700/80 bg-[#071222]/85 p-3">
                <span className="text-[10px] font-semibold uppercase text-slate-400 block">
                  Số Seri ({inspection.serialLength}/14)
                </span>
                <span className="font-mono font-bold text-amber-300 break-all">
                  {inspection.serialInput || 'Chưa nhập'}
                </span>
                <span className={`ml-2 text-[10px] font-bold ${inspection.serialFormatValid ? 'text-emerald-300' : 'text-red-300'}`}>
                  {inspection.serialInput ? (inspection.serialFormatValid ? 'Hợp lệ' : 'Sai chuẩn') : ''}
                </span>
              </div>

              <div className="rounded-xl border border-slate-700/80 bg-[#071222]/85 p-3">
                <span className="text-[10px] font-semibold uppercase text-slate-400 block">
                  Mã Thẻ ({inspection.codeLength}/12)
                </span>
                <span className="font-mono font-bold text-cyan-300 break-all">
                  {inspection.codeInputMasked || 'Chưa nhập'}
                </span>
                <span className={`ml-2 text-[10px] font-bold ${inspection.codeFormatValid ? 'text-emerald-300' : 'text-red-300'}`}>
                  {inspection.codeInputMasked ? (inspection.codeFormatValid ? 'Hợp lệ' : 'Sai chuẩn') : ''}
                </span>
              </div>

              <div className="rounded-xl border border-slate-700/80 bg-[#071222]/85 p-3">
                <span className="text-[10px] font-semibold uppercase text-slate-400 block">
                  Mệnh giá khai / thực
                </span>
                <span className="font-mono font-bold text-white">
                  {formatVnd(inspection.declaredAmount)}
                  {inspection.actualAmount ? ` / ${formatVnd(inspection.actualAmount)}` : ''}
                </span>
              </div>

              {inspection.statusCode === 'already_redeemed' && (
                <>
                  <div className="rounded-xl border border-emerald-500/40 bg-[#071222]/85 p-3">
                    <span className="text-[10px] font-semibold uppercase text-emerald-300 block">
                      Thời gian đã nạp
                    </span>
                    <span className="font-bold text-white">{formatDateTime(inspection.redeemedAt)}</span>
                  </div>

                  <div className="rounded-xl border border-emerald-500/40 bg-[#071222]/85 p-3">
                    <span className="text-[10px] font-semibold uppercase text-emerald-300 block">
                      Tài khoản đã nạp
                    </span>
                    <span className="font-mono font-bold text-white break-all">
                      {inspection.redeemedByMasked || '—'}
                    </span>
                  </div>

                  <div className="rounded-xl border border-emerald-500/40 bg-[#071222]/85 p-3">
                    <span className="text-[10px] font-semibold uppercase text-emerald-300 block">
                      Linh Thạch đã cộng
                    </span>
                    <span className="font-mono font-bold text-amber-300">
                      {inspection.linhThachCredited ? `+${inspection.linhThachCredited} Linh Thạch` : '—'}
                    </span>
                  </div>
                </>
              )}
            </div>

            <div className="rounded-xl border border-slate-700/70 bg-[#071222]/80 px-3.5 py-2.5 text-xs text-slate-200">
              <strong className="text-amber-300">Hướng xử lý đề xuất:</strong>{' '}
              {inspection.recommendedAction}
            </div>
          </>
        )}

        {/* Quick Re-check Bar */}
        <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 pt-1 border-t border-slate-700/50">
          <input
            type="text"
            maxLength={14}
            value={serial}
            onChange={(e) => setSerial(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 14))}
            placeholder="Số Seri (14 ký tự)"
            className="rounded-lg border border-slate-700 bg-[#071222] px-3 py-2 font-mono text-xs text-white uppercase placeholder-slate-500 focus:border-amber-400 focus:outline-none"
          />
          <input
            type="text"
            maxLength={12}
            value={code}
            onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12))}
            placeholder="Mã Thẻ (12 ký tự)"
            className="rounded-lg border border-slate-700 bg-[#071222] px-3 py-2 font-mono text-xs text-white uppercase placeholder-slate-500 focus:border-cyan-400 focus:outline-none"
          />
          <select
            value={declaredAmount}
            onChange={(e) => setDeclaredAmount(Number(e.target.value))}
            className="rounded-lg border border-slate-700 bg-[#071222] px-3 py-2 text-xs font-semibold text-white focus:border-cyan-400 focus:outline-none"
          >
            {BATTLE_CARD_DENOMINATIONS.map((val) => (
              <option key={val} value={val}>
                {formatVnd(val)}
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={checking}
            onClick={() => void runInitialCheck({ appendUserMessage: true })}
            className="inline-flex min-h-[36px] items-center justify-center gap-1.5 rounded-lg border border-cyan-400/70 bg-cyan-600/80 px-3 py-2 text-xs font-bold text-white hover:bg-cyan-500 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${checking ? 'animate-spin' : ''}`} />
            <span>Kiểm tra lại</span>
          </button>
        </div>
      </div>

      {/* Warning Note */}
      <div className="rounded-xl border border-red-500/50 bg-red-500/10 px-4 py-2.5 text-[11px] sm:text-xs font-bold text-red-100 flex items-center gap-2">
        <AlertTriangle className="h-4 w-4 text-red-400 shrink-0" />
        <span>{BATTLE_CARD_WARNING}</span>
      </div>

      {/* AI Chat Box */}
      <div className="rounded-2xl border border-cyan-500/40 bg-[#0b192d] p-4 sm:p-5 space-y-4 shadow-2xl">
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-slate-700/60 pb-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-cyan-400/40 bg-cyan-500/15 text-cyan-300">
              <Bot className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-sm sm:text-base font-bold text-white">
                Trợ Lý AI Giải Đáp &amp; Hỗ Trợ Đúng Thẻ Này
              </h2>
              <p className="text-[11px] text-slate-400">
                AI tự thu thập thông tin thẻ, gửi OTP xác thực Gmail và khóa chat để đánh giá sau khi gửi phiếu
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleResetCardChat}
            className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-slate-600/80 bg-[#071222] px-3 py-1 text-xs font-semibold text-slate-300 hover:border-cyan-400/60 hover:text-white cursor-pointer"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>Làm mới</span>
          </button>
        </div>

        {/* 3-step Roblox Support Progress */}
        <div className="grid grid-cols-3 gap-2 text-[11px] font-semibold">
          <div
            className={`rounded-lg border px-2.5 py-1.5 text-center transition-colors ${
              !otpToken && !issuedTicket
                ? 'border-cyan-400/60 bg-cyan-500/15 text-cyan-200'
                : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
            }`}
          >
            1. Thu thập thông tin
          </div>
          <div
            className={`rounded-lg border px-2.5 py-1.5 text-center transition-colors ${
              issuedTicket
                ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                : otpToken
                ? 'border-amber-400/60 bg-amber-500/15 text-amber-200'
                : 'border-slate-700/70 bg-[#071222] text-slate-500'
            }`}
          >
            2. Xác thực OTP Gmail
          </div>
          <div
            className={`rounded-lg border px-2.5 py-1.5 text-center transition-colors ${
              issuedTicket
                ? 'border-emerald-400/70 bg-emerald-500/20 text-emerald-200'
                : 'border-slate-700/70 bg-[#071222] text-slate-500'
            }`}
          >
            3. Gửi phiếu &amp; Đánh giá
          </div>
        </div>

        <div className="h-72 sm:h-80 overflow-y-auto space-y-3 rounded-xl border border-slate-800 bg-[#071222] p-4">
          {messages.map((msg) => (
            <div
              key={msg.id}
              className={`flex flex-col ${msg.role === 'user' ? 'items-end' : 'items-start'}`}
            >
              <div className="mb-1 flex items-center gap-1 px-1 text-[11px] text-slate-400">
                {msg.role === 'assistant' ? (
                  <>
                    <Bot className="h-3 w-3 text-cyan-400" />
                    <span className="font-semibold text-cyan-300">Trợ Lý AI</span>
                  </>
                ) : (
                  <span className="font-semibold text-amber-300">{displayName || 'Bạn'}</span>
                )}
              </div>
              <div
                className={`max-w-[90%] sm:max-w-[82%] rounded-2xl px-4 py-2.5 text-xs sm:text-sm leading-relaxed whitespace-pre-line ${
                  msg.role === 'user'
                    ? 'border border-amber-400/40 bg-amber-500/15 text-amber-100'
                    : 'border border-slate-700/80 bg-[#0d1e36] text-slate-100'
                }`}
              >
                {msg.text}
              </div>
            </div>
          ))}

          {(checking || chatSending) && (
            <div className="flex items-center gap-2 text-xs text-cyan-300 px-1">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              <span>AI đang phân tích đúng thông tin thẻ...</span>
            </div>
          )}
          <div ref={chatEndRef} />
        </div>

        {aiError && (
          <div className="rounded-xl border border-amber-400/50 bg-amber-950/40 px-3.5 py-2.5 text-xs text-amber-200">
            {aiError}
          </div>
        )}
        {chatError && (
          <div className="rounded-xl border border-red-500/50 bg-red-950/40 px-3.5 py-2.5 text-xs text-red-200">
            {chatError}
          </div>
        )}

        {!issuedTicket && otpToken && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-400/40 bg-amber-500/10 px-3.5 py-2.5 text-xs">
            <div className="text-slate-200">
              <span className="font-semibold text-amber-300">Đang chờ xác thực OTP:</span>{' '}
              {otpEmailSent
                ? `Nhập mã 6 chữ số đã gửi tới ${contactEmail} vào khung chat bên dưới.`
                : `Máy chủ chưa bật SMTP — mã OTP thử nghiệm: `}
              {!otpEmailSent && otpMockCode && (
                <strong className="font-mono text-amber-300">{otpMockCode}</strong>
              )}
            </div>
            <button
              type="button"
              disabled={otpSending || chatSending}
              onClick={() => void handleRequestCardOtp()}
              className="inline-flex min-h-[30px] items-center gap-1 rounded-lg border border-amber-400/50 bg-[#071222] px-2.5 py-1 text-[11px] font-bold text-amber-200 hover:border-amber-300 disabled:opacity-50 cursor-pointer shrink-0"
            >
              <ShieldCheck className="h-3.5 w-3.5" />
              <span>{otpSending ? 'Đang gửi lại...' : 'Gửi lại OTP'}</span>
            </button>
          </div>
        )}

        {ticketError && (
          <div className="rounded-xl border border-red-500/50 bg-red-950/40 px-3.5 py-2.5 text-xs text-red-200">
            {ticketError}
          </div>
        )}

        {/* Composer slot: locked and replaced by inline rating bar after OTP + ticket sent */}
        {issuedTicket ? (
          <SupportChatRatingBar
            ticketCode={issuedTicket.ticketCode}
            verifiedGmail={issuedTicket.verifiedGmail}
            ratingToken={issuedTicket.ratingToken}
            emailDispatched={issuedTicket.emailDispatched}
            smtpConfigured={issuedTicket.smtpConfigured}
            onResetChat={handleResetCardChat}
            onBack={onReturnToAnnouncement || onBack}
            backLabel={onReturnToAnnouncement ? 'Về Trang Chủ' : 'Quay lại biểu mẫu'}
          />
        ) : (
          <>
            <div className="flex items-center gap-2">
              <input
                type="text"
                disabled={chatSending}
                value={chatInput}
                onChange={(e) => setChatInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleSendChat();
                  }
                }}
                placeholder={
                  otpToken
                    ? 'Nhập mã OTP 6 chữ số đã gửi về Gmail hoặc hỏi thêm...'
                    : 'Hỏi thêm về lỗi nạp thẻ hoặc dán Seri (14) / Mã thẻ (12) / BUS-XXXXXX...'
                }
                className="min-w-0 flex-1 rounded-xl border border-slate-700 bg-[#071222] px-4 py-3 text-sm text-white placeholder-slate-500 focus:border-cyan-400 focus:outline-none disabled:opacity-50"
              />
              <button
                type="button"
                disabled={chatSending || !chatInput.trim()}
                onClick={() => void handleSendChat()}
                className="inline-flex min-h-[46px] items-center gap-1.5 rounded-xl border border-cyan-400/70 bg-cyan-500/25 px-4 py-3 text-xs font-extrabold text-cyan-200 hover:bg-cyan-500/35 disabled:opacity-50 cursor-pointer shrink-0"
              >
                <Send className="h-4 w-4" />
                <span>Gửi</span>
              </button>
            </div>

            {!otpToken && (
              <div className="border-t border-slate-700/60 pt-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <p className="text-xs text-slate-400">
                  AI sẽ tự gửi OTP khi thu thập đủ thông tin, hoặc bấm bên cạnh để nhận OTP gửi phiếu ngay.
                </p>
                <button
                  type="button"
                  disabled={otpSending || checking}
                  onClick={() => void handleSubmitCardTicket()}
                  className="inline-flex min-h-[40px] items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-amber-500 to-orange-500 px-4 py-2 text-xs font-extrabold text-slate-950 shadow-lg hover:from-amber-400 hover:to-orange-400 disabled:opacity-50 cursor-pointer shrink-0"
                >
                  {otpSending ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Ticket className="h-4 w-4" />
                  )}
                  <span>{otpSending ? 'Đang gửi OTP...' : 'Xác Thực OTP & Gửi Phiếu'}</span>
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

interface OwnerCardTicketsPanelProps {
  authToken: string;
}

export function OwnerCardTicketsPanel({ authToken }: OwnerCardTicketsPanelProps) {
  const [tickets, setTickets] = useState<CardSupportTicketRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [statusFilter, setStatusFilter] = useState<'all' | 'open' | 'resolved'>('all');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [noteById, setNoteById] = useState<Record<string, string>>({});

  const fetchTickets = useCallback(async () => {
    if (!authToken) return;
    setLoading(true);
    try {
      const res = await apiFetch('/api/admin/card-support-tickets', {
        headers: { Authorization: `Bearer ${authToken}` },
      });
      const data = await readJsonSafe<{ ok?: boolean; tickets?: CardSupportTicketRecord[] }>(res);
      if (res.ok && Array.isArray(data.tickets)) {
        setTickets(data.tickets);
      }
    } catch {
      // Ignore
    } finally {
      setLoading(false);
    }
  }, [authToken]);

  useEffect(() => {
    void fetchTickets();
  }, [fetchTickets]);

  const handleResolve = async (id: string) => {
    setBusyId(id);
    try {
      const res = await apiFetch(`/api/admin/card-support-tickets/${id}/resolve`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({ note: noteById[id] || 'Đã kiểm tra và xử lý.' }),
      });
      if (res.ok) {
        await fetchTickets();
      }
    } finally {
      setBusyId(null);
    }
  };

  const openCount = tickets.filter((t) => t.status === 'open').length;
  const resolvedCount = tickets.filter((t) => t.status === 'resolved').length;
  const filteredTickets = tickets.filter((t) =>
    statusFilter === 'all' ? true : t.status === statusFilter
  );

  return (
    <section className="mb-5 rounded-2xl border border-cyan-500/40 bg-[#0d1e36] p-4 sm:mb-6 sm:p-5 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-2 text-xs sm:text-sm font-bold text-cyan-200">
          <CreditCard className="h-4 w-4 text-cyan-400 shrink-0" />
          <span>Phiếu Support Lỗi Nạp Thẻ ({openCount} chờ xử lý / {tickets.length} tổng)</span>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void fetchTickets()}
            disabled={loading}
            className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-slate-600 bg-[#071222] px-2.5 text-xs font-semibold text-slate-300 hover:border-cyan-400 cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Tải lại</span>
          </button>
          <button
            type="button"
            onClick={() => setExpanded((prev) => !prev)}
            className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-cyan-500/50 bg-cyan-500/15 px-3 text-xs font-bold text-cyan-200 hover:bg-cyan-500/25 cursor-pointer"
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            <span>{expanded ? 'Thu gọn' : 'Xem phiếu'}</span>
          </button>
        </div>
      </div>

      {expanded && (
        <div className="space-y-3 pt-2 border-t border-slate-700/60">
          {tickets.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {[
                { id: 'all' as const, label: `Tất cả (${tickets.length})` },
                { id: 'open' as const, label: `Chờ xử lý (${openCount})` },
                { id: 'resolved' as const, label: `Đã xử lý (${resolvedCount})` },
              ].map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setStatusFilter(tab.id)}
                  className={`rounded-lg border px-2.5 py-1 text-[11px] font-bold cursor-pointer ${
                    statusFilter === tab.id
                      ? 'border-cyan-400 bg-cyan-500/20 text-cyan-200'
                      : 'border-slate-700 bg-[#071222] text-slate-400 hover:text-white'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          )}

          <div className="space-y-3 max-h-96 overflow-y-auto pr-1">
            {filteredTickets.length === 0 ? (
              <div className="rounded-xl border border-slate-800 bg-[#071222] p-4 text-center text-xs text-slate-400">
                {tickets.length === 0
                  ? 'Chưa có phiếu hỗ trợ lỗi nạp thẻ nào.'
                  : 'Không có phiếu nào trong mục lọc này.'}
              </div>
            ) : (
              filteredTickets.map((t) => (
                <div
                  key={t.id}
                  className="rounded-xl border border-slate-700/80 bg-[#071222] p-3.5 text-xs space-y-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono font-bold text-amber-300">{t.ticketCode}</span>
                      <span className="font-bold text-white">{t.displayName}</span>
                      <span className="text-slate-400">({t.senderEmail})</span>
                    </div>
                    <span
                      className={`rounded-lg border px-2 py-0.5 text-[11px] font-bold ${
                        t.status === 'resolved'
                          ? 'border-emerald-400/50 bg-emerald-500/15 text-emerald-300'
                          : 'border-amber-400/50 bg-amber-500/15 text-amber-200'
                      }`}
                    >
                      {t.status === 'resolved' ? 'Đã xử lý' : 'Chờ xử lý'}
                    </span>
                  </div>

                  <div className="text-[11px] text-cyan-200 font-semibold">
                    Kết quả kiểm tra: {t.inspection?.statusLabel} · Mệnh giá: {formatVnd(t.declaredAmount)} · Đơn: {t.orderCode || '—'} · Seri: {t.serial || '—'} · Mã: {t.codeMasked || '—'}
                  </div>

                  <p className="text-slate-200 leading-relaxed">{t.description}</p>

                  {t.aiSummary && (
                    <div className="rounded-lg border border-cyan-500/30 bg-[#0d1e36]/80 px-3 py-2 text-[11px] text-slate-200 space-y-1">
                      <div className="flex items-center gap-1.5 font-bold text-cyan-300">
                        <Bot className="h-3.5 w-3.5 shrink-0" />
                        <span>Phân tích AI đã trả lời người chơi:</span>
                      </div>
                      <p className="whitespace-pre-line leading-relaxed text-slate-300">{t.aiSummary}</p>
                    </div>
                  )}

                  {t.status === 'resolved' ? (
                    <div className="text-[11px] text-emerald-300">
                      Xử lý bởi {t.resolvedBy} ({formatDateTime(t.resolvedAt)}): {t.resolutionNote}
                    </div>
                  ) : (
                    <div className="flex flex-col sm:flex-row gap-2 pt-1">
                      <input
                        type="text"
                        value={noteById[t.id] || ''}
                        onChange={(e) =>
                          setNoteById((prev) => ({ ...prev, [t.id]: e.target.value }))
                        }
                        placeholder="Ghi chú xử lý..."
                        className="flex-1 rounded-lg border border-slate-700 bg-[#0d1e36] px-3 py-1.5 text-xs text-white placeholder-slate-500 focus:border-emerald-400 focus:outline-none"
                      />
                      <button
                        type="button"
                        disabled={busyId === t.id}
                        onClick={() => void handleResolve(t.id)}
                        className="inline-flex min-h-[32px] items-center justify-center rounded-lg bg-emerald-600 px-3.5 text-xs font-bold text-white hover:bg-emerald-500 disabled:opacity-50 cursor-pointer shrink-0"
                      >
                        Đánh dấu đã xử lý
                      </button>
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </section>
  );
}
