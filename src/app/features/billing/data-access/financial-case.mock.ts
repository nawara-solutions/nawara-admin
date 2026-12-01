import { InjectionToken, Provider, inject } from '@angular/core';
import { Observable, defer, delay, of, switchMap, throwError, timer } from 'rxjs';
import { DemoAuthState } from '../../../core/auth/auth.mock-state';
import { DEMO_LATENCY_MS } from '../../../core/context/scope-directory.mock';
import { CompanyId, OrganizationId } from '../../../core/context/scope.model';
import { AppError } from '../../../core/errors/app-error';
import { DemoWorld } from '../../../demo/world/demo-world';
import { DemoWorldTables } from '../../../demo/world/records';
import {
  ScopedPaymentRequest,
  attemptsOfRequest,
  collectionEvidenceOf,
  disputesOfRequest,
  grantsOf,
  lateSuccessesOfRequest,
  organizationsOfCompany,
  paymentRequestsOf,
  paymentsOfRequest,
  platformRefOf,
  providerEvidenceOf,
  reconciliationCaseViewOf,
  reconciliationCasesOf,
  refundCaseEvidenceOf,
} from '../../../demo/world/selectors';
import {
  FinancialCaseDetail,
  FinancialCaseDirectory,
  FinancialCaseKind,
  FinancialCaseRow,
} from '../domain/financial-case.model';
import { FinancialCaseGateway } from './financial-case.gateway';

/** Which answer the mock gives. Demo builds use `normal`. */
export type FinancialCasesDemoScenario = 'normal' | 'empty' | 'error';

export const FINANCIAL_CASES_DEMO_SCENARIO = new InjectionToken<FinancialCasesDemoScenario>(
  'FINANCIAL_CASES_DEMO_SCENARIO',
  { factory: () => 'normal' },
);

/**
 * The Company's financial cases, from the shared facts only and in the same scope as the Organization page's counts
 * (`financialAttentionOf`): reconciliation cases of the Company's Organizations; disputes of the payments of their
 * payment requests; refund cases of their payment requests. Each case's Organization comes from the record's own
 * foreign keys (the case's, or request → invoice), never from a name; a record outside the Company is never returned.
 */
export function demoFinancialCases(world: DemoWorldTables): FinancialCaseDirectory {
  const organizations = organizationsOfCompany(world);
  const byId = new Map(organizations.map((o) => [o.id, o]));
  const requests = paymentRequestsOf(world, organizations);
  const requestById = new Map(requests.map((r) => [r.id, r]));
  const requestOfPayment = new Map(
    requests.flatMap((r) => paymentsOfRequest(world, r.id).map((p) => [p.id, r] as const)),
  );
  const context = (organizationId: OrganizationId | null, paymentRequestId: string | null) => {
    const organization = organizationId === null ? undefined : byId.get(organizationId);
    const platform = organization && platformRefOf(world, organization.platformId);
    return organization && platform
      ? {
          organizationId: organization.id,
          organizationName: organization.name,
          platform,
          paymentRequestId,
        }
      : null;
  };
  const reconciliation = reconciliationCasesOf(world, organizations).flatMap(
    (record): FinancialCaseRow[] => {
      const c = context(record.organizationId, record.paymentRequestId);
      return c
        ? [
            {
              kind: 'reconciliation',
              id: record.id,
              status: reconciliationCaseViewOf(record).state,
              caseType: record.caseType,
              ...c,
            },
          ]
        : [];
    },
  );
  const disputes = world.paymentDisputes.flatMap((record): FinancialCaseRow[] => {
    const request = requestOfPayment.get(record.paymentId);
    const c = request && context(request.organizationId, request.id);
    return c ? [{ kind: 'dispute', id: record.id, status: record.status, ...c }] : [];
  });
  const refunds = world.refundCases.flatMap((record): FinancialCaseRow[] => {
    const request = requestById.get(record.paymentRequestId);
    const c = request && context(request.organizationId, request.id);
    return c ? [{ kind: 'refund', id: record.id, status: record.status, ...c }] : [];
  });
  return { cases: [...reconciliation, ...disputes, ...refunds] };
}

