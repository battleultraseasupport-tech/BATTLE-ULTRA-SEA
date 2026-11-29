import React, { useState } from 'react';
import { CheckCircle2, Loader2, Lock, X } from 'lucide-react';
import { LINH_THACH_ICON_URL } from '../lib/linhThach.ts';
import { ConfirmButton } from './TactileButtons.tsx';

interface FloatingGiftBoxLogoProps {
  mode: 'auth' | 'claim';
  armed?: boolean;
  claimed?: boolean;
  blockedReason?: string;
  claiming?: boolean;
  notice?: { type: 'success' | 'error'; text: string } | null;
  hasBottomNav?: boolean;
  onDismissNotice?: () => void;
  onClick: () => void;
}

export function GiftBoxEmblem({
  claimed = false,
  blocked = false,
  armed = false,
  className = 'h-14 w-14 sm:h-16 sm:w-16',
}: {
  claimed?: boolean;
  blocked?: boolean;
  armed?: boolean;
  className?: string;
}) {
  const boxFill = claimed ? '#10b981' : blocked ? '#64748b' : '#f59e0b';
  const boxDark = claimed ? '#065f46' : blocked ? '#334155' : '#b45309';
  const ribbonFill = claimed
    ? '#d1fae5'
    : blocked
    ? '#cbd5e1'
    : armed
    ? '#fef08a'
    : '#fde047';

  return (
    <svg
      viewBox="0 0 48 48"
      aria-hidden="true"
      className={`${className} shrink-0 drop-shadow-[0_6px_14px_rgba(245,158,11,0.45)]`}
    >
      {/* Left & Right Ribbon Bow */}
      <path
        d="M24 14 C18 4, 8 6, 11 12.5 C13 15.5, 19.5 15.5, 24 14 Z"
        fill={ribbonFill}
      />
      <path
        d="M24 14 C30 4, 40 6, 37 12.5 C35 15.5, 28.5 15.5, 24 14 Z"
        fill={ribbonFill}
      />
      <circle cx="24" cy="13.5" r="2.6" fill={boxDark} />
      {/* Gift Box Lid */}
      <rect x="6" y="14" width="36" height="8" rx="2.5" fill={boxFill} />
      {/* Gift Box Base */}
      <rect x="9" y="22" width="30" height="20" rx="3" fill={boxDark} />
      <rect x="9" y="22" width="30" height="17" rx="2.5" fill={boxFill} opacity="0.9" />
      {/* Vertical Ribbon */}
      <rect x="20.5" y="14" width="7" height="28" rx="1.2" fill={ribbonFill} />
      {/* Lid Shine */}
      <rect x="7" y="16" width="34" height="2" rx="1" fill="#fffbeb" opacity="0.38" />
    </svg>
  );
}

