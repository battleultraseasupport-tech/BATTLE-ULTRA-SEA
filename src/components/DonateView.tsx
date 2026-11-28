import React, { useState, useEffect, useCallback } from 'react';
import { ArrowLeft, Check, Copy, Crown, Heart, QrCode, RefreshCw, ShieldCheck, Trophy, Wallet } from 'lucide-react';
import type { AuthUser } from '../types.ts';
import { apiFetch, readJsonSafe } from '../lib/http.ts';
import { ConfirmButton } from './TactileButtons.tsx';

interface DonateViewProps {
  currentUser: AuthUser | null;
  onBack: () => void;
}

interface LeaderboardEntry {
  rank: number;
  name: string;
  amount: string;
  totalRaw: number;
  badge: string;
  color: string;
}

export function DonateView({ currentUser: _currentUser, onBack }: DonateViewProps) {
  const [copiedPhone, setCopiedPhone] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const [donateCode, setDonateCode] = useState('482910');
  const [donateAmount, setDonateAmount] = useState('50000');
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [loadingLb, setLoadingLb] = useState(true);
  const [qrError, setQrError] = useState(false);

  const generateNewCode = useCallback(() => {
    const generated = String(Math.floor(100000 + Math.random() * 900000));
    setDonateCode(generated);
  }, []);

  useEffect(() => {
    generateNewCode();
  }, [generateNewCode]);

  const fetchLeaderboard = async () => {
    setLoadingLb(true);
    try {
      const res = await apiFetch('/api/donate/leaderboard');
      const data = await readJsonSafe<LeaderboardEntry[]>(res);
      if (res.ok && Array.isArray(data)) {
        setLeaderboard(data);
      }
    } catch {
      // Ignore
    } finally {
      setLoadingLb(false);
    }
  };

  useEffect(() => {
    void fetchLeaderboard();
  }, []);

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
              Ủng Hộ (Donate) Tiền Thật Zalo Pay
            </h1>
            <p className="text-xs text-slate-400">Quét mã QR VietQR tự động điền số tiền và nội dung thật</p>
          </div>
        </div>
      </div>

      {/* Main Donate Card */}
      <div className="rounded-2xl border border-pink-500/40 bg-[#0d1e36]/95 p-5 sm:p-8 shadow-2xl backdrop-blur-md space-y-6">
        {/* Instruction Message */}
        <div className="rounded-xl border border-amber-400/50 bg-amber-500/10 p-4 text-xs sm:text-sm leading-relaxed text-amber-200">
          <p className="font-semibold text-white mb-1.5 flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-amber-400 shrink-0" />
            <span>Hướng dẫn thanh toán tiền thật:</span>
          </p>
          Chọn số tiền bạn muốn donate bên dưới, mã QR động sẽ tự động cập nhật số tiền thật và nội dung <strong className="font-mono text-amber-300">&quot;{transferContent}&quot;</strong>. Khi bạn dùng Zalo Pay hoặc App ngân hàng quét mã, ứng dụng sẽ tự động điền sẵn số tiền và nội dung chuyển khoản thật 100%.
        </div>

        {/* Amount Selector */}
        <div className="rounded-xl border border-pink-500/30 bg-[#071222] p-4 space-y-3">
          <label htmlFor="donate-amount-select" className="block text-xs font-semibold text-slate-200">
            Chọn hoặc nhập số tiền donate (VNĐ):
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
                alt="Mã QR VietQR Chuyển Khoản Thật"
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
            <span>Số tiền thanh toán thật:</span>
            <span className="font-mono text-sm font-black text-white">{parsedAmount.toLocaleString('vi-VN')} VNĐ</span>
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
            * Khi bạn quét mã QR trên bằng Zalo Pay hoặc ứng dụng ngân hàng, số tiền <strong className="text-emerald-300">{parsedAmount.toLocaleString('vi-VN')} VNĐ</strong> và nội dung <strong className="text-slate-200 font-mono">{transferContent}</strong> sẽ được tự động điền sẵn để thanh toán tiền thật.
          </p>
        </div>

        {/* Top Donate Tháng Section */}
        <div className="rounded-2xl border border-amber-400/40 bg-[#071222] p-4 sm:p-5 space-y-3.5">
          <div className="flex items-center justify-between border-b border-slate-800 pb-3">
            <div className="flex items-center gap-2.5">
              <Trophy className="h-5 w-5 text-amber-400 shrink-0" />
              <h3 className="font-display text-sm sm:text-base font-bold text-white">
                Bảng Xếp Hạng Top Donate Tháng
              </h3>
            </div>
            <button
              type="button"
              onClick={() => void fetchLeaderboard()}
              className="text-xs font-semibold text-cyan-300 hover:text-cyan-200 underline cursor-pointer"
            >
              Làm mới
            </button>
          </div>

          {loadingLb ? (
            <div className="py-8 text-center text-xs text-slate-400">Đang tải bảng xếp hạng...</div>
          ) : leaderboard.length === 0 ? (
            <div className="py-8 text-center text-xs text-slate-400">Chưa có lượt donate nào trong tháng.</div>
          ) : (
            <div className="space-y-2.5">
              {leaderboard.map((item) => (
                <div
                  key={item.rank}
                  className="flex items-center justify-between gap-3 rounded-xl border border-slate-700/80 bg-[#0b1628] px-3.5 py-2.5 text-xs"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg font-mono font-bold ${
                      item.rank === 1 ? 'bg-amber-400 text-slate-950' :
                      item.rank === 2 ? 'bg-slate-300 text-slate-950' :
                      item.rank === 3 ? 'bg-amber-700 text-white' : 'bg-slate-800 text-slate-300'
                    }`}>
                      {item.rank === 1 ? <Crown className="h-4 w-4" /> : item.rank}
                    </div>
                    <div className="min-w-0">
                      <div className="font-bold text-white truncate flex items-center gap-1.5">
                        <span className="truncate">{item.name}</span>
                        {item.rank === 1 && <span className="text-[10px] text-amber-400 font-mono shrink-0">👑 Owner</span>}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2.5 shrink-0">
                    <span className={`rounded-lg border px-2.5 py-1 text-[11px] font-bold ${item.color}`}>
                      {item.badge}
                    </span>
                    <span className="font-mono font-bold text-emerald-300">
                      {item.amount}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}

          <p className="text-[11px] text-slate-400 text-center pt-1">
            Bảng xếp hạng tự động cập nhật khi người dùng hoàn tất thanh toán tiền thật qua mã QR Zalo Pay / ngân hàng.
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
