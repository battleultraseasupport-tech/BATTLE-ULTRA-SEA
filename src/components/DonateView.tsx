import React, { useState, useEffect, useCallback } from 'react';
import { ArrowLeft, Check, Copy, Heart, RefreshCw, ShieldCheck, Wallet } from 'lucide-react';
import type { AuthUser } from '../types.ts';
import { ConfirmButton } from './TactileButtons.tsx';

interface DonateViewProps {
  currentUser: AuthUser | null;
  onBack: () => void;
}

export function DonateView({ currentUser: _currentUser, onBack }: DonateViewProps) {
  const [copiedPhone, setCopiedPhone] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const [donateCode, setDonateCode] = useState('482910');

  const generateNewCode = useCallback(() => {
    const generated = String(Math.floor(100000 + Math.random() * 900000));
    setDonateCode(generated);
  }, []);

  // Generate a fresh 6-digit code every time DonateView mounts or when user clicks reset
  useEffect(() => {
    generateNewCode();
  }, [generateNewCode]);

  const handleCopyPhone = async () => {
    try {
      await navigator.clipboard.writeText('0374396155');
      setCopiedPhone(true);
      setTimeout(() => setCopiedPhone(false), 2500);
    } catch {
      // Ignore clipboard error
    }
  };

  const transferContent = `Donate-${donateCode}`;

  const handleCopyCode = async () => {
    try {
      await navigator.clipboard.writeText(transferContent);
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 2500);
    } catch {
      // Ignore clipboard error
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
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-pink-400/45 bg-pink-500/15 text-pink-300 shadow-lg">
            <Heart className="h-5 w-5 fill-pink-500/30" />
          </div>
          <div>
            <h1 className="font-display text-lg sm:text-xl font-bold text-white">
              Ủng Hộ (Donate) Dự Án
            </h1>
            <p className="text-xs text-slate-400">Cổng thông tin donate chính thức BATTLE ULTRA SEA</p>
          </div>
        </div>
      </div>

      {/* Main Donate Card */}
      <div className="rounded-2xl border border-pink-500/40 bg-[#0d1e36]/95 p-5 sm:p-8 shadow-2xl backdrop-blur-md space-y-6">
        {/* Instruction Message */}
        <div className="rounded-xl border border-amber-400/50 bg-amber-500/10 p-4 text-xs sm:text-sm leading-relaxed text-amber-200">
          <p className="font-semibold text-white mb-1.5 flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-amber-400 shrink-0" />
            <span>Thông báo từ Chủ sở hữu (Owner):</span>
          </p>
          Đây là trang donate nếu bạn thích chúng tôi thì donate vào mã QR này hoặc số bên dưới ngân hàng Zalo Pay và ở mô tả thì mọi người để <strong className="font-mono text-amber-300">&quot;{transferContent}&quot;</strong> khi donate mọi người cũng được hưởng lợi ích từ owner 1 lần.
        </div>

        {/* QR Code Container */}
        <div className="flex flex-col items-center justify-center rounded-2xl border border-slate-700/80 bg-[#071222] p-5 sm:p-6 text-center shadow-inner">
          <div className="relative mb-4 w-48 sm:w-60 overflow-hidden rounded-2xl border-2 border-pink-400/50 bg-white p-3 shadow-[0_0_30px_rgba(236,72,153,0.22)]">
            <img
              src="/assets/aistudio/IMG_20261127_201829_1c646e1d.jpg"
              alt="Mã QR Zalo Pay Donate"
              referrerPolicy="no-referrer"
              className="h-auto w-full object-contain rounded-xl"
            />
          </div>

          <div className="text-xs font-bold text-slate-300 mb-1">
            Ngân hàng / Ví điện tử: <span className="text-pink-400 font-extrabold">Zalo Pay</span>
          </div>

          {/* Phone / Account Number */}
          <div className="mt-2 flex flex-wrap items-center justify-center gap-3 rounded-xl border border-slate-700 bg-[#0b1628] px-4 py-3">
            <span className="text-xs text-slate-400">Số tài khoản / SĐT:</span>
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
              <span className="truncate">Nội dung mô tả chuyển khoản riêng của bạn:</span>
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
            * Mỗi lần bạn mở lại trang hoặc bấm <strong className="text-cyan-300">&quot;Tạo mã mới&quot;</strong>, mã 6 số sẽ tự động được làm mới (reset). Khi chuyển khoản qua Zalo Pay với nội dung <strong className="text-slate-200 font-mono">{transferContent}</strong>, hệ thống sẽ ghi nhận quyền lợi Owner 1 lần.
          </p>
        </div>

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
