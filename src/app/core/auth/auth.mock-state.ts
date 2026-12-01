import { Injectable, signal } from '@angular/core';
import { contactKey } from '../../demo/world/commands/operator.commands';
import { AdminIdentityId } from '../../demo/world/records';
import {
  DEMO_ACCOUNTS,
  DEMO_NEW_OPERATORS,
  DEMO_PASSWORD,
  DEMO_OPERATORS,
  DemoAccount,
  DemoOperator,
} from './auth.fixtures';
import { StepUpFactor, allowsFactor, isCorePurpose } from '../authorization/purpose-registry';
import { Identity, MfaMethod } from './auth.model';

/** Core's `MAX_CODE_ATTEMPTS`: five wrong guesses kill a working code or a confirmation code (`operator-code.service.ts`). */
export const CODE_ATTEMPTS = 5;

/**
 * Core's throttle on adding an authenticator (P9-S4-0, Core `304064f`): begins and confirmations of `factors/totp*`
 * together, 10 an hour per owner (deployment configuration; the default).
 */
export const FACTOR_ENROLLMENT_LIMIT = { requests: 10, windowMs: 60 * 60_000 } as const;

/**
 * One of an owner's simulated second factors, shaped after a row of Core's `GET /auth/admin/factors` (P9-S4-0, Core
 * `304064f`: `id, type, confirmed, createdAt, lastUsedAt`). Metadata only: no TOTP seed, credential, name or secret.
 * `createdAt` and `lastUsedAt` are only what this demo session saw happen; `null` when it saw nothing (a fixture's
 * factor predates the demo, so its creation is unknown, never invented).
 */
export interface DemoFactorRecord {
  readonly id: string;
  readonly type: 'totp' | 'webauthn';
  confirmed: boolean;
  readonly createdAt: string | null;
  lastUsedAt: string | null;
  /** Added by the simulated passkey demonstration (M5): a label only, with no credential behind it. */
  readonly simulated?: true;
}

/** The fixture owners' confirmed factors, as their sign-in already implies: one per second-factor method they offer. */
function fixtureFactors(): Map<string, DemoFactorRecord[]> {
  const factors = new Map<string, DemoFactorRecord[]>();
  for (const account of DEMO_ACCOUNTS) {
    if (account.identity.adminTier !== 'owner' || account.next.kind !== 'mfa') continue;
    factors.set(
      account.identity.userId,
      account.next.methods.map((method) => ({
        id: crypto.randomUUID(),
        type: method === 'passkey' ? 'webauthn' : 'totp',
        confirmed: true,
        createdAt: null,
        lastUsedAt: null,
      })),
    );
  }
  return factors;
}

/** A pending enrollment: the owner, the factor begun last (if any), and the attempts left on its token. */
export interface PendingEnrollment {
  readonly account: DemoAccount;
  readonly expiresAt: number;
  factorId: string | null;
  attemptsLeft: number;
}

/**
 * The simulated Core session: the account Core would answer `/auth/me` for, and the demo world's business identity it
 * acts as (`null`: not Company staff). Grants are not stored: they are derived from the world's records on each read.
 */
export interface DemoSignedIn {
  readonly identity: Identity;
  readonly businessIdentityId: AdminIdentityId | null;
  /**
   * Which simulated session this is (`openSession`, P9-S4e), so that a password change can end the owner's OTHER
   * sessions. Absent for a session restored after a reload or set directly: a password change does not end such a
   * session, but a completed recovery does (M5).
   */
  readonly sessionId?: string;
}

/**
 * A simulated step-up grant (demo builds only). NOT a Core token and not Core evidence: an opaque random string that only
 * the demo mocks recognise, kept in memory, never logged or stored. Bound to the user it was issued to and to one
 * purpose; used once; it expires.
 */
interface DemoStepUp {
  readonly purpose: string;
  readonly userId: string;
  readonly expiresAt: number;
  readonly method: DemoStepUpMethod;
}

