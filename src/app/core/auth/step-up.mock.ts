import { InjectionToken, Provider, inject } from '@angular/core';
import { Observable, defer, delay, from, of, switchMap, throwError, timer } from 'rxjs';
import { DEMO_LATENCY_MS } from '../context/scope-directory.mock';
import { AppError } from '../errors/app-error';
import { NW_CLOCK } from '../../shared/format/clock';
import { DEMO_TOTP_CODE } from './auth.fixtures';
import { allowsFactor } from '../authorization/purpose-registry';
import { DemoAuthState, DemoSignedIn, demoSecretKeyDigest } from './auth.mock-state';
import { PasskeyStepUpRequest, StepUpCredential } from './auth.model';
import { OwnerFactorType } from './step-up-choice';
import { StepUpGateway, StepUpGrant, StepUpPurpose } from './step-up.gateway';

/** Which answer the mock gives, so every state can be reviewed (§3). Demo builds use `normal`. */
export type StepUpDemoScenario = 'normal' | 'rateLimited' | 'unavailable';

export const STEP_UP_DEMO_SCENARIO = new InjectionToken<StepUpDemoScenario>(
  'STEP_UP_DEMO_SCENARIO',
  {
    factory: () => 'normal',
  },
);

/**
 * Lifetime of a simulated grant. Core's grants last at most 15 minutes (docs/CORE-INTEGRATION.md §4); the demo uses
 * 5 minutes, a provisional mock policy, not Core's value.
 */
export const DEMO_STEP_UP_LIFETIME_MS = 5 * 60_000;

/** Core's `stepUp.ttlSec` covers a passkey challenge too; the demo uses the grant's provisional lifetime. */
export const demoPasskeyRequest = (challengeId: string): PasskeyStepUpRequest => ({
  challengeId,
  publicKey: {
    challenge: crypto.getRandomValues(new Uint8Array(32)),
    rpId: 'nawara-solutions.com',
    userVerification: 'required',
    timeout: 60_000,
  },
});

/** Core's answer for a method the purpose does not accept: refused before anything is checked. */
export const STEP_UP_UNSUPPORTED: AppError = {
  kind: 'validation',
  code: 'step_up_unsupported',
  messages: [],
  status: 400,
};

/** Core's answer when a passkey challenge is asked for and the owner has no passkey. */
export const NO_PASSKEY: AppError = {
  kind: 'validation',
  code: 'factor_unavailable',
  messages: [],
  status: 400,
};

/**
 * Mock adapter (demo builds only): SIMULATED owner verification, in Core's order (M5): the owner's live session, a method
 * the purpose accepts (`PURPOSE_RULES`), then the proof itself:
 * - an authenticator: the demo code, for an owner who has one;
 * - a passkey: the simulated assertion, for an owner who has one, answering a live challenge of THIS session and purpose
 *   (spent before it is checked);
 * - the secret key: the owner's current one (none is preset, so without one it is always refused).
 * It issues an opaque, single-use, purpose- and user-bound grant that only the demo mocks accept
 * (`DemoAuthState.consumeStepUp`). Nothing is asked of, or issued by, Nawara Core. An operator is refused, as Core has no
 * operator step-up (CF-08). Every wrong proof is the one generic `401`: it never says what was wrong or missing.
 */
export class MockStepUpGateway extends StepUpGateway {
  private readonly latency = inject(DEMO_LATENCY_MS);
  private readonly scenario = inject(STEP_UP_DEMO_SCENARIO);
  private readonly state = inject(DemoAuthState);
  private readonly now = inject(NW_CLOCK);

  override enrolledFactors(): Observable<readonly OwnerFactorType[] | null> {
    return defer(() => {
      const owner = this.owner();
      if ('kind' in owner) return this.fail(owner);
      const factors = this.state.ownerFactors.get(owner.identity.userId);
      return of(
        factors === undefined
          ? null
          : [...new Set(factors.filter((f) => f.confirmed).map((f) => f.type))],
      ).pipe(delay(this.latency));
    });
  }