/** One case with every fact of its payment request, each kept in its own layer; `null` outside the Company. */
export function demoFinancialCase(
  world: DemoWorldTables,
  kind: FinancialCaseKind,
  id: string,
): FinancialCaseDetail | null {
  const row = demoFinancialCases(world).cases.find((c) => c.kind === kind && c.id === id);
  if (row === undefined) return null;
  const request: ScopedPaymentRequest | undefined =
    row.paymentRequestId === null
      ? undefined
      : paymentRequestsOf(world, organizationsOfCompany(world)).find(
          (r) => r.id === row.paymentRequestId,
        );
  const requestId = request?.id ?? null;
  const evidence =
    requestId === null
      ? { observations: [], verifiedFacts: [] }
      : providerEvidenceOf(world, requestId);
  const reconciliationRecord =
    kind === 'reconciliation' ? world.reconciliationCases.find((c) => c.id === id) : undefined;
  const disputeRecord =
    kind === 'dispute' && requestId !== null
      ? disputesOfRequest(world, requestId).find((d) => d.dispute.id === id)
      : undefined;
  const refundRecord = kind === 'refund' ? refundCaseEvidenceOf(world, id) : null;
  return {
    row,
    request: request ? { id: request.id, status: request.status } : null,
    payments:
      requestId === null
        ? []
        : paymentsOfRequest(world, requestId).map((p) => ({ id: p.id, status: p.status })),
    attempts:
      requestId === null
        ? []
        : attemptsOfRequest(world, requestId).map((a) => ({
            id: a.id,
            attemptNumber: a.attemptNumber,
            status: a.status,
            failureClass: a.failureClass,
          })),
    observations: evidence.observations.map((o) => ({ id: o.id, state: o.state })),
    verifiedFacts: evidence.verifiedFacts.map((f) => ({
      id: f.id,
      kind: f.kind,
      source: f.source,
    })),
    collection: requestId === null ? 'unknown' : collectionEvidenceOf(world, requestId).kind,
    reconciliation: reconciliationRecord
      ? {
          caseType: reconciliationRecord.caseType,
          evidenceKey: reconciliationRecord.evidenceKey,
          resolutionKind: reconciliationRecord.resolutionKind,
          lateSuccesses:
            requestId === null
              ? []
              : lateSuccessesOfRequest(world, requestId).map((l) => ({
                  id: l.lateSuccess.id,
                  paymentStatus: l.lateSuccess.paymentStatus,
                  verifiedCaptureFactId: l.verifiedCaptureFactId,
                })),
        }
      : null,
    dispute: disputeRecord
      ? {
          captureFactId: disputeRecord.dispute.captureFactId,
          chargebackFactId:
            disputeRecord.chargeback.kind === 'verifiedChargeback'
              ? disputeRecord.chargeback.factId
              : null,
        }
      : null,
    refund: refundRecord
      ? {
          attempts: refundRecord.attempts.map((a) => ({ id: a.id, status: a.status })),
          verifiedRefundFactIds: refundRecord.verifiedRefundFactIds,
          allocation: 'notRepresented',
        }
      : null,
  };
}

const NOT_FOUND: AppError = { kind: 'not_found', status: 404 };
/** Core's guard answer for an identity that is not the Company's owner (`RefundOwnerGuard`). */
const FORBIDDEN: AppError = { kind: 'forbidden', code: 'operation_not_permitted', status: 403 };

/**
 * Mock adapter (demo builds only), reading the demo world at request time. The Company owner only: no session `401`,
 * anyone else `403` (an operator included, whatever their Platform assignments), another Company or an unknown case the
 * collapsed `404`. Read only: it changes nothing, and it has no command to change anything.
 */
export class MockFinancialCaseGateway extends FinancialCaseGateway {
  private readonly latency = inject(DEMO_LATENCY_MS);
  private readonly scenario = inject(FINANCIAL_CASES_DEMO_SCENARIO);
  private readonly auth = inject(DemoAuthState);
  private readonly world = inject(DemoWorld);

  list(company: CompanyId): Observable<FinancialCaseDirectory> {
    return defer(() => {
      const refused = this.refusal(company);
      if (refused) return this.fail(refused);
      if (this.scenario === 'error') return this.fail({ kind: 'unavailable', status: 503 });
      const world = this.world.snapshot();
      return of(this.scenario === 'empty' ? { cases: [] } : demoFinancialCases(world)).pipe(
        delay(this.latency),
      );
    });
  }

  get(company: CompanyId, kind: FinancialCaseKind, id: string): Observable<FinancialCaseDetail> {
    return defer(() => {
      const refused = this.refusal(company);
      if (refused) return this.fail(refused);
      if (this.scenario === 'error') return this.fail({ kind: 'unavailable', status: 503 });
      const detail = demoFinancialCase(this.world.snapshot(), kind, id);
      return detail === null ? this.fail(NOT_FOUND) : of(detail).pipe(delay(this.latency));
    });
  }

  private refusal(company: CompanyId): AppError | null {
    const world = this.world.snapshot();
    const signedIn = this.auth.signedIn();
    if (signedIn === null) return { kind: 'unauthenticated', status: 401 };
    if (grantsOf(world, signedIn.businessIdentityId).companyId !== world.company.id)
      return FORBIDDEN;
    return company === world.company.id ? null : NOT_FOUND;
  }

  private fail(error: AppError): Observable<never> {
    return timer(this.latency).pipe(switchMap(() => throwError(() => error)));
  }
}

export const MOCK_FINANCIAL_CASE_PROVIDERS: readonly Provider[] = [
  { provide: FinancialCaseGateway, useClass: MockFinancialCaseGateway },
];
