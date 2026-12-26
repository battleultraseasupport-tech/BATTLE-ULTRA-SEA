import React, { useState } from 'react';
import { CheckCircle2, Loader2, Lock, RotateCcw, Star } from 'lucide-react';
import { apiFetch, readJsonSafe } from '../lib/http.ts';

interface SupportChatRatingBarProps {
  ticketCode: string;
  verifiedGmail?: string;
  ratingToken: string;
  emailDispatched?: boolean;
  smtpConfigured?: boolean;
  onResetChat: () => void;
  onBack?: () => void;
  backLabel?: string;
}

const RATING_LABELS: Record<number, string> = {
  1: 'Rất tệ',
  2: 'Chưa hài lòng',
  3: 'Bình thường',
  4: 'Hài lòng',
  5: 'Rất hài lòng',
};

export function SupportChatRatingBar({
  ticketCode,
  verifiedGmail,
  ratingToken,
  emailDispatched = true,
  smtpConfigured = true,
  onResetChat,
  onBack,
  backLabel = 'Quay lại biểu mẫu',
}: SupportChatRatingBarProps) {
  const [rating, setRating] = useState<number>(0);
  const [hovered, setHovered] = useState<number>(0);
  const [comment, setComment] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submittedRating, setSubmittedRating] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const activeStar = hovered || rating;

  const handleSubmit = async () => {
    if (rating < 1 || rating > 5) {
      setError('Vui lòng chọn từ 1 đến 5 sao để đánh giá.');
      return;
    }
    if (!ratingToken || submitting || submittedRating !== null) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await apiFetch('/api/support/ai-rate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ratingToken,
          rating,
          comment: comment.trim(),
        }),
      });
      const data = await readJsonSafe<{ ok?: boolean; error?: string; rating?: number }>(res);
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'Không thể gửi đánh giá lúc này.');
      }
      setSubmittedRating(data.rating || rating);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Lỗi gửi đánh giá.');
    } finally {
      setSubmitting(false);
    }
  };

  if (submittedRating !== null) {
    return (
      <div className="rounded-xl border border-emerald-500/45 bg-emerald-950/35 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-emerald-200">
            <CheckCircle2 className="h-5 w-5 text-emerald-400 shrink-0" />
            <div>
              <div className="text-sm font-extrabold text-white">
                Cảm ơn bạn đã đánh giá {submittedRating}/5 sao!
              </div>
              <div className="text-[11px] text-emerald-200/90">
                Khung chat đã đóng · Phiếu hỗ trợ{' '}
                <span className="font-mono font-bold text-white">{ticketCode}</span> đã được ghi nhận
                {verifiedGmail ? ` (${verifiedGmail})` : ''}.
              </div>
            </div>
          </div>
          <div className="flex items-center gap-0.5" aria-label={`Đã đánh giá ${submittedRating} sao`}>
            {[1, 2, 3, 4, 5].map((star) => (
              <Star
                key={star}
                className={`h-4 w-4 ${
                  star <= submittedRating
                    ? 'fill-amber-400 text-amber-400'
                    : 'text-slate-600'
                }`}
              />
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-emerald-500/25">
          <button
            type="button"
            onClick={onResetChat}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-cyan-400/50 bg-cyan-500/15 px-3.5 py-1.5 text-xs font-bold text-cyan-200 hover:bg-cyan-500/25 cursor-pointer"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>Bắt đầu phiên hỗ trợ mới</span>
          </button>
          {onBack && (
            <button
              type="button"
              onClick={onBack}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-600 bg-[#071222] px-3.5 py-1.5 text-xs font-semibold text-slate-200 hover:border-slate-400 hover:text-white cursor-pointer"
            >
              <span>{backLabel}</span>
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-amber-400/45 bg-[#071222] p-4 space-y-3 shadow-inner">
      {/* Locked composer banner */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2.5">
        <div className="flex items-center gap-2 text-xs text-slate-200">
          <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-700 bg-[#0d1e36] text-amber-300 shrink-0">
            <Lock className="h-3.5 w-3.5" />
          </span>
          <div>
            <div className="font-bold text-white">
              Khung nhập chat đã khóa · Phiếu{' '}
              <span className="font-mono text-emerald-300">{ticketCode}</span>{' '}
              {emailDispatched ? 'đã gửi đến Gmail' : smtpConfigured ? 'đã lưu trên hệ thống' : 'đã tạo (chưa bật SMTP)'}
            </div>
            <div className="text-[11px] text-slate-400">
              {verifiedGmail
                ? `Mọi cập nhật tiếp theo sẽ được gửi về Gmail ${verifiedGmail}.`
                : 'Phiên hỗ trợ AI đã hoàn tất và đóng lại.'}
            </div>
          </div>
        </div>
      </div>

      {/* Inline rating prompt (replaces text input composer) */}
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-semibold text-slate-200">
            Bạn đánh giá cuộc hỗ trợ AI này thế nào?
          </span>
          <span className="text-xs font-bold text-amber-300 min-h-[16px]">
            {activeStar > 0 ? `${activeStar}/5 · ${RATING_LABELS[activeStar]}` : 'Chọn số sao'}
          </span>
        </div>

        <div
          className="flex items-center justify-center gap-2 rounded-lg border border-slate-800 bg-[#0b192d]/80 py-2.5"
          onMouseLeave={() => setHovered(0)}
          role="radiogroup"
          aria-label="Đánh giá mức độ hài lòng hỗ trợ AI"
        >
          {[1, 2, 3, 4, 5].map((star) => {
            const filled = star <= activeStar;
            return (
              <button
                key={star}
                type="button"
                role="radio"
                aria-checked={rating === star}
                aria-label={`${star} sao - ${RATING_LABELS[star]}`}
                onMouseEnter={() => setHovered(star)}
                onClick={() => {
                  setRating(star);
                  setError(null);
                }}
                className="p-1.5 rounded-lg transition-transform hover:scale-110 focus:outline-none focus:ring-2 focus:ring-amber-400/70 cursor-pointer"
              >
                <Star
                  className={`h-7 w-7 transition-colors ${
                    filled
                      ? 'fill-amber-400 text-amber-400 drop-shadow-[0_0_8px_rgba(251,191,36,0.45)]'
                      : 'text-slate-600 hover:text-amber-300/70'
                  }`}
                />
              </button>
            );
          })}
        </div>

        {error && (
          <div className="rounded-lg border border-red-500/40 bg-red-950/40 px-3 py-2 text-xs text-red-200">
            {error}
          </div>
        )}

        <div className="flex flex-col sm:flex-row gap-2">
          <input
            type="text"
            maxLength={400}
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && rating >= 1) {
                e.preventDefault();
                void handleSubmit();
              }
            }}
            placeholder="Góp ý ngắn về trải nghiệm hỗ trợ (không bắt buộc)..."
            className="min-w-0 flex-1 rounded-xl border border-slate-700 bg-[#0d1e36] px-3.5 py-2.5 text-xs sm:text-sm text-white placeholder-slate-500 focus:border-amber-400 focus:outline-none"
          />
          <button
            type="button"
            disabled={submitting || rating < 1}
            onClick={() => void handleSubmit()}
            className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl bg-amber-400 px-5 py-2.5 text-xs font-extrabold text-slate-950 hover:bg-amber-300 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer shrink-0 transition-colors"
          >
            {submitting ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Star className="h-4 w-4 fill-slate-950" />
            )}
            <span>{submitting ? 'Đang gửi...' : 'Gửi đánh giá'}</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px] text-slate-400">
          <span>Không thể gửi thêm tin nhắn trong phiên này.</span>
          <button
            type="button"
            onClick={onResetChat}
            className="font-semibold text-cyan-300 hover:text-cyan-200 underline underline-offset-2 cursor-pointer"
          >
            Mở cuộc trò chuyện mới
          </button>
        </div>
      </div>
    </div>
  );
}
