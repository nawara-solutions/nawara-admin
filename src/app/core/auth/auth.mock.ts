import { DOCUMENT, Injectable, Provider, inject } from '@angular/core';
import { TranslocoService } from '@jsverse/transloco';
import { Observable, defer, delay, from, of, switchMap, throwError, timer } from 'rxjs';
import { DEMO_LATENCY_MS } from '../context/scope-directory.mock';
import { PlatformId } from '../context/scope.model';
import { AppError } from '../errors/app-error';
import { DemoWorld } from '../../demo/world/demo-world';
import { OperatorProfileRecord } from '../../demo/world/records';
import { confirmOperatorContact } from '../../demo/world/commands/operator.commands';
import { grantsOf, operatorProfileOf, platformViewerOf } from '../../demo/world/selectors';
import { NW_CLOCK } from '../../shared/format/clock';
import {
  DEMO_ACCOUNTS,
  DEMO_CONFIRMATION_CODE,
  DEMO_TOTP_CODE,
  DEMO_TOTP_ISSUER,
  DEMO_TOTP_SECRET,
  DEMO_WORKING_CODE,
  DemoAccount,
  DemoOperator,
} from './auth.fixtures';
import { AuthGateway } from './auth.gateway';
import {
  ALL_DEMO_OPERATORS,
  CODE_ATTEMPTS,
  DEMO_RECOVERY,
  DemoAuthState,
  DemoSignedIn,
  PendingEnrollment,
  demoSecretKeyDigest,
  demoTokenDigest,
} from './auth.mock-state';
import {
  FactorProof,
  Grants,
  Identity,
  LoginOutcome,
  PasskeyAssertion,
  PasskeyRequest,
  RecoveryStart,
  SimulatedPasskeyRegistration,
  TotpEnrollment,
} from './auth.model';
import { OperatorIdentifier } from './operator-identifier';
import { PasskeyPromptError, WebAuthnClient } from './webauthn-client';

/** How long a demo challenge stays valid. Core's real lifetime is still to verify (docs/CORE-INTEGRATION.md §9). */
const CHALLENGE_LIFETIME_MS = 5 * 60_000;

/**
 * Core's per-token attempt budget (`MAX_CHALLENGE_ATTEMPTS`, `challenge.service.ts`): every refused confirmation counts
 * one; the fifth still answers its own error (`400`), and consumes the token, so every later begin or confirm is `401`.
 * Order of Core's answers on both enrollment routes (`owner.controller.ts` → `enrollment.service.ts` `fromToken`, then the
 * `factor_enroll_owner` throttle): a dead token `401`, then `403 factor_already_enrolled`, then the throttle's `429`, all
 * before anything is counted. The mock answers in the same order.
 */
const ENROLLMENT_ATTEMPTS = 5;

/** Core's answer for an enrollment token that is invalid, expired, used or exhausted. */
const ENROLLMENT_TOKEN_INVALID: AppError = {
  kind: 'unauthenticated',
  code: 'verification_failed',
  status: 401,
};

/** Core's answer, on either enrollment route, once the owner has a confirmed factor. */
const FACTOR_ALREADY_ENROLLED: AppError = {
  kind: 'forbidden',
  code: 'factor_already_enrolled',
  status: 403,
};

/** Core's ONE answer to every recovery mismatch: an unknown account, a wrong password or key, a bad or used token. */
const RECOVERY_FAILED: AppError = {
  kind: 'unauthenticated',
  code: 'recovery_failed',
  status: 401,
};

/** The demo has one client, so Core's per-address limit has one bucket. */
const DEMO_ADDRESS = 'demo';

/** An opaque 256-bit demo token (hex), from the CSPRNG. Returned once; only its digest is kept. */
const demoRecoveryToken = (): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');

/** Core's one answer to every refused working code (wrong, used, replaced, locked, unknown, out of shift). */
const CODE_INVALID: AppError = {
  kind: 'unauthenticated',
  code: 'operator_code_invalid',
  status: 401,
};

/** An operator account's one contact as a sign-in identifier (Core: exactly one email or one phone). */
const profileIdentifier = (profile: OperatorProfileRecord): OperatorIdentifier =>
  profile.email !== null
    ? { kind: 'email', email: profile.email }
    : { kind: 'phone', phone: profile.phone ?? '' };

const sameIdentifier = (a: OperatorIdentifier, b: OperatorIdentifier): boolean =>
  a.kind === 'email'
    ? b.kind === 'email' && a.email === b.email
    : b.kind === 'phone' && a.phone === b.phone;