/** A simulated step-up passkey challenge (M5): for one owner, session and purpose; used once; it expires. */
interface DemoPasskeyChallenge {
  readonly kind: 'stepUp' | 'registration';
  readonly purpose: string;
  readonly userId: string;
  readonly sessionId: string | undefined;
  readonly expiresAt: number;
}

/**
 * Core's recovery rules (auth-service `recovery.service.ts`, `app-config.ts`, nawara-core `b1baacc`), except the cool-down:
 * the DEMO's is two minutes (owner decision D7); Core's default is 24 hours. A request stays usable for 7 days after the
 * cool-down; the enrollment token it ends with lives 30 minutes. Attempts per hour: 10 per address, 5 per identifier.
 */
export const DEMO_RECOVERY = {
  cooldownMs: 2 * 60_000,
  requestTtlMs: 7 * 24 * 60 * 60_000,
  enrollmentTtlMs: 30 * 60_000,
  limits: { address: 10, identifier: 5, windowMs: 60 * 60_000 },
} as const;

/** An owner's pending simulated recovery: the token's DIGEST only, never the token. */
interface DemoRecoveryRequest {
  readonly tokenDigest: string;
  readonly availableAt: number;
  readonly expiresAt: number;
}

/** Every demo operator: the confirmed ones (working-code sign-in) and the new ones (contact confirmation first). */
export const ALL_DEMO_OPERATORS: readonly DemoOperator[] = [
  ...DEMO_OPERATORS,
  ...DEMO_NEW_OPERATORS,
];

/**
 * The uniqueness keys of every sign-in fixture's contact (the owner's and its scenario accounts', the member's, every
 * operator account's), for the accounts the demo world does not keep: Core's contacts are unique across all account
 * kinds, so an operator can never be created with one of them (P6-S4). Never shown: it only answers "taken".
 */
export const DEMO_SIGN_IN_CONTACT_KEYS: ReadonlySet<string> = new Set([
  ...DEMO_ACCOUNTS.map((a) => contactKey({ kind: 'email', email: a.identity.email })),
  ...ALL_DEMO_OPERATORS.map((o) => contactKey(o.identifier)),
]);

/**
 * What the simulated Core remembers (demo builds only): ONE instance for the whole app, so the sign-in routes and the
 * shell, which each bind their own `MockAuthGateway`, talk to the same simulated Auth service. Root-provided, and
 * imported only by the demo mock adapters (reached only through the demo bindings), so a production build never
 * contains it. A reload starts it afresh; each TestBed gets a fresh one.
 *
 * Two kinds of state, with different lifetimes:
 * - Core records (enrolled owners, confirmed contacts, live codes, pending challenges): they survive a sign-out, as
 *   Core's do.
 * - The simulated Core session (`signedIn`): ended by `logout()`.
 *
 * Not the demo world (`DemoWorld`, docs/ROADMAP.md P2.5), which holds the business records: this state refers to it
 * only by business identity, and a sign-out leaves it untouched.
 */
@Injectable({ providedIn: 'root' })
export class DemoAuthState {
  readonly challenges = new Map<string, { account: DemoAccount; expiresAt: number }>();
  readonly enrollments = new Map<string, PendingEnrollment>();
  /** Owners who completed enrollment (by user id): their next sign-in asks for the code. */
  readonly enrolledOwners = new Set<string>();
  /**
   * Each owner's simulated factors (by user id; P9-S4a): seeded from the fixtures, a TOTP added by enrollment, `lastUsedAt`
   * set when a factor proves a sign-in or a step-up. Core records, so they survive a sign-out. Read by the Account
   * security mock only; nothing here is a secret.
   */
  readonly ownerFactors = fixtureFactors();
  /** The live working code per operator (by user id): wrong guesses left. Issuing replaces; success consumes. */
  readonly workingCodes = new Map<string, number>();
  /**
   * Scenario operators (not staff) whose contact is confirmed (by user id). Core issues working codes only to confirmed
   * operators. A staff operator's confirmation is the demo world's (`OperatorProfileRecord`), never kept here.
   */
  readonly confirmedOperators = new Set(
    ALL_DEMO_OPERATORS.filter((o) => o.businessIdentityId === null && o.confirmed).map(
      (o) => o.identity.userId,
    ),
  );
  /**
   * The confirmation code of each unconfirmed operator (by user id): wrong guesses left. Core issues it once, when the
   * owner creates the operator (P6-S4: `issueConfirmationCode`), and never reissues it (CF-16).
   */
  readonly confirmationCodes = new Map(
    ALL_DEMO_OPERATORS.filter((o) => !o.confirmed).map((o) => [o.identity.userId, CODE_ATTEMPTS]),
  );
  /** The simulated Core session; other demo mocks read whose data to answer with from it. */
  readonly signedIn = signal<DemoSignedIn | null>(this.restoreSession());
  setSession(session: DemoSignedIn | null): void {
    this.signedIn.set(session);
    try {
      if (session)
        globalThis.sessionStorage.setItem('nw.demo.mockSession', JSON.stringify(session));
      else globalThis.sessionStorage.removeItem('nw.demo.mockSession');
    } catch {
      /* Demo authentication still works in memory. */
    }
  }

