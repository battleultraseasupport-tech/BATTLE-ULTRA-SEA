import React from 'react';
import { Check, Loader2, X } from 'lucide-react';

interface ConfirmButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  label?: string;
  successLabel?: string;
  state?: 'idle' | 'loading' | 'success';
  icon?: React.ReactNode;
}

export function ConfirmButton({
  label = 'Xác Nhận',
  successLabel = 'Thành Công',
  state = 'idle',
  icon,
  className = '',
  disabled,
  ...rest
}: ConfirmButtonProps) {
  const isSuccess = state === 'success';
  const isLoading = state === 'loading';

  return (
    <button
      type="button"
      disabled={disabled || isLoading || isSuccess}
      className={`${
        isSuccess ? 'btn-tactile-green' : 'btn-tactile-gold'
      } inline-flex items-center justify-center gap-2 rounded-xl px-6 py-3 text-sm font-bold tracking-wide whitespace-nowrap shrink-0 cursor-pointer disabled:cursor-not-allowed disabled:opacity-75 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300 focus-visible:ring-offset-2 focus-visible:ring-offset-[#06101e] ${className}`}
      {...rest}
    >
      {isLoading ? (
        <>
          <Loader2 className="h-4 w-4 animate-spin" />
          <span>Đang xử lý...</span>
        </>
      ) : isSuccess ? (
        <>
          <Check className="h-4 w-4 stroke-[3]" />
          <span>{successLabel}</span>
        </>
      ) : (
        <>
          {icon ?? <Check className="h-4 w-4 stroke-[2.5]" />}
          <span>{label}</span>
        </>
      )}
    </button>
  );
}

interface DeclineButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  label?: string;
  icon?: React.ReactNode;
}

export function DeclineButton({
  label = 'Từ Chối',
  icon,
  className = '',
  ...rest
}: DeclineButtonProps) {
  return (
    <button
      type="button"
      className={`btn-tactile-red inline-flex items-center justify-center gap-2 rounded-xl px-6 py-3 text-sm font-bold tracking-wide whitespace-nowrap shrink-0 cursor-pointer disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-300 focus-visible:ring-offset-2 focus-visible:ring-offset-[#06101e] ${className}`}
      {...rest}
    >
      {icon ?? <X className="h-4 w-4 stroke-[2.5]" />}
      <span>{label}</span>
    </button>
  );
}