/**
 * Mock adapter (demo builds only). Its answers follow Auth's documented outcomes; its errors use HTTP status only,
 * because Core's stable auth error codes are not verified yet (provisional, never a Core contract).
 * An unknown or expired challenge answers `404`, which the flow treats as "verification needs to restart".
 *
 * Each route that binds the auth adapter (sign-in pages, shell) gets its own instance, but every instance works on the
 * one root `DemoAuthState`: one simulated Auth service, so a sign-out from the shell ends the session the sign-in
 * pages opened, and Core records (an enrolled factor, a confirmed contact) survive it until a reload.
 */
@Injectable()
export class MockAuthGateway extends AuthGateway {
  private readonly latency = inject(DEMO_LATENCY_MS);
  private readonly state = inject(DemoAuthState);
  private readonly world = inject(DemoWorld);
  private readonly now = inject(NW_CLOCK);

  login(email: string, password: string): Observable<LoginOutcome> {
    const account = DEMO_ACCOUNTS.find(
      (candidate) => candidate.identity.email === email.trim().toLowerCase(),
    );
    if (!account) return this.fail({ kind: 'unauthenticated', status: 401 });
    // The account's current demo password: the fixture's, or the one the owner set in Settings (P9-S4e).
    return from(this.state.passwordMatches(account.identity.userId, password)).pipe(
      switchMap((matches) =>
        matches
          ? this.afterPassword(account)
          : this.fail<LoginOutcome>({ kind: 'unauthenticated', status: 401 }),
      ),
    );
  }

  /** What follows a correct password: the session, an enrollment, a recovery, or a second factor. */
  private afterPassword(account: DemoAccount): Observable<LoginOutcome> {
    // As Core: a confirmed factor asks for it; none after a recovery needs another recovery; else the fixture's state.
    const methods = this.state.signInMethods(account.identity.userId);
    const next: DemoAccount['next'] =
      methods.length > 0
        ? { kind: 'mfa', methods }
        : this.state.needsRecovery(account.identity.userId)
          ? { kind: 'recovery' }
          : account.next;
    switch (next.kind) {
      case 'session':
        this.signIn(account);
        return this.answer<LoginOutcome>({ kind: 'session' });
      case 'enrollment': {
        const enrollmentToken = crypto.randomUUID();
        this.state.enrollments.set(enrollmentToken, {
          account,
          expiresAt: this.now() + CHALLENGE_LIFETIME_MS,
          factorId: null,
          attemptsLeft: ENROLLMENT_ATTEMPTS,
        });
        return this.answer<LoginOutcome>({ kind: 'enrollment_required', enrollmentToken });
      }
      case 'recovery':
        return this.answer<LoginOutcome>({ kind: 'recovery_required' });
      case 'mfa': {
        const token = crypto.randomUUID();
        this.state.challenges.set(token, {
          account,
          expiresAt: this.now() + CHALLENGE_LIFETIME_MS,
        });
        return this.answer<LoginOutcome>({
          kind: 'mfa_required',
          challenge: { token, methods: next.methods },
        });
      }
    }
  }

  verifyOwnerFactor(challenge: string, proof: FactorProof): Observable<void> {
    const pending = this.live(challenge);
    if (!pending) return this.fail({ kind: 'not_found', status: 404 });
    // The owner's own confirmed factors, read now: one removed or revoked meanwhile proves nothing (M5).
    const offered = this.state
      .signInMethods(pending.account.identity.userId)
      .includes(proof.method);
    // A simulated passkey assertion is accepted unchecked (see SimulatedWebAuthnClient).
    const valid = proof.method === 'passkey' || proof.code.replace(/\s/g, '') === DEMO_TOTP_CODE;
    if (!offered || !valid) return this.fail({ kind: 'unauthenticated', status: 401 });
    this.state.challenges.delete(challenge);
    // Core updates the proving factor's `lastUsedAt` (P9-S4a: the Account security overview shows it).
    this.state.recordFactorUse(
      pending.account.identity.userId,
      proof.method === 'passkey' ? 'webauthn' : 'totp',
      new Date(this.now()).toISOString(),
    );
    this.signIn(pending.account);
    return this.answer(undefined);
  }