  private restoreSession(): DemoSignedIn | null {
    try {
      const value = JSON.parse(globalThis.sessionStorage.getItem('nw.demo.mockSession') ?? 'null');
      if (
        value &&
        typeof value.identity?.userId === 'string' &&
        (value.businessIdentityId === null || typeof value.businessIdentityId === 'string')
      ) {
        return { identity: value.identity, businessIdentityId: value.businessIdentityId };
      }
    } catch {
      /* Invalid or unavailable storage starts signed out. */
    }
    return null;
  }

  /**
   * What Core's block does outside the account row (`operator-admin.service.ts`, P6-S3), for one operator: every unused
   * code is cancelled (working codes and the confirmation code: Core supersedes both) and every session of theirs is
   * revoked (the demo holds at most the one in this tab). Nothing here is ever restored by an unblock: the operator
   * needs a new working code, and a cancelled confirmation code stays cancelled (CF-16: nothing reissues one).
   */
  endOperatorSignIn(operator: AdminIdentityId): void {
    // A fixture account signs in under its own user id; an operator the owner created signs in under its world id.
    const userIds = [
      ...ALL_DEMO_OPERATORS.filter((a) => a.businessIdentityId === operator).map(
        (a) => a.identity.userId,
      ),
      operator,
    ];
    for (const userId of userIds) {
      this.workingCodes.delete(userId);
      this.confirmationCodes.delete(userId);
    }
    if (this.signedIn()?.businessIdentityId === operator) this.setSession(null);
  }

  /**
   * The one confirmation code Core sends a new operator's contact when the owner creates them (P6-S4): the demo's is
   * `DEMO_CONFIRMATION_CODE`, which only the demo sign-in page lists; only its attempts are kept here, never in the
   * world, a URL, storage or a log. Issued once: nothing reissues it (CF-16).
   */
  issueConfirmationCode(userId: string): void {
    this.confirmationCodes.set(userId, CODE_ATTEMPTS);
  }

  /**
   * Like Core's `enroll/totp`: a new, unconfirmed TOTP factor replaces any earlier unconfirmed one (P9-S4a).
   * @returns the factor's id
   */
  beginTotpFactor(userId: string, at: string): string {
    const id = crypto.randomUUID();
    const kept = (this.ownerFactors.get(userId) ?? []).filter(
      (f) => f.type !== 'totp' || f.confirmed,
    );
    this.ownerFactors.set(userId, [
      ...kept,
      { id, type: 'totp', confirmed: false, createdAt: at, lastUsedAt: null },
    ]);
    return id;
  }

  /** Like Core's `confirmTotp`: the factor becomes usable, and the proving code counts as its last use. */
  confirmTotpFactor(userId: string, factorId: string, at: string): void {
    const factor = this.ownerFactors.get(userId)?.find((f) => f.id === factorId);
    if (factor) {
      factor.confirmed = true;
      factor.lastUsedAt = at;
    }
  }

