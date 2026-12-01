import { Signal, inject, signal } from '@angular/core';
import { Observable, firstValueFrom } from 'rxjs';
import { CorePurpose, StepUpFactor, purposeRule } from '../authorization/purpose-registry';
import { FactorProof, PasskeyStepUpRequest } from './auth.model';
import { WebAuthnClient } from './webauthn-client';

/** A second factor an owner can have enrolled. The secret key is not one (and no read says whether it exists). */
export type OwnerFactorType = Exclude<StepUpFactor, 'secret_key'>;

/**
 * Pure: the methods to OFFER for a purpose, in Core's order (M5). Core's own list for the purpose (`PURPOSE_RULES`, the
 * one source) and, for a factor, one the owner has where that is known (`null`: unknown, so it is offered and the service
 * decides). The secret key is offered wherever the purpose accepts it, whether or not one exists (CF-54; decision D5).
 * A passkey also needs a client that can prompt for it. Offering authorizes nothing: the service checks every proof.
 */
export function offeredMethods(
  purpose: CorePurpose,
  enrolled: readonly OwnerFactorType[] | null,
  canPrompt: boolean,
): readonly StepUpFactor[] {
  return purposeRule(purpose).factors.filter(
    (factor) =>
      factor === 'secret_key' ||
      ((enrolled === null || enrolled.includes(factor)) && (factor !== 'webauthn' || canPrompt)),
  );
}

/** What the verification entry needs to know about ONE step-up; it never holds a proof. */
export interface StepUpChoice {
  /** The methods to offer; `null` until `load()` answered. */
  readonly methods: Signal<readonly StepUpFactor[] | null>;
  /** Reads the owner's factors again (each time a verification is shown: they may have changed). */
  load(): void;
  /**
   * Asks for a fresh challenge for exactly this purpose, then for the passkey. Rejects with `PasskeyPromptError` when the
   * prompt is cancelled (nothing was proved or sent), or with the service's error.
   */
  promptPasskey(): Promise<FactorProof>;
}

/**
 * The choice of one purpose's step-up, from the gateway that will check it. Call in an injection context (an action's or
 * a facade's field); `purpose` is read each time, as some actions choose theirs when they open.
 */
export function stepUpChoice<P extends CorePurpose>(
  gateway: {
    enrolledFactors(): Observable<readonly OwnerFactorType[] | null>;
    passkeyChallenge(purpose: P): Observable<PasskeyStepUpRequest>;
  },
  purpose: () => P,
): StepUpChoice {
  const client = inject(WebAuthnClient, { optional: true });
  const methods = signal<readonly StepUpFactor[] | null>(null);
  let run = 0;
  return {
    methods: methods.asReadonly(),
    load: () => {
      const current = ++run;
      const offer = (enrolled: readonly OwnerFactorType[] | null) => {
        if (current === run) methods.set(offeredMethods(purpose(), enrolled, client !== null));
      };
      methods.set(null);
      // A failed read says nothing about the factors: unknown.
      gateway.enrolledFactors().subscribe({ next: offer, error: () => offer(null) });
    },
    promptPasskey: async () => {
      if (client === null) throw new Error('no passkey client');
      const { challengeId, publicKey } = await firstValueFrom(gateway.passkeyChallenge(purpose()));
      const assertion = await client.get({ publicKey });
      return { method: 'passkey', assertion, challengeId };
    },
  };
}
