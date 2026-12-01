import { Component } from '@angular/core';
import { Observable, Subject, of } from 'rxjs';
import { Actor } from '../../../core/auth/actor';
import { DemoBindings } from '../../../core/config/app-environment';
import { ScopeDirectoryGateway } from '../../../core/context/scope-directory.gateway';
import {
  CompanyDirectory,
  OrganizationId,
  PlatformId,
  PlatformRef,
  companyId,
  organizationId,
  platformId,
} from '../../../core/context/scope.model';
import { Metric } from '../../../shared/dashboard/metric';
import { OrganizationCommercialGateway } from '../data-access/organization-commercial.gateway';
import { OrganizationGateway } from '../data-access/organization.gateway';
import {
  OrganizationCommercial,
  OrganizationSubscription,
  PlatformOrganizationsCommercial,
} from '../domain/organization-commercial.model';
import {
  OrganizationDetail,
  OrganizationDirectory,
  OrganizationSummary,
} from '../domain/organization.model';

/** Test-only: scripted gateways and builders for the Organization specs. Imported by specs and nothing else. */

export const NOW = Date.parse('2026-10-23T12:00:00Z');
export const SCHOOL = platformId('school');
export const DRIVE = platformId('drive');
export const PLATFORMS: readonly PlatformRef[] = [
  { id: SCHOOL, name: 'Nawara School', key: 'nawara-school', product: 'school' },
  { id: DRIVE, name: 'Nawara Drive', key: 'nawara-drive', product: 'drive' },
];
export const RIAD = organizationId('riad');
export const HORIZON = organizationId('horizon');
export const ATLAS = organizationId('atlas');

export const owner: Actor = {
  kind: 'owner',
  userId: 'o',
  email: 'o@x.invalid',
  companyId: companyId('c'),
};
export const operator: Actor = {
  kind: 'operator',
  userId: 'p',
  email: 'p@x.invalid',
  platformAssignments: [SCHOOL],
};
export const DEMO: DemoBindings = {
  signIn: {
    accounts: [],
    password: 'p',
    code: 'c',
    operators: [],
    workingCode: 'w',
    newOperators: [],
    confirmationCode: 'k',
  },
  providers: {
    auth: [],
    scopeDirectory: [],
    notificationSummary: [],
    platformDirectory: [],
    companyOverview: [],
    commercialSummary: [],
    licenses: [],
    billing: [],
    activity: [],
    services: [],
    releases: [],
    companySettings: [],
    platformSettings: [],
    accountSecurity: [],
    platformDashboard: [],
    platformCommercial: [],
    organizations: [],
    organizationCommercial: [],
    platformCommands: [],
    organizationCommands: [],
    adminInvitations: [],
    joinCodes: [],
    memberships: [],
    operators: [],
    stepUp: [],
    assistance: [],
    financialAuthorization: [],
  },
};

export const count = (value: number): Metric => ({ status: 'available', value });

export const summaryOf = (
  id: OrganizationId,
  name: string,
  createdAt: string,
  memberships: number,
  pending: number,
  platform: PlatformId = SCHOOL,
): OrganizationSummary => ({
  id,
  platformId: platform,
  name,
  createdAt,
  memberships: count(memberships),
  pendingRequests: count(pending),
});

export const directoryOf = (platform: PlatformId = SCHOOL): OrganizationDirectory => ({
  platformId: platform,
  organizations: [
    summaryOf(HORIZON, 'École Horizon', '2026-10-23T10:00:00.000Z', 64, 3, platform),
    summaryOf(RIAD, 'Collège Riad', '2026-09-15T12:00:00.000Z', 87, 5, platform),
    summaryOf(ATLAS, 'Institut Atlas Savoir', '2025-12-27T12:00:00.000Z', 55, 0, platform),
  ],
});

export const detailOf = (
  id: OrganizationId = RIAD,
  platform: PlatformId = SCHOOL,
): OrganizationDetail => ({
  ...summaryOf(id, 'Collège Riad', '2026-09-15T12:00:00.000Z', 87, 5, platform),
  metadata: { taxCode: null, address: null, phone: null, type: null },
  adminInvitationsAwaiting: { status: 'available', data: count(1) },
  activity: {
    status: 'available',
    data: [
      {
        id: 'platform-activity-s2',
        action: 'admin_invitation.created',
        occurredAt: '2026-10-22T10:00:00.000Z',
      },
    ],
  },
});

const DAY = 86_400_000;

/**
 * A subscription view with its consistent lifecycle reading (WP-4.1): an active period ending at `endsAt`; with
 * `graceEndsAt`, a period that ended at `endsAt` and is in grace until then; with `endsAt` null, no subscription.
 */
