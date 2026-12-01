import { Observable, throwError } from 'rxjs';
import { CompanyId } from '../../../core/context/scope.model';
import { adapterUnavailable } from '../../../core/errors/app-error';
import {
  FinancialCaseDetail,
  FinancialCaseDirectory,
  FinancialCaseKind,
} from '../domain/financial-case.model';

/**
 * Frontend contract of the Company's financial cases (M3), READ ONLY. Core status 🟡 (verified nawara-core `b1baacc`):
 * the owner reads exist (`GET /billing/admin/reconciliation-cases[/:id]`, BIL-33; `GET /payment/admin/disputes[/:id]`,
 * PAY-09; `GET /billing/admin/refund-cases/:id`, BIL-25), the Company owner only, but in DEVELOPMENT AND SIMULATION builds
 * only: never mounted in production. So there is no HTTP adapter, and a production build shows nothing, never fixtures.
 *
 * Deliberately no command: no resolution, refund, dispute decision, write-off, association or any other change.
 */
export abstract class FinancialCaseGateway {
  abstract list(company: CompanyId): Observable<FinancialCaseDirectory>;
  /** One case; `404` when unknown or outside the Company (one answer). */
  abstract get(
    company: CompanyId,
    kind: FinancialCaseKind,
    id: string,
  ): Observable<FinancialCaseDetail>;
}

/** Every non-demo build: no Core contract is mounted, so the cases are unavailable (never fixtures, never a request). */
export class UnavailableFinancialCaseGateway extends FinancialCaseGateway {
  list(): Observable<FinancialCaseDirectory> {
    return throwError(adapterUnavailable);
  }

  get(): Observable<FinancialCaseDetail> {
    return throwError(adapterUnavailable);
  }
}
