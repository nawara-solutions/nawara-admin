import { OrganizationId } from '../../../core/context/scope.model';
import { invitationTypeProblem } from './admin-invitation.model';

/**
 * Organization join codes (M3; Auth, verified at nawara-core `b1baacc`: `membership/organization.controller.ts`,
 * `onboarding/dto.ts`, `onboarding/onboarding.service.ts`, `crypto/join-code.ts`). A join code is an onboarding
 * credential a person types in the product app to ask to join the Organization. Admin creates, lists and revokes codes;
 * it never redeems one. Everything here is pure.
 */

/** Core's resolver order: inactive (revoked), expired, used up; otherwise active. Machine values. */
export type JoinCodeStatus = 'revoked' | 'expired' | 'exhausted' | 'active';

/** One code as Core lists it: METADATA ONLY. The plaintext can never be read again. */
export interface JoinCode {
  readonly id: string;
  /** Opaque, platform-defined registration audience: user data, shown as is, never translated. */
  readonly audience: string;
  readonly requiresApproval: boolean;
  /** An onboarding hint for the product app only: Auth enforces nothing from it. */
  readonly requiresSubscription: boolean;
  /** UTC instants, ISO 8601 with `Z`. */
  readonly expiresAt: string;
  readonly createdAt: string;
  /** `null`: unlimited. */
  readonly maxUses: number | null;
  readonly usedCount: number;
  readonly isActive: boolean;
  readonly revokedAt: string | null;
  /** Derived in Core's order (`joinCodeStatusOf`). */
  readonly status: JoinCodeStatus;
}

export interface JoinCodeList {
  readonly organizationId: OrganizationId;
  /** Newest first, as Core orders them; no pagination. */
  readonly codes: readonly JoinCode[];
}

/** Exactly Core's body (`CreateJoinCodeDto`); an absent optional field is omitted, never `null`. */
export interface CreateJoinCodeRequest {
  readonly audience: string;
  readonly requiresApproval: boolean;
  readonly requiresSubscription: boolean;
  readonly expiresInDays?: number;
  readonly maxUses?: number;
}

/** Core's `201` answer. `code` is the plaintext, returned ONCE: it lives only in this answer and the dialog. */
export interface CreatedJoinCode {
  readonly id: string;
  readonly audience: string;
  readonly requiresApproval: boolean;
  readonly requiresSubscription: boolean;
  readonly expiresAt: string;
  readonly createdAt: string;
  readonly maxUses: number | null;
  readonly usedCount: number;
  /** Shown as `PREFIX-XXXXX-XXXXX` (the Platform key's cosmetic prefix) or `XXXXX-XXXXX`. */
  readonly code: string;
}

/** The expiry choices Admin offers (owner decision D1), all inside Core's 1–365 days; Core's own default is 30. */
export const JOIN_CODE_EXPIRY_PRESETS = [7, 30, 90, 365] as const;
export type JoinCodeExpiry = (typeof JOIN_CODE_EXPIRY_PRESETS)[number];
export const DEFAULT_JOIN_CODE_EXPIRY: JoinCodeExpiry = 30;

/** Core's audience label rule, the same as the invitation type's (`admin` is reserved). */
export const AUDIENCE_MAX = 32;
export const audienceProblem = invitationTypeProblem;

/** Core's `maxUses` bounds; empty means unlimited (the field is omitted). */
export const MAX_USES_LIMIT = 100_000;

export type MaxUsesProblem = 'notWholeNumber' | 'outOfRange';

/** Pure: the typed maximum uses as Core takes it (`null`: unlimited), or why it is refused. */
export function maxUsesOf(typed: string): { value: number | null } | { problem: MaxUsesProblem } {
  const value = typed.trim();
  if (value === '') return { value: null };
  if (!/^\d+$/.test(value)) return { problem: 'notWholeNumber' };
  const uses = Number(value);
  return uses >= 1 && uses <= MAX_USES_LIMIT ? { value: uses } : { problem: 'outOfRange' };
}

/** The request for the dialog's values: Core's fields only; unlimited uses omit `maxUses`. */
export function joinCodeRequestOf(
  audience: string,
  requiresApproval: boolean,
  requiresSubscription: boolean,
  expiresInDays: JoinCodeExpiry,
  maxUses: number | null,
): CreateJoinCodeRequest {
  return {
    audience,
    requiresApproval,
    requiresSubscription,
    expiresInDays,
    ...(maxUses === null ? {} : { maxUses }),
  };
}
