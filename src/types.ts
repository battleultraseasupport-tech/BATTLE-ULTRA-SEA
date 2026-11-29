export interface UpdateAnnouncement {
  title: string;
  version: string;
  releaseDate: string;
  summary: string;
  highlights: string[];
  interestCount: number;
}

export interface MaintenanceConfig {
  enabled: boolean;
  title: string;
  message: string;
  startTime: string;
  endTime: string;
}

export interface SupportConfig {
  recipientEmail?: string;
  additionalRecipientEmails?: string[];
  categories: string[];
  nextTicketNumber: number;
}

export interface GiftCodeRow {
  code: string;
  reward: string;
  duration: string;
}

export interface PortalState {
  announcement: UpdateAnnouncement;
  maintenance: MaintenanceConfig;
  support: SupportConfig;
  codes: GiftCodeRow[];
  discordUrl?: string;
}

export type UserRole = 'admin' | 'manager' | 'tester' | 'user';
export type AuthProviderType = 'gmail' | 'roblox';

export interface AuthUser {
  identifier: string;
  authType: AuthProviderType;
  role: UserRole;
}

export interface UserProfile {
  displayName: string;
  avatarUrl: string;
  linhThach: number;
  linhThachExact?: string;
  linhThachInf?: boolean;
  linhThachUnlocked: boolean;
  giftBoxClaimed?: boolean;
  giftBoxBlockedReason?: string;
}

export type AppPage =
  | 'announcement'
  | 'codes'
  | 'support'
  | 'donate'
  | 'reviews'
  | 'auth'
  | 'admin'
  | 'members'
  | 'profile'
  | 'reset-password';

export interface WebReview {
  id: string;
  rating: number;
  comment: string;
  authorIdentifier: string;
  authorAuthType: AuthProviderType;
  authorRole: UserRole;
  isOwner?: boolean;
  createdAt: string;
}

export interface LinhThachTransaction {
  id: string;
  senderIdentifier: string;
  senderAuthType: AuthProviderType;
  recipientIdentifier: string;
  recipientAuthType: AuthProviderType;
  amount: number;
  amountExact: string;
  createdAt: string;
}

export function formatTicketCode(ticketNumber: number): string {
  const safeNum = Math.max(0, Math.floor(ticketNumber));
  return `TICKET-${String(safeNum).padStart(7, '0')}`;
}