  passkeyRequest(challenge: string): Observable<PasskeyRequest> {
    if (!this.live(challenge)) return this.fail({ kind: 'not_found', status: 404 });
    return this.answer<PasskeyRequest>({
      publicKey: {
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        rpId: 'nawara-solutions.com',
        userVerification: 'required',
        timeout: 60_000,
      },
    });
  }

  /**
   * Like Core's `enroll/totp`: a live token begins a new, unconfirmed factor (a new `factorId` each time) and returns its
   * key. The key is the one FICTIONAL demo key; nothing here is a real secret.
   */
  beginTotpEnrollment(enrollmentToken: string): Observable<TotpEnrollment> {
    const pending = this.liveEnrollment(enrollmentToken);
    if (!pending) return this.fail(ENROLLMENT_TOKEN_INVALID);
    const scenario = this.enrollmentScenario(pending);
    if (scenario === 'alreadyEnrolled') return this.fail(FACTOR_ALREADY_ENROLLED);
    if (scenario === 'beginUnavailable') return this.fail({ kind: 'unavailable', status: 503 });
    if (scenario === 'beginLimited') return this.fail({ kind: 'rate_limited', status: 429 });
    pending.factorId = this.state.beginTotpFactor(
      pending.account.identity.userId,
      new Date(this.now()).toISOString(),
    );
    const issuer = encodeURIComponent(DEMO_TOTP_ISSUER);
    const label = `${issuer}:${encodeURIComponent(pending.account.identity.email)}`;
    return this.answer<TotpEnrollment>({
      factorId: pending.factorId,
      secret: DEMO_TOTP_SECRET,
      otpauthUri: `otpauth://totp/${label}?secret=${DEMO_TOTP_SECRET}&issuer=${issuer}&algorithm=SHA1&digits=6&period=30`,
    });
  }

  /**
   * Like Core's `enroll/totp/confirm`: the right code (`DEMO_TOTP_CODE`; the mock computes no TOTP) consumes the token and
   * signs in, with no further MFA. A wrong code is `400` and uses one of the token's attempts; a dead token is `401`.
   */
  confirmTotpEnrollment(enrollmentToken: string, factorId: string, code: string): Observable<void> {
    const pending = this.liveEnrollment(enrollmentToken);
    if (!pending) return this.fail(ENROLLMENT_TOKEN_INVALID);
    const scenario = this.enrollmentScenario(pending);
    if (scenario === 'alreadyEnrolled') return this.fail(FACTOR_ALREADY_ENROLLED);
    if (scenario === 'confirmUnavailable') return this.fail({ kind: 'unavailable', status: 503 });
    if (scenario === 'confirmLimited') return this.fail({ kind: 'rate_limited', status: 429 });
    // Like Core's `factors.confirmTotp`: a factor that is not the one begun, or a wrong code, is the same counted 400.
    if (pending.factorId !== factorId || code.replace(/\s/g, '') !== DEMO_TOTP_CODE) {
      pending.attemptsLeft -= 1;
      return this.fail({ kind: 'validation', messages: [], status: 400 });
    }
    this.state.enrollments.delete(enrollmentToken);
    this.state.confirmTotpFactor(
      pending.account.identity.userId,
      factorId,
      new Date(this.now()).toISOString(),
    );
    this.state.enrolledOwners.add(pending.account.identity.userId);
    this.signIn(pending.account);
    return this.answer(undefined);
  }

  /** Always 204, like Core: nothing says whether the account exists or a code was sent (none, if unconfirmed). */
  requestWorkingCode(identifier: OperatorIdentifier): Observable<void> {
    const found = this.operator(identifier);
    if (found?.scenario === 'requestLimited')
      return this.fail({ kind: 'rate_limited', status: 429 });
    if (found && this.confirmed(found) && !this.blocked(found))
      this.state.workingCodes.set(found.identity.userId, CODE_ATTEMPTS);
    return this.answer(undefined);
  }

  verifyWorkingCode(identifier: OperatorIdentifier, code: string): Observable<void> {
    const found = this.operator(identifier);
    if (found?.scenario === 'verifyLimited')
      return this.fail({ kind: 'rate_limited', status: 429 });
    if (found?.scenario === 'verifyUnavailable')
      return this.fail({ kind: 'unavailable', status: 503 });
    const left = found ? this.state.workingCodes.get(found.identity.userId) : undefined;
    if (!found || this.blocked(found) || left === undefined || left <= 0)
      return this.fail(CODE_INVALID);
    if (code !== DEMO_WORKING_CODE) {
      this.state.workingCodes.set(found.identity.userId, left - 1);
      return this.fail(CODE_INVALID);
    }
    this.state.workingCodes.delete(found.identity.userId);
    this.signIn(found);
    return this.answer(undefined);
  }

