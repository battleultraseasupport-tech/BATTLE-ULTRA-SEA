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
  updatedAt?: string;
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
  verified?: boolean;
  verifiedAt?: string | null;
}

export type AppPage =
  | 'announcement'
  | 'codes'
  | 'support'
  | 'donate'
  | 'reviews'
  | 'community'
  | 'auth'
  | 'admin'
  | 'members'
  | 'profile'
  | 'reset-password';

export interface PublicMember {
  publicId: string;
  displayName: string;
  avatarUrl: string;
  role: UserRole;
  isOwner?: boolean;
  verified: boolean;
  verifiedAt?: string | null;
  createdAt: string;
}

export interface VerificationRecord {
  key: string;
  identifier: string;
  authType: AuthProviderType;
  status: 'verified' | 'pending';
  mode: 'instant' | '30_days';
  requestedAt: string;
  grantAt: string;
  verifiedAt: string | null;
  emailSent: boolean;
  emailSentAt: string | null;
  grantedBy: string;
}

export interface WebReview {
  id: string;
  rating: number;
  comment: string;
  authorIdentifier: string;
  authorAuthType: AuthProviderType;
  authorRole: UserRole;
  isOwner?: boolean;
  authorVerified?: boolean;
  createdAt: string;
}

export interface LinhThachTransaction {
  id: string;
  type?: string;
  cardType?: string;
  cardAmount?: number;
  note?: string;
  senderIdentifier: string;
  senderAuthType: AuthProviderType | 'system';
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

