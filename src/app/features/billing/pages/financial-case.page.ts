import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslocoPipe } from '@jsverse/transloco';
import { AuthSession } from '../../../core/auth/auth-session';
import { organizationPath, platformPath } from '../../../core/context/scope-context';
import { NwButton } from '../../../shared/ui/button/button';
import { NwDataState } from '../../../shared/ui/data-state/data-state';
import { NwIcon } from '../../../shared/ui/icon/icon';
import { NwStatusBadge } from '../../../shared/ui/status-badge/status-badge';
import { FinancialCaseFacade } from '../application/financial-cases.facade';
import { CASE_KIND_KEYS, caseStatusKey, caseStatusTone } from './financial-case-labels';

/**
 * One financial case (`/billing/cases/:kind/:caseId`, M3), the Company owner only, READ ONLY. Every fact keeps its own
 * layer: the case and its recorded status; the payment request, payments and attempts as recorded; provider
 * OBSERVATIONS (received, not verified) apart from VERIFIED provider facts; collection as verified or unknown (never
 * "not collected"); then the kind's own facts. Amounts, dates and history are not in the demo's facts and are said to
 * be unavailable, never invented. No action exists: no resolution, refund, dispute decision or other command.
 */
@Component({
  selector: 'adm-financial-case-page',
  imports: [RouterLink, TranslocoPipe, NwButton, NwDataState, NwIcon, NwStatusBadge],
  templateUrl: './financial-case.page.html',
  styleUrl: './financial-case.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'financial-case' },
})
export class FinancialCasePage {
  protected readonly facade = inject(FinancialCaseFacade);
  protected readonly isDemo = inject(AuthSession).isDemo;
  protected readonly kindKeys = CASE_KIND_KEYS;
  protected readonly statusKey = caseStatusKey;
  protected readonly statusTone = caseStatusTone;
  protected readonly organizationPath = organizationPath;
  protected readonly platformPath = platformPath;
}