  /**
   * Like Core's `operators/confirm`: an already confirmed contact answers 204 without checking the code; a right code
   * confirms the contact (204); anything else is the generic 401. Never signs in and never issues a working code.
   * Rate limits are only SIMULATED by scenario (`confirmLimited`): Core's real buckets (`operator_confirm_ip`, and
   * `operator_verify_identifier`, shared with working-code verification and reset only by a successful verification)
   * are not reproduced here.
   */
  confirmOperatorContact(identifier: OperatorIdentifier, code: string): Observable<void> {
    const found = this.operator(identifier);
    if (found?.scenario === 'confirmLimited')
      return this.fail({ kind: 'rate_limited', status: 429 });
    if (found?.scenario === 'confirmUnavailable')
      return this.fail({ kind: 'unavailable', status: 503 });
    if (found && this.blocked(found)) return this.fail(CODE_INVALID);
    if (found && this.confirmed(found)) return this.answer(undefined);
    const left = found ? this.state.confirmationCodes.get(found.identity.userId) : undefined;
    if (!found || left === undefined || left <= 0) return this.fail(CODE_INVALID);
    if (code !== DEMO_CONFIRMATION_CODE) {
      this.state.confirmationCodes.set(found.identity.userId, left - 1);
      return this.fail(CODE_INVALID);
    }
    this.state.confirmationCodes.delete(found.identity.userId);
    if (found.businessIdentityId === null) this.state.confirmedOperators.add(found.identity.userId);
    else this.world.commit(confirmOperatorContact(found.businessIdentityId, this.now()));
    return this.answer(undefined);
  }

  /**
   * SIMULATED (M5), in Core's order: both limits first, whoever the contact names; then the password AND the key are
   * always both checked, and any mismatch is the one generic refusal. A start changes only the pending request. No alert
   * is sent: the demo has nobody to send one to. Only an owner who created a secret key in this demo can start one:
   * no key is preset.
   */
  startRecovery(
    contact: OperatorIdentifier,
    password: string,
    secretKey: string,
  ): Observable<RecoveryStart> {
    return defer(() => {
      const named = contact.kind === 'email' ? contact.email.trim().toLowerCase() : contact.phone;
      const now = this.now();
      if (
        !this.state.takeRecoveryAttempt('address', DEMO_ADDRESS, now) ||
        !this.state.takeRecoveryAttempt('identifier', `${contact.kind}:${named}`, now)
      )
        return this.fail<RecoveryStart>({ kind: 'rate_limited', status: 429 });
      const account = DEMO_ACCOUNTS.find(
        ({ identity }) =>
          identity.adminTier === 'owner' &&
          (contact.kind === 'email' ? identity.email === named : identity.phone === named),
      );
      const userId = account?.identity.userId ?? '';
      const token = demoRecoveryToken();
      return from(
        Promise.all([
          this.state.passwordMatches(userId, password),
          demoSecretKeyDigest(secretKey),
          demoTokenDigest(token),
        ]),
      ).pipe(
        switchMap(([passwordMatches, keyDigest, tokenDigest]) => {
          const keyMatches = this.state.secretKeyMatches(userId, keyDigest);
          if (account === undefined || !passwordMatches || !keyMatches)
            return this.fail<RecoveryStart>(RECOVERY_FAILED);
          const { availableAt } = this.state.startRecovery(userId, tokenDigest, this.now());
          return this.answer<RecoveryStart>({
            recoveryToken: token,
            availableAt: new Date(availableAt).toISOString(),
          });
        }),
      );
    });
  }

