import React, { useEffect, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  Eraser,
  Gift,
  Pencil,
  Trash2,
} from 'lucide-react';
import type { GiftCodeRow } from '../types.ts';
import { ConfirmButton, DeclineButton } from './TactileButtons.tsx';

const CODES_BOARD_IMAGE =
  '/assets/aistudio/1795606969429_787463677428063277_5797942005615631798_03c2d67cdf9cf59e90b6c88bdc17923d_c8ba386e.jpg';

const ROW_COUNT = 10;

// Measured exact vertical center (%) of each of the 10 bar rows in the 1672x941 image
const ROW_CENTERS_PCT = [43.9, 49.4, 54.8, 60.25, 65.8, 71.15, 76.6, 81.95, 87.3, 92.6];
const BAR_HEIGHT_PCT = 3.4;

const COLUMNS: Array<{
  key: keyof GiftCodeRow;
  label: string;
  leftPct: number;
  widthPct: number;
  textColorClass: string;
  focusBorderClass: string;
  placeholder: string;
}> = [
  {
    key: 'code',
    label: 'CODE',
    leftPct: 7.3,
    widthPct: 25.3,
    textColorClass: 'font-mono uppercase tracking-wider text-white',
    focusBorderClass: 'border-red-400/75 focus:border-red-300',
    placeholder: 'Nhập code...',
  },
  {
    key: 'reward',
    label: 'PHẦN THƯỞNG',
    leftPct: 37.3,
    widthPct: 25.4,
    textColorClass: 'font-semibold text-amber-100',
    focusBorderClass: 'border-amber-400/75 focus:border-amber-300',
    placeholder: 'Nhập phần thưởng...',
  },
  {
    key: 'duration',
    label: 'THỜI GIAN',
    leftPct: 67.3,
    widthPct: 25.5,
    textColorClass: 'font-medium text-cyan-100',
    focusBorderClass: 'border-cyan-400/75 focus:border-cyan-300',
    placeholder: 'Nhập thời gian...',
  },
];

function padRows(rows: GiftCodeRow[]): GiftCodeRow[] {
  return Array.from({ length: ROW_COUNT }, (_, i) => ({
    code: rows[i]?.code ?? '',
    reward: rows[i]?.reward ?? '',
    duration: rows[i]?.duration ?? '',
  }));
}

interface CodesViewProps {
  isAdmin: boolean;
  codes: GiftCodeRow[];
  onUpdateCodes: (nextCodes: GiftCodeRow[]) => Promise<void>;
}

