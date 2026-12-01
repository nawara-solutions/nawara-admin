import { Injectable, computed, inject } from '@angular/core';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { Params, Router } from '@angular/router';
import { Subject, combineLatest, of, startWith, switchMap } from 'rxjs';
import { can } from '../../../core/access/capability-policy';
import { AuthSession } from '../../../core/auth/auth-session';
import { ScopeContext } from '../../../core/context/scope-context';
import { OrganizationId, PlatformRef, organizationId } from '../../../core/context/scope.model';
import { ADAPTER_UNAVAILABLE } from '../../../core/errors/app-error';
import { ViewState, toViewState } from '../../../core/state/view-state';
import {
  oneOf,
  pageQuery,
  single,
  writePageQuery,
} from '../../assistance/application/assistance-url-state';
import { FinancialCaseGateway } from '../data-access/financial-case.gateway';
import {
  FINANCIAL_CASE_KINDS,
  FinancialCaseDetail,
  FinancialCaseDirectory,
  FinancialCaseFilters,
  FinancialCaseKind,
  FinancialCaseRow,
  filterCases,
  isFinancialCaseKind,
  statusesFor,
} from '../domain/financial-case.model';

/** What a financial-case page shows. `forbidden`: not the Company owner (nothing is requested). */
export type FinancialCasesView<T> =
  | { readonly status: 'forbidden' }
  | { readonly status: 'loading' }
  | { readonly status: 'notInBuild' }
  | { readonly status: 'error' }
  | { readonly status: 'notFound' }
  | { readonly status: 'ready'; readonly data: T };

const IDLE = { status: 'idle' } as const;

function viewOf<T>(state: ViewState<T>): FinancialCasesView<T> {
  switch (state.status) {
    case 'success':
      return { status: 'ready', data: state.data };
    case 'forbidden':
      return { status: 'forbidden' };
    case 'error':
      if (state.error.kind === 'unavailable' && state.error.code === ADAPTER_UNAVAILABLE)
        return { status: 'notInBuild' };
      return state.error.kind === 'not_found' ? { status: 'notFound' } : { status: 'error' };
    default:
      return { status: 'loading' };
  }
}

/** The Company owner's Company (financial authority is owning the Company, never an assignment); `null` otherwise. */
function ownerCompany(session: AuthSession) {
  return computed(() => {
    const actor = session.actor();
    return actor?.kind === 'owner' && can(actor, 'company.commercial.view')
      ? actor.companyId
      : null;
  });
}

export const FINANCIAL_CASES_PATH = '/billing/cases';

/** Pure: the directory's filters from the address. Untrusted: anything outside the closed sets is dropped. */
function filtersOf(params: Params): FinancialCaseFilters {
  const kind = oneOf(FINANCIAL_CASE_KINDS, single(params, 'kind'));
  const organization = single(params, 'organization');
  return {
    kind,
    status: oneOf(statusesFor(kind), single(params, 'status')),
    organization: organization ? organizationId(organization) : null,
    platform: single(params, 'platform') || null,
    query: single(params, 'q') ?? '',
  };
}

