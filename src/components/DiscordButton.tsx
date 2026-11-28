import React, { useState } from 'react';
import { Check, ExternalLink, Link2, Pencil, X } from 'lucide-react';
import { ConfirmButton, DeclineButton } from './TactileButtons.tsx';

export const DEFAULT_DISCORD_URL = 'https://discord.gg/PgnM7nUz';

export function DiscordIcon({ className = 'h-5 w-5' }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
    >
      <path d="M20.317 4.37a19.791 19.791 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028c.462-.63.874-1.295 1.226-1.994.021-.041.001-.09-.041-.106a13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.929 1.793 8.18 1.793 12.061 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.894.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.028zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z" />
    </svg>
  );
}

interface DiscordButtonProps {
  discordUrl?: string;
  canManage?: boolean;
  onUpdateDiscordUrl?: (newUrl: string) => Promise<void>;
  compact?: boolean;
  className?: string;
}

export function DiscordButton({
  discordUrl = DEFAULT_DISCORD_URL,
  canManage = false,
  onUpdateDiscordUrl,
  compact = false,
  className = '',
}: DiscordButtonProps) {
  const [splitOpen, setSplitOpen] = useState(false);
  const [editModalOpen, setEditModalOpen] = useState(false);
  const [draftUrl, setDraftUrl] = useState(discordUrl);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const activeUrl = (discordUrl && discordUrl.trim()) || DEFAULT_DISCORD_URL;

  const handleOpenDiscord = () => {
    window.open(activeUrl, '_blank', 'noopener,noreferrer');
  };

  const handleLogoClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    handleOpenDiscord();
  };

  const handleMainButtonClick = () => {
    if (canManage) {
      setSplitOpen((prev) => !prev);
    } else {
      handleOpenDiscord();
    }
  };

  const handleOpenEditModal = () => {
    setDraftUrl(activeUrl);
    setErrorMsg(null);
    setSuccessMsg(null);
    setEditModalOpen(true);
    setSplitOpen(false);
  };

  const handleSaveUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = draftUrl.trim();
    if (!trimmed) {
      setErrorMsg('Vui lòng nhập đường link Discord.');
      return;
    }
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        setErrorMsg('Đường dẫn phải bắt đầu bằng http:// hoặc https://');
        return;
      }
    } catch {
      setErrorMsg('Đường dẫn link Discord không đúng định dạng.');
      return;
    }

    if (!onUpdateDiscordUrl) {
      setEditModalOpen(false);
      return;
    }

    setSaving(true);
    setErrorMsg(null);
    try {
      await onUpdateDiscordUrl(trimmed);
      setSuccessMsg('Đã cập nhật link mời Discord thành công!');
      window.setTimeout(() => {
        setEditModalOpen(false);
        setSuccessMsg(null);
      }, 900);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Không thể lưu đường link Discord.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <div className={`relative inline-flex items-center ${className}`}>
        {/* If privileged and split mode is toggled, display the 2 split buttons: Left: Tham Gia, Right: Sửa Link Mời */}
        {canManage && splitOpen ? (
          <div className="inline-flex items-center gap-1 rounded-xl border border-indigo-500/50 bg-[#0d162d] p-1 shadow-xl animate-in fade-in zoom-in-95 duration-150">
            {/* Logo click always goes directly to discord */}
            <button
              type="button"
              onClick={handleLogoClick}
              title="Mở Discord trực tiếp"
              aria-label="Mở trang Discord"
              className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-[#5865F2] text-white hover:bg-[#4752c4] transition-colors cursor-pointer shrink-0"
            >
              <DiscordIcon className="h-5 w-5" />
            </button>

            {/* Left Button: Tham Gia */}
            <button
              type="button"
              onClick={() => {
                handleOpenDiscord();
                setSplitOpen(false);
              }}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#5865F2] px-3 text-xs font-bold text-white hover:bg-[#4752c4] transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              <span>Tham Gia</span>
            </button>

            {/* Right Button: Sửa Link Mời */}
            <button
              type="button"
              onClick={handleOpenEditModal}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-amber-400/60 bg-amber-400/15 px-3 text-xs font-bold text-amber-200 hover:bg-amber-400/25 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <Pencil className="h-3.5 w-3.5" />
              <span>Sửa Link Mời</span>
            </button>

            {/* Close split options */}
            <button
              type="button"
              onClick={() => setSplitOpen(false)}
              aria-label="Đóng tùy chọn"
              className="inline-flex h-9 w-7 items-center justify-center rounded-lg text-slate-400 hover:text-white transition-colors cursor-pointer shrink-0"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        ) : (
          /* Normal view: Logo button + text */
          <div className="inline-flex items-center rounded-xl border border-indigo-500/50 bg-[#5865F2]/20 hover:bg-[#5865F2]/30 transition-colors shadow-sm overflow-hidden">
            {/* Logo Button (Clicking the logo always opens Discord directly) */}
            <button
              type="button"
              onClick={handleLogoClick}
              title="Nhấn vào logo để mở Discord"
              aria-label="Đến trang Discord"
              className="inline-flex min-h-[40px] items-center justify-center bg-[#5865F2] px-2.5 sm:px-3 text-white hover:bg-[#4752c4] transition-colors cursor-pointer shrink-0"
            >
              <DiscordIcon className="h-5 w-5 drop-shadow-sm" />
            </button>

            {/* Label button: for guests/regular users it opens Discord; for owner/admin/manager it splits into 2 buttons */}
            <button
              type="button"
              onClick={handleMainButtonClick}
              title={
                canManage
                  ? 'Nhấn để chọn: Tham Gia hoặc Sửa Link Mời'
                  : 'Tham gia Discord BATTLE ULTRA SEA'
              }
              className={`inline-flex min-h-[40px] items-center gap-1.5 px-3 text-xs sm:text-sm font-bold text-indigo-100 hover:text-white transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                compact ? 'hidden sm:inline-flex' : ''
              }`}
            >
              <span>Discord</span>
              {canManage && (
                <span className="rounded bg-amber-400/20 px-1 py-0.2 text-[10px] font-semibold text-amber-300">
                  Quản lý
                </span>
              )}
            </button>
          </div>
        )}
      </div>

      {/* Modal chỉnh sửa đường dẫn Discord cho Owner / Admin / Quản lý */}
      {editModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
        >
          <div className="w-full max-w-md rounded-2xl border border-indigo-500/40 bg-[#0d162d] p-5 sm:p-6 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-700/60 pb-3">
              <div className="flex items-center gap-2">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#5865F2] text-white">
                  <DiscordIcon className="h-4 w-4" />
                </div>
                <h3 className="text-base font-bold text-white">Chỉnh Sửa Link Mời Discord</h3>
              </div>
              <button
                type="button"
                onClick={() => setEditModalOpen(false)}
                aria-label="Đóng hộp thoại"
                className="rounded-lg p-1 text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleSaveUrl} className="mt-4 space-y-4">
              <div>
                <label className="mb-1.5 block text-xs font-semibold text-slate-300">
                  Đường dẫn liên kết Discord mới
                </label>
                <div className="flex items-center overflow-hidden rounded-xl border border-slate-700 bg-[#071222] focus-within:border-indigo-400">
                  <span className="pl-3 pr-1 text-slate-400">
                    <Link2 className="h-4 w-4" />
                  </span>
                  <input
                    type="url"
                    value={draftUrl}
                    onChange={(e) => setDraftUrl(e.target.value)}
                    placeholder="https://discord.gg/..."
                    autoFocus
                    className="w-full bg-transparent px-2.5 py-2.5 text-sm text-white placeholder-slate-500 focus:outline-none"
                  />
                </div>
                <p className="mt-1 text-[11px] text-slate-400">
                  Mặc định: <span className="font-mono text-indigo-300">https://discord.gg/PgnM7nUz</span>
                </p>
              </div>

              {errorMsg && (
                <div className="rounded-xl border border-red-500/50 bg-red-950/50 px-3.5 py-2 text-xs text-red-200">
                  {errorMsg}
                </div>
              )}

              {successMsg && (
                <div className="flex items-center gap-2 rounded-xl border border-emerald-500/50 bg-emerald-950/50 px-3.5 py-2 text-xs text-emerald-200">
                  <Check className="h-4 w-4 text-emerald-400 shrink-0" />
                  <span>{successMsg}</span>
                </div>
              )}

              <div className="flex items-center justify-end gap-2.5 pt-2">
                <DeclineButton
                  type="button"
                  label="Từ Chối"
                  onClick={() => setEditModalOpen(false)}
                  className="px-4 py-2 text-xs"
                />
                <ConfirmButton
                  type="submit"
                  label="Lưu Link"
                  state={saving ? 'loading' : 'idle'}
                  className="px-4 py-2 text-xs"
                />
              </div>
            </form>
          </div>
        </div>
      )}
    </>
  );
}
