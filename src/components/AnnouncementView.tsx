import React, { useEffect, useMemo, useState } from 'react';
import {
  Anchor,
  Bell,
  BellOff,
  CalendarClock,
  CheckCircle2,
  Clock,
  Eye,
  Pencil,
  Plus,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import type { MaintenanceConfig, UpdateAnnouncement, UserProfile } from '../types.ts';
import { FloatingGiftBoxLogo } from './GiftBoxLogoButton.tsx';
import { ConfirmButton, DeclineButton } from './TactileButtons.tsx';

interface AnnouncementViewProps {
  isAdmin: boolean;
  announcement: UpdateAnnouncement;
  maintenance: MaintenanceConfig;
  notificationsEnabled: boolean;
  notifyBusy: boolean;
  notifyNotice: string | null;
  userProfile?: UserProfile;
  claimingGiftBox?: boolean;
  giftBoxNotice?: { type: 'success' | 'error'; text: string } | null;
  onDismissGiftBoxNotice?: () => void;
  onClaimGiftBox?: () => Promise<void>;
  onUpdateAnnouncement: (next: Omit<UpdateAnnouncement, 'interestCount'>) => Promise<void>;
  onToggleInterest: (delta: 1 | -1) => Promise<void>;
  onToggleNotifications: () => Promise<void>;
  onUpdateMaintenance: (next: MaintenanceConfig) => Promise<void>;
}

function formatCountdown(msRemaining: number): string {
  const totalSec = Math.max(0, Math.floor(msRemaining / 1000));
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const hh = String(hours).padStart(2, '0');
  const mm = String(mins).padStart(2, '0');
  const ss = String(secs).padStart(2, '0');
  return days > 0 ? `${days}d ${hh}:${mm}:${ss}` : `${hh}:${mm}:${ss}`;
}

function formatReadableDateTime(value: string): string {
  if (!value) return 'Chưa đặt';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('vi-VN', {
    hour: '2-digit',
    minute: '2-digit',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
}

function toLocalInputValue(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}`;
}

export function AnnouncementView({
  isAdmin,
  announcement,
  maintenance,
  notificationsEnabled,
  notifyBusy,
  notifyNotice,
  userProfile,
  claimingGiftBox = false,
  giftBoxNotice = null,
  onDismissGiftBoxNotice,
  onClaimGiftBox,
  onUpdateAnnouncement,
  onToggleInterest,
  onToggleNotifications,
  onUpdateMaintenance,
}: AnnouncementViewProps) {
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [interested, setInterested] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('bus_interested') === '1';
    } catch {
      return false;
    }
  });
  const [interestBusy, setInterestBusy] = useState(false);

  // Direct on-web editing states
  const [editorMode, setEditorMode] = useState<'none' | 'announcement' | 'maintenance'>('none');
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [feedbackMsg, setFeedbackMsg] = useState<string | null>(null);

  // Maintenance visitor acknowledgement state
  const [maintenanceDecision, setMaintenanceDecision] = useState<'none' | 'confirmed' | 'declined'>(
    'none'
  );

  // Announcement draft fields
  const [draftTitle, setDraftTitle] = useState(announcement.title);
  const [draftVersion, setDraftVersion] = useState(announcement.version);
  const [draftDate, setDraftDate] = useState(announcement.releaseDate);
  const [draftSummary, setDraftSummary] = useState(announcement.summary);
  const [draftHighlights, setDraftHighlights] = useState<string[]>(announcement.highlights);

  // Maintenance draft fields
  const [draftMaintEnabled, setDraftMaintEnabled] = useState(maintenance.enabled);
  const [draftMaintTitle, setDraftMaintTitle] = useState(maintenance.title);
  const [draftMaintMessage, setDraftMaintMessage] = useState(maintenance.message);
  const [draftMaintStart, setDraftMaintStart] = useState(maintenance.startTime);
  const [draftMaintEnd, setDraftMaintEnd] = useState(maintenance.endTime);

  const [logoError, setLogoError] = useState(false);

  useEffect(() => {
    if (!isAdmin) {
      setEditorMode('none');
    }
  }, [isAdmin]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (editorMode !== 'announcement') {
      setDraftTitle(announcement.title);
      setDraftVersion(announcement.version);
      setDraftDate(announcement.releaseDate);
      setDraftSummary(announcement.summary);
      setDraftHighlights(announcement.highlights);
    }
  }, [announcement, editorMode]);

  useEffect(() => {
    if (editorMode !== 'maintenance') {
      setDraftMaintEnabled(maintenance.enabled);
      setDraftMaintTitle(maintenance.title);
      setDraftMaintMessage(maintenance.message);
      setDraftMaintStart(maintenance.startTime);
      setDraftMaintEnd(maintenance.endTime);
    }
  }, [maintenance, editorMode]);

  const scheduleState = useMemo(() => {
    if (!maintenance.enabled || !maintenance.startTime || !maintenance.endTime) {
      return { isActive: false, isUpcoming: false, remainingMs: 0, startsInMs: 0 };
    }
    const startMs = Date.parse(maintenance.startTime);
    const endMs = Date.parse(maintenance.endTime);
    if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs <= startMs) {
      return { isActive: false, isUpcoming: false, remainingMs: 0, startsInMs: 0 };
    }
    if (nowMs >= startMs && nowMs < endMs) {
      return { isActive: true, isUpcoming: false, remainingMs: endMs - nowMs, startsInMs: 0 };
    }
    if (nowMs < startMs) {
      return { isActive: false, isUpcoming: true, remainingMs: 0, startsInMs: startMs - nowMs };
    }
    return { isActive: false, isUpcoming: false, remainingMs: 0, startsInMs: 0 };
  }, [maintenance, nowMs]);

  const handleInterestClick = async () => {
    if (interestBusy) return;
    setInterestBusy(true);
    const nextInterested = !interested;
    try {
      await onToggleInterest(nextInterested ? 1 : -1);
      setInterested(nextInterested);
      try {
        window.localStorage.setItem('bus_interested', nextInterested ? '1' : '0');
      } catch {
        // Ignore storage errors
      }
    } finally {
      setInterestBusy(false);
    }
  };

  const openAnnouncementEditor = () => {
    setErrorMsg(null);
    setFeedbackMsg(null);
    setDraftTitle(announcement.title);
    setDraftVersion(announcement.version);
    setDraftDate(announcement.releaseDate);
    setDraftSummary(announcement.summary);
    setDraftHighlights([...announcement.highlights]);
    setEditorMode('announcement');
  };

  const openMaintenanceEditor = () => {
    setErrorMsg(null);
    setFeedbackMsg(null);
    setDraftMaintEnabled(maintenance.enabled);
    setDraftMaintTitle(maintenance.title);
    setDraftMaintMessage(maintenance.message);
    if (maintenance.startTime && maintenance.endTime) {
      setDraftMaintStart(maintenance.startTime);
      setDraftMaintEnd(maintenance.endTime);
    } else {
      const start = new Date();
      const end = new Date(start.getTime() + 60 * 60 * 1000);
      setDraftMaintStart(toLocalInputValue(start));
      setDraftMaintEnd(toLocalInputValue(end));
    }
    setEditorMode('maintenance');
  };

  const handleSaveAnnouncement = async () => {
    if (!draftTitle.trim()) {
      setErrorMsg('Tiêu đề thông báo không được để trống.');
      return;
    }
    setSaving(true);
    setErrorMsg(null);
    try {
      await onUpdateAnnouncement({
        title: draftTitle.trim(),
        version: draftVersion.trim() || 'Phiên bản mới',
        releaseDate: draftDate.trim() || new Date().toLocaleDateString('vi-VN'),
        summary: draftSummary.trim(),
        highlights: draftHighlights.map((h) => h.trim()).filter(Boolean),
      });
      setEditorMode('none');
      setFeedbackMsg('Đã cập nhật nội dung thông báo trực tiếp.');
      window.setTimeout(() => setFeedbackMsg(null), 3500);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Không thể lưu thông báo.');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveMaintenance = async () => {
    if (draftMaintEnabled) {
      if (!draftMaintStart || !draftMaintEnd) {
        setErrorMsg('Vui lòng chọn thời gian bắt đầu và kết thúc bảo trì.');
        return;
      }
      if (Date.parse(draftMaintEnd) <= Date.parse(draftMaintStart)) {
        setErrorMsg('Thời gian kết thúc phải sau thời gian bắt đầu.');
        return;
      }
    }
    setSaving(true);
    setErrorMsg(null);
    try {
      await onUpdateMaintenance({
        enabled: draftMaintEnabled,
        title: draftMaintTitle.trim() || 'Thông Báo Bảo Trì Hệ Thống',
        message: draftMaintMessage.trim(),
        startTime: draftMaintStart,
        endTime: draftMaintEnd,
      });
      setEditorMode('none');
      setMaintenanceDecision('none');
      setFeedbackMsg(
        draftMaintEnabled
          ? 'Đã lên lịch bảo trì tự động thành công.'
          : 'Đã tắt lịch bảo trì, hiển thị Thông Báo Cập Nhật.'
      );
      window.setTimeout(() => setFeedbackMsg(null), 3500);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Không thể lưu lịch bảo trì.');
    } finally {
      setSaving(false);
    }
  };

  const handleCancelOrDisableMaintenance = async () => {
    if (editorMode === 'maintenance') {
      // Turn off maintenance or discard editor
      setEditorMode('none');
      setErrorMsg(null);
      return;
    }
    setMaintenanceDecision('declined');
  };

  const applyQuickMaintenanceWindow = (minutes: number) => {
    const start = new Date();
    const end = new Date(start.getTime() + minutes * 60 * 1000);
    setDraftMaintEnabled(true);
    setDraftMaintStart(toLocalInputValue(start));
    setDraftMaintEnd(toLocalInputValue(end));
  };

  return (
    <div className="mx-auto w-full max-w-5xl px-3.5 pb-12 pt-4 sm:px-6 sm:pb-16 sm:pt-6 lg:px-8">
      {/* Centered Brand Showcase with Attached Logo */}
      <section className="relative flex flex-col items-center text-center">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute top-0 flex h-44 w-full max-w-sm items-center justify-center overflow-hidden sm:h-56"
        >
          <div className="h-40 w-40 -translate-x-8 rounded-full bg-red-600/25 blur-3xl sm:h-48 sm:w-48 sm:-translate-x-10" />
          <div className="h-40 w-40 translate-x-8 rounded-full bg-blue-500/25 blur-3xl sm:h-48 sm:w-48 sm:translate-x-10" />
        </div>
        <div className="relative mb-4 flex items-center justify-center sm:mb-5">
          {!logoError ? (
            <img
              src="/assets/aistudio/BATTLE_ULTRA_SEA_dd84808b.png"
              alt="Logo BATTLE ULTRA SEA"
              referrerPolicy="no-referrer"
              onError={() => setLogoError(true)}
              className="h-32 w-auto object-contain drop-shadow-[0_14px_30px_rgba(6,182,212,0.28)] sm:h-48"
            />
          ) : (
            <div className="flex h-32 w-56 flex-col items-center justify-center rounded-2xl border border-slate-700/60 bg-[#0d1e36] p-5 sm:h-44 sm:w-64 sm:p-6">
              <Anchor className="mb-2 h-8 w-8 text-amber-400 sm:h-10 sm:w-10" />
              <span className="font-display text-xl font-extrabold tracking-tight text-white sm:text-2xl">
                BATTLE ULTRA SEA
              </span>
            </div>
          )}
        </div>

        {/* Direct On-Web Edit Controls Bar (Visible ONLY to Owner) */}
        {isAdmin && (
          <div className="mb-5 flex w-full flex-wrap items-center justify-center gap-2.5 sm:mb-6 sm:w-auto sm:gap-3">
            <button
              type="button"
              onClick={openAnnouncementEditor}
              className={`inline-flex min-h-[44px] flex-1 sm:flex-initial items-center justify-center gap-2 rounded-lg border px-3.5 py-2 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                editorMode === 'announcement'
                  ? 'border-amber-400/70 bg-amber-400/15 text-amber-200'
                  : 'border-slate-700/80 bg-[#0d1e36] text-slate-300 hover:border-slate-500 hover:text-white'
              }`}
            >
              <Pencil className="h-3.5 w-3.5" />
              <span>Chỉnh sửa thông báo</span>
            </button>

            <button
              type="button"
              onClick={openMaintenanceEditor}
              className={`inline-flex min-h-[44px] flex-1 sm:flex-initial items-center justify-center gap-2 rounded-lg border px-3.5 py-2 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                editorMode === 'maintenance'
                  ? 'border-amber-400/70 bg-amber-400/15 text-amber-200'
                  : 'border-slate-700/80 bg-[#0d1e36] text-slate-300 hover:border-slate-500 hover:text-white'
              }`}
            >
              <CalendarClock className="h-3.5 w-3.5" />
              <span>Chỉnh &amp; Lên lịch bảo trì</span>
            </button>
          </div>
        )}

        {isAdmin && feedbackMsg && (
          <div className="mb-5 inline-flex items-center gap-2 rounded-lg border border-emerald-500/40 bg-emerald-950/60 px-4 py-2 text-xs sm:text-sm text-emerald-200">
            <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
            <span>{feedbackMsg}</span>
          </div>
        )}
      </section>

      {/* Inline Editor: Edit Update Announcement */}
      {isAdmin && editorMode === 'announcement' && (
        <section className="rounded-2xl border border-amber-400/35 bg-[#0d1e36] p-4 sm:p-8 shadow-2xl">
          <div className="mb-6 flex items-center justify-between gap-4 border-b border-slate-700/60 pb-4">
            <div>
              <h2 className="font-display text-xl font-bold text-white">
                Chỉnh Sửa Thông Báo Cập Nhật Trực Tiếp
              </h2>
              <p className="mt-1 text-sm text-slate-400">
                Thay đổi nội dung trực tiếp tại đây và nhấn Xác Nhận để lưu lên trang.
              </p>
            </div>
          </div>

          {errorMsg && (
            <div className="mb-5 rounded-xl border border-red-500/50 bg-red-950/50 px-4 py-3 text-sm text-red-200">
              {errorMsg}
            </div>
          )}

          <div className="space-y-5">
            <div>
              <label className="mb-2 block text-sm font-semibold text-slate-200">
                Tiêu đề thông báo
              </label>
              <input
                type="text"
                value={draftTitle}
                onChange={(e) => setDraftTitle(e.target.value)}
                placeholder="Nhập tiêu đề cập nhật..."
                className="w-full rounded-xl border border-slate-700 bg-[#071222] px-4 py-3 text-sm text-white placeholder-slate-500 focus:border-amber-400 focus:outline-none"
              />
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label className="mb-2 block text-sm font-semibold text-slate-200">
                  Phiên bản
                </label>
                <input
                  type="text"
                  value={draftVersion}
                  onChange={(e) => setDraftVersion(e.target.value)}
                  placeholder="Ví dụ: Phiên bản 2.4"
                  className="w-full rounded-xl border border-slate-700 bg-[#071222] px-4 py-3 text-sm text-white placeholder-slate-500 focus:border-amber-400 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-2 block text-sm font-semibold text-slate-200">
                  Ngày cập nhật
                </label>
                <input
                  type="text"
                  value={draftDate}
                  onChange={(e) => setDraftDate(e.target.value)}
                  placeholder="Ví dụ: 24/11/2026"
                  className="w-full rounded-xl border border-slate-700 bg-[#071222] px-4 py-3 text-sm text-white placeholder-slate-500 focus:border-amber-400 focus:outline-none"
                />
              </div>
            </div>

            <div>
              <label className="mb-2 block text-sm font-semibold text-slate-200">
                Tóm tắt nội dung cập nhật
              </label>
              <textarea
                rows={3}
                value={draftSummary}
                onChange={(e) => setDraftSummary(e.target.value)}
                placeholder="Mô tả ngắn gọn về bản cập nhật..."
                className="w-full rounded-xl border border-slate-700 bg-[#071222] px-4 py-3 text-sm text-white placeholder-slate-500 focus:border-amber-400 focus:outline-none"
              />
            </div>

            <div>
              <div className="mb-2 flex items-center justify-between gap-4">
                <label className="text-sm font-semibold text-slate-200">
                  Chi tiết điểm nổi bật
                </label>
                <button
                  type="button"
                  onClick={() => setDraftHighlights((prev) => [...prev, ''])}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-slate-700 bg-[#071222] px-3 py-1.5 text-xs font-semibold text-amber-300 hover:border-amber-400/60 cursor-pointer shrink-0"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Thêm dòng</span>
                </button>
              </div>
              <div className="space-y-2.5">
                {draftHighlights.map((item, idx) => (
                  <div key={idx} className="flex items-center gap-2">
                    <span className="w-6 text-right font-mono text-xs text-slate-400 tabular-nums shrink-0">
                      {String(idx + 1).padStart(2, '0')}.
                    </span>
                    <input
                      type="text"
                      value={item}
                      onChange={(e) => {
                        const val = e.target.value;
                        setDraftHighlights((prev) => prev.map((row, i) => (i === idx ? val : row)));
                      }}
                      placeholder="Nội dung tính năng / sửa lỗi..."
                      className="min-w-0 flex-1 rounded-xl border border-slate-700 bg-[#071222] px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:border-amber-400 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setDraftHighlights((prev) => prev.filter((_, i) => i !== idx))
                      }
                      aria-label="Xóa dòng"
                      className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg border border-slate-700/80 bg-[#071222] p-2.5 text-slate-400 hover:border-red-500/60 hover:text-red-400 cursor-pointer shrink-0"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 border-t border-slate-700/60 pt-5 sm:flex sm:flex-wrap sm:items-center sm:justify-end sm:gap-4">
              <DeclineButton
                label="Từ Chối"
                onClick={() => {
                  setEditorMode('none');
                  setErrorMsg(null);
                }}
                className="w-full sm:w-auto"
              />
              <ConfirmButton
                label="Xác Nhận"
                state={saving ? 'loading' : 'idle'}
                onClick={handleSaveAnnouncement}
                className="w-full sm:w-auto"
              />
            </div>
          </div>
        </section>
      )}

      {/* Inline Editor: Schedule & Edit Maintenance Notice */}
      {isAdmin && editorMode === 'maintenance' && (
        <section className="rounded-2xl border border-amber-400/35 bg-[#0d1e36] p-4 sm:p-8 shadow-2xl">
          <div className="mb-6 flex flex-wrap items-center justify-between gap-4 border-b border-slate-700/60 pb-4">
            <div>
              <h2 className="font-display text-xl font-bold text-white">
                Thiết Lập &amp; Lên Lịch Bảo Trì Tự Động
              </h2>
              <p className="mt-1 text-sm text-slate-400">
                Khi đến đúng thời gian bắt đầu, trang sẽ tự chuyển sang Thông Báo Bảo Trì và tự tắt khi hết giờ.
              </p>
            </div>
            <label className="inline-flex items-center gap-3 rounded-xl border border-slate-700 bg-[#071222] px-4 py-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={draftMaintEnabled}
                onChange={(e) => setDraftMaintEnabled(e.target.checked)}
                className="h-4 w-4 accent-amber-400"
              />
              <span className="text-sm font-semibold text-slate-100">
                {draftMaintEnabled ? 'Đang bật lịch bảo trì' : 'Đang tắt lịch bảo trì'}
              </span>
            </label>
          </div>

          {errorMsg && (
            <div className="mb-5 rounded-xl border border-red-500/50 bg-red-950/50 px-4 py-3 text-sm text-red-200">
              {errorMsg}
            </div>
          )}

          <div className="space-y-5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-medium text-slate-400">Đặt nhanh khung giờ:</span>
              <button
                type="button"
                onClick={() => applyQuickMaintenanceWindow(15)}
                className="rounded-lg border border-slate-700 bg-[#071222] px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-amber-400/60 cursor-pointer"
              >
                Ngay bây giờ (15 phút)
              </button>
              <button
                type="button"
                onClick={() => applyQuickMaintenanceWindow(60)}
                className="rounded-lg border border-slate-700 bg-[#071222] px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-amber-400/60 cursor-pointer"
              >
                Ngay bây giờ (1 giờ)
              </button>
              <button
                type="button"
                onClick={() => setDraftMaintEnabled(false)}
                className="rounded-lg border border-red-500/40 bg-red-950/30 px-3 py-1.5 text-xs font-medium text-red-200 hover:bg-red-950/60 cursor-pointer"
              >
                Tắt bảo trì ngay
              </button>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label className="mb-2 block text-sm font-semibold text-slate-200">
                  Thời gian bắt đầu bảo trì
                </label>
                <input
                  type="datetime-local"
                  value={draftMaintStart}
                  onChange={(e) => setDraftMaintStart(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-[#071222] px-4 py-3 font-mono text-sm text-white focus:border-amber-400 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-2 block text-sm font-semibold text-slate-200">
                  Thời gian tắt bảo trì (kết thúc)
                </label>
                <input
                  type="datetime-local"
                  value={draftMaintEnd}
                  onChange={(e) => setDraftMaintEnd(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-[#071222] px-4 py-3 font-mono text-sm text-white focus:border-amber-400 focus:outline-none"
                />
              </div>
            </div>

            <div>
              <label className="mb-2 block text-sm font-semibold text-slate-200">
                Tiêu đề bảng bảo trì
              </label>
              <input
                type="text"
                value={draftMaintTitle}
                onChange={(e) => setDraftMaintTitle(e.target.value)}
                placeholder="Thông Báo Bảo Trì Hệ Thống"
                className="w-full rounded-xl border border-slate-700 bg-[#071222] px-4 py-3 text-sm text-white placeholder-slate-500 focus:border-amber-400 focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-2 block text-sm font-semibold text-slate-200">
                Nội dung thông báo bảo trì
              </label>
              <textarea
                rows={3}
                value={draftMaintMessage}
                onChange={(e) => setDraftMaintMessage(e.target.value)}
                placeholder="Nhập lý do hoặc lưu ý bảo trì..."
                className="w-full rounded-xl border border-slate-700 bg-[#071222] px-4 py-3 text-sm text-white placeholder-slate-500 focus:border-amber-400 focus:outline-none"
              />
            </div>

            <div className="grid grid-cols-2 gap-3 border-t border-slate-700/60 pt-5 sm:flex sm:flex-wrap sm:items-center sm:justify-end sm:gap-4">
              <DeclineButton
                label="Từ Chối"
                onClick={handleCancelOrDisableMaintenance}
                className="w-full sm:w-auto"
              />
              <ConfirmButton
                label="Xác Nhận"
                state={saving ? 'loading' : 'idle'}
                onClick={handleSaveMaintenance}
                className="w-full sm:w-auto"
              />
            </div>
          </div>
        </section>
      )}

      {/* Main Public View: Either Active Scheduled Maintenance OR Update Announcement */}
      {editorMode === 'none' && scheduleState.isActive && (
        <section className="rounded-2xl border border-red-500/40 bg-[#0d1e36] p-4 sm:p-8 lg:p-10 shadow-2xl">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-700/60 pb-4 sm:pb-5">
            <div className="flex items-center gap-2.5 text-sm font-semibold text-amber-300">
              <ShieldAlert className="h-5 w-5 text-red-400 shrink-0" />
              <span>Đang Trong Thời Gian Bảo Trì</span>
            </div>
            <div className="flex items-center gap-2 text-xs text-slate-400 font-mono tabular-nums">
              <Clock className="h-4 w-4 text-cyan-400 shrink-0" />
              <span>Tự động mở lại sau:</span>
              <span className="font-bold text-amber-300">
                {formatCountdown(scheduleState.remainingMs)}
              </span>
            </div>
          </div>

          <div className="mt-5 sm:mt-7">
            <h1 className="font-display text-2xl font-extrabold tracking-tight text-white sm:text-4xl [text-wrap:balance]">
              {maintenance.title}
            </h1>
            <p className="mt-3 sm:mt-4 max-w-3xl text-sm sm:text-base leading-relaxed text-slate-300">
              {maintenance.message}
            </p>

            <div className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs sm:text-sm text-slate-400">
              <span>
                Bắt đầu:{' '}
                <strong className="font-mono font-semibold text-slate-200 tabular-nums">
                  {formatReadableDateTime(maintenance.startTime)}
                </strong>
              </span>
              <span aria-hidden="true" className="hidden sm:inline">·</span>
              <span>
                Dự kiến kết thúc:{' '}
                <strong className="font-mono font-semibold text-slate-200 tabular-nums">
                  {formatReadableDateTime(maintenance.endTime)}
                </strong>
              </span>
            </div>
          </div>

          {/* Maintenance Xác Nhận (Yellow) & Từ Chối (Red) + Chỉnh sửa */}
          <div className="mt-7 flex flex-col gap-4 border-t border-slate-700/60 pt-5 sm:mt-8 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:pt-6">
            <div className="text-sm text-slate-300">
              {maintenanceDecision === 'confirmed' && (
                <span className="inline-flex items-center gap-2 font-medium text-emerald-300">
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                  Bạn đã xác nhận thông tin bảo trì.
                </span>
              )}
              {maintenanceDecision === 'declined' && (
                <span className="text-slate-400">Đã bỏ qua thông báo nhắc bảo trì.</span>
              )}
            </div>

            <div className="grid grid-cols-2 gap-3 sm:flex sm:flex-wrap sm:items-center sm:gap-4">
              <DeclineButton
                label="Từ Chối"
                onClick={() => setMaintenanceDecision('declined')}
                className="w-full sm:w-auto"
              />
              <ConfirmButton
                label="Xác Nhận"
                onClick={() => setMaintenanceDecision('confirmed')}
                className="w-full sm:w-auto"
              />
            </div>
          </div>
        </section>
      )}

      {editorMode === 'none' && !scheduleState.isActive && (
        <section className="rounded-2xl border border-slate-700/60 bg-[#0d1e36] p-4 sm:p-8 lg:p-10 shadow-2xl">
          {/* Quiet upcoming maintenance notice if scheduled for the future */}
          {scheduleState.isUpcoming && (
            <div className="mb-6 flex flex-wrap items-center justify-between gap-2 border-b border-slate-700/60 pb-4 text-xs text-amber-300/90">
              <span className="inline-flex items-center gap-2">
                <CalendarClock className="h-4 w-4 shrink-0" />
                <span>
                  Lịch bảo trì sắp tới: {formatReadableDateTime(maintenance.startTime)} đến{' '}
                  {formatReadableDateTime(maintenance.endTime)}
                </span>
              </span>
              <span className="font-mono tabular-nums">
                Còn {formatCountdown(scheduleState.startsInMs)}
              </span>
            </div>
          )}

          {/* Unboxed typographic metadata (Zero-Pill Discipline) */}
          <div className="flex flex-wrap items-center gap-2 text-xs sm:text-sm font-medium text-cyan-300">
            <span>Thông Báo Cập Nhật</span>
            <span aria-hidden="true" className="text-slate-500">
              ·
            </span>
            <span className="font-mono tabular-nums text-amber-300">{announcement.version}</span>
            <span aria-hidden="true" className="text-slate-500">
              ·
            </span>
            <span className="font-mono tabular-nums text-slate-400">
              {announcement.releaseDate}
            </span>
          </div>

          <h1 className="mt-2.5 sm:mt-3 font-display text-2xl font-extrabold tracking-tight text-white sm:text-4xl [text-wrap:balance]">
            {announcement.title}
          </h1>

          <p className="mt-3 sm:mt-4 max-w-3xl text-sm sm:text-base leading-relaxed text-slate-300">
            {announcement.summary}
          </p>

          {/* Editorial Patch Notes List */}
          {announcement.highlights.length > 0 && (
            <div className="mt-6 sm:mt-8 border-t border-slate-700/60 pt-5 sm:pt-6">
              <h2 className="text-sm font-semibold text-slate-300">
                Nội dung cập nhật chi tiết
              </h2>
              <ol className="mt-3.5 sm:mt-4 space-y-3 sm:space-y-3.5">
                {announcement.highlights.map((item, idx) => (
                  <li key={idx} className="flex items-start gap-3 text-slate-200">
                    <span className="mt-0.5 font-mono text-xs sm:text-sm font-bold text-amber-400 tabular-nums shrink-0">
                      {String(idx + 1).padStart(2, '0')}.
                    </span>
                    <span className="text-sm sm:text-[15px] leading-relaxed">{item}</span>
                  </li>
                ))}
              </ol>
            </div>
          )}

          {/* Action Buttons on Update Announcement: Quan Tâm + Nhận/Tắt Thông Báo */}
          <div className="mt-7 sm:mt-9 border-t border-slate-700/60 pt-5 sm:pt-6">
            <div className="flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center justify-start gap-3">
              <button
                type="button"
                disabled={interestBusy}
                onClick={handleInterestClick}
                className={`inline-flex min-h-[44px] w-full sm:w-auto items-center justify-center gap-3 rounded-xl px-5 py-3 sm:px-6 sm:py-3.5 text-sm font-bold transition-all whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 ${
                  interested
                    ? 'border border-cyan-400/70 bg-cyan-500/20 text-cyan-200 shadow-[0_0_24px_-4px_rgba(34,211,238,0.45)]'
                    : 'border border-slate-600 bg-[#071222] text-white hover:border-cyan-400/60 hover:text-cyan-200'
                }`}
              >
                <Eye className={`h-5 w-5 ${interested ? 'text-cyan-300' : 'text-slate-300'}`} />
                <span>{interested ? 'Đã Quan Tâm' : 'Quan Tâm'}</span>
                <span className="font-mono text-xs tabular-nums text-slate-300">
                  · {announcement.interestCount}
                </span>
              </button>

              <button
                type="button"
                disabled={notifyBusy}
                onClick={onToggleNotifications}
                className={`inline-flex min-h-[44px] w-full sm:w-auto items-center justify-center gap-3 rounded-xl px-5 py-3 sm:px-6 sm:py-3.5 text-sm font-bold transition-all whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 ${
                  notificationsEnabled
                    ? 'border border-amber-400/75 bg-amber-500/20 text-amber-200 shadow-[0_0_24px_-4px_rgba(245,158,11,0.4)]'
                    : 'border border-slate-600 bg-[#071222] text-white hover:border-amber-400/60 hover:text-amber-200'
                }`}
              >
                {notificationsEnabled ? (
                  <BellOff className="h-5 w-5 text-amber-300 shrink-0" />
                ) : (
                  <Bell className="h-5 w-5 text-slate-300 shrink-0" />
                )}
                <span>{notificationsEnabled ? 'Tắt Thông Báo' : 'Nhận Thông Báo'}</span>
              </button>
            </div>

            {notifyNotice && (
              <p className="mt-3 text-xs font-medium text-amber-200/90">{notifyNotice}</p>
            )}
          </div>
        </section>
      )}
      {onClaimGiftBox && (
        <FloatingGiftBoxLogo
          mode="claim"
          claimed={Boolean(userProfile?.giftBoxClaimed)}
          blockedReason={userProfile?.giftBoxBlockedReason}
          claiming={claimingGiftBox}
          notice={giftBoxNotice}
          hasBottomNav={true}
          onDismissNotice={onDismissGiftBoxNotice}
          onClick={() => void onClaimGiftBox()}
        />
      )}
    </div>
  );
}
