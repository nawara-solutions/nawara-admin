import { TestBed } from '@angular/core/testing';
import { Observable, firstValueFrom } from 'rxjs';
import { DemoAuthState } from '../../../core/auth/auth.mock-state';
import { DEMO_LATENCY_MS } from '../../../core/context/scope-directory.mock';
import {
  CompanyId,
  companyId,
  organizationId,
  platformId,
} from '../../../core/context/scope.model';
import { AppError } from '../../../core/errors/app-error';
import {
  DEMO_FOREIGN_COMPANY_ID,
  demoAssistanceCases,
} from '../../../demo/world/assistance/assistance.seed';
import { DemoWorld } from '../../../demo/world/demo-world';
import { AdminIdentityId, DemoWorldTables } from '../../../demo/world/records';
import {
  DEMO_COMPANY_ID,
  DEMO_OPERATOR_IDS,
  DEMO_OWNER_ID,
  demoWorldSeed,
} from '../../../demo/world/seed';
import { financialAttentionOf, organizationsOfCompany } from '../../../demo/world/selectors';
import { FinancialCaseGateway } from './financial-case.gateway';
import {
  MockFinancialCaseGateway,
  demoFinancialCase,
  demoFinancialCases,
} from './financial-case.mock';
import { DemoPaymentReferenceLookup } from './payment-reference.mock';

const NOW = Date.parse('2026-10-30T12:00:00Z');
const seed = demoWorldSeed(NOW);
const detail = (kind: 'reconciliation' | 'dispute' | 'refund', id: string, world = seed) => {
  const d = demoFinancialCase(world, kind, id);
  if (d === null) throw new Error(`no ${kind} ${id}`);
  return d;
};
const orgOfInvoice = (invoiceId: string) =>
  seed.invoices.find((i) => i.id === invoiceId)!.organizationId;
const requestOf = (id: string) => seed.paymentRequests.find((r) => r.id === id)!;

