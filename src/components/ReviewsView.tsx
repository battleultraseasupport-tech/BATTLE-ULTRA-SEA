import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  Loader2,
  LogIn,
  MessageSquareText,
  Send,
  Star,
  ThumbsDown,
  ThumbsUp,
  Trash2,
} from 'lucide-react';
import { apiFetch, readJsonSafe } from '../lib/http.ts';
import type { AuthUser, WebReview } from '../types.ts';
import { ConfirmButton } from './TactileButtons.tsx';
import { VerifiedBadge } from './VerifiedBadge.tsx';

interface ReviewsViewProps {
  currentUser: AuthUser | null;
  authToken: string;
  isAdmin: boolean;
  onRecoverToken?: () => Promise<string | null>;
  onRequireAuth: () => void;
  onBack: () => void;
}

const STAR_VALUES = [0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5] as const;

type ReviewFilterKey =
  | 'all'
  | 'positive'
  | 'negative'
  | '5'
  | '4.5'
  | '4'
  | '3.5'
  | '3'
  | '2.5'
  | '2'
  | '1.5'
  | '1'
  | '0.5';

function formatStarNumber(value: number): string {
  return Number.isInteger(value) ? String(value) : String(value).replace('.', ',');
}

function formatDateTimeVi(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  return new Intl.DateTimeFormat('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(ts));
}

function roleLabelVi(review: WebReview): string | null {
  if (review.isOwner) return 'Chủ sở hữu';
  if (review.authorRole === 'admin') return 'Quản trị viên';
  if (review.authorRole === 'manager') return 'Quản lý';
  if (review.authorRole === 'tester') return 'Testor';
  return null;
}

interface HalfStarRowProps {
  value: number;
  size?: 'sm' | 'md' | 'lg';
  interactive?: boolean;
  onChange?: (val: number) => void;
}

function HalfStarRow({
  value,
  size = 'md',
  interactive = false,
  onChange,
}: HalfStarRowProps) {
  const [hoverVal, setHoverVal] = useState<number | null>(null);
  const displayVal = hoverVal ?? value;

  const iconSizeClass =
    size === 'lg' ? 'h-8 w-8 sm:h-9 sm:w-9' : size === 'md' ? 'h-5 w-5' : 'h-4 w-4';
  const hitBoxClass = size === 'lg' ? 'h-11 w-10 sm:w-11' : 'h-6 w-5';

  return (
    <div
      className="inline-flex items-center gap-1"
      onMouseLeave={() => {
        if (interactive) setHoverVal(null);
      }}
      role={interactive ? 'radiogroup' : undefined}
      aria-label={interactive ? 'Chọn số sao đánh giá' : `${formatStarNumber(value)} trên 5 sao`}
    >
      {[1, 2, 3, 4, 5].map((starIndex) => {
        const halfValue = starIndex - 0.5;
        const fillPercent =
          displayVal >= starIndex ? 100 : displayVal >= halfValue ? 50 : 0;

        return (
          <div
            key={starIndex}
            className={`relative inline-flex items-center justify-center ${
              interactive ? hitBoxClass : ''
            }`}
          >
            {/* Base empty star */}
            <Star
              className={`${iconSizeClass} text-slate-600/80 fill-slate-800/70 transition-transform`}
              aria-hidden="true"
            />
            {/* Clipped gold fill overlay (0%, 50%, or 100%) */}
            <div
              className="pointer-events-none absolute inset-y-0 left-0 flex items-center overflow-hidden"
              style={{
                width: `${fillPercent}%`,
                justifyContent: 'flex-start',
              }}
              aria-hidden="true"
            >
              <div
                className={`flex items-center justify-center ${
                  interactive ? hitBoxClass : ''
                } shrink-0`}
              >
                <Star
                  className={`${iconSizeClass} shrink-0 text-amber-400 fill-amber-400 drop-shadow-[0_0_8px_rgba(251,191,36,0.35)]`}
                />
              </div>
            </div>

            {interactive && onChange && (
              <>
                <button
                  type="button"
                  aria-label={`${formatStarNumber(halfValue)} sao`}
                  onMouseEnter={() => setHoverVal(halfValue)}
                  onFocus={() => setHoverVal(halfValue)}
                  onBlur={() => setHoverVal(null)}
                  onClick={() => onChange(halfValue)}
                  className="absolute inset-y-0 left-0 w-1/2 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300 rounded-l"
                />
                <button
                  type="button"
                  aria-label={`${formatStarNumber(starIndex)} sao`}
                  onMouseEnter={() => setHoverVal(starIndex)}
                  onFocus={() => setHoverVal(starIndex)}
                  onBlur={() => setHoverVal(null)}
                  onClick={() => onChange(starIndex)}
                  className="absolute inset-y-0 right-0 w-1/2 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300 rounded-r"
                />
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function ReviewsView({
  currentUser,
  authToken,
  isAdmin,
  onRecoverToken,
  onRequireAuth,
  onBack,
}: ReviewsViewProps) {
  const [reviews, setReviews] = useState<WebReview[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [selectedRating, setSelectedRating] = useState<number>(5);
  const [comment, setComment] = useState('');
  const [submitState, setSubmitState] = useState<'idle' | 'loading' | 'success'>('idle');
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitNotice, setSubmitNotice] = useState<string | null>(null);

  const [activeFilter, setActiveFilter] = useState<ReviewFilterKey>('all');
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const fetchReviews = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await apiFetch('/api/reviews');
      const data = await readJsonSafe<{ reviews?: WebReview[]; error?: string }>(res);
      if (!res.ok) {
        throw new Error(data.error || 'Không thể tải danh sách đánh giá.');
      }
      setReviews(Array.isArray(data.reviews) ? data.reviews : []);
    } catch (err) {
      setLoadError(
        err instanceof Error ? err.message : 'Lỗi kết nối khi tải đánh giá.'
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchReviews();
  }, [fetchReviews]);

  const stats = useMemo(() => {
    const total = reviews.length;
    const sum = reviews.reduce((acc, item) => acc + item.rating, 0);
    const avg = total > 0 ? Math.round((sum / total) * 10) / 10 : 0;
    const positive = reviews.filter((r) => r.rating >= 3.5).length;
    const negative = reviews.filter((r) => r.rating <= 3).length;

    const byRating = new Map<number, number>();
    for (const val of STAR_VALUES) {
      byRating.set(val, 0);
    }
    for (const r of reviews) {
      byRating.set(r.rating, (byRating.get(r.rating) || 0) + 1);
    }

    return { total, avg, positive, negative, byRating };
  }, [reviews]);

  const filterTabs = useMemo(
    (): Array<{ key: ReviewFilterKey; label: string; count: number; tone?: 'pos' | 'neg' }> => [
      { key: 'all', label: 'Tất cả', count: stats.total },
      { key: 'positive', label: 'Tích cực', count: stats.positive, tone: 'pos' },
      { key: 'negative', label: 'Tiêu cực', count: stats.negative, tone: 'neg' },
      { key: '5', label: '5 sao', count: stats.byRating.get(5) || 0 },
      { key: '4.5', label: '4,5 sao', count: stats.byRating.get(4.5) || 0 },
      { key: '4', label: '4 sao', count: stats.byRating.get(4) || 0 },
      { key: '3.5', label: '3,5 sao', count: stats.byRating.get(3.5) || 0 },
      { key: '3', label: '3 sao', count: stats.byRating.get(3) || 0 },
      { key: '2.5', label: '2,5 sao', count: stats.byRating.get(2.5) || 0 },
      { key: '2', label: '2 sao', count: stats.byRating.get(2) || 0 },
      { key: '1.5', label: '1,5 sao', count: stats.byRating.get(1.5) || 0 },
      { key: '1', label: '1 sao', count: stats.byRating.get(1) || 0 },
      { key: '0.5', label: '0,5 sao', count: stats.byRating.get(0.5) || 0 },
    ],
    [stats]
  );

  const filteredReviews = useMemo(() => {
    if (activeFilter === 'all') return reviews;
    if (activeFilter === 'positive') return reviews.filter((r) => r.rating >= 3.5);
    if (activeFilter === 'negative') return reviews.filter((r) => r.rating <= 3);
    const targetNum = Number(activeFilter);
    return reviews.filter((r) => r.rating === targetNum);
  }, [reviews, activeFilter]);

  const handleSubmitReview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentUser) {
      onRequireAuth();
      return;
    }

    const trimmed = comment.trim();
    if (!trimmed) {
      setSubmitError('Vui lòng nhập mô tả đánh giá trước khi gửi.');
      return;
    }

    setSubmitState('loading');
    setSubmitError(null);
    setSubmitNotice(null);

    try {
      const sendPost = (tokenValue: string) =>
        apiFetch('/api/reviews', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(tokenValue ? { Authorization: `Bearer ${tokenValue}` } : {}),
          },
          body: JSON.stringify({
            rating: selectedRating,
            comment: trimmed,
          }),
        });

      let res = await sendPost(authToken);
      if (res.status === 401 && onRecoverToken) {
        const recovered = await onRecoverToken();
        if (recovered) {
          res = await sendPost(recovered);
        }
      }

      const data = await readJsonSafe<{ ok?: boolean; review?: WebReview; error?: string }>(res);
      if (!res.ok || !data.review) {
        throw new Error(data.error || 'Không thể gửi đánh giá.');
      }

      setReviews((prev) => [data.review!, ...prev]);
      setComment('');
      setSubmitState('success');
      setSubmitNotice(
        `Đã tạo mô tả đánh giá ${formatStarNumber(selectedRating)} sao bằng tài khoản ${
          currentUser.authType === 'gmail' ? 'Gmail' : 'Roblox'
        } (${currentUser.identifier}).`
      );
      window.setTimeout(() => {
        setSubmitState('idle');
      }, 1800);
    } catch (err) {
      setSubmitState('idle');
      setSubmitError(
        err instanceof Error ? err.message : 'Lỗi khi gửi đánh giá.'
      );
    }
  };

  const handleDeleteReview = async (reviewId: string) => {
    if (!currentUser || deletingId) return;
    setDeletingId(reviewId);
    try {
      const sendDelete = (tokenValue: string) =>
        apiFetch(`/api/reviews/${encodeURIComponent(reviewId)}`, {
          method: 'DELETE',
          headers: tokenValue ? { Authorization: `Bearer ${tokenValue}` } : {},
        });

      let res = await sendDelete(authToken);
      if (res.status === 401 && onRecoverToken) {
        const recovered = await onRecoverToken();
        if (recovered) {
          res = await sendDelete(recovered);
        }
      }

      const data = await readJsonSafe<{ ok?: boolean; error?: string }>(res);
      if (!res.ok) {
        throw new Error(data.error || 'Không thể xóa đánh giá.');
      }
      setReviews((prev) => prev.filter((item) => item.id !== reviewId));
    } catch (err) {
      setSubmitError(
        err instanceof Error ? err.message : 'Lỗi khi xóa đánh giá.'
      );
    } finally {
      setDeletingId(null);
    }
  };

  const isPositiveSelection = selectedRating >= 3.5;

  return (
    <div className="mx-auto w-full max-w-4xl px-3.5 pb-12 pt-4 sm:px-6 sm:pb-20 sm:pt-6">
      {/* Header */}
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-4 sm:mb-6 sm:pb-5">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-slate-700 bg-[#071222] px-3.5 py-2 text-xs font-semibold text-slate-300 transition-colors hover:border-amber-400 hover:text-white cursor-pointer"
        >
          <ArrowLeft className="h-4 w-4" />
          <span>Quay lại</span>
        </button>

        <div className="flex items-center gap-2.5">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-amber-400/50 bg-amber-400/15 text-amber-300 shadow-lg">
            <Star className="h-5 w-5 fill-amber-400/35" />
          </div>
          <div>
            <h1 className="font-display text-lg sm:text-xl font-bold text-white">
              Đánh Giá Website
            </h1>
            <p className="text-xs text-slate-400">
              Hệ thống chấm điểm từ 0,5 đến 5 sao · Liên kết tài khoản Gmail &amp; Roblox
            </p>
          </div>
        </div>
      </div>

      {/* Overview Stats Strip */}
      <section className="mb-6 rounded-2xl border border-slate-700/80 bg-[#0d1e36]/95 p-5 sm:p-6 shadow-xl">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-4">
            <div className="flex flex-col items-center justify-center rounded-2xl border border-amber-400/40 bg-[#071222] px-5 py-3 min-w-[108px]">
              <div className="font-display text-3xl sm:text-4xl font-extrabold text-amber-300 tabular-nums leading-none">
                {stats.total > 0 ? formatStarNumber(stats.avg) : '0,0'}
              </div>
              <div className="mt-1 text-[11px] font-semibold text-slate-400">
                trên 5 sao
              </div>
            </div>

            <div>
              <HalfStarRow value={stats.avg} size="md" />
              <p className="mt-1.5 text-sm font-semibold text-white tabular-nums">
                {stats.total} lượt đánh giá đã gửi
              </p>
              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-400 tabular-nums">
                <span className="inline-flex items-center gap-1 text-emerald-300">
                  <ThumbsUp className="h-3.5 w-3.5" />
                  Tích cực: {stats.positive}
                </span>
                <span aria-hidden="true" className="text-slate-600">
                  ·
                </span>
                <span className="inline-flex items-center gap-1 text-rose-300">
                  <ThumbsDown className="h-3.5 w-3.5" />
                  Tiêu cực: {stats.negative}
                </span>
              </div>
            </div>
          </div>

          <div className="text-xs text-slate-400 leading-relaxed sm:text-right">
            <p className="text-emerald-300 font-semibold">Tích cực: 3,5 sao – 5 sao</p>
            <p className="text-rose-300 font-semibold">Tiêu cực: 0,5 sao – 3 sao</p>
          </div>
        </div>
      </section>

      {/* Write a Review & Create Review Description */}
      <section className="mb-6 rounded-2xl border border-amber-500/35 bg-[#0d1e36]/95 p-5 sm:p-6 shadow-xl">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 font-display text-base sm:text-lg font-bold text-white">
            <MessageSquareText className="h-5 w-5 text-amber-400" />
            <span>Đánh Giá &amp; Tạo Mô Tả</span>
          </h2>

          {currentUser && (
            <div className="text-xs text-slate-300">
              <span>Tài khoản: </span>
              <strong className="text-white">{currentUser.identifier}</strong>
              <span aria-hidden="true" className="mx-1.5 text-slate-600">
                ·
              </span>
              <span
                className={
                  currentUser.authType === 'roblox'
                    ? 'font-semibold text-cyan-300'
                    : 'font-semibold text-emerald-300'
                }
              >
                {currentUser.authType === 'roblox'
                  ? 'Đăng nhập bằng Roblox'
                  : 'Đăng nhập bằng Gmail'}
              </span>
            </div>
          )}
        </div>

        {!currentUser ? (
          <div className="rounded-xl border border-slate-700/80 bg-[#071222]/90 p-5 text-center space-y-3">
            <p className="text-sm text-slate-200 leading-relaxed">
              Để đảm bảo minh bạch, mọi đánh giá đều hiển thị tên tài khoản{' '}
              <strong className="text-emerald-300">Gmail</strong> hoặc{' '}
              <strong className="text-cyan-300">Roblox</strong> đã đăng nhập của người gửi.
            </p>
            <button
              type="button"
              onClick={onRequireAuth}
              className="btn-tactile-gold inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl px-6 py-2.5 text-sm font-bold cursor-pointer"
            >
              <LogIn className="h-4 w-4 shrink-0" />
              <span>Đăng Nhập Gmail / Roblox Để Đánh Giá</span>
            </button>
          </div>
        ) : (
          <form onSubmit={(e) => void handleSubmitReview(e)} className="space-y-4">
            {/* Interactive Half-Star Picker */}
            <div className="rounded-xl border border-slate-700/80 bg-[#071222]/85 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-3">
                  <HalfStarRow
                    value={selectedRating}
                    size="lg"
                    interactive
                    onChange={(val) => {
                      setSelectedRating(val);
                      setSubmitError(null);
                    }}
                  />
                  <div className="flex items-center gap-2 text-sm font-bold">
                    <span className="text-amber-300 tabular-nums">
                      {formatStarNumber(selectedRating)} sao
                    </span>
                    <span aria-hidden="true" className="text-slate-600">
                      ·
                    </span>
                    <span
                      className={
                        isPositiveSelection ? 'text-emerald-300' : 'text-rose-300'
                      }
                    >
                      {isPositiveSelection ? 'Tích cực' : 'Tiêu cực'}
                    </span>
                  </div>
                </div>
                <span className="text-xs text-slate-400">
                  Chạm nửa trái / phải của ngôi sao hoặc chọn nhanh bên dưới
                </span>
              </div>

              {/* 10 exact half-star steps (0.5 -> 5) for effortless mobile tapping */}
              <div className="flex flex-wrap gap-1.5">
                {STAR_VALUES.map((val) => {
                  const isActive = selectedRating === val;
                  return (
                    <button
                      key={val}
                      type="button"
                      onClick={() => {
                        setSelectedRating(val);
                        setSubmitError(null);
                      }}
                      className={`inline-flex min-h-[36px] items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-bold tabular-nums transition-colors cursor-pointer ${
                        isActive
                          ? 'border-amber-400 bg-amber-400/20 text-amber-200 shadow-sm'
                          : 'border-slate-700 bg-[#0d1e36] text-slate-300 hover:border-amber-400/60 hover:text-white'
                      }`}
                    >
                      <Star
                        className={`h-3.5 w-3.5 ${
                          isActive
                            ? 'text-amber-300 fill-amber-300'
                            : 'text-amber-400/70'
                        }`}
                      />
                      <span>{formatStarNumber(val)}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Review Description Textarea */}
            <div>
              <div className="mb-1.5 flex items-center justify-between text-xs">
                <label
                  htmlFor="web-review-comment"
                  className="font-semibold text-slate-200"
                >
                  Mô tả đánh giá
                </label>
                <span className="text-slate-400 tabular-nums">
                  {comment.length}/1000
                </span>
              </div>
              <textarea
                id="web-review-comment"
                rows={4}
                maxLength={1000}
                value={comment}
                onChange={(e) => {
                  setComment(e.target.value);
                  if (submitError) setSubmitError(null);
                }}
                placeholder="Nhập mô tả đánh giá của bạn về trang web BATTLE ULTRA SEA..."
                className="w-full rounded-xl border border-slate-700 bg-[#071222] px-4 py-3 text-sm text-white placeholder-slate-500 focus:border-amber-400 focus:outline-none"
              />
            </div>

            {submitError && (
              <div className="rounded-xl border border-rose-500/50 bg-rose-500/15 px-4 py-2.5 text-xs font-semibold text-rose-200">
                {submitError}
              </div>
            )}

            {submitNotice && (
              <div className="rounded-xl border border-emerald-500/50 bg-emerald-500/15 px-4 py-2.5 text-xs font-semibold text-emerald-200">
                {submitNotice}
              </div>
            )}

            <div className="flex justify-end">
              <ConfirmButton
                type="submit"
                label="Gửi Đánh Giá"
                successLabel="Đã Gửi Đánh Giá"
                state={submitState}
                icon={<Send className="h-4 w-4" />}
              />
            </div>
          </form>
        )}
      </section>

      {/* Filter Categories Bar */}
      <section className="mb-4">
        <div className="mb-2.5 flex items-center justify-between gap-2">
          <h2 className="font-display text-base font-bold text-white tabular-nums">
            Mô Tả Đánh Giá ({filteredReviews.length})
          </h2>
          <button
            type="button"
            onClick={() => void fetchReviews()}
            className="text-xs font-semibold text-cyan-300 hover:text-cyan-200 cursor-pointer"
          >
            Làm mới
          </button>
        </div>

        <div className="flex overflow-x-auto no-scrollbar sm:flex-wrap gap-2 pb-1">
          {filterTabs.map((tab) => {
            const isSelected = activeFilter === tab.key;
            let activeStyle =
              'border-amber-400 bg-amber-400/20 text-amber-200';
            if (tab.tone === 'pos') {
              activeStyle = 'border-emerald-400 bg-emerald-500/20 text-emerald-200';
            } else if (tab.tone === 'neg') {
              activeStyle = 'border-rose-400 bg-rose-500/20 text-rose-200';
            }

            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => setActiveFilter(tab.key)}
                className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-bold whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                  isSelected
                    ? activeStyle
                    : 'border-slate-700/80 bg-[#0d1e36] text-slate-300 hover:border-slate-500 hover:text-white'
                }`}
              >
                <span>{tab.label}</span>
                <span className="text-[11px] opacity-80 tabular-nums">
                  ({tab.count})
                </span>
              </button>
            );
          })}
        </div>
      </section>

      {/* Reviews List */}
      {loading ? (
        <div className="flex min-h-[200px] flex-col items-center justify-center gap-3 rounded-2xl border border-slate-800 bg-[#0d1e36]/60 p-8 text-slate-400">
          <Loader2 className="h-7 w-7 animate-spin text-amber-400" />
          <span className="text-sm">Đang tải các đánh giá...</span>
        </div>
      ) : loadError ? (
        <div className="rounded-2xl border border-rose-500/40 bg-[#0d1e36] p-6 text-center space-y-3">
          <p className="text-sm text-rose-200">{loadError}</p>
          <button
            type="button"
            onClick={() => void fetchReviews()}
            className="min-h-[40px] rounded-xl border border-slate-600 bg-[#071222] px-4 py-2 text-xs font-bold text-white hover:border-amber-400 cursor-pointer"
          >
            Thử lại
          </button>
        </div>
      ) : filteredReviews.length === 0 ? (
        <div className="rounded-2xl border border-slate-800 bg-[#0d1e36]/60 p-8 text-center text-sm text-slate-400">
          Chưa có đánh giá nào thuộc mục{' '}
          <strong className="text-slate-200">
            {filterTabs.find((t) => t.key === activeFilter)?.label}
          </strong>
          .
        </div>
      ) : (
        <div className="space-y-3">
          {filteredReviews.map((item) => {
            const isPositive = item.rating >= 3.5;
            const roleText = roleLabelVi(item);
            const canDelete = Boolean(
              currentUser &&
                (isAdmin ||
                  (currentUser.authType === item.authorAuthType &&
                    currentUser.identifier.toLowerCase() ===
                      item.authorIdentifier.toLowerCase()))
            );

            return (
              <article
                key={item.id}
                className="rounded-2xl border border-slate-700/80 bg-[#0d1e36]/90 p-4 sm:p-5 shadow-lg"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
                      <span className="font-bold text-white break-all">
                        {item.authorIdentifier}
                      </span>
                      {item.authorVerified && <VerifiedBadge size="sm" />}
                      <span aria-hidden="true" className="text-slate-600">
                        ·
                      </span>
                      <span
                        className={`text-xs font-semibold ${
                          item.authorAuthType === 'roblox'
                            ? 'text-cyan-300'
                            : 'text-emerald-300'
                        }`}
                      >
                        {item.authorAuthType === 'roblox'
                          ? 'Đăng nhập bằng Roblox'
                          : 'Đăng nhập bằng Gmail'}
                      </span>
                      {roleText && (
                        <>
                          <span aria-hidden="true" className="text-slate-600">
                            ·
                          </span>
                          <span className="text-xs font-semibold text-amber-300">
                            {roleText}
                          </span>
                        </>
                      )}
                    </div>

                    <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs">
                      <HalfStarRow value={item.rating} size="sm" />
                      <span className="font-bold text-amber-300 tabular-nums">
                        {formatStarNumber(item.rating)} sao
                      </span>
                      <span aria-hidden="true" className="text-slate-600">
                        ·
                      </span>
                      <span
                        className={`font-semibold ${
                          isPositive ? 'text-emerald-300' : 'text-rose-300'
                        }`}
                      >
                        {isPositive ? 'Tích cực' : 'Tiêu cực'}
                      </span>
                      {item.createdAt && (
                        <>
                          <span aria-hidden="true" className="text-slate-600">
                            ·
                          </span>
                          <time
                            dateTime={item.createdAt}
                            className="text-slate-400 tabular-nums"
                          >
                            {formatDateTimeVi(item.createdAt)}
                          </time>
                        </>
                      )}
                    </div>
                  </div>

                  {canDelete && (
                    <button
                      type="button"
                      onClick={() => void handleDeleteReview(item.id)}
                      disabled={deletingId === item.id}
                      title="Xóa đánh giá"
                      aria-label="Xóa đánh giá"
                      className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg border border-slate-700 bg-[#071222] px-2.5 text-slate-400 transition-colors hover:border-rose-400/70 hover:text-rose-300 cursor-pointer disabled:opacity-50"
                    >
                      {deletingId === item.id ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Trash2 className="h-4 w-4" />
                      )}
                    </button>
                  )}
                </div>

                <div className="mt-3 rounded-xl border border-slate-700/60 bg-[#071222]/70 px-3.5 py-2.5">
                  <div className="mb-1 text-[11px] font-semibold text-slate-400">
                    Mô tả đánh giá
                  </div>
                  <p className="text-sm leading-relaxed text-slate-200 whitespace-pre-wrap break-words">
                    {item.comment}
                  </p>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