  /**
   * SIMULATED (M5), in Core's order: the address limit, a live request (`401`), the identifier limit, the key again
   * (`401`), the cool-down (`403`), then everything at once (`DemoAuthState.completeRecovery`). It answers an enrollment
   * token only: no session is opened, and the existing enrollment follows.
   */
  completeRecovery(recoveryToken: string, secretKey: string): Observable<string> {
    return defer(() => {
      if (!this.state.takeRecoveryAttempt('address', DEMO_ADDRESS, this.now()))
        return this.fail<string>({ kind: 'rate_limited', status: 429 });
      return from(
        Promise.all([demoTokenDigest(recoveryToken.trim()), demoSecretKeyDigest(secretKey)]),
      ).pipe(
        switchMap(([tokenDigest, keyDigest]) => {
          const now = this.now();
          const pending = this.state.pendingRecovery(tokenDigest, now);
          const account =
            pending && DEMO_ACCOUNTS.find((a) => a.identity.userId === pending.userId);
          if (!pending || !account) return this.fail<string>(RECOVERY_FAILED);
          if (!this.state.takeRecoveryAttempt('identifier', pending.userId, now))
            return this.fail<string>({ kind: 'rate_limited', status: 429 });
          if (!this.state.secretKeyMatches(pending.userId, keyDigest))
            return this.fail<string>(RECOVERY_FAILED);
          if (now < pending.availableAt)
            return this.fail<string>({
              kind: 'forbidden',
              code: 'recovery_not_available',
              status: 403,
            });
          if (!this.state.completeRecovery(tokenDigest, keyDigest, now))
            return this.fail<string>(RECOVERY_FAILED);
          const enrollmentToken = crypto.randomUUID();
          this.state.enrollments.set(enrollmentToken, {
            account,
            expiresAt: now + DEMO_RECOVERY.enrollmentTtlMs,
            factorId: null,
            attemptsLeft: ENROLLMENT_ATTEMPTS,
          });
          return this.answer(enrollmentToken);
        }),
      );
    });
  }

  cancelRecovery(): Observable<void> {
    return defer(() => {
      const signedIn = this.liveSession();
      if (signedIn === null) return this.fail<void>({ kind: 'unauthenticated', status: 401 });
      if (signedIn.identity.adminTier !== 'owner')
        return this.fail<void>({ kind: 'forbidden', code: 'forbidden', status: 403 });
      this.state.cancelRecovery(signedIn.identity.userId);
      return this.answer(undefined);
    });
  }

  me(): Observable<Identity> {
    const signedIn = this.liveSession();
    return signedIn
      ? this.answer(signedIn.identity)
      : this.fail({ kind: 'unauthenticated', status: 401 });
  }

  /**
   * Like Core's `GET /auth/grants`, live from the world at each call (P6-S2b re-reads it during a session). An operator
   * the owner blocked has no session any more (Core's guard answers `401` for an inactive account, and the block
   * revoked every session), so the simulated session ends too.
   */
  grants(): Observable<Grants> {
    const signedIn = this.liveSession();
    if (!signedIn) return this.fail({ kind: 'unauthenticated', status: 401 });
    const world = this.world.snapshot();
    const id = signedIn.businessIdentityId;
    if (id !== null && operatorProfileOf(world, id)?.blocked === true) {
      this.state.setSession(null);
      return this.fail({ kind: 'unauthenticated', status: 401 });
    }
    return this.answer(grantsOf(world, id));
  }

  /** Like Core: the owner for a Platform of their Company, an operator for an assigned Platform; else `false`. */
  platformAccess(platform: PlatformId): Observable<boolean> {
    const signedIn = this.state.signedIn();
    if (!signedIn) return this.fail({ kind: 'unauthenticated', status: 401 });
    const viewer = platformViewerOf(this.world.snapshot(), signedIn.businessIdentityId, platform);
    return this.answer(viewer !== null);
  }

  /** Ends the simulated Core session only: Core records (enrolled factors, confirmed contacts) are kept. */
  logout(): Observable<void> {
    this.state.endSession(this.state.signedIn());
    this.state.setSession(null);
    return this.answer(undefined);
  }

  /** Opens the simulated Core session as the account's business identity (its grants stay in the world). */
  private signIn(account: DemoAccount | DemoOperator): void {
    this.state.setSession(this.state.openSession(account.identity, account.businessIdentityId));
  }

  /**
   * The simulated session, unless Core ended it meanwhile (another session changed the owner's password, P9-S4e): such
   * a session is refused at its next request (`401`) and the simulated session ends.
   */
  private liveSession(): DemoSignedIn | null {
    const signedIn = this.state.signedIn();
    if (signedIn !== null && this.state.sessionRevoked(signedIn)) {
      this.state.setSession(null);
      return null;
    }
    return signedIn;
  }

  /**
   * Whether the operator's contact is confirmed: for a staff operator, the demo world's account (the directory shows the
   * same); for a scenario account that is not staff, the sign-in state.
   */
  private confirmed(found: DemoOperator): boolean {
    if (found.businessIdentityId === null)
      return this.state.confirmedOperators.has(found.identity.userId);
    return (
      operatorProfileOf(this.world.snapshot(), found.businessIdentityId)?.contactConfirmedAt != null
    );
  }

