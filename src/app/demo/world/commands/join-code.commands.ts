import { OrganizationId } from '../../../core/context/scope.model';
import { AppError } from '../../../core/errors/app-error';
import { CommandOutcome } from '../demo-world';
import { AdminIdentityId, DemoWorldTables, JoinCodeRecord } from '../records';
import { activeAssignments } from '../selectors';

/**
 * Organization join-code commands of the demo world (M3; development builds only), applied through `DemoWorld.commit`.
 * They follow Auth's contract, verified at nawara-core `b1baacc`:
 * - `membership/organization.controller.ts`: `POST|GET /auth/organizations/:id/join-codes`, `POST …/:codeId/revoke`;
 *   authority is the owner of the Organization's Company, an operator with an active assignment on its Platform, or an
 *   organization admin (not an Admin actor); everyone else gets ONE collapsed `404`;
 * - `onboarding/dto.ts` `CreateJoinCodeDto`: `audience` (`^(?!admin$)[a-z][a-z0-9_-]{0,31}$`), `requiresApproval` and
 *   `requiresSubscription` (required booleans), `expiresInDays` (optional integer 1–365, default 30), `maxUses`
 *   (optional integer 1–100,000; unlimited when omitted);
 * - `onboarding/onboarding.service.ts`: the record keeps an HMAC of the code (the demo keeps nothing of it), the code is
 *   returned ONCE; a revoke is final and needs a code not yet revoked (an expired or used-up code is still revocable);
 *   the resolver refuses a code in this order: inactive, expired, used up.
 * Nothing here records a use: Admin administers codes, it never redeems one.
 */

const DAY_MS = 86_400_000;
const NOT_FOUND: AppError = { kind: 'not_found', code: 'not_found', status: 404 };

export const JOIN_CODE_AUDIENCE = /^(?!admin$)[a-z][a-z0-9_-]{0,31}$/;
export const JOIN_CODE_EXPIRY_DAYS = { min: 1, default: 30, max: 365 } as const;
export const JOIN_CODE_MAX_USES = { min: 1, max: 100_000 } as const;
const ALLOWED = [
  'audience',
  'requiresApproval',
  'requiresSubscription',
  'expiresInDays',
  'maxUses',
];

/** Core's `400 validation_error` (Admin's `validation` kind carries no code: it never branches on one). */
const validation = (field: string): AppError => ({
  kind: 'validation',
  messages: [`${field} is not valid`],
  status: 400,
});

export interface NormalisedJoinCodeCreate {
  readonly audience: string;
  readonly requiresApproval: boolean;
  readonly requiresSubscription: boolean;
  readonly expiresInDays: number;
  readonly maxUses: number | null;
}

const isIntegerIn = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;

/** Core's DTO validation (unknown fields refused): every refusal is `400 validation_error`. */
export function normaliseJoinCodeCreate(raw: unknown): NormalisedJoinCodeCreate | AppError {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return validation('body');
  const body = raw as Record<string, unknown>;
  for (const key of Object.keys(body)) if (!ALLOWED.includes(key)) return validation(key);
  const { audience, requiresApproval, requiresSubscription, expiresInDays, maxUses } = body;
  if (typeof audience !== 'string' || !JOIN_CODE_AUDIENCE.test(audience))
    return validation('audience');
  if (typeof requiresApproval !== 'boolean') return validation('requiresApproval');
  if (typeof requiresSubscription !== 'boolean') return validation('requiresSubscription');
  if (
    expiresInDays !== undefined &&
    !isIntegerIn(expiresInDays, JOIN_CODE_EXPIRY_DAYS.min, JOIN_CODE_EXPIRY_DAYS.max)
  )
    return validation('expiresInDays');
  if (
    maxUses !== undefined &&
    !isIntegerIn(maxUses, JOIN_CODE_MAX_USES.min, JOIN_CODE_MAX_USES.max)
  )
    return validation('maxUses');
  return {
    audience,
    requiresApproval,
    requiresSubscription,
    expiresInDays: expiresInDays ?? JOIN_CODE_EXPIRY_DAYS.default,
    maxUses: maxUses ?? null,
  };
}

/**
 * Core's authority over an Organization's join codes (`PlatformAccessService.organizationAuthority`): `owner` for the
 * owner of its Platform's Company, `operator` for an operator actively assigned to that Platform; `null` for anyone else
 * and for an unknown Organization (Core's one collapsed `404`). Only the owner needs a step-up.
 */
export function joinCodeAuthority(
  world: DemoWorldTables,
  actor: AdminIdentityId,
  organization: OrganizationId,
): 'owner' | 'operator' | null {
  const record = world.organizations.find((o) => o.id === organization);
  const platform = record && world.platforms.find((p) => p.id === record.platformId);
  if (platform === undefined || platform.companyId !== world.company.id) return null;
  if (world.company.ownerId === actor) return 'owner';
  return activeAssignments(world).some(
    (a) => a.operatorId === actor && a.platformId === platform.id,
  )
    ? 'operator'
    : null;
}

