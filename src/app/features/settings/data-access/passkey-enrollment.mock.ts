import { InjectionToken, Provider, inject } from '@angular/core';
import { Observable, defer, delay, of, switchMap, throwError, timer } from 'rxjs';
import { DemoAuthState, DemoSignedIn } from '../../../core/auth/auth.mock-state';
import { SimulatedPasskeyRegistration } from '../../../core/auth/auth.model';
import { DEMO_LATENCY_MS } from '../../../core/context/scope-directory.mock';
import { AppError } from '../../../core/errors/app-error';
import { NW_CLOCK } from '../../../shared/format/clock';
import { PasskeyEnrollmentGateway } from './passkey-enrollment.gateway';

/** `registerLost`: the factor is added but the answer is lost. Demo builds use `normal`. */
export type PasskeyEnrollmentDemoScenario = 'normal' | 'registerLost' | 'registerUnavailable';

export const PASSKEY_ENROLLMENT_DEMO_SCENARIO = new InjectionToken<PasskeyEnrollmentDemoScenario>(
  'PASSKEY_ENROLLMENT_DEMO_SCENARIO',
  { factory: () => 'normal' },
);

const ENROLL = 'owner.factor.enroll';
/** How long a simulated registration challenge stays valid (the demo's own value, as for its other challenges). */
const CHALLENGE_LIFETIME_MS = 5 * 60_000;

/**
 * Mock adapter (demo builds only) of the SIMULATED enrollment, in Core's order: the live owner session; the limit shared
 * with authenticators; the challenge of this session; the step-up once a confirmed factor exists, checked here and spent
 * with the change (a first factor needs none); then one labelled factor in the one list every other flow reads. It stores
 * no credential id, key or attestation, as none exists. Every refusal changes nothing (the request still counts).
 */
export class MockPasskeyEnrollmentGateway extends PasskeyEnrollmentGateway {
  private readonly latency = inject(DEMO_LATENCY_MS);
  private readonly scenario = inject(PASSKEY_ENROLLMENT_DEMO_SCENARIO);
  private readonly auth = inject(DemoAuthState);
  private readonly now = inject(NW_CLOCK);

  begin(): Observable<{ readonly challengeId: string }> {
    return defer(() => {
      const owner = this.owner();
      if ('kind' in owner) return this.fail(owner);
      const now = this.now();
      if (!this.auth.takeFactorEnrollmentRequest(owner.identity.userId, now))
        return this.fail({ kind: 'rate_limited', status: 429 });
      const challengeId = this.auth.issuePasskeyChallenge(
        'registration',
        ENROLL,
        owner,
        now + CHALLENGE_LIFETIME_MS,
      );
      return of({ challengeId }).pipe(delay(this.latency));
    });
  }

  register(
    challengeId: string,
    registration: SimulatedPasskeyRegistration,
    stepUpToken: string | null,
  ): Observable<void> {
    return defer(() => {
      const owner = this.owner();
      if ('kind' in owner) return this.fail(owner);
      const { userId } = owner.identity;
      const now = this.now();
      if (!this.auth.takeFactorEnrollmentRequest(userId, now))
        return this.fail({ kind: 'rate_limited', status: 429 });
      if (this.scenario === 'registerUnavailable')
        return this.fail({ kind: 'unavailable', status: 503 });
      // Anything but the explicit simulation is refused, like a challenge that is not this session's.
      if (
        registration.type !== 'simulated-passkey-registration' ||
        Object.keys(registration).length !== 1 ||
        !this.auth.checkPasskeyChallenge(challengeId, 'registration', ENROLL, owner, now)
      )
        return this.fail({
          kind: 'validation',
          code: 'verification_failed',
          messages: [],
          status: 400,
        });
      const hasFactor = this.auth.signInMethods(userId).length > 0;
      if (hasFactor && !this.auth.checkStepUp(stepUpToken, ENROLL, userId, now))
        return this.fail({ kind: 'forbidden', code: 'step_up_required', status: 403 });
      // One change, as in Core's transaction: the challenge and the grant are spent with the new factor.
      this.auth.consumePasskeyChallenge(challengeId, 'registration', ENROLL, owner, now);
      if (hasFactor) this.auth.consumeStepUp(stepUpToken, ENROLL, userId, now);
      this.auth.addSimulatedPasskey(userId, new Date(now).toISOString());
      if (this.scenario === 'registerLost') return this.fail({ kind: 'network', status: 0 });
      return of(undefined).pipe(delay(this.latency));
    });
  }

  /** The signed-in owner, or the error Core's owner guard answers. */
  private owner(): DemoSignedIn | AppError {
    const signedIn = this.auth.signedIn();
    if (signedIn === null || this.auth.sessionRevoked(signedIn))
      return { kind: 'unauthenticated', status: 401 };
    return signedIn.identity.adminTier === 'owner'
      ? signedIn
      : { kind: 'forbidden', code: 'forbidden', status: 403 };
  }

  private fail(error: AppError): Observable<never> {
    return timer(this.latency).pipe(switchMap(() => throwError(() => error)));
  }
}

export const MOCK_PASSKEY_ENROLLMENT_PROVIDERS: readonly Provider[] = [
  { provide: PasskeyEnrollmentGateway, useClass: MockPasskeyEnrollmentGateway },
];