/** The case a `/billing/cases/:kind/:caseId` address names, or `null` (an unknown kind, or another address). */
export function financialCaseFromUrl(
  url: string,
): { readonly kind: FinancialCaseKind; readonly id: string } | null {
  const [billing, cases, kind = null, id, ...rest] = (url.split(/[?#]/)[0] ?? '')
    .split('/')
    .filter((segment) => segment !== '');
  if (billing !== 'billing' || cases !== 'cases' || !id || rest.length > 0) return null;
  if (!isFinancialCaseKind(kind)) return null;
  try {
    return { kind, id: decodeURIComponent(id) };
  } catch {
    return null; // A malformed escape names no case.
  }
}

/**
 * View state of the Company's financial-case directory (`/billing/cases`, M3), READ ONLY. The Company owner only: for
 * anyone else no gateway is called (the route guard already refuses operators; the mock refuses them too). The filters
 * live in the URL (`kind`, `status`, `organization`, `platform`, `q`), so a deep link, a refresh and Back restore them.
 */
@Injectable()
export class FinancialCasesFacade {
  private readonly gateway = inject(FinancialCaseGateway);
  private readonly session = inject(AuthSession);
  private readonly context = inject(ScopeContext);
  private readonly router = inject(Router);
  private readonly reloads = new Subject<void>();
  private readonly companyId = ownerCompany(this.session);

  private readonly state = toSignal(
    combineLatest([
      toObservable(this.companyId),
      toObservable(this.context.revision),
      this.reloads.pipe(startWith(undefined)),
    ]).pipe(
      switchMap(([id]) =>
        id === null
          ? of<ViewState<FinancialCaseDirectory>>({ status: 'forbidden' })
          : toViewState(this.gateway.list(id)),
      ),
    ),
    { initialValue: IDLE as ViewState<FinancialCaseDirectory> },
  );

  readonly view = computed(() => viewOf(this.state()));

  readonly filters = pageQuery(this.router, FINANCIAL_CASES_PATH, filtersOf);

  readonly cases = computed<readonly FinancialCaseRow[]>(() => {
    const view = this.view();
    return view.status === 'ready' ? view.data.cases : [];
  });

  readonly rows = computed(() => filterCases(this.cases(), this.filters()));

  /** The Organizations and Platforms that have cases (the filter options); never another Company's. */
  readonly organizations = computed(() => {
    const seen = new Map<OrganizationId, string>();
    for (const c of this.cases()) seen.set(c.organizationId, c.organizationName);
    return [...seen]
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  });
  readonly platforms = computed(() => {
    const seen = new Map<string, PlatformRef>();
    for (const c of this.cases()) seen.set(c.platform.id, c.platform);
    return [...seen.values()];
  });

  /** Changes one filter in the URL (replacing the entry); a new kind drops a status that is not the kind's. */
  setFilter(name: 'kind' | 'status' | 'organization' | 'platform' | 'q', value: string): void {
    const { kind, status, organization, platform, query } = this.filters();
    const params = { kind, status, organization, platform, q: query, [name]: value };
    // Parsed again, so only a valid combination is ever written.
    const next = filtersOf(params);
    writePageQuery(this.router, FINANCIAL_CASES_PATH, {
      kind: next.kind,
      status: next.status,
      organization: next.organization,
      platform: next.platform,
      q: next.query || null,
    });
  }

  clearFilters(): void {
    writePageQuery(this.router, FINANCIAL_CASES_PATH, {});
  }

  reload(): void {
    this.reloads.next();
  }
}

/** View state of one financial case (`/billing/cases/:kind/:caseId`, M3), READ ONLY; the Company owner only. */
@Injectable()
export class FinancialCaseFacade {
  private readonly gateway = inject(FinancialCaseGateway);
  private readonly session = inject(AuthSession);
  private readonly context = inject(ScopeContext);
  private readonly reloads = new Subject<void>();
  private readonly companyId = ownerCompany(this.session);

  /** The kind and case id of the address; read from it because this facade lives above the routed page. */
  private readonly target = computed(() => financialCaseFromUrl(this.context.url()), {
    equal: (a, b) => a?.kind === b?.kind && a?.id === b?.id,
  });

  private readonly state = toSignal(
    combineLatest([
      toObservable(this.companyId),
      toObservable(this.target),
      this.reloads.pipe(startWith(undefined)),
    ]).pipe(
      switchMap(([company, target]) => {
        if (company === null) return of<ViewState<FinancialCaseDetail>>({ status: 'forbidden' });
        // An unknown kind is the same "not found" as an unknown case.
        if (target === null)
          return of<ViewState<FinancialCaseDetail>>({
            status: 'error',
            error: { kind: 'not_found', status: 404 },
          });
        return toViewState(this.gateway.get(company, target.kind, target.id));
      }),
    ),
    { initialValue: IDLE as ViewState<FinancialCaseDetail> },
  );

  readonly view = computed(() => viewOf(this.state()));

  reload(): void {
    this.reloads.next();
  }
}
