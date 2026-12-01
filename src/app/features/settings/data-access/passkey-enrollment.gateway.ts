import { Observable } from 'rxjs';
import { SimulatedPasskeyRegistration } from '../../../core/auth/auth.model';

/**
 * The SIMULATED passkey enrollment (M5). Not a frontend contract for Core's registration
 * (`POST /auth/admin/factors/webauthn/options`, then `…/webauthn`, nawara-core `b1baacc`), whose verified rules it follows:
 * one challenge per session, used once; both requests count toward the 10 enrollment requests an hour shared with
 * authenticators; an `owner.factor.enroll` step-up (a factor's) once the owner has a confirmed factor, spent only with
 * the change. It can carry only the simulated result, so no real credential could be sent through it.
 *
 * Provided in demo builds only: no other build has an adapter, or the page that uses it (`DemoBindings`).
 * Kept apart from `AccountSecurityGateway` so that no adapter of the real account security can grow it by accident.
 */
export abstract class PasskeyEnrollmentGateway {
  /** A single-use challenge for this session. `429` over the shared limit. */
  abstract begin(): Observable<{ readonly challengeId: string }>;
  /**
   * Adds the labelled, simulated factor. `400 verification_failed`: the challenge is unknown, used, expired or another
   * session's. `403 step_up_required`: it was needed and the grant is missing, spent, expired or for something else.
   * Never resent automatically.
   */
  abstract register(
    challengeId: string,
    registration: SimulatedPasskeyRegistration,
    stepUpToken: string | null,
  ): Observable<void>;
}
