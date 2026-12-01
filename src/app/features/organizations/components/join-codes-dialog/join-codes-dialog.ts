import { DIALOG_DATA, DialogRef } from '@angular/cdk/dialog';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router } from '@angular/router';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { filter } from 'rxjs';
import { APP_ENVIRONMENT } from '../../../../core/config/app-environment';
import { organizationPath } from '../../../../core/context/scope-context';
import { NwDatePipe, NwNumberPipe } from '../../../../shared/format/format.pipes';
import { NwButton } from '../../../../shared/ui/button/button';
import { NwCheckbox } from '../../../../shared/ui/checkbox/checkbox';
import { NwDialog } from '../../../../shared/ui/dialog/dialog';
import { NwControl, NwFormField } from '../../../../shared/ui/form-field/form-field';
import { NwIcon } from '../../../../shared/ui/icon/icon';
import { NwInlineAlert } from '../../../../shared/ui/inline-alert/inline-alert';
import { NwSpinner } from '../../../../shared/ui/spinner/spinner';
import { NwToastService } from '../../../../shared/ui/toast/toast.service';
import { isolated } from '../../../platforms/domain/create-platform.model';
import {
  type CreateJoinCodeAction,
  CreateJoinCodeInput,
  joinCodeFailureKey,
} from '../../application/join-code.actions';
import { JoinCodesFacade } from '../../application/join-codes.facade';
import {
  AUDIENCE_MAX,
  DEFAULT_JOIN_CODE_EXPIRY,
  JOIN_CODE_EXPIRY_PRESETS,
  JoinCodeExpiry,
  MAX_USES_LIMIT,
  audienceProblem,
  joinCodeRequestOf,
  maxUsesOf,
} from '../../domain/join-code.model';
import { JoinCodeList } from '../join-code-list/join-code-list';

/** Catalog keys, listed in full (never built at runtime). */
const EXPIRY_KEYS = {
  7: 'organizations.joinCodes.expiry.week',
  30: 'organizations.joinCodes.expiry.month',
  90: 'organizations.joinCodes.expiry.quarter',
  365: 'organizations.joinCodes.expiry.year',
} as const satisfies Record<JoinCodeExpiry, string>;

const AUDIENCE_PROBLEM_KEYS = {
  required: 'organizations.joinCodes.form.audienceRequired',
  reserved: 'organizations.joinCodes.form.audienceReserved',
  invalid: 'organizations.joinCodes.form.audienceInvalid',
} as const;

const MAX_USES_PROBLEM_KEYS = {
  notWholeNumber: 'organizations.joinCodes.form.maxUsesInvalid',
  outOfRange: 'organizations.joinCodes.form.maxUsesInvalid',
} as const;

type CopyState = 'idle' | 'copied' | 'failed';

/**
 * The "Join codes" dialog (M3), the invitation dialog's pattern: a Create tab (audience, approval, the subscription hint,
 * expiry and maximum uses: Core's fields only), the owner's simulated verification for `join_code.create` (an operator
 * has none), pending, then the ONE-TIME CODE; and a Manage tab listing the codes' metadata with Revoke.
 *
 * The code exists only in the run's result while this dialog is open. It is shown in a read-only field (never in a live
 * region), copied on request (with a manual fallback), and closing before copying asks first. When the dialog goes the
 * run is reset and the code is gone: it is never stored, logged, toasted or shown again.
 */
