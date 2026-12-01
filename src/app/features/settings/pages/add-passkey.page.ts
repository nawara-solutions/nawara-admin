import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  afterRenderEffect,
  computed,
  effect,
  inject,
  viewChild,
} from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { TranslocoPipe } from '@jsverse/transloco';
import { StepUpVerification } from '../../../shared/step-up/step-up-verification';
import { NwButton } from '../../../shared/ui/button/button';
import { NwDataState } from '../../../shared/ui/data-state/data-state';
import { NwIcon } from '../../../shared/ui/icon/icon';
import { NwInlineAlert } from '../../../shared/ui/inline-alert/inline-alert';
import { NwSpinner } from '../../../shared/ui/spinner/spinner';
import { AddPasskeyFacade, AddPasskeyNotice } from '../application/add-passkey.facade';

/** Catalog keys, listed in full (never built at runtime). */
const NOTICES = {
  cancelled: 'settings.security.addPasskey.notices.cancelled',
  refused: 'settings.security.addPasskey.notices.refused',
  rateLimited: 'settings.security.addPasskey.notices.rateLimited',
  unavailable: 'settings.security.addPasskey.notices.unavailable',
} as const satisfies Record<AddPasskeyNotice, string>;

const PROBLEMS = {
  proofRefused: 'settings.security.add.proofRefused',
  expired: 'settings.security.addPasskey.expired',
  unavailable: 'settings.security.add.verifyUnavailable',
} as const;

/**
 * "Add a passkey (simulated)" (`/settings/security/add-passkey`, M5), the owner only, in DEMO BUILDS ONLY: the page is
 * reached through the demo bindings, so a production build does not contain it. It says on every step that this is a
 * simulation, and never that a passkey was registered.
 */
@Component({
  selector: 'adm-add-passkey-page',
  imports: [
    RouterLink,
    TranslocoPipe,
    NwButton,
    NwDataState,
    NwIcon,
    NwInlineAlert,
    NwSpinner,
    StepUpVerification,
  ],
  templateUrl: './add-passkey.page.html',
  styleUrl: './add-passkey.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [AddPasskeyFacade],
  host: { class: 'add-passkey' },
})
export class AddPasskeyPage {
  protected readonly flow = inject(AddPasskeyFacade);
  private readonly router = inject(Router);
  protected readonly state = this.flow.state;
  protected readonly notices = NOTICES;
  protected readonly problems = PROBLEMS;
  protected readonly problem = computed(() => {
    const state = this.state();
    return state.phase === 'verifying' ? state.problem : null;
  });
  protected readonly verifyBusy = computed(() => {
    const state = this.state();
    return state.phase === 'verifying' && state.busy;
  });

  private readonly verification = viewChild(StepUpVerification);
  private readonly heading = viewChild<ElementRef<HTMLElement>>('heading');

  constructor() {
    // Done: back on Security, which says what was added; this page leaves no history entry.
    effect(() => {
      if (this.state().phase === 'done')
        void this.router.navigateByUrl('/settings/security', { replaceUrl: true });
    });
    // Focus follows the step: its heading.
    let shown: string | null = null;
    afterRenderEffect(() => {
      const { phase } = this.state();
      const heading = this.heading()?.nativeElement;
      if (shown !== null && shown !== 'loading' && phase !== shown) heading?.focus();
      shown = phase;
    });
    void this.flow.start();
  }

  protected verify(event: Event): void {
    this.verification()?.submit(event);
  }
}
