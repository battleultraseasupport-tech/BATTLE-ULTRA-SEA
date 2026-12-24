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

export interface QrMaintenanceConfig {
  enabled: boolean;
  message?: string;
  updatedAt?: string;
}

export interface PortalState {
  announcement: UpdateAnnouncement;
  maintenance: MaintenanceConfig;
  qrMaintenance?: QrMaintenanceConfig;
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
  isOwner?: boolean;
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
  | 'cards'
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
  recipientAuthType: AuthProviderType | 'system';
  amount: number;
  amountExact: string;
  createdAt: string;
}

export interface CardValidationCheck {
  formatValid: boolean;
  duplicateDetected: boolean;
  usableAssessment: 'valid_format' | 'warning_format' | 'duplicate' | 'invalid';
  detail: string;
}

export const BATTLE_CARD_TYPE_LABEL = 'BATTLE ULTRA SEA' as const;
export const BATTLE_CARD_DENOMINATIONS = [10000, 20000, 50000, 100000, 200000, 500000] as const;
export const BATTLE_CARD_WARNING =
  'LƯU Ý! THẺ NÀY CHỈ TÁC DỤNG VỚI GAME CỦA CHÚNG TÔI KHÔNG HOẠT ĐỘNG BÊN KHÁC HÃY LƯU Ý TRƯỚC KHI NẠP';

export interface BattleUltraSeaCardRecord {
  id: string;
  orderCode: string;
  cardType: 'BATTLE ULTRA SEA';
  amount: number;
  linhThachValue: number;
  serial: string;
  code: string;
  buyerIdentifier: string;
  buyerAuthType: AuthProviderType;
  buyerDisplayName: string;
  recipientEmail: string;
  paymentMethod: 'linh_thach' | 'qr' | 'admin_issue' | 'owner_test';
  isTestCard?: boolean;
  status: 'pending_payment' | 'issued' | 'redeemed' | 'cancelled' | 'revoked';
  emailSent: boolean;
  emailSentAt: string | null;
  emailNote?: string;
  note?: string;
  createdAt: string;
  issuedAt: string | null;
  issuedBy: string | null;
  redeemedAt: string | null;
  redeemedBy: string | null;
  redeemedAuthType: AuthProviderType | null;
}

export interface CardRechargeRecord {
  id: string;
  cardType: 'BATTLE ULTRA SEA';
  declaredAmount: number;
  actualAmount?: number;
  linhThachAmount: number;
  serial: string;
  pin: string;
  userIdentifier: string;
  userAuthType: AuthProviderType;
  userDisplayName?: string;
  status: 'pending' | 'approved' | 'rejected';
  validationCheck: CardValidationCheck;
  checkedAt?: string | null;
  checkedBy?: string | null;
  verifiedNote?: string;
  rejectReason?: string;
  createdAt: string;
  processedAt?: string | null;
  processedBy?: string | null;
}

export type CardSupportStatusCode =
  | 'valid_unused'
  | 'wrong_denomination'
  | 'already_redeemed'
  | 'pending_payment'
  | 'cancelled_or_revoked'
  | 'serial_code_mismatch'
  | 'invalid_format'
  | 'not_found'
  | 'missing_input';

export interface CardSupportInspection {
  statusCode: CardSupportStatusCode;
  statusLabel: string;
  severity: 'success' | 'warning' | 'error' | 'info';
  cardType: 'BATTLE ULTRA SEA';
  matchedBy: 'exact_pair' | 'serial_only' | 'code_only' | 'order_code' | 'recharge_log' | 'none';
  orderCode: string | null;
  declaredAmount: number | null;
  actualAmount: number | null;
  linhThachValue: number | null;
  serialInput: string;
  serialLength: number;
  serialFormatValid: boolean;
  codeInputMasked: string;
  codeLength: number;
  codeFormatValid: boolean;
  cardStatus: string | null;
  paymentMethod: string | null;
  buyerMasked: string | null;
  recipientEmailMasked: string | null;
  emailSent: boolean | null;
  issuedAt: string | null;
  redeemedAt: string | null;
  redeemedByMasked: string | null;
  redeemedMatchesCaller: boolean;
  rechargeRecordId: string | null;
  rechargeStatus: string | null;
  linhThachCredited: number | null;
  summary: string;
  recommendedAction: string;
}

export interface CardSupportTicketRecord {
  id: string;
  ticketCode: string;
  displayName: string;
  robloxId: string;
  senderEmail: string;
  issueCategory: string;
  description: string;
  declaredAmount: number | null;
  serial: string;
  codeMasked: string;
  orderCode: string | null;
  inspection: CardSupportInspection;
  aiSummary: string | null;
  status: 'open' | 'resolved';
  resolutionNote?: string;
  resolvedBy?: string;
  resolvedAt?: string | null;
  emailDispatched: boolean;
  createdAt: string;
}

export interface CardSupportDraft {
  amount?: number;
  serial?: string;
  code?: string;
  orderCode?: string;
  issueCategory?: string;
  description?: string;
}

export function formatTicketCode(ticketNumber: number): string {
  const safeNum = Math.max(0, Math.floor(ticketNumber));
  return `TICKET-${String(safeNum).padStart(7, '0')}`;
}