export function subscriptionFixture(
  endsAt: string | null,
  graceEndsAt?: string,
): OrganizationSubscription {
  const none = {
    state: 'none',
    storedStatus: null,
    storedStatusLags: false,
    currentPeriodStart: null,
    currentPeriodEnd: null,
    graceUntil: null,
    cancelAtPeriodEnd: false,
    effectiveTerminationAt: null,
    accessEndsAt: null,
  } as const;
  if (endsAt === null) return { state: 'none', lifecycle: none };
  const graceUntil = graceEndsAt ?? new Date(Date.parse(endsAt) + DAY).toISOString();
  const lifecycle = {
    ...none,
    storedStatus: graceEndsAt === undefined ? ('active' as const) : ('grace' as const),
    currentPeriodStart: new Date(Date.parse(endsAt) - 365 * DAY).toISOString(),
    currentPeriodEnd: endsAt,
    graceUntil,
    accessEndsAt: graceUntil,
  };
  return graceEndsAt === undefined
    ? { state: 'active', endsAt, lifecycle: { ...lifecycle, state: 'active' } }
    : { state: 'grace', endsAt, graceEndsAt, lifecycle: { ...lifecycle, state: 'grace' } };
}

export const commercialListOf = (
  platform: PlatformId = SCHOOL,
): PlatformOrganizationsCommercial => ({
  platformId: platform,
  organizations: [
    {
      organizationId: HORIZON,
      subscription: subscriptionFixture(new Date(NOW + 365 * DAY).toISOString()),
      assistedPayments: { status: 'notVerified' },
    },
    {
      organizationId: RIAD,
      subscription: subscriptionFixture(new Date(NOW + 6 * DAY).toISOString()),
      assistedPayments: { status: 'notVerified' },
    },
    {
      organizationId: ATLAS,
      subscription: subscriptionFixture(null),
      assistedPayments: { status: 'notVerified' },
    },
  ],
});

export const commercialOf = (
  id: OrganizationId = RIAD,
  platform: PlatformId = SCHOOL,
): OrganizationCommercial => ({
  organizationId: id,
  platformId: platform,
  subscription: {
    status: 'available',
    data: subscriptionFixture(new Date(NOW + 6 * DAY).toISOString()),
  },
  entitlement: { status: 'available', data: 'entitled' },
  paymentIssues: { status: 'available', data: count(1) },
  assistedPayments: { status: 'available', data: { status: 'notVerified' } },
  financialCases: {
    status: 'available',
    data: {
      openReconciliationCases: count(0),
      openPaymentDisputes: count(0),
      openRefundCases: count(0),
    },
  },
});

interface Pending<K, T> {
  readonly key: K;
  readonly answer: Subject<T>;
  /** Whether the caller still listens (a cancelled request is unsubscribed). */
  readonly live: () => boolean;
}

function scripted<K, T>(requests: Pending<K, T>[], key: K): Observable<T> {
  const answer = new Subject<T>();
  let subscribed = false;
  requests.push({ key, answer, live: () => subscribed && answer.observed });
  return new Observable<T>((subscriber) => {
    subscribed = true;
    const subscription = answer.subscribe(subscriber);
    return () => subscription.unsubscribe();
  });
}

/** What each gateway is asked, and a subject per request so answers arrive when the test says. */
export class ScriptedOrganizations extends OrganizationGateway {
  readonly lists: Pending<PlatformId, OrganizationDirectory>[] = [];
  readonly loads: Pending<OrganizationId, OrganizationDetail>[] = [];
  list(platform: PlatformId): Observable<OrganizationDirectory> {
    return scripted(this.lists, platform);
  }
  load(organization: OrganizationId): Observable<OrganizationDetail> {
    return scripted(this.loads, organization);
  }
}

export class ScriptedCommercial extends OrganizationCommercialGateway {
  readonly lists: Pending<PlatformId, PlatformOrganizationsCommercial>[] = [];
  readonly loads: Pending<OrganizationId, OrganizationCommercial>[] = [];
  list(platform: PlatformId): Observable<PlatformOrganizationsCommercial> {
    return scripted(this.lists, platform);
  }
  load(organization: OrganizationId): Observable<OrganizationCommercial> {
    return scripted(this.loads, organization);
  }
}

export class ScriptedDirectory extends ScopeDirectoryGateway {
  static answer: () => Observable<readonly PlatformRef[]> = () => of(PLATFORMS);
  companyDirectory(): Observable<CompanyDirectory> {
    return new Observable<CompanyDirectory>((subscriber) =>
      ScriptedDirectory.answer().subscribe({
        next: (platforms) =>
          subscriber.next({ company: { id: companyId('c'), name: 'Company' }, platforms }),
        error: (e: unknown) => subscriber.error(e),
        complete: () => subscriber.complete(),
      }),
    );
  }
  assignedPlatforms(ids: readonly PlatformId[]): Observable<readonly PlatformRef[]> {
    return of(PLATFORMS.filter((p) => ids.includes(p.id)));
  }
}

@Component({ template: '' })
export class Blank {}
