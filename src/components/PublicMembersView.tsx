import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  Crown,
  Loader2,
  RefreshCw,
  Search,
  ShieldCheck,
  Users,
  X,
} from 'lucide-react';
import { apiFetch, readJsonSafe } from '../lib/http.ts';
import type { PublicMember } from '../types.ts';
import { DEFAULT_AVATAR_IMAGE } from './ProfileView.tsx';
import { VerifiedBadge } from './VerifiedBadge.tsx';

interface PublicMembersViewProps {
  onBack: () => void;
}

function getPublicRoleBadge(member: PublicMember): { label: string; className: string } | null {
  if (member.isOwner) {
    return {
      label: 'Chủ sở hữu',
      className: 'border-amber-400/60 bg-amber-400/15 text-amber-200',
    };
  }
  if (member.role === 'admin') {
    return {
      label: 'Quản trị viên',
      className: 'border-cyan-400/60 bg-cyan-500/15 text-cyan-200',
    };
  }
  if (member.role === 'manager') {
    return {
      label: 'Quản lý',
      className: 'border-purple-400/60 bg-purple-500/15 text-purple-200',
    };
  }
  if (member.role === 'tester') {
    return {
      label: 'Testor',
      className: 'border-emerald-400/60 bg-emerald-500/15 text-emerald-200',
    };
  }
  return {
    label: 'Thành viên',
    className: 'border-slate-600/70 bg-slate-800/70 text-slate-300',
  };
}

