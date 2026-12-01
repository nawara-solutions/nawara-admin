import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { TranslocoService, TranslocoTestingModule } from '@jsverse/transloco';
import { vi } from 'vitest';
import ar from '../../../../i18n/ar.json';
import en from '../../../../i18n/en.json';
import fr from '../../../../i18n/fr.json';
import { Actor } from '../../../core/auth/actor';
import { DEMO_OWNER_ACCOUNT, DEMO_TOTP_CODE } from '../../../core/auth/auth.fixtures';
import { DemoAuthState } from '../../../core/auth/auth.mock-state';
import { PasskeyAssertion, SimulatedPasskeyRegistration } from '../../../core/auth/auth.model';
import { AuthSession } from '../../../core/auth/auth-session';
import { StepUpGateway } from '../../../core/auth/step-up.gateway';
import { MockStepUpGateway } from '../../../core/auth/step-up.mock';
import { PasskeyPromptError, WebAuthnClient } from '../../../core/auth/webauthn-client';
import { APP_ENVIRONMENT } from '../../../core/config/app-environment';
import { DEMO_LATENCY_MS } from '../../../core/context/scope-directory.mock';
import { DEMO_BINDINGS } from '../../../demo/demo-bindings';
import { DEMO_COMPANY_ID } from '../../../demo/world/seed';
import { AccountSecurityFacade } from '../application/account-security.facade';
import { AddPasskeyFacade } from '../application/add-passkey.facade';
import { factorLabel } from '../application/factor-removal';
import { AccountSecurityGateway } from '../data-access/account-security.gateway';
import { MockAccountSecurityGateway } from '../data-access/account-security.mock';
import { PasskeyEnrollmentGateway } from '../data-access/passkey-enrollment.gateway';
import {
  MockPasskeyEnrollmentGateway,
  PASSKEY_ENROLLMENT_DEMO_SCENARIO,
  PasskeyEnrollmentDemoScenario,
} from '../data-access/passkey-enrollment.mock';
import { AddPasskeyPage } from './add-passkey.page';

const t = en.settings.security.addPasskey;
const owner: Actor = {
  kind: 'owner',
  userId: DEMO_OWNER_ACCOUNT.identity.userId,
  email: DEMO_OWNER_ACCOUNT.identity.email,
  companyId: DEMO_COMPANY_ID,
};
const text = (e: Element | null | undefined) => e?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

class ScriptedClient extends WebAuthnClient {
  static answer: () => Promise<SimulatedPasskeyRegistration>;
  get(): Promise<PasskeyAssertion> {
    return Promise.resolve({ credential: { type: 'simulated-passkey' } });
  }
  override simulateRegistration() {
    return ScriptedClient.answer();
  }
}

