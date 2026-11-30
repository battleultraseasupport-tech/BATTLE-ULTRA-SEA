import React from 'react';

export const TICH_XANH_BADGE_URL = '/assets/aistudio/t_ch_xanh_97c044b7.png';

interface VerifiedBadgeProps {
  size?: 'sm' | 'md' | 'lg';
  showLabel?: boolean;
  className?: string;
}

export function VerifiedBadge({
  size = 'md',
  showLabel = false,
  className = '',
}: VerifiedBadgeProps) {
  const imgSizeClass =
    size === 'lg'
      ? 'h-12 w-12 sm:h-14 sm:w-14'
      : size === 'sm'
      ? 'h-6 w-6 sm:h-7 sm:w-7'
      : 'h-8 w-8 sm:h-10 sm:w-10';

  return (
    <span
      className={`inline-flex items-center gap-1.5 shrink-0 ${className}`}
      title="Đã Được Cấp Huy Hiệu Tích Xanh Battle Ultra Sea"
    >
      <img
        src={TICH_XANH_BADGE_URL}
        alt="Huy Hiệu Tích Xanh Battle Ultra Sea"
        className={`${imgSizeClass} object-contain shrink-0 drop-shadow-[0_0_8px_rgba(56,189,248,0.6)] select-none`}
      />
      {showLabel && (
        <span className="inline-flex items-center rounded-md border border-sky-400/50 bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-bold text-sky-200 whitespace-nowrap">
          Tích Xanh
        </span>
      )}
    </span>
  );
}
