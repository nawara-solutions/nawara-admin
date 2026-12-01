import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  afterRenderEffect,
  booleanAttribute,
  computed,
  input,
  model,
  viewChild,
} from '@angular/core';
import { NwButton } from '../button/button';
import { NwControl, NwFormField } from '../form-field/form-field';
import { NwIcon } from '../icon/icon';
import { NwInlineAlert } from '../inline-alert/inline-alert';
import { NwSpinner } from '../spinner/spinner';
import { NwStepUpCode, NwStepUpCodeLabels } from '../step-up-code/step-up-code';

/** A way to prove a step-up, in Core's machine values. */
export type NwStepUpMethod = 'totp' | 'webauthn' | 'secret_key';

/** The component's copy, already localized by the caller (it owns none); `code` is `nw-step-up-code`'s. */
export interface NwStepUpFactorLabels {
  readonly code: NwStepUpCodeLabels;
  /** The legend of the choice. */
  readonly choose: string;
  readonly methods: Readonly<Record<NwStepUpMethod, string>>;
  readonly passkeyText: string;
  readonly passkeyAction: string;
  readonly passkeyWaiting: string;
  readonly secretKeyLabel: string;
  readonly secretKeyHint: string;
  /** Shown when no method can be offered. */
  readonly none: string;
}

let nextId = 0;

/**
 * The presentation of a step-up factor choice (M5): what the verification is for, the methods the caller offers (a choice
 * only when there are several, the selected one always named), and that method's entry: `nw-step-up-code` unchanged for
 * an authenticator, a button for a passkey, a masked field for the secret key.
 *
 * Presentational only, like `nw-step-up-code`: it decides no method, obtains nothing, calls no gateway and no browser
 * API, and keeps only what is typed. The caller's `<form>` submits it (Enter, or the passkey button), reads
 * the value once and calls `reset()`.
 */
@Component({
  selector: 'nw-step-up-factor',
  imports: [NwButton, NwControl, NwFormField, NwIcon, NwInlineAlert, NwSpinner, NwStepUpCode],
  templateUrl: './step-up-factor.html',
  styleUrl: './step-up-factor.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'nw-step-up-factor' },
})
export class NwStepUpFactor {
  readonly labels = input.required<NwStepUpFactorLabels>();
  /** The methods to offer, in order; empty: none can be. */
  readonly methods = input.required<readonly NwStepUpMethod[]>();
  readonly method = model.required<NwStepUpMethod>();
  readonly purpose = input<string>();
  /** The id of the purpose when the caller shows it itself. */
  readonly describedByRef = input<string>();
  readonly code = model('');
  readonly secretKey = model('');
  readonly error = input<string>();
  /** The id of an element that already says what is wrong. */
  readonly errorRef = input<string>();
  readonly expired = input(false, { transform: booleanAttribute });
  /** The proof is being checked, or the passkey is waited for: nothing can be changed or entered. */
  readonly busy = input(false, { transform: booleanAttribute });
  readonly waitingForPasskey = input(false, { transform: booleanAttribute });
  readonly disabled = input(false, { transform: booleanAttribute });
  /** The demo builds' note for the selected method, or `null`. */
  readonly demoNote = input<string | null>(null);

  protected readonly id = `nw-step-up-factor-${nextId++}`;
  protected readonly purposeId = `${this.id}-purpose`;
  protected readonly purposeRef = computed(() =>
    this.purpose() ? this.purposeId : this.describedByRef(),
  );

  private readonly codeEntry = viewChild(NwStepUpCode);
  private readonly keyInput = viewChild<ElementRef<HTMLInputElement>>('keyInput');
  private readonly passkeyButton = viewChild('passkeyButton', {
    read: ElementRef<HTMLButtonElement>,
  });

  constructor() {
    // As in `nw-step-up-code`: the field always shows the model, so a cleared key cannot stay visible or submittable.
    afterRenderEffect({
      write: () => {
        const value = this.secretKey();
        const element = this.keyInput()?.nativeElement;
        if (element && element.value !== value) element.value = value;
      },
    });
  }

  /**
   * Empties what was typed, at its source: the entry's own value too. Resetting only a value bound to it would miss a
   * change made in the same tick (typing, then Enter before a render) and leave a refused proof in the field.
   */
  reset(): void {
    this.codeEntry()?.code.set('');
    this.code.set('');
    this.secretKey.set('');
  }

  /** Moves focus to the selected method's entry (the caller decides when). */
  focus(): void {
    switch (this.method()) {
      case 'totp':
        return this.codeEntry()?.focus();
      case 'webauthn':
        return this.passkeyButton()?.nativeElement.focus();
      case 'secret_key':
        return this.keyInput()?.nativeElement.focus();
    }
  }

  protected onKey(event: Event): void {
    this.secretKey.set((event.target as HTMLInputElement).value);
  }
}
