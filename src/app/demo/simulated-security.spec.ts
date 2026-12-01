import { Route, Routes } from '@angular/router';
import { AppEnvironment } from '../core/config/app-environment';
import { loadAuthRoutes } from '../features/auth/auth.routes';
import { loadAccountSecurityRoutes } from '../features/settings/account-security.routes';
import { PasskeyEnrollmentGateway } from '../features/settings/data-access/passkey-enrollment.gateway';
import { DEMO_BINDINGS } from './demo-bindings';

/** What src/environments/environment.ts sets (`ng test` replaces that file; `check:production` inspects the real build). */
const PRODUCTION: AppEnvironment = { production: true, demo: null };
const DEMO: AppEnvironment = { production: false, demo: { load: async () => DEMO_BINDINGS } };

const flat = (routes: Routes): Route[] =>
  routes.flatMap((route) => [route, ...flat(route.children ?? [])]);
const paths = (routes: Routes) => flat(routes).map((route) => route.path);
const provided = (routes: Routes) =>
  flat(routes)
    .flatMap((route) => route.providers ?? [])
    .map((p) => (typeof p === 'object' && 'provide' in p ? (p.provide as unknown) : p));

describe('Simulated security workflows are in demo builds only (M5)', () => {
  it('a production environment has no simulated page or adapter', async () => {
    const [auth, security] = [
      await loadAuthRoutes(PRODUCTION),
      await loadAccountSecurityRoutes(PRODUCTION),
    ];
    expect(paths(auth)).not.toContain('recovery');
    expect(paths(security)).not.toContain('add-passkey');
    expect(provided(security)).not.toContain(PasskeyEnrollmentGateway);
  });

  it('demo builds register both, each behind a guard', async () => {
    const recovery = flat(await loadAuthRoutes(DEMO)).find((r) => r.path === 'recovery');
    const security = await loadAccountSecurityRoutes(DEMO);
    const addPasskey = flat(security).find((r) => r.path === 'add-passkey');
    expect(recovery?.canActivate).toHaveLength(1);
    expect(addPasskey?.canActivate).toHaveLength(1);
    expect(provided(security)).toContain(PasskeyEnrollmentGateway);
  });
});