  /**
   * Like Core's committed `DELETE factors/:id` (P9-S4d): the factor is revoked (it leaves the list) and the owner's
   * pending enrollment tokens are cancelled. Any other factor, an unfinished setup included, is left as it is; sessions
   * are untouched. The caller has already checked ownership and the last confirmed factor.
   */
  removeOwnerFactor(userId: string, factorId: string): void {
    this.ownerFactors.set(
      userId,
      (this.ownerFactors.get(userId) ?? []).filter((f) => f.id !== factorId),
    );
    for (const [token, pending] of this.enrollments)
      if (pending.account.identity.userId === userId) this.enrollments.delete(token);
  }

  /**
   * The methods that can complete this owner's sign-in (Core's `factors.methods`): their CONFIRMED factors, and nothing a
   * fixture once listed, so a removed or revoked factor can never sign in (M5).
   */
  signInMethods(userId: string): readonly MfaMethod[] {
    const confirmed = (this.ownerFactors.get(userId) ?? []).filter((f) => f.confirmed);
    return [
      ...new Set(confirmed.map((f): MfaMethod => (f.type === 'webauthn' ? 'passkey' : 'totp'))),
    ];
  }

  /** Whether this owner may use the factor: `true` too for an account whose factors the demo does not hold (specs). */
  hasConfirmedFactor(userId: string, type: DemoFactorRecord['type']): boolean {
    const factors = this.ownerFactors.get(userId);
    return factors === undefined || factors.some((f) => f.confirmed && f.type === type);
  }

  /** Adds the labelled, simulated passkey (M5): metadata only, confirmed at once as Core's registration is. */
  addSimulatedPasskey(userId: string, at: string): void {
    this.ownerFactors.set(userId, [
      ...(this.ownerFactors.get(userId) ?? []),
      {
        id: crypto.randomUUID(),
        type: 'webauthn',
        confirmed: true,
        createdAt: at,
        lastUsedAt: null,
        simulated: true,
      },
    ]);
  }

  private readonly passkeyChallenges = new Map<string, DemoPasskeyChallenge>();

  /** Issues a single-use passkey challenge, bound to the owner, this session and `purpose` (M5). */
  issuePasskeyChallenge(
    kind: DemoPasskeyChallenge['kind'],
    purpose: string,
    session: DemoSignedIn,
    expiresAt: number,
  ): string {
    const id = crypto.randomUUID();
    const { sessionId } = session;
    this.passkeyChallenges.set(id, {
      kind,
      purpose,
      userId: session.identity.userId,
      sessionId,
      expiresAt,
    });
    return id;
  }

  /** Whether this challenge would be accepted now for exactly this owner, session and purpose; consumes nothing. */
  checkPasskeyChallenge(
    id: string | undefined,
    kind: DemoPasskeyChallenge['kind'],
    purpose: string,
    session: DemoSignedIn,
    now: number,
  ): boolean {
    const challenge = id === undefined ? undefined : this.passkeyChallenges.get(id);
    return (
      challenge !== undefined &&
      challenge.kind === kind &&
      challenge.purpose === purpose &&
      challenge.userId === session.identity.userId &&
      challenge.sessionId === session.sessionId &&
      challenge.expiresAt > now
    );
  }

  /** As Core: a challenge of this owner, session and purpose is spent before anything else is verified. */
  consumePasskeyChallenge(
    id: string | undefined,
    kind: DemoPasskeyChallenge['kind'],
    purpose: string,
    session: DemoSignedIn,
    now: number,
  ): boolean {
    const accepted = this.checkPasskeyChallenge(id, kind, purpose, session, now);
    if (accepted && id !== undefined) this.passkeyChallenges.delete(id);
    return accepted;
  }

  // ── Simulated owner recovery (M5) ─────────────────────────────────────────────────────────────────────────────────

  /** Each owner's one pending request (by user id). */
  private readonly recoveries = new Map<string, DemoRecoveryRequest>();
  /** Owners whose factors a recovery revoked: without a new factor, sign-in says `recovery_required` (Core). */
  private readonly recoveredOwners = new Set<string>();
  /** Owners whose sessions WITHOUT an id a recovery ended (one restored after a reload, for instance). */
  private readonly endedUnregistered = new Set<string>();
  private readonly recoveryAttempts = new Map<string, number[]>();