  /** Whether the owner blocked the operator (Core: `isActive = false`; no code is issued, none redeemed). */
  private blocked(found: DemoOperator): boolean {
    return (
      found.businessIdentityId !== null &&
      operatorProfileOf(this.world.snapshot(), found.businessIdentityId)?.blocked === true
    );
  }

  /**
   * The operator account an identifier names: a sign-in fixture first (staff and scenario accounts keep their own user
   * ids and scenarios); otherwise an operator the OWNER CREATED in the demo world (P6-S4), which signs in under its world
   * id with the normal scenario. Only an account the world or the fixtures hold is ever found: any other identifier
   * finds nothing (Core's generic answers), however it is typed.
   */
  private operator(identifier: OperatorIdentifier): DemoOperator | undefined {
    const fixture = ALL_DEMO_OPERATORS.find((candidate) =>
      sameIdentifier(candidate.identifier, identifier),
    );
    if (fixture !== undefined) return fixture;
    const created = this.world
      .snapshot()
      .operators.find(
        (profile) =>
          !ALL_DEMO_OPERATORS.some((a) => a.businessIdentityId === profile.id) &&
          sameIdentifier(profileIdentifier(profile), identifier),
      );
    if (created === undefined) return undefined;
    return {
      identifier: profileIdentifier(created),
      identity: {
        userId: created.id,
        email: created.email,
        phone: created.phone,
        adminTier: 'operator',
      },
      businessIdentityId: created.id,
      scenario: 'normal',
      confirmed: created.contactConfirmedAt !== null,
    };
  }

  /** A live token: known, unexpired and not out of attempts (Core consumes it on the fifth refusal). */
  private liveEnrollment(enrollmentToken: string): PendingEnrollment | null {
    const pending = this.state.enrollments.get(enrollmentToken);
    return pending && pending.expiresAt > this.now() && pending.attemptsLeft > 0 ? pending : null;
  }

  private enrollmentScenario(pending: PendingEnrollment) {
    const next = pending.account.next;
    return next.kind === 'enrollment' ? next.scenario : 'normal';
  }

  private live(challenge: string) {
    const pending = this.state.challenges.get(challenge);
    return pending && pending.expiresAt > this.now() ? pending : null;
  }

  private answer<T>(value: T): Observable<T> {
    return of(value).pipe(delay(this.latency));
  }

  private fail<T>(error: AppError): Observable<T> {
    return timer(this.latency).pipe(switchMap(() => throwError(() => error)));
  }
}

/**
 * SIMULATED passkey prompt for demo builds. It does **not** call WebAuthn (`navigator.credentials`), and the mock
 * gateway accepts its fake assertion without any verification: nothing here proves a passkey works. It only lets a
 * reviewer exercise the flow's states. It shows a browser OK / Cancel confirmation dialog, which is not a passkey
 * prompt: OK simulates a completed prompt, Cancel a cancelled one. The real client is `BrowserWebAuthnClient`.
 */
@Injectable()
export class SimulatedWebAuthnClient extends WebAuthnClient {
  private readonly latency = inject(DEMO_LATENCY_MS);
  private readonly window = inject(DOCUMENT).defaultView;
  private readonly transloco = inject(TranslocoService);

  async get(): Promise<PasskeyAssertion> {
    await new Promise((resolve) => setTimeout(resolve, this.latency * 3));
    const confirmed = this.window?.confirm(this.transloco.translate('auth.demo.passkeyPrompt'));
    if (!confirmed) throw new PasskeyPromptError('cancelled');
    return { credential: { type: 'simulated-passkey' } };
  }

  /** SIMULATED registration (M5): the same OK / Cancel dialog; it creates no credential, key or attestation. */
  override async simulateRegistration(): Promise<SimulatedPasskeyRegistration> {
    await new Promise((resolve) => setTimeout(resolve, this.latency * 3));
    const confirmed = this.window?.confirm(
      this.transloco.translate('auth.demo.passkeyRegistrationPrompt'),
    );
    if (!confirmed) throw new PasskeyPromptError('cancelled');
    return { type: 'simulated-passkey-registration' };
  }
}

export const MOCK_AUTH_PROVIDERS: readonly Provider[] = [
  { provide: AuthGateway, useClass: MockAuthGateway },
  { provide: WebAuthnClient, useClass: SimulatedWebAuthnClient },
];
