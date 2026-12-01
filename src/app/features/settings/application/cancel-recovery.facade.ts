import { DestroyRef, Injectable, effect, inject, signal } from '@angular/core';
import { AuthGateway } from '../../../core/auth/auth.gateway';
import { AuthSession } from '../../../core/auth/auth-session';
import { toAppError } from '../../../core/errors/app-error';

export type CancelRecoveryState = 'idle' | 'busy' | 'done' | 'refused' | 'failed';

/**
 * "Cancel pending recovery" (M5), the signed-in owner's own. Core always answers the same and offers no read (CF-58), so
 * `done` never says whether a recovery was pending. Repeating it is harmless; it is still never repeated automatically.
 * An answer for another session than the current one is dropped.
 */
@Injectable()
export class CancelRecoveryFacade {
  private readonly gateway = inject(AuthGateway);
  private readonly session = inject(AuthSession);
  private readonly current = signal<CancelRecoveryState>('idle');
  readonly state = this.current.asReadonly();
  private run = 0;

  constructor() {
    inject(DestroyRef).onDestroy(() => (this.run += 1));
    effect(() => {
      this.session.epoch();
      this.run += 1;
      this.current.set('idle');
    });
  }

  cancel(): void {
    if (this.current() === 'busy' || this.session.actor()?.kind !== 'owner') return;
    const run = ++this.run;
    this.current.set('busy');
    this.gateway.cancelRecovery().subscribe({
      complete: () => {
        if (run === this.run) this.current.set('done');
      },
      error: (thrown: unknown) => {
        if (run !== this.run) return;
        const { kind } = toAppError(thrown);
        this.current.set(kind === 'unauthenticated' || kind === 'forbidden' ? 'refused' : 'failed');
      },
    });
  }
}
