import { NwStatusTone } from '../../../shared/ui/status-badge/status-badge';
import { FinancialCaseKind } from '../domain/financial-case.model';

/** Catalog keys of the case kinds and statuses, listed in full (never built at runtime). */
export const CASE_KIND_KEYS = {
  reconciliation: 'financialCases.kind.reconciliation',
  dispute: 'financialCases.kind.dispute',
  refund: 'financialCases.kind.refund',
} as const satisfies Record<FinancialCaseKind, string>;

const STATUS_KEYS: Readonly<Record<string, string>> = {
  open: 'financialCases.status.open',
  resolved: 'financialCases.status.resolved',
  won: 'financialCases.status.won',
  lost: 'financialCases.status.lost',
  cancelled: 'financialCases.status.cancelled',
  completed: 'financialCases.status.completed',
};

/** A status's label; each is a kind's own Core status (`FINANCIAL_CASE_STATUSES`), never a merged outcome. */
export const caseStatusKey = (status: string): string =>
  STATUS_KEYS[status] ?? 'financialCases.status.unknown';

/** Open is what needs attention; every other status is only recorded (a tone, never an outcome such as "paid"). */
export const caseStatusTone = (status: string): NwStatusTone =>
  status === 'open' ? 'warning' : 'info';
