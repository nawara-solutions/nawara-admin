import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslocoPipe } from '@jsverse/transloco';
import { AuthSession } from '../../../core/auth/auth-session';
import { organizationPath, platformPath } from '../../../core/context/scope-context';
import { NwNumberPipe } from '../../../shared/format/format.pipes';
import { NwButton } from '../../../shared/ui/button/button';
import { NwDataState } from '../../../shared/ui/data-state/data-state';
import { NwControl, NwFormField } from '../../../shared/ui/form-field/form-field';
import { NwIcon } from '../../../shared/ui/icon/icon';
import { NwStatusBadge } from '../../../shared/ui/status-badge/status-badge';
import { FinancialCasesFacade } from '../application/financial-cases.facade';
import {
  FINANCIAL_CASE_KINDS,
  FinancialCaseRow,
  statusesFor,
} from '../domain/financial-case.model';
import { CASE_KIND_KEYS, caseStatusKey, caseStatusTone } from './financial-case-labels';

/**
 * Financial cases (`/billing/cases`, M3), the Company owner only, READ ONLY: reconciliation cases, payment disputes and
 * refund cases of the Company's Organizations, each with its own status vocabulary, filterable by kind, status,
 * Organization and Platform (kept in the URL) and searchable by case or Organization. No action exists on a case.
 */
@Component({
  selector: 'adm-financial-cases-page',
  imports: [
    RouterLink,
    TranslocoPipe,
    NwButton,
    NwControl,
    NwDataState,
    NwFormField,
    NwIcon,
    NwNumberPipe,
    NwStatusBadge,
  ],
  templateUrl: './financial-cases.page.html',
  styleUrl: './financial-cases.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'financial-cases' },
})
export class FinancialCasesPage {
  protected readonly facade = inject(FinancialCasesFacade);
  protected readonly isDemo = inject(AuthSession).isDemo;
  protected readonly kinds = FINANCIAL_CASE_KINDS;
  protected readonly kindKeys = CASE_KIND_KEYS;
  protected readonly statusesFor = statusesFor;
  protected readonly statusKey = caseStatusKey;
  protected readonly statusTone = caseStatusTone;
  protected readonly organizationPath = organizationPath;
  protected readonly platformPath = platformPath;

  protected casePath(row: FinancialCaseRow): string[] {
    return ['/billing/cases', row.kind, row.id];
  }

  protected onFilter(
    name: 'kind' | 'status' | 'organization' | 'platform' | 'q',
    event: Event,
  ): void {
    this.facade.setFilter(name, (event.target as HTMLInputElement | HTMLSelectElement).value);
  }
}