  /** Counts one recovery attempt. @returns `false` over Core's limit: refused with `429`, whoever it names. */
  takeRecoveryAttempt(bucket: 'address' | 'identifier', key: string, now: number): boolean {
    const id = `${bucket}:${key}`;
    const recent = (this.recoveryAttempts.get(id) ?? []).filter(
      (at) => at > now - DEMO_RECOVERY.limits.windowMs,
    );
    const allowed = recent.length < DEMO_RECOVERY.limits[bucket];
    this.recoveryAttempts.set(id, allowed ? [...recent, now] : recent);
    return allowed;
  }

  /** Like Core's `start`: replaces any pending request; no factor, session or key changes. */
  startRecovery(userId: string, tokenDigest: string, now: number): DemoRecoveryRequest {
    const availableAt = now + DEMO_RECOVERY.cooldownMs;
    const request = {
      tokenDigest,
      availableAt,
      expiresAt: availableAt + DEMO_RECOVERY.requestTtlMs,
    };
    this.recoveries.set(userId, request);
    return request;
  }

  /** The live request a token's digest names, or `null` (unknown, used, cancelled, replaced or expired alike). */
  pendingRecovery(
    tokenDigest: string,
    now: number,
  ): { readonly userId: string; readonly availableAt: number } | null {
    for (const [userId, request] of this.recoveries)
      if (request.tokenDigest === tokenDigest && request.expiresAt > now)
        return { userId, availableAt: request.availableAt };
    return null;
  }

  /** Cancels the owner's pending request, if any: nothing else changes, and nothing says whether one existed. */
  cancelRecovery(userId: string): void {
    this.recoveries.delete(userId);
  }

  /**
   * Like Core's `complete` transaction, all at once or not at all: every condition is checked again here (the request,
   * the cool-down and the key), then the request is used up, every factor revoked, every session ended, the key spent,
   * and every challenge, enrollment token and step-up of the owner dropped. It opens NO session.
   * @returns whether it was done
   */
  completeRecovery(tokenDigest: string, keyDigest: string, now: number): boolean {
    const pending = this.pendingRecovery(tokenDigest, now);
    if (
      pending === null ||
      now < pending.availableAt ||
      !this.secretKeyMatches(pending.userId, keyDigest)
    )
      return false;
    const { userId } = pending;
    this.recoveries.delete(userId);
    this.recoveredOwners.add(userId);
    this.ownerFactors.set(userId, []);
    this.enrolledOwners.delete(userId);
    this.secretKeyVerifiers.delete(userId);
    for (const [sessionId, owner] of this.sessions)
      if (owner === userId) this.sessions.delete(sessionId);
    this.endedUnregistered.add(userId);
    if (this.signedIn()?.identity.userId === userId) this.setSession(null);
    for (const [token, challenge] of this.challenges)
      if (challenge.account.identity.userId === userId) this.challenges.delete(token);
    for (const [token, pendingEnrollment] of this.enrollments)
      if (pendingEnrollment.account.identity.userId === userId) this.enrollments.delete(token);
    for (const [id, challenge] of this.passkeyChallenges)
      if (challenge.userId === userId) this.passkeyChallenges.delete(id);
    for (const [token, grant] of this.stepUps)
      if (grant.userId === userId) this.stepUps.delete(token);
    return true;
  }

  /** Core's `everConfirmed` with no factor left: only a recovery can follow, never a first enrollment. */
  needsRecovery(userId: string): boolean {
    return this.recoveredOwners.has(userId) && this.signInMethods(userId).length === 0;
  }

  /** A confirmed factor of this type proved a sign-in or a step-up (Core updates `lastUsedAt` the same way). */
  recordFactorUse(userId: string, type: DemoFactorRecord['type'], at: string): void {
    const factor = this.ownerFactors.get(userId)?.find((f) => f.type === type && f.confirmed);
    if (factor) factor.lastUsedAt = at;
  }

