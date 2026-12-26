import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Bell,
  Bot,
  CreditCard,
  Gift,
  Loader2,
  Menu,
  ShieldCheck,
  Star,
  Users,
} from 'lucide-react';
import { SupportTicketIcon } from './components/SupportTicketIcon.tsx';
import { AnnouncementView } from './components/AnnouncementView.tsx';
import { AuthView } from './components/AuthView.tsx';
import { BattleUltraSeaCardsView } from './components/BattleUltraSeaCardsView.tsx';
import { CodesView } from './components/CodesView.tsx';
import { DiscordButton } from './components/DiscordButton.tsx';
import { DonateView } from './components/DonateView.tsx';
import { MembersView } from './components/MembersView.tsx';
import { ProfileView } from './components/ProfileView.tsx';
import { PublicMembersView } from './components/PublicMembersView.tsx';
import { ResetPasswordView } from './components/ResetPasswordView.tsx';
import { ReviewsView } from './components/ReviewsView.tsx';
import { SupportView, type SupportSubmitPayload } from './components/SupportView.tsx';
import type { SavedAccountSession } from './components/AccountMenu.tsx';
import { ensureDeviceIdSynced } from './lib/device.ts';
import { apiFetch, readJsonSafe } from './lib/http.ts';
import { LINH_THACH_ICON_URL } from './lib/linhThach.ts';
import type {
  AppPage,
  AuthUser,
  CardSupportDraft,
  GiftCodeRow,
  MaintenanceConfig,
  PortalState,
  UpdateAnnouncement,
  UserProfile,
} from './types.ts';

const ACTIVE_TOKEN_STORAGE_KEY = 'bus_active_session_token_v1';
const SAVED_SESSIONS_STORAGE_KEY = 'bus_saved_sessions_v1';

function readStorageItem(key: string): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const fromLocal = window.localStorage.getItem(key);
    if (fromLocal) return fromLocal;
  } catch {
    // Ignore storage access restriction
  }
  try {
    return window.sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorageItem(key: string, value: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (value === null) {
      window.localStorage.removeItem(key);
    } else {
      window.localStorage.setItem(key, value);
    }
  } catch {
    // Ignore storage access restriction
  }
  try {
    if (value === null) {
      window.sessionStorage.removeItem(key);
    } else {
      window.sessionStorage.setItem(key, value);
    }
  } catch {
    // Ignore storage access restriction
  }
}

function readStoredToken(): string | null {
  const raw = readStorageItem(ACTIVE_TOKEN_STORAGE_KEY);
  return raw && raw.trim() ? raw.trim() : null;
}

function writeStoredToken(token: string | null): void {
  writeStorageItem(ACTIVE_TOKEN_STORAGE_KEY, token && token.trim() ? token.trim() : null);
}

function readStoredSessions(): SavedAccountSession[] {
  const raw = readStorageItem(SAVED_SESSIONS_STORAGE_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is SavedAccountSession =>
        Boolean(item) &&
        typeof item.token === 'string' &&
        item.token.trim().length > 0 &&
        Boolean(item.user) &&
        typeof item.user.identifier === 'string' &&
        (item.user.authType === 'gmail' || item.user.authType === 'roblox')
    );
  } catch {
    return [];
  }
}

function writeStoredSessions(sessions: SavedAccountSession[]): void {
  if (sessions.length === 0) {
    writeStorageItem(SAVED_SESSIONS_STORAGE_KEY, null);
    return;
  }
  try {
    writeStorageItem(SAVED_SESSIONS_STORAGE_KEY, JSON.stringify(sessions));
  } catch {
    // Ignore serialization failure
  }
}

function readPageFromHash(): AppPage {
  if (typeof window === 'undefined') return 'announcement';
  const rawHash = window.location.hash || '';
  const hashPath = rawHash.split('?')[0];
  if (
    hashPath.startsWith('#/reset-password') ||
    window.location.pathname === '/reset-password'
  ) {
    return 'reset-password';
  }
  if (hashPath === '#/profile') return 'profile';
  if (hashPath === '#/support') return 'support';
  if (hashPath === '#/donate') return 'donate';
  if (hashPath === '#/cards') return 'cards';
  if (hashPath === '#/reviews') return 'reviews';
  if (hashPath === '#/codes') return 'codes';
  if (hashPath === '#/community') return 'community';
  if (hashPath === '#/members') return 'members';
  if (hashPath === '#/admin') return 'admin';
  if (hashPath === '#/auth') return 'auth';
  return 'announcement';
}