/** Core's resolver order (`onboarding.service.ts`): inactive (revoked), then expired, then used up. */
export type JoinCodeStatus = 'revoked' | 'expired' | 'exhausted' | 'active';

export function joinCodeStatusOf(
  code: Pick<JoinCodeRecord, 'isActive' | 'expiresAt' | 'maxUses' | 'usedCount'>,
  now: number,
): JoinCodeStatus {
  if (!code.isActive) return 'revoked';
  if (Date.parse(code.expiresAt) <= now) return 'expired';
  if (code.maxUses !== null && code.usedCount >= code.maxUses) return 'exhausted';
  return 'active';
}

/** The ids of run-time join codes: UUID-shaped, numbered from the world's sequence. */
export const runtimeJoinCodeId = (n: number) =>
  `5c0de7a1-6b2f-4c3d-9e8f-${n.toString(16).padStart(12, '0')}`;

/** The Core-format cosmetic prefix of a Platform key (`crypto/join-code.ts`): upper case, A–Z and 0–9, 12 at most. */
export const joinCodePrefixOf = (platformKey: string | null): string =>
  (platformKey ?? '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 12);

export interface CreateJoinCodeInput {
  readonly organizationId: OrganizationId;
  readonly request: NormalisedJoinCodeCreate;
  readonly actor: AdminIdentityId;
  /** The session's user id: Core's `createdBy`. */
  readonly createdBy: string;
  readonly now: number;
}

/** Adds one active join code's metadata (never the code) and a simulated `join_code.created` activity record. */
export function createJoinCode(
  world: DemoWorldTables,
  input: CreateJoinCodeInput,
): CommandOutcome<JoinCodeRecord> {
  if (joinCodeAuthority(world, input.actor, input.organizationId) === null)
    return { ok: false, error: NOT_FOUND };
  const organization = world.organizations.find((o) => o.id === input.organizationId)!;
  const sequence = world.sequence + 1;
  const createdAt = new Date(input.now).toISOString();
  const code: JoinCodeRecord = {
    id: runtimeJoinCodeId(sequence),
    organizationId: organization.id,
    platformId: organization.platformId,
    audience: input.request.audience,
    requiresApproval: input.request.requiresApproval,
    requiresSubscription: input.request.requiresSubscription,
    expiresAt: new Date(input.now + input.request.expiresInDays * DAY_MS).toISOString(),
    createdAt,
    maxUses: input.request.maxUses,
    usedCount: 0,
    isActive: true,
    createdBy: input.createdBy,
    revokedAt: null,
    revokedBy: null,
  };
  return {
    ok: true,
    result: code,
    world: {
      ...world,
      sequence,
      joinCodes: [...world.joinCodes, code],
      activity: [
        ...world.activity,
        {
          id: `join-code-activity-created-${sequence}`,
          platformId: organization.platformId,
          organizationId: organization.id,
          action: 'join_code.created',
          occurredAt: createdAt,
        },
      ],
    },
  };
}

export interface RevokeJoinCodeInput {
  readonly organizationId: OrganizationId;
  readonly codeId: string;
  readonly actor: AdminIdentityId;
  readonly revokedBy: string;
  readonly now: number;
}

/**
 * Revokes a join code for good: Core's conditional update (this Organization's code, not yet revoked; an expired or used
 * up one is revocable). Anything else, including a second revoke and another Organization's code, is the same `404`.
 * Memberships made with the code are untouched.
 */
export function revokeJoinCode(
  world: DemoWorldTables,
  input: RevokeJoinCodeInput,
): CommandOutcome<JoinCodeRecord> {
  if (joinCodeAuthority(world, input.actor, input.organizationId) === null)
    return { ok: false, error: NOT_FOUND };
  const current = world.joinCodes.find(
    (c) =>
      c.id === input.codeId && c.organizationId === input.organizationId && c.revokedAt === null,
  );
  if (current === undefined) return { ok: false, error: NOT_FOUND };
  const sequence = world.sequence + 1;
  const revokedAt = new Date(input.now).toISOString();
  const code: JoinCodeRecord = {
    ...current,
    isActive: false,
    revokedAt,
    revokedBy: input.revokedBy,
  };
  return {
    ok: true,
    result: code,
    world: {
      ...world,
      sequence,
      joinCodes: world.joinCodes.map((c) => (c.id === current.id ? code : c)),
      activity: [
        ...world.activity,
        {
          id: `join-code-activity-revoked-${sequence}`,
          platformId: current.platformId,
          organizationId: current.organizationId,
          action: 'join_code.revoked',
          occurredAt: revokedAt,
        },
      ],
    },
  };
}
