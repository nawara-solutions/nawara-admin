import {
  ChangeDetectionStrategy,
  Component,
  DOCUMENT,
  DestroyRef,
  ElementRef,
  computed,
  inject,
  signal,
  viewChild,
  viewChildren,
} from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { parseOperatorIdentifier } from '../../../../core/auth/operator-identifier';
import { NwDatePipe } from '../../../../shared/format/format.pipes';
import { NwButton } from '../../../../shared/ui/button/button';
import { NwCheckbox } from '../../../../shared/ui/checkbox/checkbox';
import { NwControl, NwFormField } from '../../../../shared/ui/form-field/form-field';
import { NwIcon } from '../../../../shared/ui/icon/icon';
import { NwInlineAlert } from '../../../../shared/ui/inline-alert/inline-alert';
import { NwSpinner } from '../../../../shared/ui/spinner/spinner';
import { AuthFlowFacade, RecoveryProblem } from '../../application/auth-flow.facade';
import { AuthCard } from '../../components/auth-card/auth-card';

/** Catalog keys, listed in full. `failed` is one message whatever was wrong. */
const PROBLEMS = {
  failed: 'auth.recovery.problems.failed',
  notYet: 'auth.recovery.problems.notYet',
  rateLimited: 'auth.recovery.problems.rateLimited',
  unavailable: 'auth.recovery.problems.unavailable',
  startUnclear: 'auth.recovery.problems.startUnclear',
  completeUnclear: 'auth.recovery.problems.completeUnclear',
} as const satisfies Record<RecoveryProblem, string>;

/**
 * SIMULATED owner recovery (`/login/recovery`, M5), in DEMO BUILDS ONLY: the page is reached through the demo bindings,
 * so a production build does not contain it. Start (contact, password, secret key) → the token, shown once → complete
 * (token and key, after the cool-down, which the mock enforces) → the existing authenticator setup. It never signs in.
 * Every refusal reads the same. What is typed is cleared when it is sent and when the page is left; the token exists
 * only while it is shown.
 */
@Component({
  selector: 'adm-recovery-page',
  imports: [
    TranslocoPipe,
    NwDatePipe,
    NwButton,
    NwCheckbox,
    NwControl,
    NwFormField,
    NwIcon,
    NwInlineAlert,
    NwSpinner,
    AuthCard,
  ],
  templateUrl: './recovery.page.html',
  styleUrls: ['../working-code/working-code.page.scss', './recovery.page.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'recovery', '(window:beforeunload)': 'onBeforeUnload($event)' },
})
export class RecoveryPage {
  protected readonly flow = inject(AuthFlowFacade);
  private readonly clipboard = inject(DOCUMENT).defaultView?.navigator.clipboard;
  protected readonly problems = PROBLEMS;
  protected readonly problemId = 'recovery-problem';

  private readonly completing = signal(false);
  protected readonly step = computed(() =>
    this.flow.recoveryStarted() !== null ? 'token' : this.completing() ? 'complete' : 'start',
  );
  protected readonly busy = computed(() => this.flow.busy() !== null);

  protected readonly contact = signal('');
  protected readonly password = signal('');
  protected readonly secretKey = signal('');
  protected readonly token = signal('');
  private readonly submitted = signal(false);

  protected readonly saved = signal(false);
  protected readonly copyState = signal<'idle' | 'copied' | 'failed'>('idle');
  private readonly secretInputs = viewChildren<ElementRef<HTMLInputElement>>('secretInput');
  private readonly tokenField = viewChild<ElementRef<HTMLInputElement>>('tokenField');

  /** Shape checks only, on values that were sent or not: they say nothing about an account. */
  protected readonly contactError = computed(() =>
    this.submitted() && parseOperatorIdentifier(this.contact()) === null
      ? 'auth.workingCode.identifierInvalid'
      : null,
  );
  protected readonly passwordError = computed(() =>
    this.submitted() && this.password() === '' ? 'auth.signIn.errors.passwordRequired' : null,
  );
  protected readonly keyError = computed(() =>
    this.submitted() && this.secretKey().trim() === '' ? 'auth.recovery.keyRequired' : null,
  );
  protected readonly tokenError = computed(() =>
    this.submitted() && this.token().trim() === '' ? 'auth.recovery.tokenRequired' : null,
  );
  protected readonly invalidRef = computed(() =>
    this.flow.recoveryProblem() === 'failed' && !this.submitted() ? this.problemId : undefined,
  );

  constructor() {
    this.flow.forgetRecovery();
    inject(DestroyRef).onDestroy(() => {
      this.clearSecrets();
      this.flow.forgetRecovery();
    });
  }

  protected valueOf(event: Event): string {
    return (event.target as HTMLInputElement).value;
  }

  protected async start(event: Event): Promise<void> {
    event.preventDefault();
    if (this.busy()) return;
    this.submitted.set(true);
    const contact = parseOperatorIdentifier(this.contact());
    if (contact === null || this.passwordError() !== null || this.keyError() !== null) return;
    const [password, secretKey] = [this.password(), this.secretKey()];
    this.clearSecrets();
    await this.flow.startRecovery(contact, password, secretKey);
  }

  protected async complete(event: Event): Promise<void> {
    event.preventDefault();
    if (this.busy()) return;
    this.submitted.set(true);
    if (this.tokenError() !== null || this.keyError() !== null) return;
    const [token, secretKey] = [this.token(), this.secretKey()];
    this.clearSecrets();
    await this.flow.completeRecovery(token, secretKey);
  }

  protected async copy(): Promise<void> {
    const started = this.flow.recoveryStarted();
    if (started === null) return;
    try {
      if (!this.clipboard) throw new Error('clipboard unavailable');
      await this.clipboard.writeText(started.recoveryToken);
      this.copyState.set('copied');
    } catch {
      this.copyState.set('failed');
      this.tokenField()?.nativeElement.focus();
      this.tokenField()?.nativeElement.select();
    }
  }

  /** "I've saved it": the token is dropped, and the completion form follows. */
  protected tokenSaved(): void {
    if (!this.saved()) return;
    this.flow.recoveryTokenSaved();
    this.show(true);
  }

  protected show(completing: boolean): void {
    if (this.busy()) return;
    this.clearSecrets();
    this.saved.set(false);
    this.copyState.set('idle');
    this.flow.recoveryProblem.set(null);
    this.completing.set(completing);
  }

  protected back(): void {
    if (!this.busy()) void this.flow.backToSignIn();
  }

  /** The token cannot be shown again: the browser asks before the page is closed or reloaded. */
  protected onBeforeUnload(event: BeforeUnloadEvent): void {
    if (this.flow.recoveryStarted() !== null) event.preventDefault();
  }

  /** The fields too: a value typed and submitted within one render never reached the bindings, which would keep it. */
  private clearSecrets(): void {
    for (const field of this.secretInputs()) field.nativeElement.value = '';
    this.password.set('');
    this.secretKey.set('');
    this.token.set('');
    this.submitted.set(false);
  }
}