export function CodesView({ isAdmin, codes, onUpdateCodes }: CodesViewProps) {
  const [isEditing, setIsEditing] = useState(false);
  const [draftRows, setDraftRows] = useState<GiftCodeRow[]>(() => padRows(codes));
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [feedbackMsg, setFeedbackMsg] = useState<string | null>(null);
  const [copiedRow, setCopiedRow] = useState<number | null>(null);
  const [imageFailed, setImageFailed] = useState(false);

  useEffect(() => {
    if (!isAdmin) {
      setIsEditing(false);
    }
  }, [isAdmin]);

  useEffect(() => {
    if (!isEditing) {
      setDraftRows(padRows(codes));
    }
  }, [codes, isEditing]);

  const activeRows = isEditing ? draftRows : padRows(codes);

  const handleCellChange = (rowIdx: number, key: keyof GiftCodeRow, value: string) => {
    setDraftRows((prev) =>
      prev.map((row, idx) => (idx === rowIdx ? { ...row, [key]: value } : row))
    );
  };

  const handleClearRow = (rowIdx: number) => {
    setDraftRows((prev) =>
      prev.map((row, idx) =>
        idx === rowIdx ? { code: '', reward: '', duration: '' } : row
      )
    );
  };

  const handleClearAll = () => {
    setDraftRows(padRows([]));
  };

  const handleSave = async () => {
    setSaving(true);
    setErrorMsg(null);
    try {
      await onUpdateCodes(draftRows);
      setIsEditing(false);
      setFeedbackMsg('Đã lưu chữ vào 30 ô bảng Code thành công.');
      window.setTimeout(() => setFeedbackMsg(null), 3500);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Không thể lưu bảng Code.');
    } finally {
      setSaving(false);
    }
  };

  const handleCopyCode = async (rowIdx: number, codeText: string) => {
    const trimmed = codeText.trim();
    if (!trimmed || isEditing) return;
    try {
      await navigator.clipboard.writeText(trimmed);
      setCopiedRow(rowIdx);
      window.setTimeout(() => {
        setCopiedRow((prev) => (prev === rowIdx ? null : prev));
      }, 2000);
    } catch {
      // Clipboard may be blocked in some contexts
    }
  };

  return (
    <div className="mx-auto w-full max-w-6xl px-3.5 pb-12 pt-4 sm:px-6 sm:pb-16 sm:pt-6 lg:px-8">
      {/* Top header controls */}
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3 sm:gap-4">
        <div>
          <h1 className="font-display text-2xl font-extrabold tracking-tight text-white sm:text-3xl">
            Nhận Code Mới
          </h1>
          <p className="mt-1 text-xs sm:text-sm text-slate-300">
            Bấm trực tiếp vào mã CODE để sao chép nhanh vào game.
          </p>
        </div>

        {isAdmin && (
          <div className="flex w-full sm:w-auto flex-wrap items-center gap-2.5 sm:gap-3">
            {!isEditing ? (
              <button
                type="button"
                onClick={() => {
                  setErrorMsg(null);
                  setFeedbackMsg(null);
                  setDraftRows(padRows(codes));
                  setIsEditing(true);
                }}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-amber-400/70 bg-amber-400/15 px-4 py-2.5 text-xs font-bold text-amber-200 transition-colors hover:bg-amber-400/25 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Pencil className="h-4 w-4 shrink-0" />
                <span>Thêm Code</span>
              </button>
            ) : (
              <div className="flex w-full sm:w-auto flex-wrap items-center gap-2 sm:gap-2.5">
                <button
                  type="button"
                  onClick={handleClearAll}
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-red-500/50 bg-red-950/40 px-3.5 py-2.5 text-xs font-bold text-red-200 hover:bg-red-950/70 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Eraser className="h-3.5 w-3.5" />
                  <span>Xóa Trống 30 Ô</span>
                </button>
                <DeclineButton
                  label="Từ Chối"
                  className="!px-4 !py-2.5 !text-xs min-h-[44px]"
                  onClick={() => {
                    setDraftRows(padRows(codes));
                    setIsEditing(false);
                    setErrorMsg(null);
                  }}
                />
                <ConfirmButton
                  label="Xác Nhận"
                  state={saving ? 'loading' : 'idle'}
                  className="!px-4 !py-2.5 !text-xs min-h-[44px]"
                  onClick={handleSave}
                />
              </div>
            )}
          </div>
        )}
      </div>

      {copiedRow !== null && activeRows[copiedRow]?.code && (
        <div className="mb-4 inline-flex items-center gap-2 rounded-xl border border-emerald-400/50 bg-emerald-950/70 px-4 py-2 text-sm font-semibold text-emerald-200">
          <Check className="h-4 w-4 text-emerald-400 shrink-0" />
          <span>Đã sao chép code: {activeRows[copiedRow].code}</span>
        </div>
      )}

      {feedbackMsg && (
        <div className="mb-4 inline-flex items-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-950/60 px-4 py-2 text-sm text-emerald-200">
          <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
          <span>{feedbackMsg}</span>
        </div>
      )}

      {errorMsg && (
        <div className="mb-4 rounded-xl border border-red-500/50 bg-red-950/60 px-4 py-3 text-sm text-red-200">
          {errorMsg}
        </div>
      )}

      {/* Visual Code Board matching exact 1672x941 attached image with 30 bar overlays */}
      <section className="overflow-hidden rounded-2xl border border-slate-700/70 bg-[#050b16] shadow-2xl">
        <div className="relative w-full aspect-[1672/941] [container-type:inline-size] select-none">
          {!imageFailed ? (
            <img
              src={CODES_BOARD_IMAGE}
              alt="Bảng Nhận Code Mới BATTLE ULTRA SEA"
              referrerPolicy="no-referrer"
              onError={() => setImageFailed(true)}
              className="h-full w-full object-cover"
            />
          ) : (
            <div className="flex h-full w-full flex-col items-center justify-center bg-gradient-to-br from-[#1f0a0c] via-[#091324] to-[#081c3a] p-6 text-center">
              <Gift className="mb-3 h-10 w-10 text-amber-400" />
              <span className="font-display text-xl font-bold text-white">
                BATTLE ULTRA SEA - BẢNG CODE
              </span>
            </div>
          )}

          {/* 30 Exact Overlay Bars (10 rows x 3 columns) */}
          {ROW_CENTERS_PCT.map((centerPct, rowIdx) => {
            const topPct = centerPct - BAR_HEIGHT_PCT / 2;
            const rowData = activeRows[rowIdx];

            return COLUMNS.map((col) => {
              const cellValue = rowData[col.key];
              const isCodeCol = col.key === 'code';
              const isCopied = isCodeCol && copiedRow === rowIdx;

              return (
                <div
                  key={`${rowIdx}-${col.key}`}
                  style={{
                    top: `${topPct}%`,
                    height: `${BAR_HEIGHT_PCT}%`,
                    left: `${col.leftPct}%`,
                    width: `${col.widthPct}%`,
                  }}
                  className="absolute flex items-center justify-center px-[0.6cqw]"
                >
                  {isEditing ? (
                    <input
                      type="text"
                      value={cellValue}
                      maxLength={col.key === 'reward' ? 80 : 60}
                      onChange={(e) => handleCellChange(rowIdx, col.key, e.target.value)}
                      placeholder={`${col.label} ${rowIdx + 1}`}
                      aria-label={`${col.label} hàng ${rowIdx + 1}`}
                      className={`code-cell-input h-full w-full rounded bg-black/45 px-1.5 text-center text-[clamp(7px,1.22cqw,15px)] leading-none outline-none border ${col.focusBorderClass} ${col.textColorClass} placeholder-slate-400/70`}
                    />
                  ) : isCodeCol && cellValue.trim() ? (
                    <button
                      type="button"
                      onClick={() => handleCopyCode(rowIdx, cellValue)}
                      title={`Nhấn để sao chép ${cellValue}`}
                      className={`group flex h-full w-full items-center justify-center gap-1 rounded px-1 text-center text-[clamp(7px,1.28cqw,16px)] leading-none transition-colors cursor-pointer hover:bg-white/10 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-red-400 ${col.textColorClass}`}
                    >
                      <span className="truncate drop-shadow-[0_1px_2px_rgba(0,0,0,0.95)]">
                        {cellValue}
                      </span>
                      {isCopied ? (
                        <Check className="h-[1.15cqw] w-[1.15cqw] min-h-[10px] min-w-[10px] text-emerald-400 shrink-0" />
                      ) : (
                        <Copy className="h-[1.05cqw] w-[1.05cqw] min-h-[9px] min-w-[9px] opacity-0 transition-opacity group-hover:opacity-80 text-slate-200 shrink-0" />
                      )}
                    </button>
                  ) : (
                    <span
                      className={`block w-full truncate text-center text-[clamp(7px,1.26cqw,15px)] leading-none drop-shadow-[0_1px_2px_rgba(0,0,0,0.95)] ${col.textColorClass}`}
                    >
                      {cellValue}
                    </span>
                  )}
                </div>
              );
            });
          })}
        </div>
      </section>

      {/* Mobile Touch-Friendly Code List (shown on small screens when not editing) */}
      {!isEditing && (
        <section className="mt-4 space-y-2.5 md:hidden">
          {activeRows.every((r) => !r.code.trim() && !r.reward.trim() && !r.duration.trim()) ? (
            <div className="rounded-2xl border border-slate-700/60 bg-[#0d1e36] p-6 text-center text-xs text-slate-400">
              Hiện chưa có mã code mới nào được đăng tải.
            </div>
          ) : (
            activeRows.map((row, rowIdx) => {
              if (!row.code.trim() && !row.reward.trim() && !row.duration.trim()) {
                return null;
              }
              const isCopied = copiedRow === rowIdx;
              return (
                <div
                  key={rowIdx}
                  className="flex items-center justify-between gap-3 rounded-2xl border border-slate-700/75 bg-[#0d1e36] p-3.5 shadow-lg"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-[11px] font-bold text-slate-400 tabular-nums">
                        #{String(rowIdx + 1).padStart(2, '0')}
                      </span>
                      <span className="truncate font-mono text-sm font-extrabold uppercase tracking-wider text-white">
                        {row.code || '—'}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                      {row.reward && (
                        <span className="font-semibold text-amber-200">{row.reward}</span>
                      )}
                      {row.reward && row.duration && (
                        <span aria-hidden="true" className="text-slate-500">
                          ·
                        </span>
                      )}
                      {row.duration && (
                        <span className="text-cyan-200">{row.duration}</span>
                      )}
                    </div>
                  </div>

                  {row.code.trim() && (
                    <button
                      type="button"
                      onClick={() => handleCopyCode(rowIdx, row.code)}
                      className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-bold shrink-0 cursor-pointer transition-colors ${
                        isCopied
                          ? 'border-emerald-400/70 bg-emerald-500/20 text-emerald-200'
                          : 'border-red-400/60 bg-red-500/15 text-red-100 hover:bg-red-500/25'
                      }`}
                    >
                      {isCopied ? (
                        <>
                          <Check className="h-4 w-4 text-emerald-400 shrink-0" />
                          <span>Đã chép</span>
                        </>
                      ) : (
                        <>
                          <Copy className="h-4 w-4 shrink-0" />
                          <span>Chép</span>
                        </>
                      )}
                    </button>
                  )}
                </div>
              );
            })
          )}
        </section>
      )}

      {/* Owner-only synchronized 10-row quick editor below the image */}
      {isAdmin && isEditing && (
        <section className="mt-6 rounded-2xl border border-amber-400/35 bg-[#0d1e36] p-4 sm:p-6 shadow-2xl">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-slate-700/60 pb-3">
            <div>
              <h2 className="font-display text-lg font-bold text-white">
                Nhập Nhanh 10 Hàng · 30 Ô Thanh Đen
              </h2>
              <p className="mt-0.5 text-xs text-slate-400">
                Bạn có thể gõ trực tiếp lên 30 thanh đen trên ảnh hoặc nhập ở bảng dưới đây, chữ sẽ tự căn vừa khít trong từng ô.
              </p>
            </div>
          </div>

          <div className="space-y-2.5">
            {draftRows.map((row, rowIdx) => (
              <div
                key={rowIdx}
                className="grid grid-cols-1 items-center gap-2 rounded-xl border border-slate-700/60 bg-[#071222] p-2.5 sm:grid-cols-[44px_1fr_1fr_1fr_auto]"
              >
                <span className="font-mono text-xs font-bold text-slate-400 tabular-nums text-center">
                  #{String(rowIdx + 1).padStart(2, '0')}
                </span>
                <input
                  type="text"
                  value={row.code}
                  maxLength={60}
                  onChange={(e) => handleCellChange(rowIdx, 'code', e.target.value)}
                  placeholder={`Code hàng ${rowIdx + 1}`}
                  className="w-full rounded-lg border border-red-500/35 bg-[#0b1628] px-3 py-2 font-mono text-xs font-bold uppercase text-white placeholder-slate-500 focus:border-red-400 focus:outline-none"
                />
                <input
                  type="text"
                  value={row.reward}
                  maxLength={80}
                  onChange={(e) => handleCellChange(rowIdx, 'reward', e.target.value)}
                  placeholder={`Phần thưởng hàng ${rowIdx + 1}`}
                  className="w-full rounded-lg border border-amber-500/35 bg-[#0b1628] px-3 py-2 text-xs font-medium text-amber-100 placeholder-slate-500 focus:border-amber-400 focus:outline-none"
                />
                <input
                  type="text"
                  value={row.duration}
                  maxLength={60}
                  onChange={(e) => handleCellChange(rowIdx, 'duration', e.target.value)}
                  placeholder={`Thời gian hàng ${rowIdx + 1}`}
                  className="w-full rounded-lg border border-cyan-500/35 bg-[#0b1628] px-3 py-2 text-xs font-medium text-cyan-100 placeholder-slate-500 focus:border-cyan-400 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => handleClearRow(rowIdx)}
                  aria-label={`Xóa hàng ${rowIdx + 1}`}
                  title="Xóa hàng này"
                  className="inline-flex items-center justify-center rounded-lg border border-slate-700 bg-[#0b1628] p-2 text-slate-400 hover:border-red-500/60 hover:text-red-400 cursor-pointer"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>

          <div className="mt-5 grid grid-cols-2 gap-3 border-t border-slate-700/60 pt-4 sm:flex sm:flex-wrap sm:items-center sm:justify-end">
            <DeclineButton
              label="Từ Chối"
              onClick={() => {
                setDraftRows(padRows(codes));
                setIsEditing(false);
                setErrorMsg(null);
              }}
              className="w-full sm:w-auto"
            />
            <ConfirmButton
              label="Xác Nhận"
              state={saving ? 'loading' : 'idle'}
              onClick={handleSave}
              className="w-full sm:w-auto"
            />
          </div>
        </section>
      )}
    </div>
  );
}