  override passkeyChallenge(purpose: StepUpPurpose): Observable<PasskeyStepUpRequest> {
    return defer(() => {
      const owner = this.owner();
      if ('kind' in owner) return this.fail(owner);
      if (!allowsFactor(purpose, 'webauthn')) return this.fail(STEP_UP_UNSUPPORTED);
      const limited = this.outage();
      if (limited) return this.fail(limited);
      if (!this.state.hasConfirmedFactor(owner.identity.userId, 'webauthn'))
        return this.fail(NO_PASSKEY);
      return of(
        demoPasskeyRequest(
          this.state.issuePasskeyChallenge(
            'stepUp',
            purpose,
            owner,
            this.now() + DEMO_STEP_UP_LIFETIME_MS,
          ),
        ),
      ).pipe(delay(this.latency));
    });
  }

  obtain(purpose: StepUpPurpose, proof: StepUpCredential): Observable<StepUpGrant> {
    return defer(() => {
      const owner = this.owner();
      if ('kind' in owner) return this.fail(owner);
      const method = METHOD[proof.method];
      if (!allowsFactor(purpose, method)) return this.fail(STEP_UP_UNSUPPORTED);
      const limited = this.outage();
      if (limited) return this.fail(limited);
      return from(this.proves(purpose, proof, owner)).pipe(
        switchMap((valid) => {
          // Checked again: the session may have ended while the key was compared.
          if (!valid || this.state.sessionRevoked(owner) || this.state.signedIn() !== owner)
            return this.fail({ kind: 'unauthenticated', status: 401 });
          const { userId } = owner.identity;
          const now = this.now();
          // Core updates the proving factor's `lastUsedAt` on a step-up too (P9-S4a); the secret key is no factor.
          if (method !== 'secret_key')
            this.state.recordFactorUse(userId, method, new Date(now).toISOString());
          const expiresAt = now + DEMO_STEP_UP_LIFETIME_MS;
          const token = this.state.issueStepUp(purpose, userId, expiresAt, method);
          return of({ token, expiresAt: new Date(expiresAt).toISOString() }).pipe(
            delay(this.latency),
          );
        }),
      );
    });
  }

  private async proves(
    purpose: StepUpPurpose,
    proof: StepUpCredential,
    owner: DemoSignedIn,
  ): Promise<boolean> {
    const { userId } = owner.identity;
    switch (proof.method) {
      case 'totp':
        return (
          this.state.hasConfirmedFactor(userId, 'totp') &&
          proof.code.replace(/\s/g, '') === DEMO_TOTP_CODE
        );
      case 'passkey':
        return (
          this.state.consumePasskeyChallenge(
            proof.challengeId,
            'stepUp',
            purpose,
            owner,
            this.now(),
          ) && this.state.hasConfirmedFactor(userId, 'webauthn')
        );
      case 'secretKey':
        return this.state.secretKeyMatches(userId, await demoSecretKeyDigest(proof.secretKey));
    }
  }

  /** The signed-in owner, or the error Core's owner guard answers. */
  private owner(): DemoSignedIn | AppError {
    const signedIn = this.state.signedIn();
    // No session, or one Core ended (a password change in another session, P9-S4e; a recovery, M5).
    if (signedIn === null || this.state.sessionRevoked(signedIn))
      return { kind: 'unauthenticated', status: 401 };
    return signedIn.identity.adminTier === 'owner'
      ? signedIn
      : { kind: 'forbidden', code: 'admin_forbidden', status: 403 };
  }

  private outage(): AppError | null {
    if (this.scenario === 'rateLimited')
      return { kind: 'rate_limited', retryAfterSeconds: 30, status: 429 };
    return this.scenario === 'unavailable' ? { kind: 'unavailable', status: 503 } : null;
  }

  private fail(error: AppError): Observable<never> {
    return timer(this.latency).pipe(switchMap(() => throwError(() => error)));
  }
}

const METHOD = { totp: 'totp', passkey: 'webauthn', secretKey: 'secret_key' } as const;

export const MOCK_STEP_UP_PROVIDERS: readonly Provider[] = [
  { provide: StepUpGateway, useClass: MockStepUpGateway },
];