  /** Each owner's recent `factors/totp*` requests (by user id): request times only, for Core's throttle. */
  private readonly factorEnrollmentRequests = new Map<string, number[]>();

  /**
   * Counts one `factors/totp` or `factors/totp/confirm` request of this owner (P9-S4b).
   * @returns `false` when the owner is over Core's limit: the request is refused with `429` and changes nothing
   */
  takeFactorEnrollmentRequest(userId: string, now: number): boolean {
    const recent = (this.factorEnrollmentRequests.get(userId) ?? []).filter(
      (at) => at > now - FACTOR_ENROLLMENT_LIMIT.windowMs,
    );
    const allowed = recent.length < FACTOR_ENROLLMENT_LIMIT.requests;
    this.factorEnrollmentRequests.set(userId, allowed ? [...recent, now] : recent);
    return allowed;
  }

  /**
   * Each owner's simulated secret-key verifier (by user id; P9-S4c): a digest and when it was issued, NEVER the key.
   * Core records, so they survive a sign-out. A fixture owner has none (Core's bootstrapped owner has no key until the
   * first rotation, ADR-0016). Nothing reads it for a page: Core has no existence read (CF-54).
   */
  private readonly secretKeyVerifiers = new Map<string, DemoSecretKeyVerifier>();

  /**
   * Like Core's committed rotation (`secret-key/rotate`): the new verifier replaces any earlier one at once, so the
   * previous key stops matching. The first key and a replacement are the same operation.
   */
  replaceSecretKeyVerifier(userId: string, digest: string, issuedAt: string): void {
    this.secretKeyVerifiers.set(userId, { digest, issuedAt });
  }

  /**
   * Whether `digest` (`demoSecretKeyDigest` of a candidate key) is the owner's CURRENT key's. `false` alike for a wrong
   * key, an old key and no key at all. For the demo mocks and specs only; no gateway exposes it.
   */
  secretKeyMatches(userId: string, digest: string): boolean {
    return this.secretKeyVerifiers.get(userId)?.digest === digest;
  }

  /** Open simulated sessions (P9-S4e): session id → user id. A session missing here has been ended. */
  private readonly sessions = new Map<string, string>();

  /** Opens a simulated session for the account (the sign-in mock's success). */
  openSession(identity: Identity, businessIdentityId: AdminIdentityId | null): DemoSignedIn {
    const sessionId = crypto.randomUUID();
    this.sessions.set(sessionId, identity.userId);
    return { identity, businessIdentityId, sessionId };
  }

  /** Ends one simulated session (a sign-out). */
  endSession(session: DemoSignedIn | null): void {
    if (session?.sessionId !== undefined) this.sessions.delete(session.sessionId);
  }

  /**
   * Whether this session was ended by Core (a password change ends every OTHER session of the owner, at its next
   * request). A session without an id was never registered: only a completed recovery ends it (M5).
   */
  sessionRevoked(session: DemoSignedIn): boolean {
    return session.sessionId === undefined
      ? this.endedUnregistered.has(session.identity.userId)
      : !this.sessions.has(session.sessionId);
  }

  /**
   * DEMO ONLY: each owner's simulated password verifier (by user id; P9-S4e), a digest from `demoPasswordDigest`, never
   * the password. No entry: the fixture's initial `DEMO_PASSWORD`. Core records, so they survive a sign-out; nothing
   * reads them for a page.
   */
  private readonly passwordVerifiers = new Map<string, string>();

  /** Whether `password` is the account's current demo password (the sign-in mock's check). */
  async passwordMatches(userId: string, password: string): Promise<boolean> {
    const verifier = this.passwordVerifiers.get(userId);
    if (verifier === undefined) return password === DEMO_PASSWORD;
    return verifier === (await demoPasswordDigest(userId, password));
  }