async function render({
  factors = true,
  scenario = 'normal',
}: { factors?: boolean; scenario?: PasskeyEnrollmentDemoScenario } = {}) {
  ScriptedClient.answer = () => Promise.resolve({ type: 'simulated-passkey-registration' });
  TestBed.configureTestingModule({
    imports: [
      AddPasskeyPage,
      TranslocoTestingModule.forRoot({
        langs: { en, fr, ar },
        translocoConfig: {
          availableLangs: ['en', 'fr', 'ar'],
          defaultLang: 'en',
          reRenderOnLangChange: true,
        },
        preloadLangs: true,
      }),
    ],
    providers: [
      provideRouter([]),
      {
        provide: APP_ENVIRONMENT,
        useValue: { production: false, demo: { load: async () => DEMO_BINDINGS } },
      },
      { provide: DEMO_LATENCY_MS, useValue: 0 },
      { provide: PASSKEY_ENROLLMENT_DEMO_SCENARIO, useValue: scenario },
      { provide: WebAuthnClient, useClass: ScriptedClient },
      { provide: AccountSecurityGateway, useClass: MockAccountSecurityGateway },
      { provide: PasskeyEnrollmentGateway, useClass: MockPasskeyEnrollmentGateway },
      { provide: StepUpGateway, useClass: MockStepUpGateway },
      AccountSecurityFacade,
    ],
  });
  const state = TestBed.inject(DemoAuthState);
  TestBed.inject(AuthSession).establish(owner);
  state.signedIn.set(state.openSession(DEMO_OWNER_ACCOUNT.identity, null));
  if (!factors) state.ownerFactors.set(owner.userId, []);
  const navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
  const gateway = TestBed.inject(PasskeyEnrollmentGateway);
  const register = vi.spyOn(gateway, 'register');
  const obtain = vi.spyOn(TestBed.inject(StepUpGateway), 'obtain');
  const fixture = TestBed.createComponent(AddPasskeyPage);
  const element = fixture.nativeElement as HTMLElement;
  document.body.append(element);
  const settle = async () => {
    for (let i = 0; i < 3; i += 1) {
      await fixture.whenStable();
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    await fixture.whenStable();
  };
  await settle();
  return {
    fixture,
    element,
    state,
    navigate,
    register,
    obtain,
    settle,
    flow: fixture.debugElement.injector.get(AddPasskeyFacade),
    records: () => state.ownerFactors.get(owner.userId) ?? [],
    proceed: async () => {
      element.querySelector<HTMLButtonElement>('[data-continue]')?.click();
      await settle();
    },
    confirm: async (code = DEMO_TOTP_CODE) => {
      const input = element.querySelector<HTMLInputElement>('input[autocomplete="one-time-code"]');
      if (!input) throw new Error('no code field');
      input.value = code;
      input.dispatchEvent(new Event('input'));
      await settle();
      element.querySelector('form')?.dispatchEvent(new Event('submit', { cancelable: true }));
      await settle();
    },
  };
}

describe('AddPasskeyPage (simulated; M5)', { timeout: 15_000 }, () => {
  afterEach(() => {
    document.body.replaceChildren();
    document.documentElement.dir = 'ltr';
    vi.restoreAllMocks();
  });

  it('a first factor needs no step-up', async () => {
    const { proceed, obtain, register, records, navigate } = await render({ factors: false });
    await proceed();
    expect(obtain).not.toHaveBeenCalled();
    expect(register).toHaveBeenCalledTimes(1);
    expect(register.mock.calls[0]?.slice(1)).toEqual([
      { type: 'simulated-passkey-registration' },
      null,
    ]);
    expect(records().map((f) => [f.type, f.simulated])).toEqual([['webauthn', true]]);
    expect(navigate).toHaveBeenCalledWith('/settings/security', { replaceUrl: true });
    expect(TestBed.inject(AccountSecurityFacade).takeNotice()).toBe('passkeyAdded');
  });

  it('otherwise confirms with a factor for exactly this purpose, then adds one labelled factor', async () => {
    const { element, proceed, confirm, obtain, register, records } = await render();
    const before = records().length;
    await proceed();
    expect(
      [...element.querySelectorAll<HTMLInputElement>('input[type="radio"]')].map((r) => r.value),
    ).toEqual(['totp', 'webauthn']);
    await confirm();
    expect(obtain.mock.calls.map(([purpose]) => purpose)).toEqual(['owner.factor.enroll']);
    expect(register).toHaveBeenCalledTimes(1);
    expect(records()).toHaveLength(before + 1);
    const added = records().find((f) => f.simulated);
    if (!added) throw new Error('not added');
    expect(factorLabel(added, null).key).toBe('settings.security.factors.simulatedPasskey');
    expect(en.settings.security.factors.simulatedPasskey).toBe('Simulated passkey');
    expect(Object.keys(added).sort()).toEqual(
      ['confirmed', 'createdAt', 'id', 'lastUsedAt', 'simulated', 'type'].sort(),
    );
  });

  it('a cancelled or failed prompt sends and changes nothing, and drops the grant', async () => {
    const { element, proceed, confirm, register, obtain, records } = await render();
    const before = structuredClone(records().map(({ id }) => id));
    for (const reason of ['cancelled', 'failed'] as const) {
      ScriptedClient.answer = () => Promise.reject(new PasskeyPromptError(reason));
      await proceed();
      await confirm();
      expect(element.querySelector('[data-notice]')?.getAttribute('data-notice')).toBe(
        reason === 'cancelled' ? 'cancelled' : 'unavailable',
      );
    }
    expect(register).not.toHaveBeenCalled();
    expect(records().map(({ id }) => id)).toEqual(before);
    // Each attempt asked for a new confirmation: no grant was kept.
    expect(obtain).toHaveBeenCalledTimes(2);
  });

  it('a wrong code proves nothing', async () => {
    const { element, proceed, confirm, register } = await render();
    await proceed();
    await confirm('000000');
    expect(element.querySelector('[data-banner="proofRefused"]')).not.toBeNull();
    expect(register).not.toHaveBeenCalled();
  });

  it('a lost answer is never resent: the owner checks the list', async () => {
    const { element, proceed, register, settle } = await render({
      factors: false,
      scenario: 'registerLost',
    });
    await proceed();
    await settle();
    expect(element.querySelector('[data-unknown]')).not.toBeNull();
    expect(element.querySelector('[data-unknown] button')).toBeNull();
    expect(register).toHaveBeenCalledTimes(1);
  });

  it('one attempt at a time; leaving or signing out during the prompt sends nothing', async () => {
    for (const leave of ['destroy', 'signOut'] as const) {
      TestBed.resetTestingModule();
      const { fixture, flow, register, settle, state } = await render({ factors: false });
      let answer: (r: SimulatedPasskeyRegistration) => void = () => undefined;
      const prompt = vi.fn(
        () =>
          new Promise<SimulatedPasskeyRegistration>((resolve) => {
            answer = resolve;
          }),
      );
      ScriptedClient.answer = prompt;
      flow.proceed();
      flow.proceed();
      await settle();
      expect(prompt).toHaveBeenCalledTimes(1);
      if (leave === 'destroy') fixture.destroy();
      else {
        TestBed.inject(AuthSession).signOut();
        state.signedIn.set(null);
      }
      answer({ type: 'simulated-passkey-registration' });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(register, leave).not.toHaveBeenCalled();
    }
  });

  it('refuses a secret key even if one is handed to it', async () => {
    const { flow, proceed, obtain } = await render();
    await proceed();
    await flow.verify({ method: 'secretKey', secretKey: 'K' });
    expect(obtain).not.toHaveBeenCalled();
  });

  it('says it is simulated on arrival, in English, French and Arabic (right to left)', async () => {
    const { element, settle } = await render();
    for (const [lang, copy] of [
      ['en', en],
      ['fr', fr],
      ['ar', ar],
    ] as const) {
      document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
      TestBed.inject(TranslocoService).setActiveLang(lang);
      await settle();
      expect(text(element.querySelector('[data-simulated]')), lang).toContain(
        copy.settings.security.addPasskey.banner,
      );
      expect(text(element.querySelector('h2')), lang).toBe(copy.settings.security.addPasskey.title);
    }
    expect(t.banner).toBe('Simulated — no real passkey is created.');
  });
});
