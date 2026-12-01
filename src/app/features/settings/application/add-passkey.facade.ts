import { DestroyRef, Injectable, computed, effect, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { can } from '../../../core/access/capability-policy';
import { AuthSession } from '../../../core/auth/auth-session';
import { StepUpCredential } from '../../../core/auth/auth.model';
import { stepUpChoice } from '../../../core/auth/step-up-choice';
import { StepUpGateway } from '../../../core/auth/step-up.gateway';
import { PasskeyPromptError, WebAuthnClient } from '../../../core/auth/webauthn-client';
import { toAppError } from '../../../core/errors/app-error';
import { AccountSecurityGateway } from '../data-access/account-security.gateway';
import { PasskeyEnrollmentGateway } from '../data-access/passkey-enrollment.gateway';
import { AccountSecurityFacade } from './account-security.facade';
import { settingsProof } from './settings-proof';

/** Why the owner is back at the start; in every case nothing was added. */
export type AddPasskeyNotice = 'cancelled' | 'refused' | 'rateLimited' | 'unavailable';

export type AddPasskeyState =
  | { readonly phase: 'loading' }
  | { readonly phase: 'loadFailed' }
  /** Not the owner, or the session ended: nothing of this attempt is kept. */
  | { readonly phase: 'refused' }
  | { readonly phase: 'intro'; readonly notice: AddPasskeyNotice | null }
  | {
      readonly phase: 'verifying';
      readonly busy: boolean;
      readonly problem: 'proofRefused' | 'expired' | 'unavailable' | null;
    }
  /** The simulated prompt is open: OK or Cancel. */
  | { readonly phase: 'prompting' }
  /** Sent once; it cannot be cancelled. */
  | { readonly phase: 'registering' }
  /** No clear answer: the factor may have been added. Never resent; the Security page's list tells. */
  | { readonly phase: 'unknown' }
  | { readonly phase: 'done' };

/**
 * The SIMULATED passkey enrollment (M5), provided by its page, which exists in demo builds only. Explanation → confirm
 * it's you (`owner.factor.enroll`, a factor's proof, once a confirmed factor exists; a first factor needs none) → the
 * simulated prompt → one request. It registers nothing with the browser, a device or Nawara Core.
 *
 * - A cancelled prompt, or anything refused, adds nothing and starts over: the grant is dropped, never used again.
 * - The grant and the challenge are used once and live only in this attempt. Leaving, a sign-out or a new session drops
 *   them, and a late answer is ignored.
 * - A registration without a clear answer is never sent again.
 */
@Injectable()
export class AddPasskeyFacade {
  private readonly security = inject(AccountSecurityGateway);
  private readonly overview = inject(AccountSecurityFacade);
  private readonly enrollment = inject(PasskeyEnrollmentGateway);
  private readonly client = inject(WebAuthnClient, { optional: true });
  private readonly stepUp = inject(StepUpGateway);
  private readonly session = inject(AuthSession);
  /** The methods the owner may confirm this with: factors only. */
  readonly verification = stepUpChoice(this.stepUp, () => 'owner.factor.enroll');

  private readonly current = signal<AddPasskeyState>({ phase: 'loading' });
  readonly state = this.current.asReadonly();
  /** Whether it must be confirmed first (Core: once a confirmed factor exists). */
  readonly needsStepUp = signal(true);

  private readonly context = computed(() => {
    const actor = this.session.actor();
    return actor?.kind === 'owner' && can(actor, 'account.factor.add')
      ? `${actor.userId}:${this.session.epoch()}`
      : null;
  });
  private startedIn: string | null = null;
  /** Increments whenever an attempt ends: its late answers are ignored. */
  private run = 0;

  constructor() {
    inject(DestroyRef).onDestroy(() => (this.run += 1));
    // A sign-out, another identity or a new session ends whatever was under way.
    effect(() => {
      const context = this.context();
      if (this.startedIn !== null && context !== this.startedIn) this.refuse();
    });
  }

  /** Entering the page, or "Try again": reads the owner's factors. Nothing is begun. */
  async start(): Promise<void> {
    const run = ++this.run;
    this.startedIn = this.context();
    if (this.startedIn === null) return this.refuse();
    this.current.set({ phase: 'loading' });
    try {
      const { factors } = await firstValueFrom(this.security.load());
      if (!this.holds(run)) return;
      this.needsStepUp.set(factors.some((f) => f.confirmed));
      this.current.set({ phase: 'intro', notice: null });
    } catch (thrown: unknown) {
      if (!this.holds(run) || this.ended(thrown)) return;
      this.current.set({ phase: 'loadFailed' });
    }
  }

  /** "Continue": to the verification, or straight to the simulated prompt for a first factor. */
  proceed(): void {
    if (this.current().phase !== 'intro' || !this.holds(this.run)) return;
    if (this.needsStepUp()) this.current.set({ phase: 'verifying', busy: false, problem: null });
    else void this.enroll(null, ++this.run);
  }

  async verify(credential: StepUpCredential): Promise<void> {
    const state = this.current();
    const proof = settingsProof(credential);
    if (state.phase !== 'verifying' || state.busy || proof === null || !this.holds(this.run))
      return;
    const run = ++this.run;
    this.current.set({ phase: 'verifying', busy: true, problem: null });
    try {
      const grant = await firstValueFrom(this.stepUp.obtain('owner.factor.enroll', proof));
      if (this.holds(run)) await this.enroll(grant.token, run);
    } catch (thrown: unknown) {
      if (!this.holds(run)) return;
      const error = toAppError(thrown);
      if (error.kind === 'rate_limited') return this.restart('rateLimited');
      if (error.kind === 'forbidden') return this.refuse();
      this.current.set({
        phase: 'verifying',
        busy: false,
        problem: error.kind === 'unauthenticated' ? 'proofRefused' : 'unavailable',
      });
    }
  }

  /** Back to the explanation (nothing was sent). */
  back(): void {
    const state = this.current();
    if (state.phase === 'verifying' && !state.busy) this.restart(null);
  }

  /** One attempt: a fresh challenge, the simulated prompt, then one request with them. */
  private async enroll(grant: string | null, run: number): Promise<void> {
    this.current.set({ phase: 'prompting' });
    let sent = false;
    try {
      if (this.client === null) return this.restart('unavailable');
      const { challengeId } = await firstValueFrom(this.enrollment.begin());
      if (!this.holds(run)) return;
      const registration = await this.client.simulateRegistration();
      if (!this.holds(run)) return;
      this.current.set({ phase: 'registering' });
      sent = true;
      await firstValueFrom(this.enrollment.register(challengeId, registration, grant));
      if (!this.holds(run)) return;
      this.overview.announce('passkeyAdded');
      this.current.set({ phase: 'done' });
    } catch (thrown: unknown) {
      if (!this.holds(run)) return;
      if (thrown instanceof PasskeyPromptError)
        return this.restart(thrown.reason === 'cancelled' ? 'cancelled' : 'unavailable');
      if (this.ended(thrown)) return;
      const error = toAppError(thrown);
      if (error.kind === 'forbidden')
        return this.current.set({ phase: 'verifying', busy: false, problem: 'expired' });
      if (error.kind === 'rate_limited') return this.restart('rateLimited');
      if (error.kind === 'validation') return this.restart('refused');
      // Before it was sent, nothing can have been added; afterwards, only Core's refusals say so.
      if (!sent) return this.restart('unavailable');
      this.current.set({ phase: 'unknown' });
    }
  }

  private restart(notice: AddPasskeyNotice | null): void {
    this.run += 1;
    this.current.set({ phase: 'intro', notice });
  }

  /** `401`, or a refusal that is not about the step-up: this session may not do it (any more). */
  private ended(thrown: unknown): boolean {
    const error = toAppError(thrown);
    const refused =
      error.kind === 'unauthenticated' ||
      (error.kind === 'forbidden' && error.code !== 'step_up_required');
    if (refused) this.refuse();
    return refused;
  }

  private refuse(): void {
    this.run += 1;
    this.startedIn = null;
    this.current.set({ phase: 'refused' });
  }

  /** Whether this is still the current attempt, in the session it started in. */
  private holds(run: number): boolean {
    if (run !== this.run) return false;
    if (this.startedIn !== null && this.context() === this.startedIn) return true;
    this.refuse();
    return false;
  }
}