export function PublicMembersView({ onBack }: PublicMembersViewProps) {
  const [members, setMembers] = useState<PublicMember[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [filterMode, setFilterMode] = useState<'all' | 'verified'>('all');

  const fetchPublicMembers = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await apiFetch('/api/members/public');
      const data = await readJsonSafe<{ ok?: boolean; members?: PublicMember[]; error?: string }>(
        res
      );
      if (!res.ok) {
        throw new Error(data.error || 'Không thể tải danh sách thành viên.');
      }
      setMembers(Array.isArray(data.members) ? data.members : []);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Lỗi tải danh sách thành viên.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchPublicMembers();

    const refreshQuietly = async () => {
      try {
        const res = await apiFetch('/api/members/public');
        const data = await readJsonSafe<{ ok?: boolean; members?: PublicMember[] }>(res);
        if (res.ok && Array.isArray(data.members)) {
          setMembers(data.members);
        }
      } catch {
        // Ignore background refresh error
      }
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        void refreshQuietly();
      }
    };

    window.addEventListener('focus', refreshQuietly);
    document.addEventListener('visibilitychange', handleVisibility);
    const interval = window.setInterval(refreshQuietly, 30_000);

    return () => {
      window.removeEventListener('focus', refreshQuietly);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.clearInterval(interval);
    };
  }, [fetchPublicMembers]);

  const verifiedCount = useMemo(
    () => members.filter((m) => m.verified).length,
    [members]
  );

  const filteredMembers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return members.filter((m) => {
      if (filterMode === 'verified' && !m.verified) return false;
      if (q && !m.displayName.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [members, filterMode, searchQuery]);

  return (
    <div className="mx-auto w-full max-w-4xl px-3.5 pb-14 pt-4 sm:px-6 sm:pt-6">
      {/* Top Header */}
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-4 sm:mb-6 sm:pb-5">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-slate-700 bg-[#071222] px-3.5 py-2 text-xs font-semibold text-slate-300 transition-colors hover:border-cyan-400 hover:text-white cursor-pointer"
        >
          <ArrowLeft className="h-4 w-4" />
          <span>Quay lại</span>
        </button>

        <div className="flex items-center gap-2.5">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-sky-400/50 bg-sky-500/15 text-sky-300 shadow-lg">
            <Users className="h-5 w-5" />
          </div>
          <div>
            <h1 className="font-display text-lg sm:text-xl font-bold text-white">
              Thành Viên BATTLE ULTRA SEA
            </h1>
            <p className="text-xs text-slate-400">
              Chỉ hiển thị tên hiển thị &amp; huy hiệu Tích Xanh — bảo mật tên đăng nhập
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => void fetchPublicMembers()}
          disabled={loading}
          className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-slate-700 bg-[#0d1e36] px-3 py-1.5 text-xs font-semibold text-slate-200 hover:border-sky-400/60 hover:text-sky-200 cursor-pointer disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Làm mới</span>
        </button>
      </div>

      {/* Filter & Search Bar */}
      <div className="mb-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-2xl border border-slate-700/80 bg-[#0d1e36]/85 p-3.5 shadow-lg">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setFilterMode('all')}
            className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-bold transition-colors cursor-pointer ${
              filterMode === 'all'
                ? 'border-cyan-400 bg-cyan-500/20 text-cyan-200'
                : 'border-slate-700 bg-[#071222] text-slate-400 hover:text-white'
            }`}
          >
            <span>Tất cả ({members.length})</span>
          </button>

          <button
            type="button"
            onClick={() => setFilterMode('verified')}
            className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-bold transition-colors cursor-pointer ${
              filterMode === 'verified'
                ? 'border-sky-400 bg-sky-500/20 text-sky-200'
                : 'border-slate-700 bg-[#071222] text-slate-400 hover:text-white'
            }`}
          >
            <ShieldCheck className="h-4 w-4 text-sky-400 shrink-0" />
            <span>Đã Xác Minh Tích Xanh ({verifiedCount})</span>
          </button>
        </div>

        <div className="relative flex-1 sm:max-w-xs">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Tìm theo tên hiển thị..."
            className="w-full rounded-xl border border-slate-700 bg-[#071222] py-2 pl-9 pr-8 text-xs text-white placeholder-slate-500 focus:border-sky-400 focus:outline-none"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              aria-label="Xóa tìm kiếm"
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Members Grid */}
      {loading ? (
        <div className="flex min-h-[220px] flex-col items-center justify-center gap-3 rounded-2xl border border-slate-800 bg-[#0d1e36]/60 p-8 text-slate-400">
          <Loader2 className="h-7 w-7 animate-spin text-sky-400" />
          <span className="text-sm">Đang tải danh sách thành viên...</span>
        </div>
      ) : errorMsg ? (
        <div className="rounded-2xl border border-rose-500/40 bg-[#0d1e36] p-6 text-center space-y-3">
          <p className="text-sm text-rose-200">{errorMsg}</p>
          <button
            type="button"
            onClick={() => void fetchPublicMembers()}
            className="min-h-[40px] rounded-xl border border-slate-600 bg-[#071222] px-4 py-2 text-xs font-bold text-white hover:border-sky-400 cursor-pointer"
          >
            Thử lại
          </button>
        </div>
      ) : filteredMembers.length === 0 ? (
        <div className="rounded-2xl border border-slate-800 bg-[#0d1e36]/60 p-8 text-center text-sm text-slate-400">
          {searchQuery
            ? `Không tìm thấy thành viên nào có tên hiển thị khớp với "${searchQuery}".`
            : filterMode === 'verified'
            ? 'Chưa có thành viên nào được cấp Huy Hiệu Tích Xanh.'
            : 'Chưa có thành viên nào.'}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {filteredMembers.map((member) => {
            const roleBadge = getPublicRoleBadge(member);
            const avatarSrc = member.avatarUrl ? member.avatarUrl : DEFAULT_AVATAR_IMAGE;

            return (
              <div
                key={member.publicId}
                className={`flex items-center justify-between gap-3 rounded-2xl border p-4 shadow-lg transition-colors ${
                  member.verified
                    ? 'border-sky-400/50 bg-gradient-to-br from-[#0d223f]/95 to-[#0b182e]/95'
                    : 'border-slate-700/80 bg-[#0d1e36]/90'
                }`}
              >
                <div className="flex min-w-0 items-center gap-3.5">
                  <div className="relative h-12 w-12 sm:h-14 sm:w-14 shrink-0 overflow-hidden rounded-full border-2 border-white/25 bg-[#071222] shadow-md">
                    <img
                      key={avatarSrc}
                      src={avatarSrc}
                      alt={`Avatar của ${member.displayName}`}
                      referrerPolicy="no-referrer"
                      onError={(e) => {
                        const target = e.currentTarget;
                        if (target.src !== DEFAULT_AVATAR_IMAGE) {
                          target.src = DEFAULT_AVATAR_IMAGE;
                        }
                      }}
                      className="h-full w-full object-cover"
                    />
                  </div>

                  <div className="min-w-0">
                    <div className="inline-flex max-w-full items-center gap-1.5">
                      <span
                        className={`truncate font-display text-sm sm:text-base font-bold ${
                          member.displayName === 'Chưa đặt tên hiển thị'
                            ? 'text-slate-300 italic font-semibold'
                            : 'text-white'
                        }`}
                      >
                        {member.displayName}
                      </span>
                      {member.verified && <VerifiedBadge size="md" />}
                    </div>

                    <div className="mt-1 flex flex-wrap items-center gap-1.5">
                      {roleBadge && (
                        <span
                          className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-semibold ${roleBadge.className}`}
                        >
                          {member.isOwner && <Crown className="h-3 w-3 text-amber-300 shrink-0" />}
                          <span>{roleBadge.label}</span>
                        </span>
                      )}

                      {member.verified && (
                        <span className="inline-flex items-center rounded-md border border-sky-400/50 bg-sky-500/15 px-2 py-0.5 text-[11px] font-bold text-sky-200">
                          Đã Cấp Tích Xanh
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
