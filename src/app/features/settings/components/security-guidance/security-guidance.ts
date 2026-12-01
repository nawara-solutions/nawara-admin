import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { AuthSession } from '../../../../core/auth/auth-session';
import { NwButton } from '../../../../shared/ui/button/button';
import { NwIcon } from '../../../../shared/ui/icon/icon';
import { CancelRecoveryFacade } from '../../application/cancel-recovery.facade';

/**
 * Explanatory content, and in demo builds "Cancel pending recovery" (M5: simulated; every other build says it is not
 * available). Account policy and the other security actions remain in the page facade.
 */
@Component({
  selector: 'aside[adm-security-guidance]',
  imports: [TranslocoPipe, NwButton, NwIcon],
  providers: [CancelRecoveryFacade],
  templateUrl: './security-guidance.html',
  styleUrl: './security-guidance.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SecurityGuidance {
  protected readonly isDemo = inject(AuthSession).isDemo;
  protected readonly cancel = inject(CancelRecoveryFacade);
  protected readonly rules = [
    {
      icon: 'log-in',
      title: 'settings.security.overview.signInTitle',
      body: 'settings.security.actions.signIn',
    },
    {
      icon: 'shield-alert',
      title: 'settings.security.overview.sensitiveTitle',
      body: 'settings.security.actions.stepUp',
    },
    {
      icon: 'lock-keyhole',
      title: 'settings.security.overview.lastFactorTitle',
      body: 'settings.security.actions.lastFactor',
    },
  ] as const;
}
