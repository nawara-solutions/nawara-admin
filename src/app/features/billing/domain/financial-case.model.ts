import { OrganizationId, PlatformRef } from '../../../core/context/scope.model';

/**
 * Financial case oversight (M3), READ ONLY. Three kinds of case, each with its OWN status vocabulary (nawara-core
 * `8d89bed` shapes; Core's reads are development and simulation only, never mounted in production):
 * - a Billing reconciliation case (`open` until a resolution row exists, then `resolved`);
 * - a Payment dispute (`open`, `won`, `lost`);
 * - a Billing refund case (`open`, `cancelled`, `completed`).
 * No universal state machine flattens them. Admin offers no resolution, refund, dispute decision or any other command:
 * a case is never a permission to act on it. Machine values: never translated (their labels come from the catalog).
 */
// Core's machine values (nawara-core `8d89bed` migrations), restated for the read model: never translated.
export type PaymentRequestStatus =
  'created' | 'sending' | 'requested' | 'paid' | 'failed' | 'cancelled' | 'expired' | 'rejected';
export type PaymentStatus =
  'created' | 'pending' | 'closing' | 'succeeded' | 'failed' | 'cancelled' | 'expired';
export type PaymentAttemptStatus =
  'initiated' | 'submitted' | 'succeeded' | 'failed' | 'expired' | 'unknown';
export type ProviderObservationState =
  'received' | 'processing' | 'processed' | 'ignored' | 'unmatched' | 'conflict' | 'failed';
export type ProviderFactKind = 'capture' | 'refund' | 'chargeback';
export type PaymentDisputeStatus = 'open' | 'won' | 'lost';
export type RefundCaseStatus = 'open' | 'cancelled' | 'completed';
export type RefundAttemptStatus =
  | 'authorization_pending'
  | 'authorized'
  | 'authorization_expired'
  | 'authorization_refused'
  | 'dispatching'
  | 'submitted'
  | 'succeeded'
  | 'failed'
  | 'unknown'
  | 'discrepancy';
/** A reconciliation case's type and resolution kind: Core's machine values, shown as they are. */
export type ReconciliationCaseType = string;
export type ReconciliationResolutionKind = string;

export type FinancialCaseKind = 'reconciliation' | 'dispute' | 'refund';

export const FINANCIAL_CASE_KINDS: readonly FinancialCaseKind[] = [
  'reconciliation',
  'dispute',
  'refund',
];

/** Each kind's own statuses, in Core's terms. */
export const FINANCIAL_CASE_STATUSES = {
  reconciliation: ['open', 'resolved'],
  dispute: ['open', 'won', 'lost'],
  refund: ['open', 'cancelled', 'completed'],
} as const satisfies Record<FinancialCaseKind, readonly string[]>;

export type ReconciliationCaseState = 'open' | 'resolved';

interface CaseContext {
  readonly id: string;
  /** Derived from the record's own foreign keys (request → invoice → Organization), never from a label. */
  readonly organizationId: OrganizationId;
  readonly organizationName: string;
  readonly platform: PlatformRef;
  /** The payment request the case is about, as the shared facts hold it; `null` when the case names none. */
  readonly paymentRequestId: string | null;
}

export type FinancialCaseRow =
  | (CaseContext & {
      readonly kind: 'reconciliation';
      readonly status: ReconciliationCaseState;
      readonly caseType: ReconciliationCaseType;
    })
  | (CaseContext & { readonly kind: 'dispute'; readonly status: PaymentDisputeStatus })
  | (CaseContext & { readonly kind: 'refund'; readonly status: RefundCaseStatus });

export interface FinancialCaseDirectory {
  /** Reconciliation cases, then disputes, then refund cases, each in record order. */
  readonly cases: readonly FinancialCaseRow[];
}

/** What collection evidence says, as `collectionEvidenceOf`: a verified capture, or unknown (never "not collected"). */
export type CollectionState = 'captureVerified' | 'unknown';

export interface FinancialCaseDetail {
  readonly row: FinancialCaseRow;
  /** The case's payment request as recorded (Billing's view of the request, never a financial outcome). */
  readonly request: { readonly id: string; readonly status: PaymentRequestStatus } | null;
  readonly payments: readonly { readonly id: string; readonly status: PaymentStatus }[];
  readonly attempts: readonly {
    readonly id: string;
    readonly attemptNumber: number;
    readonly status: PaymentAttemptStatus;
    readonly failureClass: 'retryable' | 'terminal' | 'ambiguous' | null;
  }[];
  /** Webhooks received and matched to an attempt: RECEIVED, NOT VERIFIED. */
  readonly observations: readonly {
    readonly id: string;
    readonly state: ProviderObservationState;
  }[];
  /** Provider transaction facts bound to the payments: VERIFIED (demo fixtures). */
  readonly verifiedFacts: readonly {
    readonly id: string;
    readonly kind: ProviderFactKind;
    readonly source: 'webhook' | 'status_check';
  }[];
  readonly collection: CollectionState;
  readonly reconciliation: {
    readonly caseType: ReconciliationCaseType;
    readonly evidenceKey: string;
    readonly resolutionKind: ReconciliationResolutionKind | null;
    /** Late successes of the request, apart from its history: the request keeps its own status. */
    readonly lateSuccesses: readonly {
      readonly id: string;
      readonly paymentStatus: 'succeeded' | 'failed' | 'expired' | 'cancelled';
      readonly verifiedCaptureFactId: string | null;
    }[];
  } | null;
  readonly dispute: {
    readonly captureFactId: string;
    /** A verified chargeback is its own fact; a dispute, open, won or lost, is not one, and states no refund or recovery. */
    readonly chargebackFactId: string | null;
  } | null;
  readonly refund: {
    readonly attempts: readonly { readonly id: string; readonly status: RefundAttemptStatus }[];
    readonly verifiedRefundFactIds: readonly string[];
    /** Allocation of a refund is not represented in the shared facts (DO-73): never implied. */
    readonly allocation: 'notRepresented';
  } | null;
}

/** The filters of the directory, as the URL holds them. `null`: any. */
export interface FinancialCaseFilters {
  readonly kind: FinancialCaseKind | null;
  readonly status: string | null;
  readonly organization: OrganizationId | null;
  readonly platform: string | null;
  readonly query: string;
}

export const isFinancialCaseKind = (value: string | null): value is FinancialCaseKind =>
  value !== null && (FINANCIAL_CASE_KINDS as readonly string[]).includes(value);

/** The statuses the status filter offers: the kind's own, or `open` (the one status every kind has) for any kind. */
export const statusesFor = (kind: FinancialCaseKind | null): readonly string[] =>
  kind === null ? ['open'] : FINANCIAL_CASE_STATUSES[kind];

/** Pure: the rows that pass the filters. A status that is not the kind's matches nothing (never re-interpreted). */
export function filterCases(
  cases: readonly FinancialCaseRow[],
  filters: FinancialCaseFilters,
): readonly FinancialCaseRow[] {
  const query = filters.query.trim().toLocaleLowerCase();
  return cases.filter(
    (c) =>
      (filters.kind === null || c.kind === filters.kind) &&
      (filters.status === null || c.status === filters.status) &&
      (filters.organization === null || c.organizationId === filters.organization) &&
      (filters.platform === null || c.platform.id === filters.platform) &&
      (query === '' ||
        c.id.toLocaleLowerCase().includes(query) ||
        (c.paymentRequestId ?? '').toLocaleLowerCase().includes(query) ||
        c.organizationName.toLocaleLowerCase().includes(query)),
  );
}