describe('Financial cases from the shared facts (M3)', () => {
  it('lists the reconciliation cases, disputes and refund cases, each with its own status vocabulary', () => {
    const { cases } = demoFinancialCases(seed);
    expect(cases.map((c) => [c.kind, c.id, c.status])).toEqual([
      ['reconciliation', 'reconciliation-case-1', 'open'],
      ['reconciliation', 'reconciliation-case-2', 'open'],
      ['dispute', 'payment-dispute-1', 'open'],
      ['dispute', 'payment-dispute-2', 'lost'],
      ['refund', 'refund-case-1', 'open'],
      ['refund', 'refund-case-2', 'open'],
    ]);
    expect(cases.find((c) => c.id === 'reconciliation-case-2')).toMatchObject({
      caseType: 'refund_fact_unallocated',
    });
  });

  it('derives each Organization and Platform from the record’s own foreign keys, never a label', () => {
    const { cases } = demoFinancialCases(seed);
    const organizations = organizationsOfCompany(seed);
    for (const c of cases) {
      // Request → invoice → Organization, for every kind that names a request.
      const request = requestOf(c.paymentRequestId!);
      expect(c.organizationId, c.id).toBe(orgOfInvoice(request.invoiceId));
      const organization = organizations.find((o) => o.id === c.organizationId)!;
      expect(c.organizationName).toBe(organization.name);
      expect(c.platform.id).toBe(organization.platformId);
    }
    // A dispute's request is its payment's.
    const dispute = cases.find((c) => c.id === 'payment-dispute-1')!;
    const payment = seed.payments.find((p) => p.id === 'payment-5')!;
    expect(dispute.paymentRequestId).toBe(payment.paymentRequestId);
  });

  it('agrees with the Organization page’s counts: open cases per Organization are the same records', () => {
    const { cases } = demoFinancialCases(seed);
    for (const organization of organizationsOfCompany(seed)) {
      const counts = financialAttentionOf(seed, [organization]);
      const mine = cases.filter((c) => c.organizationId === organization.id && c.status === 'open');
      expect(mine.filter((c) => c.kind === 'reconciliation').length, organization.id).toBe(
        counts.openReconciliationCases,
      );
      expect(mine.filter((c) => c.kind === 'dispute').length).toBe(counts.openPaymentDisputes);
      expect(mine.filter((c) => c.kind === 'refund').length).toBe(counts.openRefundCases);
    }
  });

  it('keeps provider observations apart from verified provider facts, never merged', () => {
    for (const c of demoFinancialCases(seed).cases) {
      const d = detail(c.kind, c.id);
      const observed = new Set(d.observations.map((o) => o.id));
      for (const f of d.verifiedFacts) expect(observed.has(f.id)).toBe(false);
      expect(
        d.observations.every((o) => seed.providerObservations.some((r) => r.id === o.id)),
      ).toBe(true);
      expect(d.verifiedFacts.every((f) => seed.providerFacts.some((r) => r.id === f.id))).toBe(
        true,
      );
    }
  });

  it('says collection is unknown without a verified capture, never "not collected"', () => {
    for (const c of demoFinancialCases(seed).cases) {
      const d = detail(c.kind, c.id);
      const captures = d.verifiedFacts.filter((f) => f.kind === 'capture');
      expect(d.collection, c.id).toBe(captures.length > 0 ? 'captureVerified' : 'unknown');
    }
  });

  it('shows a late success apart: the expired request keeps its status', () => {
    const d = detail('reconciliation', 'reconciliation-case-1');
    expect(d.request).toEqual({ id: 'payment-request-4', status: 'expired' });
    expect(d.reconciliation).toEqual({
      caseType: 'late_success',
      evidenceKey: 'late-success-1',
      resolutionKind: null,
      lateSuccesses: [
        {
          id: 'late-success-1',
          paymentStatus: 'expired',
          verifiedCaptureFactId: 'provider-fact-2',
        },
      ],
    });
    expect(d.payments).toEqual([{ id: 'payment-4', status: 'expired' }]);
  });

  it('keeps a lost dispute’s chargeback as its own fact and states no refund or recovery', () => {
    const lost = detail('dispute', 'payment-dispute-2');
    expect(lost.dispute).toEqual({
      captureFactId: 'provider-fact-4',
      chargebackFactId: 'provider-fact-5',
    });
    expect(lost.refund).toBeNull();
    expect(lost.reconciliation).toBeNull();
    const open = detail('dispute', 'payment-dispute-1');
    expect(open.dispute?.chargebackFactId).toBeNull();
  });

  it('keeps refund cases, attempts and verified refund facts apart, and never implies an allocation', () => {
    const first = detail('refund', 'refund-case-1');
    expect(first.refund).toEqual({
      attempts: [{ id: 'refund-attempt-1', status: 'submitted' }],
      verifiedRefundFactIds: [],
      allocation: 'notRepresented',
    });
    const second = detail('refund', 'refund-case-2');
    expect(second.refund?.attempts).toEqual([{ id: 'refund-attempt-2', status: 'unknown' }]);
    expect(second.refund?.verifiedRefundFactIds.length).toBeGreaterThan(0);
    expect(second.refund?.allocation).toBe('notRepresented');
    // The case stays open whatever the facts say.
    expect(second.row.status).toBe('open');
  });

  it('answers null for an unknown case or a case of another kind', () => {
    expect(demoFinancialCase(seed, 'dispute', 'refund-case-1')).toBeNull();
    expect(demoFinancialCase(seed, 'refund', 'nothing')).toBeNull();
  });

  it('never returns another Company’s records, even when they reference the same kinds of facts', () => {
    const foreignPlatform = platformId('9e9e9e9e-0000-4000-8000-000000000001');
    const foreignOrg = organizationId('9e9e9e9e-0000-4000-8000-0000000000a1');
    const world: DemoWorldTables = {
      ...seed,
      platforms: [
        ...seed.platforms,
        {
          id: foreignPlatform,
          companyId: companyId('9e9e9e9e-0000-4000-8000-0000000000c0'),
          name: 'Elsewhere',
          key: null,
          product: null,
        },
      ],
      organizations: [
        ...seed.organizations,
        { ...seed.organizations[0]!, id: foreignOrg, platformId: foreignPlatform },
      ],
      invoices: [...seed.invoices, { id: 'invoice-x', organizationId: foreignOrg, status: 'open' }],
      paymentRequests: [
        ...seed.paymentRequests,
        { id: 'payment-request-x', invoiceId: 'invoice-x', status: 'paid', paymentId: 'payment-x' },
      ],
      payments: [
        ...seed.payments,
        { id: 'payment-x', paymentRequestId: 'payment-request-x', status: 'succeeded' },
      ],
      paymentDisputes: [
        ...seed.paymentDisputes,
        { ...seed.paymentDisputes[0]!, id: 'payment-dispute-x', paymentId: 'payment-x' },
      ],
      refundCases: [
        ...seed.refundCases,
        {
          id: 'refund-case-x',
          paymentRequestId: 'payment-request-x',
          paymentId: 'payment-x',
          status: 'open',
        },
      ],
      reconciliationCases: [
        ...seed.reconciliationCases,
        {
          ...seed.reconciliationCases[0]!,
          id: 'reconciliation-case-x',
          organizationId: foreignOrg,
          platformId: foreignPlatform,
        },
      ],
    };
    const ids = demoFinancialCases(world).cases.map((c) => c.id);
    expect(ids).toEqual(demoFinancialCases(seed).cases.map((c) => c.id));
    for (const [kind, id] of [
      ['dispute', 'payment-dispute-x'],
      ['refund', 'refund-case-x'],
      ['reconciliation', 'reconciliation-case-x'],
    ] as const)
      expect(demoFinancialCase(world, kind, id)).toBeNull();
  });
});

