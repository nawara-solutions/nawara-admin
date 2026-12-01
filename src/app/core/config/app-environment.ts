import { InjectionToken, Provider, Type } from '@angular/core';
import { Routes } from '@angular/router';
import { Locale } from '../i18n/locale';

/** Domains that can be served by a demo (mock) adapter. Each has an `unavailable` adapter for every other build. */
export type DemoDomain =
  | 'auth'
  | 'scopeDirectory'
  | 'notificationSummary'
  | 'companyOverview'
  | 'platformDirectory'
  | 'commercialSummary'
  | 'licenses'
  | 'billing'
  | 'activity'
  | 'services'
  | 'releases'
  | 'platformSettings'
  | 'companySettings'
  | 'accountSecurity'
  | 'platformDashboard'
  | 'platformCommercial'
  | 'organizations'
  | 'organizationCommercial'
  | 'platformCommands'
  | 'organizationCommands'
  | 'adminInvitations'
  /** Organization join codes (M3). */
  | 'joinCodes'
  | 'memberships'
  | 'operators'
  | 'stepUp'
  | 'assistance'
  /** The receipt step-up and issuance adapters (F1-S4), bound only for the financial authorization dialog (F1-S6b). */
  | 'financialAuthorization';

/** The fictional accounts a demo build's sign-in page lists, so a reviewer can sign in (catalog keys for roles). */
export interface DemoSignInHint {
  readonly accounts: readonly { readonly email: string; readonly roleKey: string }[];
  readonly password: string;
  readonly code: string;
  /** The code the mock accepts from a NEW authenticator app the owner adds (P9-S4b); never the existing factor's. */
  readonly newAuthenticatorCode?: string;
  /** Operator scenarios (working-code sign-in): an email or phone identifier each, and the one demo working code. */
  readonly operators: readonly { readonly identifier: string; readonly roleKey: string }[];
  readonly workingCode: string;
  /** New operators (contact not confirmed yet) and the one demo confirmation code. */
  readonly newOperators: readonly { readonly identifier: string; readonly roleKey: string }[];
  readonly confirmationCode: string;
  /**
   * What the authenticator setup's demo QR holds, per locale. Kept here, in the lazily loaded demo bindings, rather than in
   * the catalogs, so this explanation never reaches a production bundle.
   */
  readonly enrollmentNote?: Readonly<Record<Locale, string>>;
}

/** What a demo build adds: the mock adapter bindings and the demo sign-in accounts (src/app/demo/demo-bindings.ts). */
export interface DemoBindings {
  readonly signIn: DemoSignInHint;
  readonly providers: Readonly<Record<DemoDomain, readonly Provider[]>>;
  /**
   * The pages of the simulated security workflows (M5). Reached only from here, so a production build has neither their
   * routes nor their code. Absent (some specs): the routes are not registered.
   */
  readonly simulatedSecurity?: {
    readonly recoveryPage: () => Promise<Type<unknown>>;
    readonly addPasskeyPage: () => Promise<Type<unknown>>;
  };
}

/**
 * Build-time environment (src/environments/, swapped by `fileReplacements`; docs/ARCHITECTURE.md §24).
 *
 * `demo` is a loader for the demo bindings, or `null`. The production environment file sets `null` and never
 * references the demo module, so mock sessions, mock adapters and fixtures are not even bundled in a production build.
 * `assertEnvironment` refuses the impossible combination as a second barrier.
 */
export interface AppEnvironment {
  readonly production: boolean;
  readonly demo: { readonly load: () => Promise<DemoBindings> } | null;
  /**
   * The A2 design-foundation gallery (`/foundation`, an internal token and primitive verification surface), as a loader of its
   * routes; absent or `null`: the route is not registered (G0-D6). Only the development environment file sets it, so a production
   * build neither registers the route nor bundles the gallery's code; `assertEnvironment` refuses it in production as well.
   */
  readonly foundation?: { readonly load: () => Promise<Routes> } | null;
}

export const APP_ENVIRONMENT = new InjectionToken<AppEnvironment>('APP_ENVIRONMENT');

export function assertEnvironment(environment: AppEnvironment): AppEnvironment {
  if (environment.production && environment.demo !== null) {
    throw new Error('A production build cannot enable demo data (docs/ARCHITECTURE.md §3).');
  }
  if (environment.production && environment.foundation) {
    throw new Error('A production build cannot register the design-foundation gallery (G0-D6).');
  }
  return environment;
}

export const isDemo = (environment: AppEnvironment): boolean =>
  assertEnvironment(environment).demo !== null;

/**
 * The gateway bindings for one domain: its mock adapter in a demo build, otherwise `unavailable` (no Core contract
 * exists yet, so there is no HTTP adapter to bind; docs/CORE-INTEGRATION.md §7). Called from lazy route loaders.
 */
export async function adapterProviders(
  environment: AppEnvironment,
  domain: DemoDomain,
  unavailable: readonly Provider[],
): Promise<Provider[]> {
  const demo = assertEnvironment(environment).demo;
  if (demo === null) return [...unavailable];
  return [...(await demo.load()).providers[domain]];
}
