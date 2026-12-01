import { CompanyId, PlatformId } from '../context/scope.model';

/**
 * Frontend domain types of Core authentication (docs/CORE-INTEGRATION.md §3, §4). Shaped after Auth's documented
 * outcomes; the exact request and response fields are still to verify against Auth's OpenAPI before the HTTP adapter
 * (docs/CORE-INTEGRATION.md §9, CF-15).
 */

/** An owner sign-in factor Core can offer with `mfa_required`. Unknown values from Core are dropped by the mapper. */
export type MfaMethod = 'totp' | 'passkey';

/**
 * Core's `mfa_required` answer. The token is opaque, held in memory by the sign-in flow only, never displayed, stored
 * or logged. `methods` keeps Core's order: the first one is shown first.
 */
export interface MfaChallenge {
  readonly token: string;
  readonly methods: readonly MfaMethod[];
}

/** What `POST /auth/login` answers for valid credentials. Errors arrive as `AppError`. */
export type LoginOutcome =
  | { readonly kind: 'session' }
  | { readonly kind: 'mfa_required'; readonly challenge: MfaChallenge }
  | { readonly kind: 'enrollment_required'; readonly enrollmentToken: string }
  | { readonly kind: 'recovery_required' };

/**
 * `POST /auth/admin/enroll/totp`: a new, unconfirmed authenticator factor. `secret` (base32) and `otpauthUri` are shown
 * once, held in the enrollment page's flow memory only, never stored, put in a URL or logged.
 */
export interface TotpEnrollment {
  readonly factorId: string;
  readonly secret: string;
  readonly otpauthUri: string;
}

/** The browser's answer to a passkey prompt, passed to Core unread. */
export interface PasskeyAssertion {
  readonly credential: unknown;
}

/** The WebAuthn request options Core issues for a passkey challenge, passed to the browser unread. */
export interface PasskeyRequest {
  readonly publicKey: PublicKeyCredentialRequestOptions;
}

/** A step-up passkey challenge: Core binds `challengeId` to this session and ONE purpose, for one use (M5). */
export interface PasskeyStepUpRequest extends PasskeyRequest {
  readonly challengeId: string;
}

/** A second FACTOR's proof: never the secret key, so a sign-in and a receipt step-up cannot even be given one. */
export type FactorProof =
  | { readonly method: 'totp'; readonly code: string }
  | {
      readonly method: 'passkey';
      readonly assertion: PasskeyAssertion;
      /** The step-up challenge the assertion answers (`PasskeyStepUpRequest`); a sign-in has its own token instead. */
      readonly challengeId?: string;
    };

/**
 * What may prove a step-up (M5): a factor, or the secret key where the purpose accepts it (`PURPOSE_RULES`). Sent once,
 * never stored, logged or put in a URL.
 */
export type StepUpCredential =
  FactorProof | { readonly method: 'secretKey'; readonly secretKey: string };

/**
 * The one registration result that exists (M5): an explicit simulation, with no credential id, key or attestation. No
 * real WebAuthn registration is modelled anywhere.
 */
export interface SimulatedPasskeyRegistration {
  readonly type: 'simulated-passkey-registration';
}

/** Core's `202` to `recovery/start`: the token is returned this ONCE; nothing has changed yet. */
export interface RecoveryStart {
  readonly recoveryToken: string;
  /** UTC instant, ISO 8601 with `Z`: completing is refused before it. */
  readonly availableAt: string;
}

/**
 * `GET /auth/me`: who is signed in, mirroring Core's response (the Auth service's `me`). `adminTier` is `null` for an
 * account that is not an Admin user. Core always returns both `email` and `phone`, each nullable (a phone-only
 * operator has `email: null`), so both are required here and `null` is the only "absent" value.
 */
export interface Identity {
  readonly userId: string;
  readonly email: string | null;
  readonly phone: string | null;
  readonly adminTier: 'owner' | 'operator' | null;
  /** Core returns no name (email and phone only); only demo fixtures set one. */
  readonly displayName?: string;
}

/** `GET /auth/grants`: authorization facts. Only the fields Admin's landing needs. */
export interface Grants {
  readonly companyId: CompanyId | null;
  readonly platformAssignments: readonly PlatformId[];
}
