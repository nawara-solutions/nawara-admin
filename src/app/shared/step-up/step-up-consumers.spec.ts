import { Provider, Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { TranslocoTestingModule } from '@jsverse/transloco';
import en from '../../../i18n/en.json';
import { AuthSession } from '../../core/auth/auth-session';
import { DEMO_OWNER_ACCOUNT } from '../../core/auth/auth.fixtures';
import { DemoAuthState } from '../../core/auth/auth.mock-state';
import { StepUpChoice } from '../../core/auth/step-up-choice';
import { APP_ENVIRONMENT } from '../../core/config/app-environment';
import { DEMO_LATENCY_MS } from '../../core/context/scope-directory.mock';
import { ScopeContext } from '../../core/context/scope-context';
import { DEMO_BINDINGS } from '../../demo/demo-bindings';
import { DEMO_COMPANY_ID } from '../../demo/world/seed';
import { OperatorCreateAction } from '../../features/operators/application/operator-create.action';
import { OperatorDetailFacade } from '../../features/operators/application/operator-detail.facade';
import { PlatformAccessAction } from '../../features/operators/application/platform-access.action';
import {
  CreateAdminInvitationAction,
  RevokeAdminInvitationAction,
} from '../../features/organizations/application/admin-invitation.actions';
import { AdminInvitationsFacade } from '../../features/organizations/application/admin-invitations.facade';
import { CreateOrganizationAction } from '../../features/organizations/application/create-organization.action';
import {
  CreateJoinCodeAction,
  RevokeJoinCodeAction,
} from '../../features/organizations/application/join-code.actions';
import { JoinCodesFacade } from '../../features/organizations/application/join-codes.facade';
import { MembershipActionLock } from '../../features/organizations/application/membership-action-support';
import { OrganizationDetailFacade } from '../../features/organizations/application/organization-detail.facade';
import { OrganizationAdminRoleAction } from '../../features/organizations/application/organization-admin-role.action';
import { OrganizationMembersFacade } from '../../features/organizations/application/organization-members.facade';
import { CreatePlatformAction } from '../../features/platforms/application/create-platform.action';
import { AccountSecurityFacade } from '../../features/settings/application/account-security.facade';
import { AddAuthenticatorFacade } from '../../features/settings/application/add-authenticator.facade';
import { AddPasskeyFacade } from '../../features/settings/application/add-passkey.facade';
import { ChangePasswordFacade } from '../../features/settings/application/change-password.facade';
import { RemoveFactorFacade } from '../../features/settings/application/remove-factor.facade';
import { SecretKeyFacade } from '../../features/settings/application/secret-key.facade';

const FACTORS = ['totp', 'webauthn'];
const ANY = [...FACTORS, 'secret_key'];

/** Every step-up consumer (the financial authorization preview, not an action, has its own specs). */
const CONSUMERS: readonly [Type<{ readonly verification: StepUpChoice }>, readonly string[]][] = [
  [CreatePlatformAction, ANY],
  [CreateOrganizationAction, ANY],
  [OperatorCreateAction, ANY],
  [PlatformAccessAction, ANY],
  [CreateJoinCodeAction, ANY],
  [RevokeJoinCodeAction, ANY],
  [CreateAdminInvitationAction, FACTORS],
  [RevokeAdminInvitationAction, FACTORS],
  [OrganizationAdminRoleAction, FACTORS],
  [AddAuthenticatorFacade, FACTORS],
  [AddPasskeyFacade, FACTORS],
  [ChangePasswordFacade, FACTORS],
  [RemoveFactorFacade, FACTORS],
  [SecretKeyFacade, FACTORS],
];

async function methodsOf(
  consumer: Type<{ readonly verification: StepUpChoice }>,
  enrolled: readonly string[],
) {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    imports: [TranslocoTestingModule.forRoot({ langs: { en }, preloadLangs: true })],
    providers: [
      provideRouter([]),
      {
        provide: APP_ENVIRONMENT,
        useValue: { production: false, demo: { load: async () => DEMO_BINDINGS } },
      },
      ...(Object.values(DEMO_BINDINGS.providers).flat() as Provider[]),
      { provide: DEMO_LATENCY_MS, useValue: 0 },
      AccountSecurityFacade,
      AdminInvitationsFacade,
      JoinCodesFacade,
      MembershipActionLock,
      OperatorDetailFacade,
      OrganizationDetailFacade,
      OrganizationMembersFacade,
      ScopeContext,
      consumer,
    ],
  });
  const { identity } = DEMO_OWNER_ACCOUNT;
  TestBed.inject(AuthSession).establish({
    kind: 'owner',
    userId: identity.userId,
    email: identity.email,
    companyId: DEMO_COMPANY_ID,
  });
  const state = TestBed.inject(DemoAuthState);
  state.signedIn.set(state.openSession(identity, null));
  state.ownerFactors.set(
    identity.userId,
    (state.ownerFactors.get(identity.userId) ?? []).filter((f) => enrolled.includes(f.type)),
  );
  const { verification } = TestBed.inject(consumer);
  verification.load();
  await new Promise((resolve) => setTimeout(resolve, 10));
  return [...(verification.methods() ?? ['unknown'])].sort();
}

describe('Step-up consumers (M5)', { timeout: 15_000 }, () => {
  for (const [consumer, permitted] of CONSUMERS)
    it(`${consumer.name} offers exactly its permitted, enrolled methods`, async () => {
      expect(await methodsOf(consumer, FACTORS)).toEqual([...permitted].sort());
      for (const only of FACTORS)
        expect(await methodsOf(consumer, [only])).toEqual(
          permitted.filter((m) => m === only || m === 'secret_key').sort(),
        );
    });
});
