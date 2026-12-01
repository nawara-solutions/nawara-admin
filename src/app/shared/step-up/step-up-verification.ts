import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  OnInit,
  booleanAttribute,
  computed,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { StepUpCredential } from '../../core/auth/auth.model';
import { StepUpChoice } from '../../core/auth/step-up-choice';
import { PasskeyPromptError } from '../../core/auth/webauthn-client';
import { APP_ENVIRONMENT } from '../../core/config/app-environment';
import { toAppError } from '../../core/errors/app-error';
import { NwStepUpFactor, NwStepUpMethod } from '../ui/step-up-factor/step-up-factor';

/** Catalog keys, listed in full (never built at runtime). */
const DEMO_NOTES = {
  totp: 'actions.stepUp.demoNote',
  webauthn: 'actions.stepUp.demoPasskey',
  secret_key: 'actions.stepUp.demoSecretKey',
} as const satisfies Record<NwStepUpMethod, string>;

const CODE = /^\d{6}$/;

/**
 * The owner's step-up verification, shared by every action that needs one (M5): `nw-step-up-factor` over a `StepUpChoice`.
 * Put it inside the action's verification `<form>` and call `submit()` on submit; `proof` then emits ONCE per attempt,
 * for the action to send. It authorizes nothing: the service checks the proof, its purpose and the command.
 *
 * - Offers the choice's methods only; the authenticator is selected first when it is one of them, and until they are known.
 * - Everything typed is cleared as soon as it is submitted, when the method changes and when this goes away. A proof is
 *   never kept, logged or sent again: each attempt needs a new one.
 * - One attempt at a time. A passkey prompt that is cancelled, or whose answer comes after this went away (the dialog
 *   closed, "Back"), emits nothing.
 */
