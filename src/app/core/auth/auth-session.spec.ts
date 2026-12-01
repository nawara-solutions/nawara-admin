import { TestBed } from '@angular/core/testing';
import { APP_ENVIRONMENT, AppEnvironment, DemoBindings } from '../config/app-environment';
import { companyId, platformId } from '../context/scope.model';
import { Actor } from './actor';
import { AuthSession } from './auth-session';

const DEMO_BINDINGS_STUB: DemoBindings = {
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
    platformSettings: [],
    companySettings: [],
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

const owner: Actor = {
  kind: 'owner',
  userId: 'o',
  email: 'o@x.invalid',
  companyId: companyId('c'),
};

function session(environment: AppEnvironment): AuthSession {
  TestBed.configureTestingModule({
    providers: [{ provide: APP_ENVIRONMENT, useValue: environment }],
  });
  return TestBed.inject(AuthSession);
}

// The demo session is restored from sessionStorage (PR #89): every test starts and ends
// signed out. Only the demo session keys are removed, never other storage.
const DEMO_SESSION_KEYS = ['nw.demo.actor', 'nw.demo.mockSession'];
const clearDemoSession = () => DEMO_SESSION_KEYS.forEach((key) => sessionStorage.removeItem(key));
beforeEach(clearDemoSession);
afterEach(clearDemoSession);

describe('AuthSession', () => {
  it('starts signed out', () => {
    const s = session({ production: true, demo: null });
    expect(s.state()).toEqual({ status: 'signed-out' });
    expect(s.actor()).toBeNull();
    expect(s.isDemo()).toBe(false);
  });

  it('refuses a session in a build without sign-in', () => {
    const s = session({ production: true, demo: null });
    expect(() => s.establish(owner)).toThrow(/not available in this build/);
    expect(s.actor()).toBeNull();
  });

  it('establishes the resolved actor in a demo build, marked as demo, and signs out', () => {
    const s = session({ production: false, demo: { load: async () => DEMO_BINDINGS_STUB } });
    s.establish(owner);
    expect(s.actor()).toEqual(owner);
    expect(s.isDemo()).toBe(true);
    s.signOut();
    expect(s.actor()).toBeNull();
    expect(s.isDemo()).toBe(false);
  });
});

describe('AuthSession.refreshGrants (P6-S2b)', () => {
  const school = platformId('school');
  const drive = platformId('drive');
  const operator: Actor = {
    kind: 'operator',
    userId: 'p',
    email: 'p@x.invalid',
    platformAssignments: [school, drive],
  };
  const demo = () => session({ production: false, demo: { load: async () => DEMO_BINDINGS_STUB } });

  it('replaces a signed-in operator’s Platforms only when the set differs, keeping everything else', () => {
    const s = demo();
    s.establish(operator);
    const epoch = s.epoch();
    const before = s.actor();
    expect(s.refreshGrants(epoch, 'p', [drive, school])).toBe(false);
    expect(s.actor()).toBe(before);
    expect(s.refreshGrants(epoch, 'p', [school])).toBe(true);
    expect(s.actor()).toEqual({ ...operator, platformAssignments: [school] });
    expect(s.epoch()).toBe(epoch);
    expect(s.refreshGrants(epoch, 'p', [])).toBe(true);
    expect(s.actor()).toMatchObject({ kind: 'operator', platformAssignments: [] });
  });

  it('never touches an owner, another user, a signed-out or a replaced session', () => {
    const s = demo();
    s.establish(owner);
    expect(s.refreshGrants(s.epoch(), 'o', [school])).toBe(false);
    expect(s.actor()).toEqual(owner);
    s.establish(operator);
    const epoch = s.epoch();
    expect(s.refreshGrants(epoch, 'someone-else', [])).toBe(false);
    s.signOut();
    expect(s.epoch()).toBeGreaterThan(epoch);
    expect(s.refreshGrants(epoch, 'p', [])).toBe(false);
    s.establish(operator);
    // An answer requested in the earlier session is never applied to the new one.
    expect(s.refreshGrants(epoch, 'p', [])).toBe(false);
    expect(s.actor()).toEqual(operator);
  });
});