export default function App() {
  const [page, setPage] = useState<AppPage>(() => readPageFromHash());
  const [portalState, setPortalState] = useState<PortalState | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Auth session restored from HttpOnly cookie or persistent signed token on load
  const [authReady, setAuthReady] = useState(false);
  const [authToken, setAuthToken] = useState<string | null>(null);
  const [currentUser, setCurrentUser] = useState<AuthUser | null>(null);
  const [savedSessions, setSavedSessions] = useState<SavedAccountSession[]>(() =>
    readStoredSessions()
  );
  const [addAccountMode, setAddAccountMode] = useState<'login' | 'register' | null>(null);
  const [pendingAuthReturnPage, setPendingAuthReturnPage] = useState<AppPage | null>(null);
  const [pendingCardSupportDraft, setPendingCardSupportDraft] = useState<CardSupportDraft | null>(
    null
  );

  const [notificationsEnabled, setNotificationsEnabled] = useState(false);
  const [notifyBusy, setNotifyBusy] = useState(false);
  const [notifyNotice, setNotifyNotice] = useState<string | null>(null);

  const [userProfile, setUserProfile] = useState<UserProfile>({
    displayName: '',
    avatarUrl: '',
    linhThach: 0,
    linhThachUnlocked: false,
  });
  const [profileLoading, setProfileLoading] = useState(false);

  const PORTAL_STATE_CACHE_KEY = 'bus_portal_state_cache_v1';

  const readCachedPortalState = useCallback((): (PortalState & { editedLocallyAt?: string }) | null => {
    if (typeof window === 'undefined') return null;
    try {
      const raw = window.localStorage.getItem(PORTAL_STATE_CACHE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as PortalState & { editedLocallyAt?: string };
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  }, []);

  const writeCachedPortalState = useCallback(
    (state: PortalState | null, editedLocally = false) => {
      if (!state || typeof window === 'undefined') return;
      try {
        const prev = readCachedPortalState();
        const payload = {
          ...state,
          editedLocallyAt: editedLocally
            ? new Date().toISOString()
            : state.updatedAt || prev?.editedLocallyAt,
        };
        window.localStorage.setItem(PORTAL_STATE_CACHE_KEY, JSON.stringify(payload));
      } catch {
        // Ignore storage write failure
      }
    },
    [readCachedPortalState]
  );

  const getProfileCacheKey = useCallback((user: AuthUser | null) => {
    if (!user) return null;
    return `bus_profile_cache_v1_${user.authType}:${user.identifier.toLowerCase()}`;
  }, []);

  const readCachedProfile = useCallback(
    (
      user: AuthUser | null
    ): { displayName?: string; avatarUrl?: string; avatarCleared?: boolean } | null => {
      const k = getProfileCacheKey(user);
      if (!k || typeof window === 'undefined') return null;
      try {
        const raw = window.localStorage.getItem(k);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as {
          displayName?: string;
          avatarUrl?: string;
          avatarCleared?: boolean;
        };
        return parsed && typeof parsed === 'object' ? parsed : null;
      } catch {
        return null;
      }
    },
    [getProfileCacheKey]
  );

  const writeCachedProfile = useCallback(
    (user: AuthUser | null, prof: UserProfile, explicitAvatarCleared?: boolean) => {
      const k = getProfileCacheKey(user);
      if (!k || typeof window === 'undefined') return;
      try {
        const prev = readCachedProfile(user) || {};
        const nextDisplayName = prof.displayName?.trim() || prev.displayName?.trim() || '';
        const avatarCleared =
          explicitAvatarCleared !== undefined
            ? explicitAvatarCleared
            : Boolean(prof.avatarUrl)
            ? false
            : Boolean(prev.avatarCleared);
        const nextAvatarUrl = prof.avatarUrl || (!avatarCleared ? prev.avatarUrl || '' : '');
        window.localStorage.setItem(
          k,
          JSON.stringify({
            displayName: nextDisplayName,
            avatarUrl: nextAvatarUrl,
            avatarCleared,
          })
        );
      } catch {
        // Ignore storage write error
      }
    },
    [getProfileCacheKey, readCachedProfile]
  );

  const applyFetchedProfile = useCallback(
    async (user: AuthUser | null, serverProfile: UserProfile, activeToken?: string | null) => {
      const cached = readCachedProfile(user);
      const serverName = serverProfile.displayName?.trim() || '';
      const cachedName = cached?.displayName?.trim() || '';
      const needsRestoreName = !serverName && Boolean(cachedName);

      const serverAvatar = serverProfile.avatarUrl || '';
      const cachedAvatar = !cached?.avatarCleared ? cached?.avatarUrl || '' : '';
      const needsRestoreAvatar = !serverAvatar && Boolean(cachedAvatar);

      const merged: UserProfile = {
        ...serverProfile,
        displayName: serverName || cachedName,
        avatarUrl: serverAvatar || cachedAvatar,
      };
      setUserProfile(merged);
      writeCachedProfile(user, merged, serverAvatar ? false : cached?.avatarCleared);

      if ((needsRestoreName || needsRestoreAvatar) && activeToken) {
        try {
          await apiFetch('/api/auth/profile', {
            method: 'PUT',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${activeToken}`,
            },
            body: JSON.stringify({
              ...(needsRestoreName ? { displayName: cachedName } : {}),
              ...(needsRestoreAvatar ? { avatarUrl: cachedAvatar } : {}),
            }),
          });
        } catch {
          // Ignore background restore failure
        }
      }
    },
    [readCachedProfile, writeCachedProfile]
  );

  const handleProfileUpdated = useCallback(
    (next: UserProfile, options?: { avatarCleared?: boolean }) => {
      setUserProfile((prev) => {
        const explicitClear = Boolean(options?.avatarCleared);
        const merged: UserProfile = {
          ...prev,
          ...next,
          displayName: next.displayName?.trim() || prev.displayName?.trim() || '',
          avatarUrl: explicitClear ? '' : next.avatarUrl || prev.avatarUrl || '',
        };
        writeCachedProfile(
          currentUser,
          merged,
          explicitClear ? true : merged.avatarUrl ? false : undefined
        );
        return merged;
      });
    },
    [currentUser, writeCachedProfile]
  );

  useEffect(() => {
    ensureDeviceIdSynced();
  }, []);

  const fetchUserProfile = useCallback(
    async (tokenOverride?: string | null, userOverride?: AuthUser | null) => {
      const activeToken = tokenOverride !== undefined ? tokenOverride : authToken;
      const targetUser = userOverride !== undefined ? userOverride : currentUser;
      if (!activeToken) {
        setUserProfile({ displayName: '', avatarUrl: '', linhThach: 0, linhThachUnlocked: false });
        return;
      }
      setProfileLoading(true);
      try {
        const res = await apiFetch('/api/auth/profile', {
          headers: { Authorization: `Bearer ${activeToken}` },
        });
        const data = await readJsonSafe<{ ok?: boolean; profile?: UserProfile }>(res);
        if (res.ok && data?.profile) {
          await applyFetchedProfile(targetUser, data.profile, activeToken);
        }
      } catch {
        // Ignore transient profile fetch failure
      } finally {
        setProfileLoading(false);
      }
    },
    [authToken, currentUser, applyFetchedProfile]
  );

  const normalizedRole = String(currentUser?.role || '').trim().toLowerCase();
  const isOwner =
    Boolean(currentUser?.isOwner) ||
    currentUser?.identifier?.toLowerCase() === 'battleultraseasupport@gmail.com' ||
    currentUser?.identifier?.toLowerCase() === 'battleultraseasupport' ||
    currentUser?.identifier?.toLowerCase() === 'hieuchoyyyyy';

  const isAdmin = isOwner || normalizedRole === 'admin';
  const isManager = normalizedRole === 'manager';
  const isTester = normalizedRole === 'tester';

  // Chỉ Owner và Admin mới thấy mục quản lý Thành Viên
  const canViewMembers = isAdmin;

  // Chỉ Chủ sở hữu (Owner) mới có quyền sửa vai trò (Admin và Quản lý không có quyền sửa vai trò)
  const canEditRoles = isOwner;

  // Owner, Admin và Quản lý có nút ban thành viên
  const canBanMembers = isAdmin || isManager;

  // Quản lý, admin (và owner) chỉ có thể chỉnh sửa thông báo cập nhật và code mới
  const canEditContent = isAdmin || isManager;

  const fetchState = useCallback(
    async (tokenOverride?: string | null, userOverride?: AuthUser | null) => {
      const activeToken = tokenOverride !== undefined ? tokenOverride : authToken;
      const targetUser = userOverride !== undefined ? userOverride : currentUser;
      const isPrivilegedEditor =
        Boolean(targetUser) &&
        (targetUser!.role === 'admin' ||
          targetUser!.role === 'manager' ||
          targetUser!.identifier.toLowerCase() === 'battleultraseasupport@gmail.com' ||
          targetUser!.identifier.toLowerCase() === 'battleultraseasupport' ||
          targetUser!.identifier.toLowerCase() === 'hieuchoyyyyy');

      try {
        const headers: Record<string, string> = {};
        if (activeToken) {
          headers.Authorization = `Bearer ${activeToken}`;
        }
        const res = await apiFetch('/api/state', { headers });
        const data = await readJsonSafe<PortalState & { error?: string }>(res);
        if (!res.ok) {
          throw new Error(data.error || `HTTP ${res.status}`);
        }

        const cached = readCachedPortalState();
        if (!data.updatedAt && cached?.editedLocallyAt && isPrivilegedEditor && activeToken) {
          // Server reset to factory seed while Owner/Manager has locally saved edits -> auto-sync back
          const restoredState: PortalState = {
            announcement: cached.announcement ?? data.announcement,
            maintenance: cached.maintenance ?? data.maintenance,
            support: cached.support ?? data.support,
            codes: Array.isArray(cached.codes) ? cached.codes : data.codes ?? [],
            discordUrl: cached.discordUrl ?? data.discordUrl,
            updatedAt: new Date().toISOString(),
          };
          setPortalState(restoredState);
          setLoadError(null);
          void Promise.allSettled([
            apiFetch('/api/announcement', {
              method: 'PUT',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${activeToken}`,
              },
              body: JSON.stringify(restoredState.announcement),
            }),
            apiFetch('/api/maintenance', {
              method: 'PUT',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${activeToken}`,
              },
              body: JSON.stringify(restoredState.maintenance),
            }),
            apiFetch('/api/codes', {
              method: 'PUT',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${activeToken}`,
              },
              body: JSON.stringify({ codes: restoredState.codes }),
            }),
            ...(restoredState.discordUrl !== undefined
              ? [
                  apiFetch('/api/discord-link', {
                    method: 'PUT',
                    headers: {
                      'Content-Type': 'application/json',
                      Authorization: `Bearer ${activeToken}`,
                    },
                    body: JSON.stringify({ discordUrl: restoredState.discordUrl }),
                  }),
                ]
              : []),
          ]);
          return;
        }

        setPortalState(data);
        writeCachedPortalState(data, false);
        setLoadError(null);
      } catch (err) {
        const cached = readCachedPortalState();
        if (cached) {
          setPortalState(cached);
          setLoadError(null);
        } else {
          setLoadError(
            err instanceof Error ? err.message : 'Không thể tải dữ liệu từ máy chủ.'
          );
        }
      } finally {
        setLoading(false);
      }
    },
    [authToken, currentUser, readCachedPortalState, writeCachedPortalState]
  );

  useEffect(() => {
    let active = true;
    const loadAuthStatusWithRetry = async (candidateToken: string | null) => {
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const res = await apiFetch('/api/auth/status', {
            headers: candidateToken ? { Authorization: `Bearer ${candidateToken}` } : {},
          });
          if (res.ok) {
            return await readJsonSafe<{
              user?: AuthUser | null;
              token?: string | null;
              banned?: boolean;
              profile?: UserProfile;
            }>(res);
          }
          if (res.status < 500 || attempt === 2) {
            return null;
          }
        } catch {
          if (attempt === 2) return null;
        }
        await new Promise((resolve) => window.setTimeout(resolve, 450 * (attempt + 1)));
      }
      return null;
    };

    (async () => {
      try {
        const storedSessions = readStoredSessions();
        const candidateToken = readStoredToken() || storedSessions[0]?.token || null;
        let data = await loadAuthStatusWithRetry(candidateToken);
        if ((!data || (!data.user && !data.banned)) && candidateToken) {
          const cookieFallback = await loadAuthStatusWithRetry(null);
          if (cookieFallback && (cookieFallback.user || cookieFallback.banned)) {
            data = cookieFallback;
          }
        }
        if (active && data?.banned) {
          writeStoredToken(null);
          writeStoredSessions([]);
          setSavedSessions([]);
        } else if (active && data?.user && data?.token) {
          const restored = { token: data.token, user: data.user };
          const mergedSessions = [
            ...storedSessions.filter(
              (s) =>
                !(
                  s.user.authType === restored.user.authType &&
                  s.user.identifier === restored.user.identifier
                )
            ),
            restored,
          ];
          writeStoredToken(data.token);
          writeStoredSessions(mergedSessions);
          setAuthToken(data.token);
          setCurrentUser(data.user);
          setSavedSessions(mergedSessions);
          if (data.profile) {
            await applyFetchedProfile(data.user, data.profile, data.token);
          }
          await Promise.all([
            fetchState(data.token, data.user),
            fetchNotifyPreference(data.token),
            fetchUserProfile(data.token, data.user),
          ]);
          return;
        } else if (active && data && !data.user && candidateToken) {
          // Server explicitly responded with no valid session -> clear stale active token
          writeStoredToken(null);
        }
      } catch {
        // Fallback cleanly to unauthenticated state if status check fails
      } finally {
        if (active) {
          setAuthReady(true);
        }
      }
      if (active) {
        await fetchState(null);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  // Keep session cookie & local token sliding forward & sync latest Owner edits/roles across tabs/devices
  useEffect(() => {
    if (!currentUser) return;
    let lastSyncAt = Date.now();
    let inFlight = false;

    const silentRefresh = async (force = false) => {
      if (inFlight) return;
      if (!force && Date.now() - lastSyncAt < 5_000) return;
      inFlight = true;
      try {
        const activeToken = authToken || readStoredToken();
        const res = await apiFetch('/api/auth/status', {
          headers: activeToken ? { Authorization: `Bearer ${activeToken}` } : {},
        });
        if (!res.ok) return;
        lastSyncAt = Date.now();
        const data = await readJsonSafe<{
          user?: AuthUser | null;
          token?: string | null;
          banned?: boolean;
        }>(res);
        if (data.banned) {
          writeStoredToken(null);
          writeStoredSessions([]);
          setAuthToken(null);
          setCurrentUser(null);
          setSavedSessions([]);
          return;
        }
        if (data.user && data.token) {
          const nextUser = data.user;
          const nextToken = data.token;
          if (nextToken !== authTokenRef.current) {
            writeStoredToken(nextToken);
            setAuthToken(nextToken);
          }
          const prevUser = currentUserRef.current;
          const userChanged =
            !prevUser ||
            prevUser.identifier !== nextUser.identifier ||
            prevUser.authType !== nextUser.authType ||
            prevUser.role !== nextUser.role ||
            Boolean(prevUser.isOwner) !== Boolean(nextUser.isOwner);
          if (userChanged) {
            setCurrentUser(nextUser);
          }
          if (userChanged || nextToken !== authTokenRef.current) {
            setSavedSessions((prev) => {
              const next = prev.some(
                (s) =>
                  s.user.authType === nextUser.authType &&
                  s.user.identifier === nextUser.identifier
              )
                ? prev.map((s) =>
                    s.user.authType === nextUser.authType &&
                    s.user.identifier === nextUser.identifier
                      ? { token: nextToken, user: nextUser }
                      : s
                  )
                : [...prev, { token: nextToken, user: nextUser }];
              writeStoredSessions(next);
              return next;
            });
          }
          await Promise.all([
            fetchState(nextToken, nextUser),
            fetchUserProfile(nextToken, nextUser),
          ]);
        }
      } catch {
        // Never log user out on transient network errors
      } finally {
        inFlight = false;
      }
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        void silentRefresh(false);
      }
    };

    document.addEventListener('visibilitychange', handleVisibility);
    const intervalId = window.setInterval(() => {
      void silentRefresh(true);
    }, 25 * 60 * 1000);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      window.clearInterval(intervalId);
    };
  }, [authToken, currentUser, fetchState, fetchUserProfile]);

  useEffect(() => {
    const handleHashChange = () => {
      setPage(readPageFromHash());
    };
    window.addEventListener('hashchange', handleHashChange);
    return () => {
      window.removeEventListener('hashchange', handleHashChange);
    };
  }, []);

  const authTokenRef = useRef(authToken);
  authTokenRef.current = authToken;
  const currentUserRef = useRef(currentUser);
  currentUserRef.current = currentUser;
  const recoverInFlightRef = useRef<Promise<string | null> | null>(null);

  const recoverAuthToken = useCallback(async (): Promise<string | null> => {
    if (recoverInFlightRef.current) {
      return recoverInFlightRef.current;
    }

    const tryCandidate = async (candidate: string | null) => {
      const res = await apiFetch('/api/auth/status', {
        headers: candidate ? { Authorization: `Bearer ${candidate}` } : {},
      });
      if (!res.ok) return null;
      const data = await readJsonSafe<{
        user?: AuthUser | null;
        token?: string | null;
      }>(res);
      if (data.user && data.token) {
        return { user: data.user, token: data.token };
      }
      return null;
    };

    const run = (async (): Promise<string | null> => {
      try {
        const primaryCandidate = authTokenRef.current || readStoredToken();
        let recovered = await tryCandidate(primaryCandidate);

        const activeUser = currentUserRef.current;
        if (!recovered && activeUser) {
          const storedMatch = readStoredSessions().find(
            (s) =>
              s.user.authType === activeUser.authType &&
              s.user.identifier === activeUser.identifier &&
              s.token !== primaryCandidate
          );
          if (storedMatch) {
            recovered = await tryCandidate(storedMatch.token);
          }
        }

        if (!recovered && primaryCandidate) {
          recovered = await tryCandidate(null);
        }

        if (recovered) {
          const tokenChanged = recovered.token !== authTokenRef.current;
          const prevUser = currentUserRef.current;
          const userChanged =
            !prevUser ||
            prevUser.identifier !== recovered.user.identifier ||
            prevUser.authType !== recovered.user.authType ||
            prevUser.role !== recovered.user.role ||
            Boolean(prevUser.isOwner) !== Boolean(recovered.user.isOwner);

          if (tokenChanged) {
            writeStoredToken(recovered.token);
            setAuthToken(recovered.token);
          }
          if (userChanged) {
            setCurrentUser(recovered.user);
          }
          if (tokenChanged || userChanged) {
            setSavedSessions((prev) => {
              const next = [
                ...prev.filter(
                  (s) =>
                    !(
                      s.user.authType === recovered!.user.authType &&
                      s.user.identifier === recovered!.user.identifier
                    )
                ),
                recovered!,
              ];
              writeStoredSessions(next);
              return next;
            });
          }
          return recovered.token;
        }
        return null;
      } catch {
        return null;
      } finally {
        recoverInFlightRef.current = null;
      }
    })();

    recoverInFlightRef.current = run;
    return run;
  }, []);

  const navigateTo = (target: AppPage, query?: string) => {
    setPage(target);
    const suffix = query ? `?${query.replace(/^\?/, '')}` : '';
    if (target === 'profile') {
      window.location.hash = `#/profile${suffix}`;
      void recoverAuthToken();
      void fetchUserProfile();
    } else if (target === 'support') {
      window.location.hash = `#/support${suffix}`;
    } else if (target === 'donate') {
      window.location.hash = `#/donate${suffix}`;
    } else if (target === 'cards') {
      window.location.hash = `#/cards${suffix}`;
      if (currentUser) {
        void recoverAuthToken();
      }
    } else if (target === 'reviews') {
      window.location.hash = `#/reviews${suffix}`;
    } else if (target === 'codes') {
      window.location.hash = `#/codes${suffix}`;
    } else if (target === 'community') {
      window.location.hash = `#/community${suffix}`;
    } else if (target === 'members') {
      window.location.hash = `#/members${suffix}`;
      void recoverAuthToken();
    } else if (target === 'auth') {
      window.location.hash = `#/auth${suffix}`;
    } else {
      window.location.hash = `#/${suffix}`;
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const fetchNotifyPreference = useCallback(async (token: string | null) => {
    const activeToken = token || readStoredToken();
    if (!activeToken) {
      setNotificationsEnabled(false);
      return;
    }
    try {
      const res = await apiFetch('/api/announcement/notify-preference', {
        headers: { Authorization: `Bearer ${activeToken}` },
      });
      if (!res.ok) return;
      const data = await readJsonSafe<{ enabled?: boolean }>(res);
      setNotificationsEnabled(Boolean(data.enabled));
    } catch {
      // Ignore preference read failure
    }
  }, []);

  const handleAuthSuccess = async (session: { token: string; user: AuthUser }) => {
    setAuthReady(true);
    writeStoredToken(session.token);
    setAuthToken(session.token);
    setCurrentUser(session.user);
    setSavedSessions((prev) => {
      const next = [
        ...prev.filter(
          (s) =>
            !(
              s.user.authType === session.user.authType &&
              s.user.identifier === session.user.identifier
            )
        ),
        session,
      ];
      writeStoredSessions(next);
      return next;
    });
    setAddAccountMode(null);
    const returnTarget = pendingAuthReturnPage;
    setPendingAuthReturnPage(null);
    setNotifyNotice(null);
    await Promise.all([
      fetchState(session.token, session.user),
      fetchNotifyPreference(session.token),
      fetchUserProfile(session.token, session.user),
    ]);
    navigateTo(
      returnTarget ??
        (page === 'support'
          ? 'support'
          : page === 'donate'
          ? 'donate'
          : page === 'cards'
          ? 'cards'
          : page === 'reviews'
          ? 'reviews'
          : page === 'codes'
          ? 'codes'
          : page === 'community'
          ? 'community'
          : page === 'profile'
          ? 'profile'
          : 'announcement')
    );
  };

  const handleSwitchSession = async (session: SavedAccountSession) => {
    let activeSession = session;
    try {
      const res = await apiFetch('/api/auth/switch-session', {
        method: 'POST',
        headers: { Authorization: `Bearer ${session.token}` },
      });
      if (res.ok) {
        const refreshed = await readJsonSafe<SavedAccountSession>(res);
        if (refreshed.token && refreshed.user) {
          activeSession = refreshed;
        }
      }
    } catch {
      // Keep local memory session if network hiccups
    }
    writeStoredToken(activeSession.token);
    setAuthToken(activeSession.token);
    setCurrentUser(activeSession.user);
    setSavedSessions((prev) => {
      const next = prev.map((s) =>
        s.user.authType === activeSession.user.authType &&
        s.user.identifier === activeSession.user.identifier
          ? activeSession
          : s
      );
      writeStoredSessions(next);
      return next;
    });
    setAddAccountMode(null);
    setNotifyNotice(null);
    await Promise.all([
      fetchState(activeSession.token, activeSession.user),
      fetchNotifyPreference(activeSession.token),
      fetchUserProfile(activeSession.token, activeSession.user),
    ]);
  };

  const handleLogout = async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // Clear client state even if logout request fails
    }
    writeStoredToken(null);
    writeStoredSessions([]);
    setAuthToken(null);
    setCurrentUser(null);
    setUserProfile({ displayName: '', avatarUrl: '', linhThach: 0, linhThachUnlocked: false });
    setSavedSessions([]);
    setAddAccountMode(null);
    setNotificationsEnabled(false);
    setNotifyNotice(null);
    await fetchState(null);
    navigateTo('announcement');
  };

  const handleToggleNotifications = async () => {
    const initialToken = authToken || readStoredToken();
    if (!initialToken || notifyBusy) return;
    const nextEnabled = !notificationsEnabled;
    setNotifyBusy(true);
    setNotifyNotice(null);
    try {
      const sendToggle = (tokenValue: string) =>
        apiFetch('/api/announcement/notify-preference', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${tokenValue}`,
          },
          body: JSON.stringify({ enabled: nextEnabled }),
        });

      let res = await sendToggle(initialToken);
      if (res.status === 401) {
        const recovered = await recoverAuthToken();
        if (recovered) {
          res = await sendToggle(recovered);
        }
      }
      const data = await readJsonSafe<{ enabled?: boolean; error?: string }>(res);
      if (!res.ok) {
        throw new Error(data.error || 'Không thể cập nhật cài đặt thông báo.');
      }
      const saved = Boolean(data.enabled);
      setNotificationsEnabled(saved);

      if (saved) {
        if (typeof window !== 'undefined' && 'Notification' in window) {
          try {
            if (window.Notification.permission === 'default') {
              await window.Notification.requestPermission();
            }
            if (window.Notification.permission === 'granted') {
              new window.Notification('BATTLE ULTRA SEA', {
                body: 'Đã bật nhận thông báo tin nhắn & cập nhật mới nhất.',
              });
            }
          } catch {
            // Browser notifications may be restricted in embedded previews
          }
        }
        setNotifyNotice(
          currentUser?.authType === 'gmail'
            ? `Đã bật nhận thông báo tin nhắn & bản cập nhật mới qua ${currentUser.identifier}.`
            : 'Đã bật nhận thông báo tin nhắn & bản cập nhật mới trên trình duyệt.'
        );
      } else {
        setNotifyNotice('Đã tắt thông báo tin nhắn.');
      }
    } catch (err) {
      setNotifyNotice(err instanceof Error ? err.message : 'Lỗi cập nhật thông báo.');
    } finally {
      setNotifyBusy(false);
    }
  };


  const fetchWithSessionRetry = useCallback(
    async (url: string, body: unknown): Promise<Response> => {
      const activeToken = authToken || readStoredToken();
      const send = (token: string | null) =>
        apiFetch(url, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify(body),
        });

      const firstRes = await send(activeToken);
      if (firstRes.status !== 401) {
        return firstRes;
      }
      const recovered = await recoverAuthToken();
      if (!recovered) {
        return firstRes;
      }
      return send(recovered);
    },
    [authToken, recoverAuthToken]
  );

  const handleUpdateAnnouncement = async (
    next: Omit<UpdateAnnouncement, 'interestCount'>
  ) => {
    const res = await fetchWithSessionRetry('/api/announcement', next);
    const data = await readJsonSafe<UpdateAnnouncement & { error?: string }>(res);
    if (!res.ok) {
      throw new Error(data.error || 'Không thể lưu thông báo.');
    }
    setPortalState((prev) => {
      if (!prev) return prev;
      const updated = { ...prev, announcement: data, updatedAt: new Date().toISOString() };
      writeCachedPortalState(updated, true);
      return updated;
    });
  };

  const handleToggleInterest = async (delta: 1 | -1) => {
    const res = await apiFetch('/api/announcement/interest', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ delta }),
    });
    const data = await readJsonSafe<{ interestCount: number }>(res);
    if (!res.ok) return;
    setPortalState((prev) => {
      if (!prev) return prev;
      const updated = {
        ...prev,
        announcement: { ...prev.announcement, interestCount: data.interestCount },
      };
      writeCachedPortalState(updated, false);
      return updated;
    });
  };

  const handleUpdateMaintenance = async (next: MaintenanceConfig) => {
    const res = await fetchWithSessionRetry('/api/maintenance', next);
    const data = await readJsonSafe<MaintenanceConfig & { error?: string }>(res);
    if (!res.ok) {
      throw new Error(data.error || 'Không thể cập nhật lịch bảo trì.');
    }
    setPortalState((prev) => {
      if (!prev) return prev;
      const updated = { ...prev, maintenance: data, updatedAt: new Date().toISOString() };
      writeCachedPortalState(updated, true);
      return updated;
    });
  };

  const handleUpdateSupportConfig = async (next: {
    recipientEmail?: string;
    additionalRecipientEmails?: string[];
    categories?: string[];
  }) => {
    const res = await fetchWithSessionRetry('/api/support/config', next);
    const data = await readJsonSafe<PortalState['support'] & { error?: string }>(res);
    if (!res.ok) {
      throw new Error(data.error || 'Không thể cập nhật cấu hình hỗ trợ.');
    }
    setPortalState((prev) => {
      if (!prev) return prev;
      const updated = { ...prev, support: data, updatedAt: new Date().toISOString() };
      writeCachedPortalState(updated, true);
      return updated;
    });
  };

  const handleUpdateCodes = async (nextCodes: GiftCodeRow[]) => {
    const res = await fetchWithSessionRetry('/api/codes', { codes: nextCodes });
    const data = await readJsonSafe<{ codes?: GiftCodeRow[]; error?: string }>(res);
    if (!res.ok) {
      throw new Error(data.error || 'Không thể lưu bảng code.');
    }
    setPortalState((prev) => {
      if (!prev || !Array.isArray(data.codes)) return prev;
      const updated = { ...prev, codes: data.codes, updatedAt: new Date().toISOString() };
      writeCachedPortalState(updated, true);
      return updated;
    });
  };

  const handleUpdateDiscordUrl = async (newUrl: string) => {
    const res = await fetchWithSessionRetry('/api/discord-link', { discordUrl: newUrl });
    const data = await readJsonSafe<{ discordUrl?: string; error?: string }>(res);
    if (!res.ok) {
      throw new Error(data.error || 'Không thể lưu đường dẫn Discord.');
    }
    const updatedUrl = data.discordUrl || newUrl;
    setPortalState((prev) => {
      if (!prev) return prev;
      const updated = { ...prev, discordUrl: updatedUrl, updatedAt: new Date().toISOString() };
      writeCachedPortalState(updated, true);
      return updated;
    });
  };

  const handleSubmitSupport = async (payload: SupportSubmitPayload) => {
    const res = await apiFetch('/api/support/submit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await readJsonSafe<{
      ok: boolean;
      ticketCode: string;
      emailDispatched: boolean;
      error?: string;
    }>(res);
    if (!res.ok) {
      throw new Error(data.error || 'Không thể gửi phiếu hỗ trợ.');
    }
    return data;
  };

  if (!authReady) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 text-slate-300">
        <Loader2 className="h-8 w-8 animate-spin text-amber-400" />
        <span className="text-sm">Đang khôi phục phiên đăng nhập...</span>
      </div>
    );
  }

  if (page === 'reset-password') {
    return (
      <div className="min-h-screen bg-transparent text-slate-100">
        <header className="sticky top-0 z-40 border-b border-white/10 bg-[#0b1020]/85 backdrop-blur-md">
          <div className="mx-auto flex max-w-6xl items-center justify-between gap-2 px-3.5 py-2.5 sm:px-6 sm:py-3.5 lg:px-8">
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => {
                  setAddAccountMode(null);
                  navigateTo('announcement');
                }}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-slate-600 bg-[#0d1e36] px-3 py-2 text-xs sm:text-sm font-bold text-slate-100 transition-colors hover:border-amber-400/60 hover:text-amber-200 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <ArrowLeft className="h-4 w-4 shrink-0" />
                <span>{currentUser ? 'Về Trang Chủ' : 'Quay lại'}</span>
              </button>
            </div>

            <div className="hidden md:flex items-center justify-center text-sm font-semibold">
              <span className="text-white underline underline-offset-8 decoration-amber-400 whitespace-nowrap shrink-0">
                Đặt Lại Mật Khẩu
              </span>
            </div>

            <div className="flex items-center gap-2 sm:gap-3 shrink-0">
              <DiscordButton
                discordUrl={portalState?.discordUrl}
                canManage={Boolean(currentUser && isAdmin)}
                onUpdateDiscordUrl={handleUpdateDiscordUrl}
              />
              <span className="font-display text-sm sm:text-base font-extrabold tracking-tight text-white whitespace-nowrap shrink-0">
                BATTLE ULTRA SEA
              </span>
            </div>
          </div>
        </header>

        <main>
          <ResetPasswordView
            onBackToLogin={() => {
              setAddAccountMode(null);
              navigateTo('announcement');
            }}
          />
        </main>

        <footer className="border-t border-slate-800/70 px-4 py-6 text-center text-xs text-slate-400">
          BATTLE ULTRA SEA · Cổng Thông Báo Cập Nhật &amp; Hỗ Trợ
        </footer>
      </div>
    );
  }

  // Require login / registration gate when unauthenticated or adding another account
  // (Allows opening Support, Donate, Cards, and Reviews outside the login screen)
  if (!currentUser || addAccountMode !== null) {
    const isGuestSupportPage = !currentUser && page === 'support';
    const isGuestDonatePage = !currentUser && page === 'donate';
    const isGuestCardsPage = !currentUser && page === 'cards';
    const isGuestReviewsPage = !currentUser && page === 'reviews';
    const fallbackSupportConfig = portalState?.support ?? {
      categories: [
        'Tố cáo tài khoản hack',
        'Báo lỗi trong game',
        'Lỗi nạp thẻ',
        'Khiếu nại',
        'Mất đồ',
        'Không thể đăng nhập',
        'Khác',
      ],
      nextTicketNumber: 0,
    };

    return (
      <div className="min-h-screen bg-transparent text-slate-100">
        <header className="sticky top-0 z-40 border-b border-white/10 bg-[#0b1020]/85 backdrop-blur-md">
          <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2 px-3 py-2.5 sm:px-6 sm:py-3.5 lg:px-8">
            <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
              {isGuestSupportPage || isGuestDonatePage || isGuestCardsPage || isGuestReviewsPage ? (
                <button
                  type="button"
                  onClick={() => navigateTo('announcement')}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-slate-600 bg-[#0d1e36] px-3 py-2 text-xs sm:text-sm font-bold text-slate-100 transition-colors hover:border-amber-400/60 hover:text-amber-200 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <ArrowLeft className="h-4 w-4 shrink-0" />
                  <span>Quay lại</span>
                </button>
              ) : (
                <div className="flex items-center gap-1.5 sm:gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setAddAccountMode(null);
                      navigateTo('support');
                    }}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-amber-400/70 bg-amber-400/15 px-2.5 sm:px-3 py-1.5 sm:py-2 text-xs sm:text-sm font-bold text-amber-300 transition-colors hover:bg-amber-400/25 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <SupportTicketIcon className="h-[18px] w-auto shrink-0" />
                    <span>Support</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAddAccountMode(null);
                      navigateTo('donate');
                    }}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-pink-400/70 bg-pink-500/15 px-2.5 sm:px-3 py-1.5 sm:py-2 text-xs sm:text-sm font-bold text-pink-200 transition-colors hover:bg-pink-500/25 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <img
                      src={LINH_THACH_ICON_URL}
                      alt=""
                      aria-hidden="true"
                      className="h-4 w-4 shrink-0 object-contain drop-shadow-[0_0_6px_rgba(245,158,11,0.55)]"
                    />
                    <span>Cổng Nạp Linh Thạch</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAddAccountMode(null);
                      navigateTo('cards');
                    }}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-cyan-400/70 bg-cyan-500/15 px-2.5 sm:px-3 py-1.5 sm:py-2 text-xs sm:text-sm font-bold text-cyan-200 transition-colors hover:bg-cyan-500/25 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <CreditCard className="h-4 w-4 shrink-0" />
                    <span>Thẻ Game</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAddAccountMode(null);
                      navigateTo('reviews');
                    }}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-emerald-400/70 bg-emerald-500/15 px-2.5 sm:px-3 py-1.5 sm:py-2 text-xs sm:text-sm font-bold text-emerald-200 transition-colors hover:bg-emerald-500/25 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Star className="h-4 w-4 shrink-0 text-amber-300 fill-amber-400/30" />
                    <span>Đánh Giá</span>
                  </button>
                </div>
              )}
            </div>

            <div className="hidden md:flex items-center justify-center text-sm font-semibold">
              <span className="text-white underline underline-offset-8 decoration-amber-400 whitespace-nowrap shrink-0">
                {isGuestSupportPage
                  ? 'Hỗ Trợ Roblox'
                  : isGuestDonatePage
                  ? 'Cổng Nạp Linh Thạch'
                  : isGuestCardsPage
                  ? 'Thẻ Battle Ultra Sea'
                  : isGuestReviewsPage
                  ? 'Đánh Giá Website'
                  : 'Đăng Nhập Tài Khoản'}
              </span>
            </div>

            <div className="flex items-center gap-2 sm:gap-3 shrink-0">
              <DiscordButton
                discordUrl={portalState?.discordUrl}
                canManage={Boolean(currentUser && isAdmin)}
                onUpdateDiscordUrl={handleUpdateDiscordUrl}
              />
              <span className="font-display text-xs sm:text-base font-extrabold tracking-tight text-white whitespace-nowrap shrink-0">
                BATTLE ULTRA SEA
              </span>
            </div>
          </div>
        </header>

        <main>
          {isGuestSupportPage ? (
            <SupportView
              isAdmin={false}
              currentUser={null}
              authToken=""
              userEmail={null}
              userRobloxName={null}
              supportConfig={fallbackSupportConfig}
              onUpdateSupportConfig={handleUpdateSupportConfig}
              onSubmitSupport={handleSubmitSupport}
              onRefreshState={() => fetchState(null)}
              onReturnToAnnouncement={() => navigateTo('announcement')}
              initialCardSupportDraft={pendingCardSupportDraft}
              onClearCardSupportDraft={() => setPendingCardSupportDraft(null)}
            />
          ) : isGuestDonatePage ? (
            <DonateView
              currentUser={null}
              initialQrMaintenance={portalState?.qrMaintenance}
              onOpenCardStore={() => navigateTo('cards')}
              onOpenCardSupport={(draft) => {
                setPendingCardSupportDraft(draft);
                navigateTo('support');
              }}
              onBack={() => navigateTo('announcement')}
            />
          ) : isGuestCardsPage ? (
            <BattleUltraSeaCardsView
              currentUser={null}
              authToken=""
              isAdmin={false}
              onRequireAuth={() => {
                setPendingAuthReturnPage('cards');
                setAddAccountMode(null);
                navigateTo('auth');
              }}
              onOpenDonate={() => navigateTo('donate')}
              onOpenCardSupport={(draft) => {
                setPendingCardSupportDraft(draft);
                navigateTo('support');
              }}
              onBack={() => navigateTo('announcement')}
            />
          ) : isGuestReviewsPage ? (
            <ReviewsView
              currentUser={null}
              authToken=""
              isAdmin={false}
              onRequireAuth={() => {
                setPendingAuthReturnPage('reviews');
                setAddAccountMode(null);
                navigateTo('auth');
              }}
              onBack={() => navigateTo('announcement')}
            />
          ) : (
            <AuthView
              initialMode={
                addAccountMode ?? (page === 'admin' ? 'claim-owner' : 'login')
              }
              onSuccess={handleAuthSuccess}
              onBack={addAccountMode && currentUser ? () => setAddAccountMode(null) : undefined}
              onOpenLoginSupport={() => {
                setAddAccountMode(null);
                navigateTo('support', 'ai=login');
              }}
              discordUrl={portalState?.discordUrl}
              canManageDiscord={Boolean(currentUser && isAdmin)}
              onUpdateDiscordUrl={handleUpdateDiscordUrl}
            />
          )}
        </main>
        <footer className="border-t border-slate-800/70 px-4 py-6 text-center text-xs text-slate-400">
          BATTLE ULTRA SEA · Cổng Thông Báo Cập Nhật &amp; Hỗ Trợ
        </footer>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-transparent pb-20 text-slate-100 md:pb-0">
      {/* Top Bar: Compact Brand + Account Menu on Mobile, Full 3-Zone Header on Desktop */}
      <header className="sticky top-0 z-40 border-b border-white/10 bg-[#0b1020]/85 backdrop-blur-md">
        <div className="mx-auto flex w-full max-w-[1440px] items-center justify-between gap-2 sm:gap-3 px-3 py-2.5 sm:px-6 sm:py-3.5 lg:px-8">
          {/* Mobile Brand & Active Page (Left) */}
          <div className="flex min-w-0 flex-1 items-center gap-1.5 sm:gap-2 md:hidden">
            <a
              href="#/"
              onClick={(e) => {
                e.preventDefault();
                navigateTo('announcement');
              }}
              className="font-display text-sm font-extrabold tracking-tight text-white whitespace-nowrap shrink-0"
            >
              BATTLE ULTRA SEA
            </a>
            <span aria-hidden="true" className="text-slate-600 text-xs shrink-0">
              ·
            </span>
            <span className="min-w-0 truncate text-xs font-semibold text-amber-300">
              {page === 'support'
                ? 'Support'
                : page === 'donate'
                ? 'Cổng Nạp Linh Thạch'
                : page === 'cards'
                ? 'Thẻ Game'
                : page === 'reviews'
                ? 'Đánh Giá'
                : page === 'codes'
                ? 'Code Mới'
                : page === 'community'
                ? 'Thành Viên'
                : page === 'members'
                ? 'Quản Lý TV'
                : page === 'profile'
                ? 'Hồ Sơ'
                : 'Thông Báo'}
            </span>
          </div>

          {/* Desktop Zone 1 (Top-Left Corner): Navigation buttons */}
          <div className="hidden md:flex min-w-0 flex-1 items-center gap-1.5 lg:gap-2 overflow-x-auto no-scrollbar">
            {page !== 'announcement' && (
              <button
                type="button"
                onClick={() => navigateTo('announcement')}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-600 bg-[#0d1e36] px-2.5 lg:px-3.5 py-2 text-xs lg:text-sm font-bold text-slate-100 transition-colors hover:border-cyan-400/60 hover:text-cyan-200 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400"
              >
                <ArrowLeft className="h-4 w-4 shrink-0" />
                <span>Thông Báo</span>
              </button>
            )}
            {page !== 'donate' && (
              <button
                type="button"
                onClick={() => navigateTo('donate')}
                className="inline-flex items-center gap-1.5 rounded-xl border border-pink-400/70 bg-pink-500/15 px-2.5 lg:px-3.5 py-2 text-xs lg:text-sm font-bold text-pink-200 transition-colors hover:bg-pink-500/25 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pink-400"
              >
                <img
                  src={LINH_THACH_ICON_URL}
                  alt=""
                  aria-hidden="true"
                  className="h-4 w-4 shrink-0 object-contain drop-shadow-[0_0_6px_rgba(245,158,11,0.55)]"
                />
                <span>Cổng Nạp Linh Thạch</span>
              </button>
            )}
            {page !== 'cards' && (
              <button
                type="button"
                onClick={() => navigateTo('cards')}
                className="inline-flex items-center gap-1.5 rounded-xl border border-cyan-400/70 bg-cyan-500/15 px-2.5 lg:px-3.5 py-2 text-xs lg:text-sm font-bold text-cyan-200 transition-colors hover:bg-cyan-500/25 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400"
              >
                <CreditCard className="h-4 w-4 shrink-0" />
                <span>Thẻ Game</span>
              </button>
            )}
            {page !== 'support' && (
              <button
                type="button"
                onClick={() => navigateTo('support')}
                className="inline-flex items-center gap-1.5 rounded-xl border border-amber-400/70 bg-amber-400/15 px-2.5 lg:px-3.5 py-2 text-xs lg:text-sm font-bold text-amber-300 transition-colors hover:bg-amber-400/25 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
              >
                <SupportTicketIcon className="h-[18px] w-auto shrink-0" />
                <span>Support</span>
              </button>
            )}
            {page !== 'reviews' && (
              <button
                type="button"
                onClick={() => navigateTo('reviews')}
                className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-400/70 bg-emerald-500/15 px-2.5 lg:px-3.5 py-2 text-xs lg:text-sm font-bold text-emerald-200 transition-colors hover:bg-emerald-500/25 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
              >
                <Star className="h-4 w-4 shrink-0 text-amber-300 fill-amber-400/30" />
                <span>Đánh Giá</span>
              </button>
            )}
            {page !== 'codes' && (
              <button
                type="button"
                onClick={() => navigateTo('codes')}
                className="inline-flex items-center gap-1.5 rounded-xl border border-red-400/70 bg-red-500/15 px-2.5 lg:px-3.5 py-2 text-xs lg:text-sm font-bold text-red-200 transition-colors hover:bg-red-500/25 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400"
              >
                <Gift className="h-4 w-4 shrink-0" />
                <span>Code Mới</span>
              </button>
            )}
            {page !== 'community' && (
              <button
                type="button"
                onClick={() => navigateTo('community')}
                className="inline-flex items-center gap-1.5 rounded-xl border border-sky-400/70 bg-sky-500/15 px-2.5 lg:px-3.5 py-2 text-xs lg:text-sm font-bold text-sky-200 transition-colors hover:bg-sky-500/25 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
              >
                <Users className="h-4 w-4 shrink-0" />
                <span>Thành Viên</span>
              </button>
            )}
            {canViewMembers && page !== 'members' && (
              <button
                type="button"
                onClick={() => navigateTo('members')}
                className="inline-flex items-center gap-1.5 rounded-xl border border-cyan-400/70 bg-cyan-500/15 px-2.5 lg:px-3.5 py-2 text-xs lg:text-sm font-bold text-cyan-200 transition-colors hover:bg-cyan-500/25 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400"
              >
                <ShieldCheck className="h-4 w-4 shrink-0" />
                <span>Quản Lý TV</span>
              </button>
            )}
          </div>

          {/* Desktop Zone 2: Single active page title (only shown when wide enough so nav + menu never clip) */}
          <div className="hidden 2xl:flex items-center justify-center text-sm font-semibold shrink-0 px-2">
            {page === 'profile' ? (
              <span className="text-white underline underline-offset-8 decoration-amber-400 whitespace-nowrap shrink-0">
                Hồ Sơ Cá Nhân
              </span>
            ) : page === 'support' ? (
              <span className="text-white underline underline-offset-8 decoration-amber-400 whitespace-nowrap shrink-0">
                Hỗ Trợ Roblox
              </span>
            ) : page === 'donate' ? (
              <span className="text-white underline underline-offset-8 decoration-pink-400 whitespace-nowrap shrink-0">
                Cổng Nạp Linh Thạch
              </span>
            ) : page === 'cards' ? (
              <span className="text-white underline underline-offset-8 decoration-cyan-400 whitespace-nowrap shrink-0">
                Thẻ Battle Ultra Sea
              </span>
            ) : page === 'reviews' ? (
              <span className="text-white underline underline-offset-8 decoration-emerald-400 whitespace-nowrap shrink-0">
                Đánh Giá Website
              </span>
            ) : page === 'codes' ? (
              <span className="text-white underline underline-offset-8 decoration-red-400 whitespace-nowrap shrink-0">
                Nhận Code Mới
              </span>
            ) : page === 'community' ? (
              <span className="text-white underline underline-offset-8 decoration-sky-400 whitespace-nowrap shrink-0">
                Thành Viên Cộng Đồng
              </span>
            ) : page === 'members' ? (
              <span className="text-white underline underline-offset-8 decoration-cyan-400 whitespace-nowrap shrink-0">
                Quản Lý Thành Viên Hệ Thống
              </span>
            ) : (
              <span className="text-white underline underline-offset-8 decoration-amber-400 whitespace-nowrap shrink-0">
                Thông Báo Cập Nhật
              </span>
            )}
          </div>

          {/* Zone 3: Discord Button & Desktop Brand wordmark & 3-line Menu Button */}
          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            <DiscordButton
              discordUrl={portalState?.discordUrl}
              canManage={isAdmin}
              onUpdateDiscordUrl={handleUpdateDiscordUrl}
              compact
            />

            <a
              href="#/"
              onClick={(e) => {
                e.preventDefault();
                navigateTo('announcement');
              }}
              className="hidden lg:inline font-display text-base font-extrabold tracking-tight text-white whitespace-nowrap shrink-0"
            >
              BATTLE ULTRA SEA
            </a>

            {(currentUser || authToken) && (
              <button
                type="button"
                onClick={() => navigateTo(page === 'profile' ? 'announcement' : 'profile')}
                aria-label="Mở menu hồ sơ tài khoản"
                className={`inline-flex h-10 w-10 sm:h-10 sm:w-10 shrink-0 items-center justify-center rounded-xl border transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 ${
                  page === 'profile'
                    ? 'border-amber-400/80 bg-amber-400/20 text-amber-300 shadow-md'
                    : 'border-slate-600 bg-[#0d1e36] text-slate-100 hover:border-amber-400/60 hover:text-amber-200'
                }`}
              >
                <Menu className="h-5 w-5" />
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="relative z-10">
        {loading ? (
          <div className="flex min-h-[60vh] flex-col items-center justify-center gap-3 px-4 text-slate-400">
            <Loader2 className="h-8 w-8 animate-spin text-amber-400" />
            <span className="text-sm text-center">Đang tải cổng thông tin BATTLE ULTRA SEA...</span>
          </div>
        ) : loadError || !portalState ? (
          <div className="mx-4 mt-12 sm:mx-auto sm:mt-16 max-w-md rounded-2xl border border-red-500/40 bg-[#0d1e36] p-6 text-center">
            <p className="text-sm text-red-200">{loadError || 'Lỗi tải dữ liệu.'}</p>
            <button
              type="button"
              onClick={() => fetchState()}
              className="mt-4 min-h-[44px] rounded-xl border border-slate-600 bg-[#071222] px-5 py-2.5 text-sm font-semibold text-white hover:border-amber-400 cursor-pointer"
            >
              Thử lại
            </button>
          </div>
        ) : page === 'profile' && currentUser ? (
          <ProfileView
            currentUser={currentUser}
            authToken={authToken || ''}
            profile={userProfile}
            profileLoading={profileLoading}
            savedSessions={savedSessions}
            onProfileUpdated={handleProfileUpdated}
            onSwitchSession={handleSwitchSession}
            onOpenAuthGate={(mode) => setAddAccountMode(mode)}
            onOpenMembers={isAdmin ? () => navigateTo('members') : undefined}
            onOpenBattleCardAdmin={isAdmin ? () => navigateTo('cards', 'tab=admin') : undefined}
            onOpenCardStore={() => navigateTo('cards')}
            onOpenDonateQr={() => navigateTo('donate', 'tab=qr')}
            onRecoverToken={recoverAuthToken}
            onLogout={handleLogout}
            onBack={() => navigateTo('announcement')}
          />
        ) : page === 'support' ? (
          <SupportView
            isAdmin={isAdmin}
            currentUser={currentUser}
            authToken={authToken || ''}
            userEmail={currentUser.authType === 'gmail' ? currentUser.identifier : null}
            userRobloxName={currentUser.authType === 'roblox' ? currentUser.identifier : null}
            supportConfig={portalState.support}
            onUpdateSupportConfig={handleUpdateSupportConfig}
            onSubmitSupport={handleSubmitSupport}
            onRefreshState={() => fetchState()}
            onReturnToAnnouncement={() => navigateTo('announcement')}
            initialCardSupportDraft={pendingCardSupportDraft}
            onClearCardSupportDraft={() => setPendingCardSupportDraft(null)}
          />
        ) : page === 'donate' ? (
          <DonateView
            currentUser={currentUser}
            authToken={authToken || ''}
            isAdmin={isAdmin}
            isOwner={isOwner}
            initialQrMaintenance={portalState?.qrMaintenance}
            onQrMaintenanceUpdated={(nextQr) => {
              setPortalState((prev) => {
                if (!prev) return prev;
                const updated = { ...prev, qrMaintenance: nextQr, updatedAt: new Date().toISOString() };
                writeCachedPortalState(updated, true);
                return updated;
              });
            }}
            onRecoverToken={recoverAuthToken}
            onProfileUpdated={handleProfileUpdated}
            onOpenCardStore={() => navigateTo('cards')}
            onOpenCardSupport={(draft) => {
              setPendingCardSupportDraft(draft);
              navigateTo('support');
            }}
            onBack={() => navigateTo('announcement')}
          />
        ) : page === 'cards' ? (
          <BattleUltraSeaCardsView
            currentUser={currentUser}
            authToken={authToken || ''}
            isAdmin={isAdmin}
            isOwner={isOwner}
            userProfile={userProfile}
            onRecoverToken={recoverAuthToken}
            onRefreshAuth={recoverAuthToken}
            onProfileUpdated={handleProfileUpdated}
            onOpenDonate={() => navigateTo('donate')}
            onOpenProfileCardManager={
              isOwner ? () => navigateTo('profile', 'section=manage-cards') : undefined
            }
            onOpenCardSupport={(draft) => {
              setPendingCardSupportDraft(draft);
              navigateTo('support');
            }}
            onBack={() => navigateTo('announcement')}
          />
        ) : page === 'reviews' ? (
          <ReviewsView
            currentUser={currentUser}
            authToken={authToken || ''}
            isAdmin={isAdmin}
            onRecoverToken={recoverAuthToken}
            onRequireAuth={() => setAddAccountMode('login')}
            onBack={() => navigateTo('announcement')}
          />
        ) : page === 'codes' ? (
          <CodesView
            isAdmin={canEditContent}
            codes={portalState.codes ?? []}
            onUpdateCodes={handleUpdateCodes}
          />
        ) : page === 'community' ? (
          <PublicMembersView onBack={() => navigateTo('announcement')} />
        ) : page === 'members' && canViewMembers ? (
          <MembersView
            authToken={authToken || ''}
            currentUser={currentUser}
            canEditRoles={canEditRoles}
            canBanMembers={canBanMembers}
            canResetAccounts={isAdmin}
            canManageBalance={isAdmin}
            onRecoverToken={recoverAuthToken}
            onBack={() => navigateTo('announcement')}
          />
        ) : (
          <AnnouncementView
            isAdmin={canEditContent}
            announcement={portalState.announcement}
            maintenance={portalState.maintenance}
            notificationsEnabled={notificationsEnabled}
            notifyBusy={notifyBusy}
            notifyNotice={notifyNotice}
            onUpdateAnnouncement={handleUpdateAnnouncement}
            onToggleInterest={handleToggleInterest}
            onToggleNotifications={handleToggleNotifications}
            onUpdateMaintenance={handleUpdateMaintenance}
          />
        )}
      </main>

      <footer className="relative z-10 border-t border-slate-800/70 px-4 py-6 text-center text-xs text-slate-400">
        BATTLE ULTRA SEA · Cổng Thông Báo Cập Nhật &amp; Hỗ Trợ
      </footer>

      {/* Mobile Fixed Bottom Thumb-Zone Navigation Bar */}
      <nav
        aria-label="Điều hướng chính trên điện thoại"
        className="md:hidden fixed bottom-0 left-0 right-0 z-40 border-t border-white/15 bg-[#0b1020]/95 backdrop-blur-md pb-[env(safe-area-inset-bottom)]"
      >
        <div className="flex h-14 overflow-x-auto no-scrollbar">
          <button
            type="button"
            onClick={() => navigateTo('announcement')}
            className={`flex-1 min-w-[58px] px-1 flex flex-col items-center justify-center gap-0.5 text-[10px] sm:text-[11px] font-semibold transition-colors cursor-pointer ${
              page === 'announcement' ? 'text-amber-300' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Bell className="h-5 w-5 shrink-0" />
            <span className="whitespace-nowrap">Thông Báo</span>
          </button>

          <button
            type="button"
            onClick={() => navigateTo('support')}
            className={`flex-1 min-w-[58px] px-1 flex flex-col items-center justify-center gap-0.5 text-[10px] sm:text-[11px] font-semibold transition-colors cursor-pointer ${
              page === 'support' ? 'text-amber-300' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <SupportTicketIcon className="h-5 w-auto shrink-0" />
            <span className="whitespace-nowrap">Support</span>
          </button>

          <button
            type="button"
            onClick={() => navigateTo('donate')}
            className={`flex-1 min-w-[78px] px-2 flex flex-col items-center justify-center gap-0.5 text-[10px] sm:text-[11px] font-semibold transition-colors cursor-pointer ${
              page === 'donate' ? 'text-pink-300' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <img
              src={LINH_THACH_ICON_URL}
              alt=""
              aria-hidden="true"
              className="h-5 w-5 shrink-0 object-contain drop-shadow-[0_0_6px_rgba(245,158,11,0.55)]"
            />
            <span className="whitespace-nowrap">Cổng Nạp Linh Thạch</span>
          </button>

          <button
            type="button"
            onClick={() => navigateTo('cards')}
            className={`flex-1 min-w-[58px] px-1 flex flex-col items-center justify-center gap-0.5 text-[10px] sm:text-[11px] font-semibold transition-colors cursor-pointer ${
              page === 'cards' ? 'text-cyan-300' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <CreditCard className="h-5 w-5 shrink-0" />
            <span className="whitespace-nowrap">Thẻ Game</span>
          </button>

          <button
            type="button"
            onClick={() => navigateTo('reviews')}
            className={`flex-1 min-w-[58px] px-1 flex flex-col items-center justify-center gap-0.5 text-[10px] sm:text-[11px] font-semibold transition-colors cursor-pointer ${
              page === 'reviews' ? 'text-emerald-300' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Star className="h-5 w-5 shrink-0 text-amber-300 fill-amber-400/30" />
            <span className="whitespace-nowrap">Đánh Giá</span>
          </button>

          <button
            type="button"
            onClick={() => navigateTo('codes')}
            className={`flex-1 min-w-[58px] px-1 flex flex-col items-center justify-center gap-0.5 text-[10px] sm:text-[11px] font-semibold transition-colors cursor-pointer ${
              page === 'codes' ? 'text-red-300' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Gift className="h-5 w-5 shrink-0" />
            <span className="whitespace-nowrap">Code Mới</span>
          </button>

          <button
            type="button"
            onClick={() => navigateTo('community')}
            className={`flex-1 min-w-[58px] px-1 flex flex-col items-center justify-center gap-0.5 text-[10px] sm:text-[11px] font-semibold transition-colors cursor-pointer ${
              page === 'community' ? 'text-sky-300' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Users className="h-5 w-5 shrink-0" />
            <span className="whitespace-nowrap">Thành Viên</span>
          </button>

          {canViewMembers && (
            <button
              type="button"
              onClick={() => navigateTo('members')}
              className={`flex-1 min-w-[58px] px-1 flex flex-col items-center justify-center gap-0.5 text-[10px] sm:text-[11px] font-semibold transition-colors cursor-pointer ${
                page === 'members' ? 'text-cyan-300' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <ShieldCheck className="h-5 w-5 shrink-0" />
              <span className="whitespace-nowrap">Quản Lý TV</span>
            </button>
          )}
        </div>
      </nav>
    </div>
  );
}