export function FloatingGiftBoxLogo({
  mode,
  armed = false,
  claimed = false,
  blockedReason,
  claiming = false,
  notice = null,
  hasBottomNav = false,
  onDismissNotice,
  onClick,
}: FloatingGiftBoxLogoProps) {
  const [modalOpen, setModalOpen] = useState(false);
  const isBlocked = mode === 'claim' && !claimed && Boolean(blockedReason);

  const activeToastMessage =
    !modalOpen && notice?.text
      ? notice.text
      : !modalOpen && mode === 'auth' && armed
      ? 'Đã chọn Hộp Quà! Đăng nhập Gmail hoặc Roblox để nhận quà.'
      : null;

  const isSuccessToast =
    notice?.type === 'success' || (mode === 'auth' && armed && !notice);

  return (
    <>
      <div
        className={`pointer-events-none fixed left-3 z-40 flex flex-col items-start gap-2 md:bottom-6 md:left-6 ${
          hasBottomNav ? 'bottom-[70px]' : 'bottom-4'
        }`}
      >
        {activeToastMessage && (
          <div
            role="status"
            className={`pointer-events-auto flex max-w-[260px] sm:max-w-xs items-start gap-2 rounded-xl border px-3.5 py-2.5 text-xs font-medium leading-relaxed shadow-2xl backdrop-blur-md ${
              isSuccessToast
                ? 'border-emerald-400/60 bg-[#081a18]/95 text-emerald-100'
                : 'border-amber-400/60 bg-[#0b1628]/95 text-amber-100'
            }`}
          >
            <span className="flex-1">{activeToastMessage}</span>
            <button
              type="button"
              aria-label="Đóng thông báo Hộp Quà"
              onClick={() => onDismissNotice?.()}
              className="rounded p-0.5 text-slate-400 hover:text-white cursor-pointer shrink-0"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        <button
          type="button"
          onClick={() => setModalOpen(true)}
          aria-pressed={mode === 'auth' ? armed : undefined}
          aria-label="Mở giao diện Hộp Quà"
          title="Nhấn để mở Hộp Quà"
          className={`pointer-events-auto group relative flex h-24 w-24 sm:h-28 sm:w-28 items-center justify-center rounded-2xl border p-2.5 transition-transform duration-150 hover:scale-[1.03] active:scale-[0.98] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 backdrop-blur-md ${
            claimed
              ? 'border-emerald-400/65 bg-[#071f1b]/90 shadow-[0_12px_30px_-6px_rgba(16,185,129,0.4)]'
              : isBlocked
              ? 'border-slate-600/80 bg-[#0a1322]/90 opacity-85 shadow-xl'
              : armed
              ? 'border-amber-300 bg-[#1a1306]/95 shadow-[0_0_32px_-4px_rgba(245,158,11,0.75)]'
              : 'border-amber-400/80 bg-[#0d1e36]/95 hover:border-amber-300 shadow-[0_14px_34px_-6px_rgba(245,158,11,0.48)]'
          }`}
        >
          {claiming ? (
            <Loader2 className="h-12 w-12 sm:h-14 sm:w-14 animate-spin text-amber-300" />
          ) : (
            <GiftBoxEmblem claimed={claimed} blocked={isBlocked} armed={armed} />
          )}

          {(claimed || isBlocked) && (
            <span className="absolute right-2 top-2 rounded-full bg-[#071222]/90 p-1">
              {claimed ? (
                <CheckCircle2 className="h-4 w-4 text-emerald-400" />
              ) : (
                <Lock className="h-4 w-4 text-slate-400" />
              )}
            </span>
          )}
        </button>
      </div>

      {modalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="gift-box-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
        >
          <div className="relative w-full max-w-sm rounded-2xl border border-amber-400/45 bg-[#0b1628] p-6 text-center shadow-2xl">
            <button
              type="button"
              onClick={() => setModalOpen(false)}
              aria-label="Đóng Hộp Quà"
              className="absolute right-3.5 top-3.5 rounded-lg p-1.5 text-slate-400 hover:text-white cursor-pointer"
            >
              <X className="h-5 w-5" />
            </button>

            <h2
              id="gift-box-modal-title"
              className="font-display text-lg font-extrabold text-white"
            >
              Hộp Quà Linh Thạch
            </h2>

            {/* Linh Thach Image on Top, +5 Directly Underneath */}
            <div className="my-5 flex flex-col items-center justify-center gap-2">
              <img
                src={LINH_THACH_ICON_URL}
                alt="Linh Thạch"
                referrerPolicy="no-referrer"
                className="h-24 w-24 sm:h-28 sm:w-28 object-contain drop-shadow-[0_0_18px_rgba(245,158,11,0.6)]"
              />
              <span className="font-mono text-3xl sm:text-4xl font-extrabold tabular-nums text-amber-400 drop-shadow-[0_0_10px_rgba(245,158,11,0.5)]">
                +5
              </span>
            </div>

            {mode === 'auth' ? (
              <div className="space-y-4">
                <p className="text-xs leading-relaxed text-slate-300">
                  {armed
                    ? 'Đã kích hoạt nhận Hộp Quà! Hãy đăng nhập tài khoản Gmail hoặc Roblox để nhận ngay phần thưởng.'
                    : 'Nhấn Xác Nhận bên dưới rồi đăng nhập bằng Gmail hoặc Roblox để nhận thưởng (mỗi IP & thiết bị chỉ nhận 1 lần).'}
                </p>

                <div className="flex items-center justify-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => setModalOpen(false)}
                    className="min-h-[42px] rounded-xl border border-slate-600 bg-[#071222] px-4 py-2 text-xs font-bold text-slate-200 hover:border-slate-400 cursor-pointer"
                  >
                    Đóng
                  </button>
                  <ConfirmButton
                    type="button"
                    label={armed ? 'Hủy chọn' : 'Xác Nhận'}
                    onClick={() => {
                      onClick();
                      setModalOpen(false);
                    }}
                    className="px-5 py-2 text-xs"
                  />
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                {notice?.text ? (
                  <div
                    className={`rounded-xl border px-3.5 py-2.5 text-xs font-medium leading-relaxed ${
                      notice.type === 'success'
                        ? 'border-emerald-500/50 bg-emerald-950/50 text-emerald-200'
                        : 'border-red-500/50 bg-red-950/50 text-red-200'
                    }`}
                  >
                    {notice.text}
                  </div>
                ) : claimed ? (
                  <div className="flex items-center justify-center gap-2 rounded-xl border border-emerald-500/50 bg-emerald-950/45 px-3.5 py-2.5 text-xs font-semibold text-emerald-200">
                    <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
                    <span>Tài khoản này đã nhận Hộp Quà rồi (mỗi tài khoản 1 lần).</span>
                  </div>
                ) : blockedReason ? (
                  <div className="rounded-xl border border-amber-500/50 bg-amber-950/40 px-3.5 py-2.5 text-xs leading-relaxed text-amber-200">
                    {blockedReason}
                  </div>
                ) : (
                  <p className="text-xs leading-relaxed text-slate-300">
                    Mỗi tài khoản Gmail hoặc Roblox chỉ nhận được 1 lần (khi Gmail đã nhận thì Roblox cùng IP/thiết bị sẽ không nhận được).
                  </p>
                )}

                <div className="flex items-center justify-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => setModalOpen(false)}
                    className="min-h-[42px] rounded-xl border border-slate-600 bg-[#071222] px-5 py-2 text-xs font-bold text-slate-200 hover:border-slate-400 cursor-pointer"
                  >
                    Đóng
                  </button>
                  {!claimed && !isBlocked && (
                    <ConfirmButton
                      type="button"
                      label="Nhận Quà"
                      state={claiming ? 'loading' : 'idle'}
                      disabled={claiming}
                      onClick={onClick}
                      className="px-5 py-2 text-xs"
                    />
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}
