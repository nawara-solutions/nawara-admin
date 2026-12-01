import { inject } from '@angular/core';
import { CanActivateFn, Router, Routes } from '@angular/router';
import { guestGuard } from '../../core/access/access.guards';
import { AuthGateway, UnavailableAuthGateway } from '../../core/auth/auth.gateway';
import { AuthSession } from '../../core/auth/auth-session';
import { SignOut } from '../../core/auth/sign-out';
import { BrowserWebAuthnClient, WebAuthnClient } from '../../core/auth/webauthn-client';
import { AppEnvironment, adapterProviders } from '../../core/config/app-environment';
import {
  ScopeDirectoryGateway,
  UnavailableScopeDirectoryGateway,
} from '../../core/context/scope-directory.gateway';

/** The platform choice is for a signed-in operator with several assigned Platforms; anyone else goes home. */
export const platformChoiceGuard: CanActivateFn = () => {
  const actor = inject(AuthSession).actor();
  if (actor?.kind === 'operator' && actor.platformAssignments.length > 1) return true;
  return inject(Router).parseUrl('/');
};

/**
 * Sign-in routes (`/login…`, docs/ARCHITECTURE.md §6), outside the authenticated shell. The auth gateway and the
 * WebAuthn client are the demo mocks in a demo build; otherwise the gateway is unavailable (the guards then send
 * visitors to the "sign-in not available" page) and the WebAuthn client is the browser's.
 */
export async function loadAuthRoutes(environment: AppEnvironment): Promise<Routes> {
  const auth = await adapterProviders(environment, 'auth', [
    { provide: AuthGateway, useClass: UnavailableAuthGateway },
    { provide: WebAuthnClient, useClass: BrowserWebAuthnClient },
  ]);
  const directory = await adapterProviders(environment, 'scopeDirectory', [
    { provide: ScopeDirectoryGateway, useClass: UnavailableScopeDirectoryGateway },
  ]);
  // Simulated (M5): only where the demo bindings bring its page; no other build has this route or its code.
  const simulated = (await environment.demo?.load())?.simulatedSecurity;
  const recovery: Routes = simulated
    ? [
        {
          path: 'recovery',
          title: 'titles.recovery',
          canActivate: [guestGuard],
          loadComponent: simulated.recoveryPage,
        },
      ]
    : [];
  return [
    {
      path: '',
      providers: [...auth, ...directory, SignOut],
      loadComponent: () => import('./components/auth-frame/auth-frame').then((m) => m.AuthFrame),
      children: [
        {
          path: '',
          title: 'titles.signIn',
          canActivate: [guestGuard],
          loadComponent: () => import('./pages/sign-in/sign-in.page').then((m) => m.SignInPage),
        },
        {
          path: 'verify',
          title: 'titles.verify',
          canActivate: [guestGuard],
          loadComponent: () => import('./pages/mfa/mfa.page').then((m) => m.MfaPage),
        },
        {
          path: 'enroll',
          title: 'titles.enroll',
          canActivate: [guestGuard],
          loadComponent: () => import('./pages/enroll/enroll.page').then((m) => m.EnrollPage),
        },
        {
          path: 'code',
          title: 'titles.workingCode',
          canActivate: [guestGuard],
          loadComponent: () =>
            import('./pages/working-code/working-code-request.page').then(
              (m) => m.WorkingCodeRequestPage,
            ),
        },
        {
          path: 'code/verify',
          title: 'titles.workingCodeVerify',
          canActivate: [guestGuard],
          loadComponent: () =>
            import('./pages/working-code/working-code-verify.page').then(
              (m) => m.WorkingCodeVerifyPage,
            ),
        },
        {
          path: 'confirm',
          title: 'titles.contactConfirmation',
          canActivate: [guestGuard],
          loadComponent: () =>
            import('./pages/contact-confirmation/contact-confirmation.page').then(
              (m) => m.ContactConfirmationPage,
            ),
        },
        ...recovery,
        {
          path: 'no-access',
          title: 'titles.noAccess',
          loadComponent: () =>
            import('./pages/no-access/no-access.page').then((m) => m.NoAccessPage),
        },
        {
          path: 'platform',
          title: 'titles.platformChoice',
          canActivate: [platformChoiceGuard],
          loadComponent: () =>
            import('./pages/platform-choice/platform-choice.page').then(
              (m) => m.PlatformChoicePage,
            ),
        },
        { path: '**', redirectTo: '' },
      ],
    },
  ];
}