@Component({
  selector: 'adm-join-codes-dialog',
  imports: [
    TranslocoPipe,
    JoinCodeList,
    NwButton,
    NwCheckbox,
    NwControl,
    NwDatePipe,
    NwDialog,
    NwFormField,
    NwIcon,
    NwInlineAlert,
    NwNumberPipe,
    NwSpinner,
  ],
  templateUrl: './join-codes-dialog.html',
  styleUrl: './join-codes-dialog.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class JoinCodesDialog {
  protected readonly action = inject<CreateJoinCodeAction>(DIALOG_DATA);
  protected readonly facade = inject(JoinCodesFacade);
  private readonly ref = inject(DialogRef);
  private readonly injector = inject(Injector);
  private readonly toasts = inject(NwToastService);
  private readonly transloco = inject(TranslocoService);

  protected readonly tab = signal<'create' | 'manage'>('create');
  protected readonly state = this.action.run.state;
  protected readonly target = this.action.currentTarget()!;
  protected readonly presets = JOIN_CODE_EXPIRY_PRESETS;
  protected readonly expiryKeys = EXPIRY_KEYS;
  protected readonly audienceMax = AUDIENCE_MAX;
  protected readonly maxUsesLimit = MAX_USES_LIMIT;

  protected readonly audience = signal('');
  /** Owner decision D1: new members wait for a decision by default; the subscription hint is off. */
  protected readonly requiresApproval = signal(true);
  protected readonly requiresSubscription = signal(false);
  protected readonly expiry = signal<JoinCodeExpiry>(DEFAULT_JOIN_CODE_EXPIRY);
  protected readonly maxUses = signal('');
  protected readonly stepUpCode = signal('');
  private readonly submitted = signal(false);
  /** The last request sent: "Try again" after a refusal that applied nothing sends it again (verified again). */
  private lastInput: CreateJoinCodeInput | null = null;

  protected readonly copy = signal<CopyState>('idle');
  /** "Close without copying the code?" is shown in place of the code. */
  protected readonly confirmingClose = signal(false);
  protected readonly demoCode = signal<string | null>(null);
  /** The person closed knowingly ("Close anyway"), so no warning toast follows. */
  private acknowledged = false;

  private readonly codeInput = viewChild<ElementRef<HTMLInputElement>>('codeInput');
  private readonly joinCodeField = viewChild<ElementRef<HTMLInputElement>>('joinCodeField');
  private readonly mainButton = viewChild('mainButton', { read: ElementRef<HTMLButtonElement> });
  private readonly backToCode = viewChild('backToCode', { read: ElementRef<HTMLButtonElement> });
  private readonly form = viewChild<ElementRef<HTMLFormElement>>('form');

  protected readonly isolatedOrganization = isolated(this.target.organizationName);

  /** The one-time code, only while this dialog shows the successful result. */
  protected readonly created = computed(() => {
    const state = this.state();
    return state.phase === 'succeeded' ? state.result : null;
  });

  protected readonly audienceError = computed(() => {
    if (!this.submitted()) return null;
    const problem = audienceProblem(this.audience());
    return problem ? AUDIENCE_PROBLEM_KEYS[problem] : null;
  });

  protected readonly maxUsesError = computed(() => {
    if (!this.submitted()) return null;
    const result = maxUsesOf(this.maxUses());
    return 'problem' in result ? MAX_USES_PROBLEM_KEYS[result.problem] : null;
  });

  protected readonly failure = computed(() => {
    const state = this.state();
    if (state.phase === 'failed' || state.phase === 'verifying') return state.failure;
    return null;
  });
  protected readonly failureKey = computed(() => {
    const failure = this.failure();
    return failure ? joinCodeFailureKey(failure, 'create') : null;
  });

  /** Try again only where nothing was applied: an outage (`503`). Never after a lost answer. */
  protected readonly canRetry = computed(() => {
    const state = this.state();
    return state.phase === 'failed' && state.failure.kind === 'unavailable';
  });

  protected readonly busy = computed(() => {
    const state = this.state();
    return state.phase === 'pending' || (state.phase === 'verifying' && state.busy);
  });

  /** Closing asks first while the code is shown and not copied. */
  protected readonly guarded = computed(() => this.created() !== null && this.copy() !== 'copied');

  constructor() {
    void inject(APP_ENVIRONMENT)
      .demo?.load()
      .then((bindings) => this.demoCode.set(bindings.signIn.code));

    // Any navigation away from this Organization closes the dialog (a request under way keeps running, detached).
    const here = organizationPath(this.target.platformId, this.target.organizationId);
    inject(Router)
      .events.pipe(
        filter((event): event is NavigationEnd => event instanceof NavigationEnd),
        takeUntilDestroyed(inject(DestroyRef)),
      )
      .subscribe((event) => {
        if (event.urlAfterRedirects.split(/[?#]/)[0] !== here) this.ref.close();
      });

    // A code shown but never copied is lost when the dialog goes: say so, without the code.
    inject(DestroyRef).onDestroy(() => {
      if (this.created() !== null && this.copy() !== 'copied' && !this.acknowledged)
        this.toasts.show(this.transloco.translate('organizations.joinCodes.code.lostUncopied'), {
          tone: 'warning',
          duration: null,
        });
    });

    let previous = '';
    effect(() => {
      const state = this.state();
      if (state.phase === 'closed') {
        this.ref.close();
        return;
      }
      const step =
        state.phase === 'verifying'
          ? `verifying:${state.busy}:${state.failure?.kind ?? ''}`
          : `${state.phase}:${this.confirmingClose()}`;
      if (step === previous) return;
      previous = step;
      afterNextRender(() => this.focusFor(), { injector: this.injector });
    });
  }

  protected onTabKey(event: KeyboardEvent): void {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const tablist = (event.currentTarget as HTMLElement).closest<HTMLElement>('[role="tablist"]');
    if (!tablist) return;
    const rtl = getComputedStyle(tablist).direction === 'rtl';
    const next =
      event.key === 'Home'
        ? 'create'
        : event.key === 'End'
          ? 'manage'
          : event.key === (rtl ? 'ArrowLeft' : 'ArrowRight')
            ? 'manage'
            : 'create';
    this.tab.set(next);
    tablist.querySelector<HTMLButtonElement>(`#join-code-tab-${next}`)?.focus();
  }

  protected onAudience(event: Event): void {
    this.audience.set((event.target as HTMLInputElement).value);
  }

  protected onMaxUses(event: Event): void {
    this.maxUses.set((event.target as HTMLInputElement).value);
  }

  protected onExpiry(event: Event): void {
    const value = Number((event.target as HTMLSelectElement).value);
    const preset = JOIN_CODE_EXPIRY_PRESETS.find((p) => p === value);
    if (preset !== undefined) this.expiry.set(preset);
  }

  protected onStepUpCode(event: Event): void {
    this.stepUpCode.set((event.target as HTMLInputElement).value);
  }

  protected submit(event: Event): void {
    event.preventDefault();
    this.submitted.set(true);
    if (this.audienceError() !== null) return this.focusField('join-code-audience');
    const uses = maxUsesOf(this.maxUses());
    if ('problem' in uses) return this.focusField('join-code-max-uses');
    this.stepUpCode.set('');
    this.lastInput = {
      target: this.target,
      request: joinCodeRequestOf(
        this.audience(),
        this.requiresApproval(),
        this.requiresSubscription(),
        this.expiry(),
        uses.value,
      ),
    };
    this.action.run.submit(this.lastInput);
  }

  protected verify(event: Event): void {
    event.preventDefault();
    this.action.run.verify({ method: 'totp', code: this.stepUpCode() });
  }

  protected back(): void {
    this.action.run.back();
  }

  protected tryAgain(): void {
    if (this.lastInput === null) return;
    this.stepUpCode.set('');
    this.action.run.submit(this.lastInput);
  }

  /** "Check join codes" after a lost answer: the reloaded list is shown (Manage); nothing is resent, no code shown. */
  protected checkCodes(): void {
    if (this.action.run.open()) this.tab.set('manage');
    else this.ref.close();
  }

  protected async copyCode(): Promise<void> {
    const created = this.created();
    if (created === null) return;
    try {
      if (!navigator.clipboard?.writeText) throw new Error('no clipboard');
      await navigator.clipboard.writeText(created.code);
      this.copy.set('copied');
    } catch {
      // Manual fallback: the code is selected so the person can copy it themselves.
      this.copy.set('failed');
      this.selectCode();
    }
  }

  protected selectCode(): void {
    const input = this.joinCodeField()?.nativeElement;
    input?.focus();
    input?.select();
  }

  /** Done, Escape, the backdrop or the close button while the code is shown. */
  protected requestClose(): void {
    if (this.busy()) return;
    if (this.confirmingClose()) {
      this.confirmingClose.set(false);
      return;
    }
    if (this.created() !== null && this.copy() !== 'copied') this.confirmingClose.set(true);
    else this.ref.close();
  }

  protected closeAnyway(): void {
    this.acknowledged = true;
    this.ref.close();
  }

  protected cancel(): void {
    if (this.busy()) return;
    this.ref.close();
  }

  private focusField(name: string): void {
    afterNextRender(
      () => this.form()?.nativeElement.querySelector<HTMLElement>(`[name="${name}"]`)?.focus(),
      { injector: this.injector },
    );
  }

  private focusFor(): void {
    const phase = this.state().phase;
    if (this.confirmingClose()) this.backToCode()?.nativeElement.focus();
    else if (phase === 'succeeded') this.selectCode();
    else if (phase === 'editing') this.focusField('join-code-audience');
    else if (phase === 'verifying' && !this.busy()) this.codeInput()?.nativeElement.focus();
    else if (phase === 'failed') this.mainButton()?.nativeElement.focus();
  }
}