  /**
   * Like Core's committed `password/change`: the new verifier replaces the old one at once, and every OTHER session of
   * the owner ends (it is refused at its next request); `keep` (the session that changed it) continues.
   */
  replacePasswordVerifier(userId: string, digest: string, keep: DemoSignedIn): void {
    this.passwordVerifiers.set(userId, digest);
    for (const [sessionId, owner] of this.sessions)
      if (owner === userId && sessionId !== keep.sessionId) this.sessions.delete(sessionId);
  }

  /** Live simulated step-up grants, by token. */
  private readonly stepUps = new Map<string, DemoStepUp>();

  /**
   * Issues a single-use grant for `purpose` to `userId`, valid until `expiresAt`, recording the factor that proved it
   * (Core's `owner_step_up.method`: a purpose accepts only its allowed factors, `PURPOSE_RULES`).
   */
  issueStepUp(
    purpose: string,
    userId: string,
    expiresAt: number,
    method: DemoStepUpMethod = 'totp',
  ): string {
    const token = `demo-step-up-${crypto.randomUUID()}`;
    this.stepUps.set(token, { purpose, userId, expiresAt, method });
    return token;
  }

  /**
   * Whether a grant would be accepted, WITHOUT consuming it: live, issued to `userId` for exactly `purpose`, by a factor
   * that purpose allows. For a command that spends its step-up only when its change commits (auth-service consumes the
   * proof inside the command's transaction, so a refusal rolls it back): check, apply, then `consumeStepUp`.
   */
  checkStepUp(token: string | null, purpose: string, userId: string, now: number): boolean {
    if (token === null) return false;
    const grant = this.stepUps.get(token);
    return (
      grant !== undefined &&
      grant.purpose === purpose &&
      grant.userId === userId &&
      grant.expiresAt > now &&
      stepUpMethodAllowed(purpose, grant.method)
    );
  }

  /**
   * Consumes a grant: true only for a live one issued to `userId` for exactly `purpose`. Any presented token is used up,
   * valid or not, so it can never be tried twice.
   */
  consumeStepUp(token: string | null, purpose: string, userId: string, now: number): boolean {
    if (token === null) return false;
    const grant = this.stepUps.get(token);
    this.stepUps.delete(token);
    return (
      grant !== undefined &&
      grant.purpose === purpose &&
      grant.userId === userId &&
      grant.expiresAt > now &&
      stepUpMethodAllowed(purpose, grant.method)
    );
  }
}

/**
 * DEMO ONLY: the simulated verifier of a password, a plain SHA-256 of the user id and the password exactly as typed
 * (UTF-8; no trimming or normalisation, as the password is sent). NOT production password hashing (no slow,
 * memory-hard function): it only lets the demo honour a changed password without keeping it.
 */
export async function demoPasswordDigest(userId: string, password: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(`${userId}\u0000${password}`),
  );
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * DEMO ONLY: a simulated secret-key verifier. `digest` is a plain SHA-256 of the normalised key (`demoSecretKeyDigest`),
 * which is NOT production-grade key protection (Core keeps an HMAC-SHA-256 with a server-side pepper); it only lets the
 * demo model "the old key stops working". The plaintext key is never kept.
 */
interface DemoSecretKeyVerifier {
  readonly digest: string;
  /** UTC instant, ISO 8601 with `Z`. */
  readonly issuedAt: string;
}

/**
 * DEMO ONLY: the simulated verifier digest of a secret key, after removing separators and case (hex SHA-256, Web
 * Crypto). Not how Core protects keys; see `DemoSecretKeyVerifier`.
 */
export async function demoSecretKeyDigest(key: string): Promise<string> {
  const normalised = key.replace(/[^0-9a-z]/gi, '').toUpperCase();
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(normalised));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export type DemoStepUpMethod = StepUpFactor;

/** Core's own list for the purpose (`PURPOSE_RULES`, the one source; M5): an unknown purpose accepts nothing. */
const stepUpMethodAllowed = (purpose: string, method: DemoStepUpMethod) =>
  isCorePurpose(purpose) && allowsFactor(purpose, method);

/** The simulated digest of an opaque demo token (hex SHA-256): what is kept instead of the token. */
export async function demoTokenDigest(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}