describe('The 13 Assistance payment references stay unverified (M1, kept by M3)', () => {
  it('none is in the shared facts, so none is linked, and none names a financial case', () => {
    TestBed.configureTestingModule({ providers: [DemoPaymentReferenceLookup] });
    const lookup = TestBed.inject(DemoPaymentReferenceLookup);
    const ids: string[] = [];
    const walk = (value: unknown) => {
      if (Array.isArray(value)) value.forEach(walk);
      else if (value && typeof value === 'object')
        for (const [key, v] of Object.entries(value)) {
          if (key === 'paymentRequestId' && typeof v === 'string') ids.push(v);
          walk(v);
        }
    };
    walk(demoAssistanceCases(TestBed.inject(DemoWorld).snapshot(), NOW));
    expect(ids).toHaveLength(13);
    const named = new Set(demoFinancialCases(seed).cases.map((c) => c.paymentRequestId));
    for (const id of ids) {
      expect(lookup.stateOf(id), id).toBe('notInSharedFacts');
      expect(named.has(id)).toBe(false);
    }
    expect(lookup.stateOf('payment-request-4')).toBe('linked');
    expect(DEMO_FOREIGN_COMPANY_ID).not.toBe(DEMO_COMPANY_ID);
  });
});

describe('MockFinancialCaseGateway (M3): the Company owner only, read only', () => {
  function setUp(identity: AdminIdentityId | null) {
    TestBed.configureTestingModule({
      providers: [{ provide: DEMO_LATENCY_MS, useValue: 0 }, MockFinancialCaseGateway],
    });
    TestBed.inject(DemoAuthState).signedIn.set(
      identity === null
        ? null
        : {
            identity: {
              userId: identity,
              email: null,
              phone: null,
              adminTier: identity === DEMO_OWNER_ID ? 'owner' : 'operator',
            },
            businessIdentityId: identity,
          },
    );
    return { gateway: TestBed.inject(MockFinancialCaseGateway), world: TestBed.inject(DemoWorld) };
  }
  async function error(answer: Observable<unknown>): Promise<AppError> {
    try {
      await firstValueFrom(answer);
    } catch (e: unknown) {
      return e as AppError;
    }
    throw new Error('expected an error');
  }

  it('answers the owner, and changes nothing', async () => {
    const { gateway, world } = setUp(DEMO_OWNER_ID);
    const before = world.snapshot();
    expect((await firstValueFrom(gateway.list(DEMO_COMPANY_ID))).cases).toHaveLength(6);
    expect(
      (await firstValueFrom(gateway.get(DEMO_COMPANY_ID, 'refund', 'refund-case-1'))).row.id,
    ).toBe('refund-case-1');
    expect(world.snapshot()).toBe(before);
  });

  it('refuses an operator (403), no session (401), another Company and an unknown case (404)', async () => {
    const op = setUp(DEMO_OPERATOR_IDS.multi);
    expect(await error(op.gateway.list(DEMO_COMPANY_ID))).toMatchObject({ status: 403 });
    TestBed.resetTestingModule();
    const none = setUp(null);
    expect(await error(none.gateway.list(DEMO_COMPANY_ID))).toMatchObject({ status: 401 });
    TestBed.resetTestingModule();
    const owner = setUp(DEMO_OWNER_ID);
    expect(await error(owner.gateway.list('other' as CompanyId))).toMatchObject({ status: 404 });
    expect(await error(owner.gateway.get(DEMO_COMPANY_ID, 'dispute', 'nope'))).toMatchObject({
      status: 404,
    });
  });

  it('has no command at all: only list and get', () => {
    const methods = (proto: object) =>
      Object.getOwnPropertyNames(proto).filter((n) => n !== 'constructor');
    expect(methods(FinancialCaseGateway.prototype).sort()).toEqual([]);
    expect(
      methods(MockFinancialCaseGateway.prototype)
        .filter((n) => !['refusal', 'fail'].includes(n))
        .sort(),
    ).toEqual(['get', 'list']);
  });
});