@Component({
  selector: 'adm-step-up-verification',
  imports: [NwStepUpFactor, TranslocoPipe],
  template: `
    <nw-step-up-factor
      [labels]="{
        code: {
          purposeIntro: 'actions.stepUp.purposeIntro' | transloco,
          label: codeLabel() ?? ('actions.stepUp.codeLabel' | transloco),
          hint: codeHint() ?? ('actions.stepUp.codeHint' | transloco),
          expired: 'actions.stepUp.expired' | transloco,
          demoTitle: 'actions.stepUp.demoTitle' | transloco,
        },
        choose: 'actions.stepUp.choose' | transloco,
        methods: {
          totp: 'actions.stepUp.method.totp' | transloco,
          webauthn: 'actions.stepUp.method.webauthn' | transloco,
          secret_key: 'actions.stepUp.method.secretKey' | transloco,
        },
        passkeyText: 'actions.stepUp.passkeyText' | transloco,
        passkeyAction: 'actions.stepUp.passkeyAction' | transloco,
        passkeyWaiting: 'actions.stepUp.passkeyWaiting' | transloco,
        secretKeyLabel: 'actions.stepUp.secretKeyLabel' | transloco,
        secretKeyHint: 'actions.stepUp.secretKeyHint' | transloco,
        none: 'actions.stepUp.noMethod' | transloco,
      }"
      [methods]="methods()"
      [method]="method()"
      (methodChange)="choose($event)"
      [purpose]="purpose()"
      [describedByRef]="describedByRef()"
      [error]="localMessage() ? (localMessage()! | transloco) : refused() ? error() : undefined"
      [errorRef]="!localMessage() && refused() ? errorRef() : undefined"
      [expired]="expired()"
      [busy]="busy() || prompting()"
      [waitingForPasskey]="prompting()"
      [disabled]="disabled()"
      [demoNote]="
        demoCode()
          ? ((method() === 'totp' ? demoCodeNote() : demoNotes[method()])
            | transloco: { code: demoCode() })
          : null
      "
    />
  `,
  styles: ':host { display: block; min-inline-size: 0; }',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class StepUpVerification implements OnInit {
  readonly choice = input.required<StepUpChoice>();
  /** What this one verification is for, localized; or `describedByRef`, when the caller already shows it. */
  readonly purpose = input<string>();
  readonly describedByRef = input<string>();
  /** The last refusal, localized, or the id of the banner that says it. Shown for the method that was refused only. */
  readonly error = input<string>();
  readonly errorRef = input<string>();
  readonly expired = input(false, { transform: booleanAttribute });
  /** The proof is being checked, or the command is under way. */
  readonly busy = input(false, { transform: booleanAttribute });
  readonly disabled = input(false, { transform: booleanAttribute });
  /** The authenticator field's own label and hint, where an action needs them (e.g. "an app you already use"). */
  readonly codeLabel = input<string>();
  readonly codeHint = input<string>();
  /** When set (a catalog key), a code that is not six digits is refused here and kept to be corrected. */
  readonly codeFormatError = input<string>();

  /** The demo note beside the code field, where an action says more (a catalog key, given `code`). */
  readonly demoCodeNote = input<string>(DEMO_NOTES.totp);

  /** The proof of one attempt, to be sent once. */
  readonly proof = output<StepUpCredential>();

  private readonly factor = viewChild.required(NwStepUpFactor);
  protected readonly demoNotes = DEMO_NOTES;
  /** The demo verification code (demo builds only, from the demo bindings; never in a production bundle). */
  protected readonly demoCode = signal<string | null>(null);
  /** The passkey is being asked for. */
  readonly prompting = signal(false);
  /** A catalog key of what stopped an attempt before anything was sent. */
  protected readonly localMessage = signal<string | null>(null);
  /** The method of the last proof sent: its answer says nothing about the others. */
  private readonly sent = signal<NwStepUpMethod | null>(null);
  private readonly chosen = signal<NwStepUpMethod | null>(null);
  /** Increments when an attempt must be forgotten: a passkey answered afterwards proves nothing. */
  private attempt = 0;

  /** The authenticator alone until the methods are known. */
  protected readonly methods = computed<readonly NwStepUpMethod[]>(
    () => this.choice().methods() ?? ['totp'],
  );
  protected readonly method = computed<NwStepUpMethod>(() => {
    const methods = this.methods();
    const chosen = this.chosen();
    if (chosen !== null && methods.includes(chosen)) return chosen;
    return methods.includes('totp') ? 'totp' : (methods[0] ?? 'totp');
  });
  protected readonly refused = computed(
    () => this.sent() === null || this.sent() === this.method(),
  );

  constructor() {
    void inject(APP_ENVIRONMENT)
      .demo?.load()
      .then((bindings) => this.demoCode.set(bindings.signIn.code));
    // Its fields go with it; a passkey still being waited for must not prove anything afterwards.
    inject(DestroyRef).onDestroy(() => (this.attempt += 1));
  }

  ngOnInit(): void {
    this.choice().load();
  }

  /** Moves focus to the selected method's entry (the caller decides when). */
  focus(): void {
    this.factor().focus();
  }

  /** Forgets what was typed and any passkey being waited for. */
  clear(): void {
    this.attempt += 1;
    this.prompting.set(false);
    this.factor().reset();
  }

  /** One attempt with the selected method (the caller's form was submitted). Ignored while another is under way. */
  submit(event?: Event): void {
    event?.preventDefault();
    if (this.busy() || this.disabled() || this.prompting() || this.methods().length === 0) return;
    this.localMessage.set(null);
    switch (this.method()) {
      case 'totp': {
        const code = this.factor().code();
        const invalid = this.codeFormatError();
        if (invalid !== undefined && !CODE.test(code.replace(/\s/g, '')))
          return this.localMessage.set(invalid);
        return this.send('totp', { method: 'totp', code });
      }
      case 'secret_key': {
        const secretKey = this.factor().secretKey();
        if (secretKey.trim() === '')
          return this.localMessage.set('actions.stepUp.secretKeyRequired');
        return this.send('secret_key', { method: 'secretKey', secretKey });
      }
      case 'webauthn':
        void this.promptPasskey();
    }
  }

  protected choose(method: NwStepUpMethod): void {
    if (this.busy() || this.prompting()) return;
    this.clear();
    this.localMessage.set(null);
    this.chosen.set(method);
  }

  private async promptPasskey(): Promise<void> {
    const attempt = ++this.attempt;
    this.prompting.set(true);
    try {
      const proof = await this.choice().promptPasskey();
      if (attempt !== this.attempt) return;
      this.send('webauthn', proof);
    } catch (error: unknown) {
      if (attempt !== this.attempt) return;
      this.localMessage.set(promptProblem(error));
      this.prompting.set(false);
    }
  }

  private send(method: NwStepUpMethod, proof: StepUpCredential): void {
    this.sent.set(method);
    this.clear();
    this.proof.emit(proof);
  }
}

/** Why no passkey proof was obtained; in every case nothing was proved or sent. */
function promptProblem(error: unknown): string {
  if (error instanceof PasskeyPromptError) return 'actions.stepUp.passkeyCancelled';
  switch (toAppError(error).kind) {
    case 'rate_limited':
      return 'actions.failure.rateLimited';
    case 'validation':
      return 'actions.stepUp.passkeyUnavailable';
    case 'unauthenticated':
    case 'forbidden':
      return 'actions.failure.refused';
    default:
      return 'actions.failure.unavailable';
  }
}
